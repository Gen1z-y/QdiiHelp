import test from 'node:test';
import assert from 'node:assert/strict';
import {planForFund,navEstimate,reconcileObservation} from '../lib/nav-observation.mjs';
import {syncHoldings,stockHoldingsReport} from '../lib/holdings-sync.mjs';
import {holdingsRows,holdingsResultRow} from '../public/holdings-ui.js';
import {forecastIssue} from '../lib/forecast-policy.mjs';

const code='008163',date='2026-12-25',name='南方标普红利低波50ETF联接A';
const base={date:'2026-12-24',value:1.1296},now=new Date(date+'T10:15:00+08:00');
const fund={code,name,index:true};
test('A股联接盘中按北京时间定位，圣诞节不受美股休市影响',()=>{
 const p=planForFund({code,nav:[base]},now);
 assert.equal(p.target,date);assert.equal(p.expectedBase,base.date);assert.deepEqual(p.exposure.markets,['CN']);
 assert.equal(planForFund({code},new Date('2026-12-27T04:00:00Z')).target,date);
 assert.equal(planForFund({code},new Date('2027-02-10T04:00:00Z')).target,'2027-02-04');
});
test('联接基金支持同步，保留两层持仓分母',async()=>{
 const data={watchlist:[code,'021000'],profiles:{[code]:{profile:fund},'021000':{profile:{name:'纳斯达克100指数'}}},lastView:{}};
 assert.equal(holdingsRows([fund])[0].status,'pending');
 const report=await syncHoldings({data,save(){}},()=>{},{fetchProfile:async()=>fund,fetchHoldings:async c=>({name:c,asOf:'2026-09-30',rows:[{code:'000651',name:'格力电器',weight:c===code ? .14:3.66}]})});
 const [row]=holdingsRows([fund],stockHoldingsReport(report,data));
 assert.equal(report.items.length,1);assert.equal(row.status,'updated');
 assert.equal(row.holdings.rows[0].weight,3.66);assert.equal(row.holdings.direct.rows[0].weight,.14);
 const html=holdingsResultRow(row,report);assert.match(html,/515450/);assert.match(html,/data-sync-one="008163"/);
});
test('目标ETF净值与盘中参考动态切换，分红只计一次',async()=>{
 const {feederEstimate,parseDividend}=await import('../lib/cn-feeder.mjs');
 const quote=Array(85).fill('');Object.assign(quote,{2:'515450',3:'1.533',4:'1.521',30:'20261225101400',77:'0.13',78:'1.5310'});
 const input={date,base,now,etf:[{date:base.date,value:1.5194}],ticker:'v_sh515450="'+quote.join('~')+'";',fundCash:0,etfCash:0};
 const live=feederEstimate(input);
 assert.equal(live.source,'IOPV');assert.ok(live.intraday);
 assert.equal(navEstimate({date,analysis:live,record:{}}).return,live.model.return);
 assert.equal(navEstimate({date,analysis:live,record:{actual:{date}}}).return,null);
 assert.throws(()=>feederEstimate({...input,ticker:input.ticker.replace('20261225','20261224')}));
 const cash=parseDividend('<tr><td>2026年</td><td>2026-12-24</td><td>2026-12-25</td><td>每10份派现金0.0600元</td><td>2026-12-28</td></tr>',date);
 assert.equal(cash,.006);
 const close=feederEstimate({...input,now:new Date(date+'T16:30:00+08:00'),etf:[{date,value:1.5309,cumulativeNav:2.0109},{...input.etf[0],cumulativeNav:1.9994}],fundCash:cash});
 assert.equal(close.model.value.toFixed(4),'1.1317');assert.equal((close.model.return*100).toFixed(2),'0.72');
 assert.equal(forecastIssue(close,name),null);
 assert.ok(forecastIssue({...close,model:{...close.model,return:0}}));
 const frozen=reconcileObservation(null,close,null,close.calculatedAt,{target:date});
 assert.ok(frozen.sealedAt);assert.equal(reconcileObservation(frozen,null,{date,value:1.1317},close.calculatedAt,{target:date}).forecast,frozen.forecast);
});
test('场内除息时按ETF累计净值差还原，禁用场内成交价',async()=>{
 const {feederEstimate,parseDividend}=await import('../lib/cn-feeder.mjs');
 const date='2026-11-10',base={date:'2026-11-09',value:1.0921},now=new Date(date+'T17:00:00+08:00');
 const prior={date:base.date,value:1.4834,cumulativeNav:1.9384};
 const input={date,base,now,etf:[{date,value:1.4554,cumulativeNav:1.9354},prior],fundCash:0,etfCash:.025};
 const f=feederEstimate(input);
 assert.equal(f.etf.cash,.025);
 assert.equal((f.model.return*100).toFixed(2),'-0.19');
 const html='<tr><td>2026年</td><td>2026-11-09</td><td>2026-11-10</td><td>每10份派现金0.2500元</td></tr>';
 assert.equal(parseDividend(html,date),.025);assert.equal(parseDividend(html,base.date),0);
 assert.equal(parseDividend('<html></html>',date),null);
 const quote=Array(85).fill('');Object.assign(quote,{2:'515450',3:'1.455',4:'1.458',30:'20261110150100'});
 const fallback={...input,etf:[prior],ticker:'v_sh515450="'+quote.join('~')+'";'};
 assert.throws(()=>feederEstimate(fallback));
 assert.throws(()=>feederEstimate({...fallback,ticker:fallback.ticker.replace('150100','145900')}));
 assert.throws(()=>feederEstimate({...input,base:{...base,provisional:true}}));
});
test('目标 ETF 持仓失败保留原明细，联接基金单独变动也标明层级',async()=>{
 const data={watchlist:[code],profiles:{[code]:{profile:fund}},lastView:{}},store={data,save(){}};
 const snapshot=weight=>({asOf:'2026-09-30',rows:[{code:'000651',name:'格力电器',weight}]});
 const run=weight=>syncHoldings(store,()=>{},{fetchHoldings:async c=>snapshot(c===code?weight:3.66)});
 await run(.14);
 const report=await run(.13);
 assert.match(holdingsResultRow(report.items[0],report),/持仓变化 · 1 项/);
 const failed=await syncHoldings(store,()=>{},{fetchHoldings:async()=>{throw Error('行情暂不可用')}});
 assert.equal(failed.items[0].status,'failed');
 assert.equal(failed.items[0].holdings.direct.rows[0].weight,.13);
});
for(const [fundCode,target] of [['008163','515450'],['029712','515480']])test('安卓刷新 '+fundCode+' 只取对应 ETF '+target+' 行情，缓存重开保留盘中预估',async()=>{
 const code=fundCode,profile=code==='008163'?fund:{code,name:'南方中证红利低波动100ETF发起联接A',index:true};
 const {calculate}=await import('../android/engine.mjs');
 const {mobileData}=await import('../lib/mobile-data.mjs');
 const Original=Date,real=globalThis.fetch;
 globalThis.Date=class extends Original{
  constructor(...args){super(...(args.length?args:[+now]));}
  static now(){return +now;}
 };
 const quote=Array(85).fill('');
 Object.assign(quote,{2:target,3:'1.533',4:'1.521',30:'20261225101400',77:'0.13',78:'1.5310'});
 globalThis.fetch=async input=>{
  const url=String(input);
  if(url.includes('/lsjz'))return Response.json({Data:{LSJZList:[
   {FSRQ:base.date,DWJZ:url.includes(target)?'1.5194':String(base.value),JZZZL:'0'},
   {FSRQ:'2026-12-23',DWJZ:'1',JZZZL:'0'}]}});
  if(url.includes('q=sh'+target))return new Response('v_sh'+target+'="'+quote.join('~')+'";');
  if(url.includes('fhsp_'))return new Response('<tr><td>2026年</td><td>2026-11-09</td><td>2026-11-10</td><td>每10份派现金0.2500元</td></tr>');
  return new Response('',{status:404});
 };
 try{
  const cloud=await mobileData({watchlist:[code],profiles:{[code]:{profile}},portfolioEntries:{[code]:{...base,amount:10000}}},()=>[base]);
  const {result,state}=await calculate(null,{...cloud,revision:1},true);
  assert.equal(result.funds[0].estimate,.95*(1.531/1.5194-1),result.items[0]?.note);
  const cached=await calculate(JSON.parse(JSON.stringify(state)),null,false);
  assert.equal(cached.result.funds[0].estimate,result.funds[0].estimate);
  assert.equal(state.lastView[code+':'+date].analysis.etf.code,target);
  assert.deepEqual(state.watchlist,[code]);
  assert.deepEqual(Object.keys(state.history),[code]);
 }finally{globalThis.fetch=real;globalThis.Date=Original;}
});

