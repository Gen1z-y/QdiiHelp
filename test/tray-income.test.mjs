import test from 'node:test';
import assert from 'node:assert/strict';
import {incomeRow,incomeSnapshot} from '../lib/tray-income.mjs';

const start={date:'2026-12-10',value:1};
const first={date:'2026-12-11',value:1.01,previousDate:start.date,dailyReturn:.01};
const latest={date:'2026-12-14',value:1.03,previousDate:first.date,dailyReturn:.0198};
const position={...start,amount:10000,plans:[{start:first.date,frequency:'daily',amount:1010}]};
function saved(base,nav,rate){
 return {firstForecastAt:nav.date+'T08:01:00Z',firstActualSeenAt:nav.date+'T12:00:00Z',actual:nav,
  forecast:{base,date:nav.date,calculatedAt:nav.date+'T08:00:00Z',model:{return:rate}}};
}
const code='123456',item={code,name:'测试',date:latest.date};
const records={[code+':'+first.date]:saved(start,first,.012),[code+':'+latest.date]:saved(first,latest,.01)};
const rows=(patch={})=>incomeRow({item,position,records,series:[latest,first,start],view:item,today:latest.date,allowEstimate:true,...patch});

test('正式收益用期初份额和净值差，定投当天不计新增本金，后续收益计入新增份额',()=>{
 const current=rows(),early=rows({item:{...item,date:first.date}});
 assert.equal(current.estimateIncome,111.1);
 assert.equal(current.actualIncome,220);
 assert.equal(early.estimateIncome,120);
 assert.equal(early.actualIncome,100);
 assert.equal(rows({item:{...item,date:start.date}}).actualIncome,null);
 assert.equal(rows({position:{...position,skipped:[first.date]}}).actualIncome,200);
 assert.equal(rows({position:{...position,amount:0},item:{...item,date:first.date}}).actualIncome,null);
 assert.equal(rows({position:{...position,amount:0}}).actualIncome,20);
});

test('跨净值日只保留一行合计，分别统计已计入的正式和预估金额',()=>{
 const pending={...item,estimate:.02,estimateFrom:first.date,estimateTo:item.date};
 const unpriced=rows({series:[first,start],item:pending});
 const noEstimate=rows({records:{}});
 const untracked=rows({position:null});
 const other=rows({item:{...item,date:first.date}});
 const snap=incomeSnapshot([rows(),unpriced,noEstimate,untracked,other]);
 assert.equal(snap.total.date,null);
 assert.equal('history' in snap,false);
 assert.equal('difference' in snap.items[0],false);
 assert.deepEqual(snap.total.estimate,{count:3,value:453.3});
 assert.deepEqual(snap.total.actual,{count:3,value:540});
 assert.equal(untracked.incomeNote,'未录入');
 assert.equal(untracked.actual,.0198);
 assert.equal(unpriced.actualIncome,null);
 assert.equal(rows({series:[first,start],item:pending,allowEstimate:false}).estimateIncome,null);
 assert.equal(incomeSnapshot([untracked]).total.actual.value,null);
 assert.equal(incomeSnapshot([unpriced,noEstimate]).total.date,latest.date);
 assert.deepEqual(incomeSnapshot([]).total.actual,{count:0,value:null});
});

test('保留同区间封存曲线预估，排除事后模型、错期、缺少基准和分红',()=>{
 const key=code+':'+latest.date,original=records[key];
 const change=record=>rows({records:{[key]:record}});
 assert.equal(change({...original,firstForecastAt:original.firstActualSeenAt}).estimateIncome,null);
 assert.equal(change(saved(start,latest,.1)).estimateIncome,null);
 const bond={baseDate:first.date,date:latest.date,time:'16:00',return:.001};
 assert.equal(change({bondCurve:bond}).estimateIncome,11.11);
 assert.equal(change({bondPartialCurve:{...bond,partial:true,coverage:.4}}).estimateIncome,11.11);
 assert.equal(rows({series:[latest,start]}).actualIncome,null);
 assert.equal(rows({position:{...position,...latest}}).actualIncome,null);
 const split=rows({series:[{...latest,distribution:'派息'},first,start]});
 assert.equal(split.actualIncome,null);
 assert.equal(rows({item:{...item,date:first.date},series:[{...latest,distribution:'派息'},first,start]}).actualIncome,100);
});

test('账户已提供的基准日正式收益进入汇总，不按当日新增份额反推预估',()=>{
 const output=rows({position:{...position,date:latest.date,value:latest.value,openingFrom:first.date,openingChange:57.8}});
 assert.equal(output.actualIncome,57.8);
 assert.equal(output.estimateIncome,null);
 assert.equal(incomeSnapshot([output]).total.actual.value,57.8);
});

test('两只短债按原始涨跌幅折算，十只基金计八笔有效预估，待公布与实际零收益分开显示',()=>{
 const items=[30,1,2,3,4,-5.25,10,null,null,-2.75].map((estimateIncome,i)=>({
  date:i<5?first.date:latest.date,estimateIncome,actualIncome:null
 }));
 const {total}=incomeSnapshot(items);
 assert.deepEqual(total,{date:null,estimate:{count:8,value:42},actual:{count:0,value:null}});
 items[0].actualIncome=0;
 assert.deepEqual(incomeSnapshot(items).total.actual,{count:1,value:0});
});
