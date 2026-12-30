import test from 'node:test';
import assert from 'node:assert/strict';
import {calculate} from '../android/engine.mjs';
import {mobileData} from '../lib/mobile-data.mjs';
import {createFundRefresh} from '../lib/fund-refresh.mjs';

const today='2026-12-30',prior='2026-12-29',base={date:prior,value:1};
function fixture(){
 const watchlist=['008163','029712','016662','460008'],profiles={},lastView={},records={};
 for(const code of watchlist){
  const bond=['016662','460008'].includes(code),name=bond?'测试债券':'测试ETF联接';
  const key=code+':'+prior;
  const actual={...base,dailyReturn:-.0003,previousDate:'2026-12-28'};
  const forecast={date:prior,base:{date:'2026-12-28',value:1},model:{return:-.0004}};
  records[key]={forecast,actual};
  profiles[code]={profile:{name,bond}};
  lastView[key]={code,name,bond,date:prior,record:records[key],latestNav:actual};
 }
 return {watchlist,profiles,lastView,records,portfolioEntries:{'016662':{date:prior,value:1,amount:10000}}};
}

async function panels(data){
 const app=createFundRefresh({store:{data},savedHistory:()=>({rows:[base]}),refreshTasks:{list:()=>[]},
  fundRecords:code=>Object.fromEntries(Object.entries(data.records).filter(([k])=>k.startsWith(code+':')))});
 const panel=await app.trayFunds(true,true);
 const cloud={...await mobileData(data,()=>[base],()=>({})),revision:1};
 const {result}=await calculate(null,cloud,false);
 for(const row of [...panel.items,...panel.watchItems]){
  const phone=result.funds.find(f=>f.code===row.code);
  for(const k of ['date','estimate','actual','estimateNote'])assert.equal(phone[k],row[k],row.code+' '+k);
  assert.equal(phone.waiting,!row.actualTo);
 }
 assert.deepEqual(result.total,panel.total);
 return result;
}

test('09:03 两端国内联接和债基均显示今天，保留昨日记录，开盘前不请求目标 ETF',async t=>{
 t.mock.timers.enable({apis:['Date'],now:Date.parse(today+'T09:03:00+08:00')});
 const data=fixture();
 const result=await panels(data);
 for(const row of result.funds){
  assert.equal(row.date,today,row.code);
  assert.equal(row.estimate,null);
  assert.equal(row.actual,null);
  assert.ok(row.waiting);
  assert.match(row.estimateNote,/未开盘/);
 }
 const requested=[];
 t.mock.method(globalThis,'fetch',async()=>new Response('',{status:404}));
 const app=createFundRefresh({store:{data,deferSave(){}},inflight:new Map(),profileFor:async c=>data.profiles[c].profile,
  navs:async c=>{requested.push(c);return [base];}});
 const view=await app.update('008163',today);
 assert.match(view.modelError,/未开盘/);
 assert.deepEqual(requested,['008163']);
 assert.equal(data.records['008163:'+prior].forecast.model.return,-.0004);
});

test('09:42 两端等待当日债基行情，取得有效曲线才计入持仓，零涨跌也展示',async t=>{
 t.mock.timers.enable({apis:['Date'],now:Date.parse(today+'T09:42:00+08:00')});
 const data=fixture();
 for(const code of data.watchlist){
  const key=code+':'+today;
  data.records[key]={};
  data.lastView[key]={...data.lastView[code+':'+prior],date:today,base,record:data.records[key]};
 }
 const empty=await panels(data);
 assert.equal(empty.total.estimate.value,null);
 for(const row of empty.funds.filter(f=>f.type==='bond')){
  assert.equal(row.estimate,null);
  assert.match(row.estimateNote,/当日.*曲线/);
 }
 for(const code of ['016662','460008']){
  data.records[code+':'+today].bondCurve={date:today,time:'09:40',baseDate:prior,return:code==='016662' ? .0002 : 0};
 }
 const priced=await panels(data);
 assert.deepEqual(priced.total.estimate,{value:2,count:1});
 assert.equal(priced.funds.find(f=>f.code==='460008').estimate,0);
 assert.match(priced.items[0].estimateNote,/09:40/);
});

test('09:30 起红利低波使用当天 ETF 报价，两端不混入昨天的正式值',async t=>{
 const {feederEstimate}=await import('../lib/cn-feeder.mjs');
 const now=new Date(today+'T09:30:00+08:00');
 t.mock.timers.enable({apis:['Date'],now:+now});
 const data=fixture();
 for(const [code,target] of [['008163','515450'],['029712','515480']]){
  const input={code,date:today,base,etf:[base],fundCash:0,etfCash:0,
   sse:{code:target,date:20261230,snap:[target,93000,1.01]}};
  assert.throws(()=>feederEstimate({...input,now:new Date(today+'T09:29:59+08:00')}));
  const analysis=feederEstimate({...input,now});
  data.lastView[code+':'+today]={...data.lastView[code+':'+prior],date:today,base,record:{},analysis};
 }
 const result=await panels(data);
 for(const row of result.funds.filter(f=>f.type!=='bond')){
  assert.equal(row.date,today);
  assert.ok(Math.abs(row.estimate-.0095)<1e-10);
  assert.equal(row.actual,null);
  assert.ok(row.waiting);
 }
});

test('开盘后读取盘前缓存时按当前时钟更新提示，不再提示未开盘',async t=>{
 t.mock.timers.enable({apis:['Date'],now:Date.parse(today+'T09:30:00+08:00')});
 const data=fixture();
 data.bondRefs={};
 for(const code of data.watchlist){
  const previous=data.lastView[code+':'+prior];
  const key=code+':'+today;
  data.records[key]={};
  data.lastView[key]={...previous,date:today,record:data.records[key],base,
   checkedAt:today+'T09:03:00+08:00',modelError:'国内市场未开盘'};
  if(previous.bond)data.bondRefs[code]={return:null,unavailable:'国内市场未开盘'};
 }
 const current=await panels(data);
 for(const row of current.funds){
  assert.equal(row.estimate,null);
  assert.doesNotMatch(row.estimateNote,/未开盘/);
 }
});
