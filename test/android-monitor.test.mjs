import test from 'node:test';
import assert from 'node:assert/strict';
import {publicationTarget,schedule,monitor,pendingTargets} from '../android/monitor.mjs';
import {calculate} from '../android/engine.mjs';
import {mobileData} from '../lib/mobile-data.mjs';

const us={code:'021000',name:'南方纳斯达克100指数发起(QDII)I',index:true,held:true};
const bond={code:'006337',name:'测试债券',bond:true,held:false};
const row=(date,value=1)=>({date,value,dailyReturn:0});
const date=(d,t='20:30')=>new Date('2026-12-'+d+'T'+t+':00+08:00');
const create=()=>({history:{[us.code]:[row('2026-12-22')],[bond.code]:[row('2026-12-23')]},records:{},lastView:{}});
test('北京时间按基金区分估值日，圣诞、双休和基金公告不等于漏报',()=>{
 assert.equal(publicationTarget(us,null,date(24)).day,'2026-12-23');
 assert.equal(publicationTarget(bond,null,date(24)).day,'2026-12-24');
 assert.equal(publicationTarget(us,null,date(26)).day,'2026-12-24');
 assert.equal(publicationTarget(bond,null,date(26)).day,'2026-12-25');
 const rule={from:'2026-12-21',to:'2026-12-31',source:'公告',nonValuationDates:['2026-12-24'],valuationDates:['2026-12-25']};
 assert.equal(publicationTarget(bond,rule,date(24)).day,'2026-12-23');
 assert.equal(publicationTarget(us,rule,date(26)).day,'2026-12-25');
});
test('白天夜间不查，早上及休市仅补查一次，无缺口不联网',async()=>{
 const d=create();let n=0;
 const check=when=>monitor(d,[us],{},async()=>{n++;return [row('2026-12-22')]},when);
 for(const t of ['00:10','07:59','09:00','16:59'])await check(date(24,t));
 assert.equal(n,0);
 await check(date(25,'08:02'));await check(date(25,'08:23'));assert.equal(n,1);
 const result=await check(date(26));assert.equal(result.stopped,true);
 await check(date(26,'21:30'));assert.equal(n,2);
 d.history[us.code]=[row('2026-12-24')];await check(date(27));assert.equal(n,2);
});
test('快速间隔、智能间隔、失败退避与历史观察窗口',async()=>{
 const d=create();
 await monitor(d,[us],{quick:true},async()=>[row('2026-12-22')],date(24));
 assert.equal(schedule(d,us,date(24,'20:32'),true).due,false);
 assert.equal(schedule(d,us,date(24,'20:33'),true).due,true);
 assert.equal(schedule(d,us,date(24,'20:33')).due,false);
 assert.equal(schedule(d,us,date(24,'20:45')).due,true);
 await monitor(d,[us],{quick:true},async()=>{throw Error('断网')},date(24,'20:33'));
 assert.equal(schedule(d,us,date(24,'20:36'),true).due,false);
 assert.equal(schedule(d,us,date(24,'20:39'),true).due,true);
 d.monitor[us.code].samples=[1350,1350,1315,1350,1350];
 assert.equal(schedule(d,us,date(24,'21:45'),true).due,false);
 assert.equal(schedule(d,us,date(24,'22:01'),true).due,true);
});
test('分批通知、按代码与净值日去重、仅持仓及无基线静默',async()=>{
 const d=create(),calls=[];
 const get=async c=>{calls.push(c);return [row(c===us.code?'2026-12-23':'2026-12-24',1.1)]};
 const first=await monitor(d,[us,bond],{heldOnly:true},get,date(24));
 assert.deepEqual(calls,[us.code]);assert.equal(first.changes.length,1);
 const next=await monitor(d,[us,bond],{},get,date(24));
 assert.deepEqual(calls,[us.code,bond.code]);assert.equal(next.changes.length,1);assert.equal(next.remaining,0);
 const repeat=await monitor(d,[us,bond],{},get,date(24,'21:00'));
 assert.equal(repeat.checked,0);assert.equal(repeat.changes.length,0);
 const reset=create();reset.history[us.code]=[];
 assert.equal((await monitor(reset,[us],{},get,date(24))).changes.length,0);
 const multi=await monitor(create(),[us,bond],{},get,date(24));
 assert.equal(multi.changes.length,2);
});
test('快速监测按监测范围判断，收齐即停，重新检查不会再次请求正式净值',async()=>{
 const d=create(),now=date(24),funds=[us,bond];
 const check=()=>pendingTargets(d,funds,now);
 assert.deepEqual(check(),{remaining:2,stopped:false});
 assert.deepEqual(pendingTargets(d,[],now),{remaining:0,stopped:true});
 const first=await monitor(d,funds,{quick:true,heldOnly:true},async()=>[row('2026-12-23')],now);
 assert.equal(first.stopped,true);
 assert.deepEqual(check(),{remaining:1,stopped:false});
 const last=await monitor(d,funds,{quick:true},async()=>[row('2026-12-24')],now);
 assert.equal(last.stopped,true);
 assert.deepEqual(check(),{remaining:0,stopped:true});
 const repeat=await monitor(d,funds,{quick:true},async()=>{throw Error('不应联网')},date(24,'21:00'));
 assert.equal(repeat.checked,0);
 assert.equal(repeat.stopped,true);
});