test('029712 首次同步前可单独同步，列表标明目标 ETF 的净值口径',()=>{
 const f={code:'029712',name:'南方中证红利低波动100ETF发起联接A',index:true,holdingsTargetCode:'515480'};
 const [row]=holdingsRows([f]);
 assert.equal(row.status,'pending');
 const html=holdingsResultRow(row);
 assert.match(html,/data-sync-one="029712"/);
 assert.match(html,/515480/);
 assert.doesNotMatch(html,/515450/);
});

test('029712 直接持股未披露时仍同步 515480，且与 008163 的持仓分开保存',async()=>{
 const other={code:'029712',name:'南方中证红利低波动100ETF发起联接A',index:true};
 const data={watchlist:[code,other.code],profiles:{[code]:{profile:fund},[other.code]:{profile:other}},lastView:{}};
 const fetchHoldings=async c=>{
  if(c==='029712')throw Error('暂无可用股票持仓披露');
  return {asOf:'2026-09-30',rows:[{code:'123456',name:'股票',weight:{'515480':2,'515450':3,'008163':0.1}[c]}]};
 };
 const sync=async()=>stockHoldingsReport(await syncHoldings({data,save(){}},()=>{},{fetchHoldings}),data);
 const report=await sync();
 assert.equal(report.summary.updated,2);
 const row=report.items.find(r=>r.code==='029712');
 assert.equal(row.holdings.targetCode,'515480');
 assert.equal(row.holdings.rows[0].weight,2);
 assert.equal(row.holdings.direct,null);
 assert.doesNotMatch(row.message,/515450|008163/);
 assert.match(row.message,/95%/);
 assert.equal(data.holdingsSnapshots[code].targetCode,'515450');
 assert.equal(data.holdingsSnapshots[code].direct.rows[0].weight,0.1);
 assert.equal((await sync()).summary.unchanged,2);
});

