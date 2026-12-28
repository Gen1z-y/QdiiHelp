import test from 'node:test';
import assert from 'node:assert/strict';
import {navs,clearProviderCache} from '../lib/provider.mjs';
import {mergePublishedNav} from '../lib/nav-publication.mjs';
import {mobileData} from '../lib/mobile-data.mjs';
import {monitor} from '../android/monitor.mjs';
import {canReuseView} from '../lib/load-policy.mjs';

const code='001299',date='2026-12-28',now='2026-12-28T21:05:00+08:00';
const friday={FSRQ:'2026-12-25',DWJZ:'1.0412',LJJZ:'1.4775',JZZZL:'-0.03'};
const monday={FSRQ:date,DWJZ:'1.0417',LJJZ:'1.4780',JZZZL:'0.05'};
const quote='v_jj001299="001299~兴业添利债券~0.0000~0.0000~~1.0417~1.4780~0.0480~2026-12-28~";';
function fixture(t){
 const upstream={rows:[friday],quote,now},Real=Date;
 t.mock.method(globalThis,'fetch',async input=>{
  const host=new URL(input).hostname;
  if(host==='api.fund.eastmoney.com')return Response.json({Data:{LSJZList:upstream.rows}});
  if(host==='qt.gtimg.cn'&&upstream.quote)return typeof upstream.quote==='string'?new Response(upstream.quote):upstream.quote;
  throw Error('无可用行情');
 });
 globalThis.Date=class extends Real{constructor(...args){super(...(args.length?args:[upstream.now]));}static now(){return +new this();}};
 t.after(async()=>{globalThis.Date=Real;await clearProviderCache();});
 return upstream;
}

test('001299 腾讯先公布周一正式净值，主源追平时恢复主源涨幅与复用规则',async t=>{
 const source=fixture(t);
 const [early,base]=await navs(code,true);
 assert.equal(early.date,date);
 assert.equal(early.value,1.0417);
 assert.equal(early.cumulativeNav,1.478);
 assert.ok(Math.abs(early.dailyReturn-.00048)<1e-12);
 assert.equal(early.navSource,'腾讯基金');
 assert.equal(early.returnSource,'腾讯基金');
 assert.equal(early.previousDate,base.date);
 const reuse=actual=>canReuseView({date,checkedAt:now,record:{actual}},null);
 assert.equal(reuse(early),false);
 source.rows=[monday,friday];
 const [primary]=await navs(code,true);
 const settled=mergePublishedNav(early,primary);
 assert.equal(settled.dailyReturn,.0005);
 assert.equal(settled.navSource,undefined);
 assert.equal(settled.returnSource,undefined);
 assert.equal(reuse(settled),true);
 assert.equal(mergePublishedNav(settled,early).dailyReturn,.0005);
});

test('不把错误份额、跨日、分红、缺字段、异常涨幅或盘中报价当作新净值',async t=>{
 const source=fixture(t);
 const gbk=Buffer.concat([Buffer.from('v_jj001299="001299~'),Buffer.from([0xc3,0xc0,0xd4,0xaa]),Buffer.from('~0~0~~1.0417~1.4780~0.0480~2026-12-28~";')]);
 for(const invalid of [null,quote.replaceAll('001299','001298'),quote.replace('兴业','港币'),
  new Response(gbk,{headers:{'Content-Type':'text/html; charset=GBK'}}),
  quote.replace(date,'2026-12-29'),quote.replace(date,'2026-12-27'),
  quote.replace('1.4780','1.4790'),quote.replace('1.4780',''),quote.replace('0.0480','0.05'),
  quote.replace('0.0480',''),quote.replace('1.0417','0.9917')]){
  source.quote=invalid;
  assert.equal((await navs(code,true))[0].date,friday.FSRQ,String(invalid));
 }
 source.quote=quote;
 for(const change of [{FHSP:'份额折算'},{FHSP:'分红'},{LJJZ:null},{FSRQ:'2026-12-24'}]){
  await clearProviderCache();
  source.rows=[{...friday,...change}];
  assert.equal((await navs(code,true))[0].date,source.rows[0].FSRQ);
 }
 source.rows=[friday];
 await clearProviderCache();
 source.now='2026-12-28T14:55:00+08:00';
 assert.equal((await navs(code,true))[0].date,friday.FSRQ);
});

test('安卓后台用相同净值源，腾讯先到只报一次，天天基金追平不会重复',async t=>{
 const source=fixture(t);
 const data={history:{[code]:[{date:friday.FSRQ,value:1.0412}]},records:{},lastView:{}};
 const poll=()=>monitor(data,[{code,bond:true,held:true}],{},c=>navs(c,true));
 const first=await poll();
 assert.equal(first.changes[0]?.date,date);
 assert.equal(data.history[code][0].value,1.0417);
 const saved=await mobileData({...data,watchlist:[code],allCodes:[code]},c=>data.history[c]);
 assert.equal(saved.history[code][0].navSource,'腾讯基金');
 source.rows=[monday,friday];
 source.now='2026-12-28T21:30:00+08:00';
 assert.equal((await poll()).changes.length,0);
});

test('次日早间可补查，主源更正净值或补发分红时不沿用腾讯涨幅',async t=>{
 const source=fixture(t);
 source.now='2026-12-29T08:20:00+08:00';
 const [early]=await navs(code,true);
 assert.equal(early.date,date);
 const changed={date,value:1.0416,cumulativeNav:1.4779,dailyReturn:.0004};
 assert.deepEqual(mergePublishedNav(early,changed),changed);
 const dividend={date,value:1.0417,cumulativeNav:1.4880,distribution:'分红',dailyReturn:null};
 assert.deepEqual(mergePublishedNav(early,dividend),dividend);
});