test('错误数据或旧净值不能覆盖有效数据，不产生错误提醒',async()=>{
 for(const value of [[],[row('2026-12-20')],[row('2026-12-29')],[row('2026-12-23',-1)]]){
  const d=create(),before=structuredClone(d.history);
  const result=await monitor(d,[us],{},async()=>value,date(24));
  assert.equal(result.failed,1);assert.equal(result.changes.length,0);
  assert.deepEqual(d.history,before);
 }
});
test('安卓休市补查只查净值，计入对应的正式收益，旧电脑快照不覆盖新净值',async()=>{
 const Real=Date,fetch=global.fetch;
 global.Date=class extends Real{constructor(...a){super(...(a.length?a:['2026-12-26T21:22:00+08:00']))}static now(){return +new this()}};
 const urls=[];
 global.fetch=async u=>{urls.push(String(u));return Response.json({Data:{LSJZList:[
  {FSRQ:'2026-12-24',DWJZ:'1.01',JZZZL:'1.00'},{FSRQ:'2026-12-23',DWJZ:'1',JZZZL:'0'}]}})};
 try{
  const c=us.code,n=row('2026-12-23');
  const initial={watchlist:[c],profiles:{[c]:{profile:{name:us.name}}},records:{},lastView:{[c+':'+n.date]:{...us,date:n.date,latestNav:n}},
    portfolioEntries:{[c]:{...n,amount:1000,cost:1000,profit:0}}};
  const remote={...await mobileData(initial,()=>[n],()=>({})),revision:2};
  const {state}=await calculate(null,structuredClone(remote),false);
  const out=await calculate(state,null,false,()=>{},{});
  assert.equal(out.result.report.changes.length,1);
  assert.equal(out.result.items[0].date,'2026-12-25');
  assert.equal(out.result.items[0].estimateClosed,true);
  assert.equal(out.result.items[0].actualIncome,null);
  assert.equal(out.result.funds[0].waiting,true);
  assert.equal(out.result.report.remaining,0);
  assert.deepEqual(out.result.watch,{slot:"2026-12-26pm",all:true,held:true});
  assert.match(out.result.report.amountText,/10.00/);
  assert.ok(urls.length>0&&urls.every(u=>u.includes('/lsjz')));
  const synced=await calculate(out.state,{...remote,revision:3},false);
  assert.equal(synced.state.history[c][0].date,'2026-12-24');
  assert.equal(synced.state.monitor[c].notified,'2026-12-24');
 }finally{global.Date=Real;global.fetch=fetch;}
});

