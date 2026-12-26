import test from 'node:test';
import assert from 'node:assert/strict';
import {mobileData,mergeMobile} from '../lib/mobile-data.mjs';
import {investmentLedger,positionResult} from '../lib/portfolio.mjs';
import {buildComparison} from '../lib/history.mjs';
import {calculate} from '../android/engine.mjs';
import {comparisonHistory} from '../android/comparison.mjs';

const codes=Array.from({length:11},(_,i)=>String(i+100000));
const today='2026-06-18';
const rows=Array.from({length:250},(_,i)=>({
 date:new Date(Date.parse(today)-86400000*i).toISOString().slice(0,10),
 value:1+(250-i)/1000,dailyReturn:.001,adjustment:false,cumulativeNav:1+(250-i)/1000
}));
async function snapshot(){
 const data={watchlist:codes,profiles:{},portfolioEntries:{},records:{},holdingsSnapshots:{}};
 for(const [i,code] of codes.entries()){
  data.profiles[code]={profile:{name:'测试基金'+i}};
  data.holdingsSnapshots[code]={rows:[{name:'股票',code:'TEST',weight:i+1},{name:'已清仓',code:'TEST2',weight:0}]};
  if(i<9)data.portfolioEntries[code]={
   date:rows[30].date,value:rows[30].value,cost:1200,amount:1220,profit:20,
   plans:[{start:'2026-06-03',end:'2026-06-17',frequency:'weekly',amount:100}],
   skipped:['2026-06-10']
  };
 }
 data.portfolioEntries[codes[9]]={date:today,amount:0,cost:0,plans:[{start:'2026-06-22',end:'2026-06-22',frequency:'daily',amount:100}],prepaidDates:['2026-06-22']};
 const state=await mobileData(data,()=>({rows,historyComplete:true,fetchedAt:'2026-06-19T00:00:00Z'}),()=>({mae:.02,pairedCount:12,secret:1}));
 return {...state,revision:1};
}

test('手机同步全部自选，收益仅计持仓和已确认定投，重复计算不重复入账',async()=>{
 const cloud=await snapshot();
 assert.equal(cloud.watchlist.length,10);
 assert.deepEqual(cloud.allCodes,codes);
 assert.equal(cloud.comparison[codes[0]].secret,undefined);
 const {result,state}=await calculate(null,cloud,false);
 assert.equal(result.items.length,9);
 assert.equal(result.portfolio.count,9);
 assert.equal(result.funds.length,11);
 assert.equal(result.funds[9].income,false);
 assert.equal(result.funds[10].position,undefined);
 assert.equal(result.funds[10].holdings[0].weight,11);
 assert.equal(result.funds[10].holdings.length,1);
 assert.equal(result.funds[10].mae,.02);
 const p=state.portfolioEntries[codes[0]],f=result.funds[0].position;
 const ledger=investmentLedger(p,codes[0],rows,today);
 assert.equal(ledger.count,2);
 assert.equal(f.investment.total,200);
 const expected=positionResult(p,rows,{},null,ledger);
 for(const k of ['shares','amount','profit','cost','change','rate'])assert.equal(f[k],expected[k]);
 const next=await calculate(state,null,false);
 assert.deepEqual(next.result.portfolio,result.portfolio);
 assert.equal(next.state.watchlist.length,10);
 assert.deepEqual(next.state.allCodes,codes);
 assert.deepEqual(next.state.comparison,state.comparison);
});
test('手机历史压缩还原、非持仓对比、七种区间和最大回撤与电脑一致',async()=>{
 const state=await snapshot();
 const h=comparisonHistory(state,{read:()=>null});
 assert.equal(state.history[codes[0]].length,161);
 const funds=[codes[0],codes[10]].map(code=>({code,name:code}));
 const now=new Date(today);
 for(const days of [30,90,180,365,1095,1825,0]){
  const expected=buildComparison(funds.map(f=>({...f,rows})),days,now);
  const actual=h.draw(funds,days,now);
  assert.deepEqual(actual.dates,expected.dates);
  for(const [i,s] of actual.series.entries()){
   assert.deepEqual(s.points,expected.series[i].points);
   assert.equal(s.totalReturn,expected.series[i].totalReturn);
   assert.equal(s.maxDrawdown,expected.series[i].maxDrawdown);
  }
 }
});
test('比较列表损坏拒绝导入，电脑删除后不留下旧自选',async()=>{
 const state=await snapshot();
 const bad=await snapshot();bad.allCodes.push('invalid');
 assert.throws(()=>mergeMobile(null,bad),/对比数据/);
 const empty={...await mobileData({watchlist:[]},()=>[],()=>({})),revision:2};
 const cleared=await calculate(state,empty,false);
 assert.deepEqual(cleared.result.funds,[]);
 assert.deepEqual(cleared.result.items,[]);
 assert.deepEqual(cleared.state.comparison,{});
});
test('手机独立更新历史，失败保留原曲线，不更改持仓账本',async()=>{
 const state=await snapshot(),before=structuredClone(state);
 const cache=new Map(),store={read:k=>cache.get(k),save:(k,v)=>cache.set(k,v)};
 const h=comparisonHistory(state,store),funds=codes.slice(0,2).map(code=>({code,name:code}));
 const saved=global.fetch;
 try{
  global.fetch=async()=>({ok:true,json:async()=>({TotalCount:2,Data:{LSJZList:[
   {FSRQ:'2026-06-19',DWJZ:'1.3',JZZZL:'4.0'},{FSRQ:today,DWJZ:'1.25',JZZZL:'0.1'}
  ]}})});
  assert.deepEqual(await h.refresh(funds,()=>{}),[]);
  assert.equal(cache.size,2);
  const offline=comparisonHistory(state,store);
  global.fetch=async()=>({ok:false,status:403});
  assert.equal((await offline.refresh(funds,()=>{})).length,2);
  assert.equal(offline.draw(funds,0,new Date('2026-06-20')).end,'2026-06-19');
  assert.deepEqual(state,before);
 }finally{global.fetch=saved;}
});