test('029712 盘中跟随 515480，拒绝另一只 ETF 的报价，收盘可封存',async()=>{
 const {feederEstimate}=await import('../lib/cn-feeder.mjs');
 const {marketProgress}=await import('../lib/nav-period.mjs');
 const code='029712',date='2026-12-28',base={date:'2026-12-25',value:1.023},now=new Date(date+'T10:15:00+08:00');
 const plan=planForFund({code,nav:[base]},now);
 assert.equal(plan.target,date);
 assert.deepEqual(plan.exposure.markets,['CN']);
 const quote=Array(85).fill('');
 Object.assign(quote,{2:'515480',3:'1.01',4:'1',30:'20261228101400',77:'0',78:'1.01'});
 const input={code,date,base,now,etf:[{date:base.date,value:1}],ticker:'v_sh515480="'+quote.join('~')+'";',fundCash:null,etfCash:0};
 const live=feederEstimate(input);
 assert.equal(live.etf.code,'515480');
 assert.equal(live.source,'IOPV');
 const view={code,date,plan,analysis:live,record:{}};
 assert.ok(Math.abs(navEstimate(view).return-.0095)<1e-10);
 assert.match(marketProgress(view,now)[0].name,/515480/);
 assert.throws(()=>feederEstimate({...input,ticker:input.ticker.replaceAll('515480','515450')}));
 const close=feederEstimate({...input,now:new Date(date+'T16:00:00+08:00'),etf:[{date,value:1.01},...input.etf]});
 assert.equal(forecastIssue(close),null);
 assert.ok(forecastIssue({...close,etf:{...close.etf,code:'515450'}}));
 assert.ok(reconcileObservation(null,close,null,close.calculatedAt,{target:date}).sealedAt);
});