test('手机首页与托盘采用同一净值日，美股休市且未持仓债基使用同日曲线、零涨跌和缓存标记',async()=>{
 const Real=Date;
 global.Date=class extends Real{constructor(...a){super(...(a.length?a:['2026-12-28T10:30:00+08:00']))}static now(){return +new this()}};
 try{
  const day='2026-12-28',base=row('2026-12-25'),prev=row('2026-12-24');
  const codes=[us.code,'007740','001299'];
  const data={watchlist:codes,profiles:{},lastView:{},records:{},portfolioEntries:{[us.code]:{...prev,amount:1000,cost:1000,profit:0}}};
  for(const code of codes){
   const isUs=code===us.code,date=isUs?prev.date:day,key=code+':'+date;
   const profile={code,name:isUs?us.name:'模拟债券A',bond:!isUs,index:isUs};
   data.profiles[code]={profile};
   data.lastView[key]={...profile,date,base,latestNav:isUs?prev:base,stale:code==='001299'};
   data.records[key]=isUs?{actual:prev}:{bondCurve:{date:day,time:'10:00',baseDate:base.date,return:code==='007740'?0:.0001}};
  }
  const remote={...await mobileData(data,c=>c===us.code?[prev]:[base,prev],()=>({})),revision:1};
  const {result}=await calculate(null,remote,false);
  assert.deepEqual(result.funds.map(f=>[f.date,f.estimate,f.waiting]),[['2026-12-25',null,true],[day,0,true],[day,.0001,true]]);
  assert.equal(result.watch,null);
  assert.equal(result.items[0].estimateClosed,true);
  assert.equal(result.funds[2].estimateLabel,'缓存');
  assert.match(result.funds[1].estimateNote,/10:00/);
  assert.equal(result.total.estimate.count,0);
  assert.equal(result.breakdown[0].pending,1);
 }finally{global.Date=Real;}
});

test('前台同步先取得正式净值时也要提醒，随后后台检查和同日修订不重复提醒',async t=>{
 t.mock.timers.enable({apis:['Date'],now:+date(24)});
 const c=bond.code,old=row('2026-12-23'),fresh=row('2026-12-24',1.01);
 const snapshot=async(revision,rows)=>({...await mobileData({
  watchlist:[c],profiles:{[c]:{profile:bond}},portfolioEntries:{[c]:{...old,amount:1000,cost:1000,profit:0}}
 },()=>rows,()=>({})),revision});
 const sync=(state,cloud)=>calculate(state,cloud,false,()=>{},{foreground:true});
 const first=await sync(null,await snapshot(1,[old]));
 assert.equal(first.result.report?.changes.length??0,0);
 const updated=await sync(first.state,await snapshot(2,[fresh,old]));
 assert.equal(updated.result.watch.all,true);
 assert.deepEqual(updated.result.report?.changes.map(x=>[x.code,x.date]),[[c,'2026-12-24']]);
 assert.equal(updated.state.monitor[c].notified,fresh.date);
 const again=await calculate(updated.state,null,false,()=>{},{});
 assert.equal(again.result.report.changes.length,0);
 const revised=await sync(again.state,await snapshot(3,[{...fresh,value:1.02},old]));
 assert.equal(revised.result.report?.changes.length??0,0);
});

test('早间及休市补查断网时保留待查，退避后重试，成功后才结束',async()=>{
 for(const [day,time,retry] of [[24,'08:01','08:17'],[26,'20:01','20:17']]){
  const d=create();d.history[us.code]=[row('2026-12-21')];
  const fail=await monitor(d,[us],{},async()=>{throw Error('offline')},date(day,time));
  assert.equal(fail.failed,1);
  assert.equal(fail.stopped,false);
  const result=await monitor(d,[us],{},async()=>[row(day===24?'2026-12-22':'2026-12-24')],date(day,retry));
  assert.equal(result.checked,1);
  assert.equal(result.stopped,true);
 }
});

test('前台仅同步不额外联网，尊重仅持仓，缓存视图已有的净值不会再报',async t=>{
 t.mock.timers.enable({apis:['Date'],now:+date(24)});
 const old=row('2026-12-23'),fresh=row('2026-12-24',1.01),c=bond.code;
 const base={watchlist:[c],profiles:{[c]:{profile:bond}},lastView:{[c+':'+fresh.date]:{...bond,date:fresh.date,latestNav:fresh}}};
 const cache={...await mobileData(base,()=>[old],()=>({})),revision:1};
 const cloud={...await mobileData(base,()=>[fresh,old],()=>({})),revision:2};
 const sync=(local,remote,heldOnly)=>calculate(local,remote,false,()=>{},{foreground:true,heldOnly});
 const unheld={...cache,lastView:{}};
 const fetch=t.mock.method(globalThis,'fetch',async()=>{throw Error('不应请求')});
 const pending=await sync(structuredClone(unheld),null,false);
 assert.equal(pending.result.report.remaining,1);
 assert.equal(fetch.mock.callCount(),0);
 const filtered=await sync(structuredClone(unheld),structuredClone(cloud),true);
 assert.equal(filtered.result.report.changes.length,0);
 const known=await sync(cache,cloud,false);
 assert.equal(known.result.report.changes.length,0);
});
