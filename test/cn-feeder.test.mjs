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
test('场内除息时按ETF累计净值差还原，场内报价仅作降级',async()=>{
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
 assert.equal(feederEstimate(fallback).source,'场内价格');
 assert.equal(feederEstimate(fallback).etf.cash,0);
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
test('安卓只自选 008163 时可读取 515450 行情，目标 ETF 不加入自选或持仓',async()=>{
 const {calculate}=await import('../android/engine.mjs');
 const {mobileData}=await import('../lib/mobile-data.mjs');
 const Original=Date,real=globalThis.fetch;
 globalThis.Date=class extends Original{
  constructor(...args){super(...(args.length?args:[+now]));}
  static now(){return +now;}
 };
 const quote=Array(85).fill('');
 Object.assign(quote,{2:'515450',3:'1.533',4:'1.521',30:'20261225101400',77:'0.13',78:'1.5310'});
 globalThis.fetch=async input=>{
  const url=String(input);
  if(url.includes('/lsjz'))return Response.json({Data:{LSJZList:[
   {FSRQ:base.date,DWJZ:url.includes('515450')?'1.5194':String(base.value),JZZZL:'0'},
   {FSRQ:'2026-12-23',DWJZ:'1',JZZZL:'0'}]}});
  if(url.includes('q=sh515450'))return new Response('v_sh515450="'+quote.join('~')+'";');
  if(url.includes('fhsp_'))return new Response('<tr><td>2026年</td><td>2026-11-09</td><td>2026-11-10</td><td>每10份派现金0.2500元</td></tr>');
  return new Response('',{status:404});
 };
 try{
  const cloud=await mobileData({watchlist:[code],profiles:{[code]:{profile:fund}},portfolioEntries:{[code]:{...base,amount:10000}}},()=>[base]);
  const {result,state}=await calculate(null,{...cloud,revision:1},true);
  assert.equal(result.funds[0].estimate,.95*(1.531/1.5194-1),result.items[0]?.note);
  assert.deepEqual(state.watchlist,[code]);
  assert.deepEqual(Object.keys(state.history),[code]);
 }finally{globalThis.fetch=real;globalThis.Date=Original;}
});