test('无分红记录与读取失败分开，按腾讯、上交所、正确标的指数依次选择',async()=>{
 const {feederEstimate,parseDividend,retainFeeder}=await import('../lib/cn-feeder.mjs');
 assert.equal(parseDividend("<tr><td align='center' colspan='5'>暂无分红信息!</td></tr>",date),0);
 assert.equal(parseDividend('<html>网络异常</html>',date),null);
 const stamp='20261225101400',fields=Array(85).fill('');
 Object.assign(fields,{2:'515480',3:'1.137',4:'1.138',30:stamp,77:'0.13',78:'1.1355'});
 const ticker='v_sh515480="'+fields.join('~')+'";';
 const sse={code:'515480',date:20261225,snap:['515480',101402,1.1356,1.137,1.138]};
 const index={f57:'930955',f43:1196761,f60:1198803,f86:+now/1000};
 const args={code:'029712',date,base,now,etf:[{date:base.date,value:1.1374}],fundCash:0,etfCash:0};
 const primary=feederEstimate({...args,ticker});
 assert.equal(primary.etf.current,1.1355);
 const backup=feederEstimate({...args,sse});
 assert.equal(backup.etf.provider,'上交所');
 assert.equal(backup.etf.current,1.1356);
 assert.throws(()=>feederEstimate({...args,sse:{...sse,date:20261224}}));
 assert.throws(()=>feederEstimate({...args,sse:{...sse,snap:['515450',101402,1.1356]}}));
 assert.throws(()=>feederEstimate({...args,sse,etfCash:null}));
 const last=feederEstimate({...args,index,etf:[]});
 assert.equal(last.source,'标的指数');
 assert.equal(last.model.return,.95*(1196761/1198803-1));
 assert.throws(()=>feederEstimate({...args,index,code:'008163'}));
 assert.throws(()=>feederEstimate({...args,index:{...index,f57:'000300'}}));
 assert.throws(()=>feederEstimate({...args,index:{...index,f86:index.f86-3600}}));
 assert.equal(retainFeeder(primary,args.code,date,base,now).etf.time,'10:14:00');
 assert.equal(retainFeeder(primary,args.code,date,base,new Date(+now+180000)),null);
 assert.equal(retainFeeder(primary,code,date,base,now),null);
 assert.equal(retainFeeder(primary,args.code,date,{...base,value:1.35},now),null);
});

test('刷新全流程：双路 IOPV、指数、短暂沿用、超时、收盘升级、公布锁定和来源统计',async()=>{
 const {createFundRefresh}=await import('../lib/fund-refresh.mjs');
 const {feederStats}=await import('../lib/cn-feeder.mjs');
 const {clearProviderCache}=await import('../lib/provider.mjs');
 const code='029712',key=code+':'+date,profile={code,name:'南方中证红利低波动100ETF发起联接A'};
 const data={watchlist:[code],profiles:{[code]:{profile}},records:{},lastView:{}};
 const store={data,deferSave(){}};
 const RealDate=Date,realFetch=globalThis.fetch;
 let at=+now,official=false,published=false,available=3,failNav=false;
 const navs=async c=>{
  if(c===code&&failNav)throw Error('联接基金接口超时');
  return c===code?[...(published?[{date,value:1.14,dailyReturn:.009}]:[]),base]:
   [...(official?[{date,value:1.01}]:[]),{date:base.date,value:1}];
 };
 const app=createFundRefresh({store,inflight:new Map(),refreshTasks:{list:()=>[]},profileFor:async()=>profile,navs,
  savedHistory:()=>null,fundRecords:()=>data.records});
 globalThis.Date=class extends RealDate{
  constructor(...args){super(...(args.length?args:[at]));}
  static now(){return at;}
 };
 globalThis.fetch=async input=>{
  const url=String(input),clock=new RealDate(at+28800000).toISOString().slice(11,19).replaceAll(':','');
  if(url.includes('fhsp_'))return new Response('<tr><td>暂无分红信息!</td></tr>');
  if(available>=3&&url.includes('q=sh515480')){
   const fields=Array(85).fill('');
   Object.assign(fields,{2:'515480',3:'1.005',4:'1',30:'20261225'+clock,77:'0',78:'1.005'});
   return new Response('v_sh515480="'+fields.join('~')+'";');
  }
  if(available>=2&&url.includes('/snap/515480'))return Response.json({code:'515480',date:20261225,snap:['515480',+clock,1.006]});
  if(available>=1&&url.includes('secid=2.930955'))return Response.json({data:{f57:'930955',f43:1011,f60:1000,f86:at/1000}});
  throw Error('模拟网络中断');
 };
 const refresh=async (time,level)=>{
  at=+new RealDate(date+'T'+time+'+08:00');available=level;
  await clearProviderCache();
  const v=await app.update(code,date,{force:true});
  if(!failNav)assert.ok(!v.error,v.error);
  return v;
 };
 try{
  const first=await refresh('10:01:00',3);
  assert.equal(first.analysis.etf.provider,'腾讯');
  assert.equal(Object.keys(first.record.feederSamples).length,3);
  assert.equal((await refresh('10:02:00',2)).analysis.etf.provider,'上交所');
  assert.equal((await refresh('10:03:00',1)).analysis.source,'标的指数');
  const retained=await refresh('10:04:00',0);
  assert.equal(retained.analysis.etf.time,'10:03:00');
  assert.match(retained.modelError,/沿用/);
  assert.match((await app.trayFunds()).items[0].estimateNote,/10:03:00/);
  failNav=true;
  assert.ok((await refresh('10:05:59',0)).analysis.retained);
  assert.equal(navEstimate(await refresh('10:06:01',0)).return,null);
  assert.equal((await app.trayFunds()).items[0].estimate,null);
  failNav=false;
  assert.equal(navEstimate(await refresh('10:07:00',0)).return,null);
  await refresh('14:59:00',2);
  assert.equal(navEstimate(await refresh('15:00:00',0)).return,null);
  const close=await refresh('15:01:00',3);
  assert.ok(close.record.sealedAt);
  assert.equal(close.record.forecast.source,'IOPV');
  assert.equal((await refresh('15:02:00',0)).record.forecast.source,'IOPV');
  official=true;
  const revised=await refresh('18:00:00',0);
  assert.equal(revised.record.forecast.source,'正式净值');
  assert.equal(revised.record.forecastRevisionReason,'etf-nav');
  assert.equal(revised.record.originalForecast.model.return,close.record.forecast.model.return);
  assert.deepEqual(feederStats(code,data.records,date),[]);
  published=true;
  const settled=await refresh('20:00:00',0);
  assert.equal(settled.record.forecast.source,'正式净值');
  const stats=feederStats(code,data.records,date);
  assert.equal(stats.length,4);
  assert.ok(stats.every(s=>s.count===1));
  assert.ok(Math.abs(stats.find(s=>s.source==='ETF 正式净值').mae-.05)<1e-8);
  const late={...settled.record,firstActualSeenAt:new Date(at-2*3600000).toISOString()};
  assert.equal(feederStats(code,{[key]:late},date).length,3);
  published=false;
  assert.ok((await refresh('21:00:00',3)).record.actual);
 }finally{globalThis.Date=RealDate;globalThis.fetch=realFetch;await clearProviderCache();}
});
