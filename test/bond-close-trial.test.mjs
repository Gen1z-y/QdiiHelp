
import test from 'node:test';
import assert from 'node:assert/strict';
import {bondCloseReady, loadBondCloseCurves} from '../lib/bond-close-curves.mjs';
import {captureBondCloseTrial,bondCloseTrialStats} from '../lib/bond-close-trial.mjs';
import {estimateBondCurve} from '../lib/bond-intraday.mjs';

const day='2026-12-11',previous='2026-12-10';
const time=value=>new Date(day+'T'+value+':00+08:00');
const graph=(rate)=>({head:{rep_code:'200'},data:{dataXml:
 "<chart><xaxis><value xid='0'>0</value><value xid='1'>0.5</value><value xid='2' show='true'>1</value></xaxis><graphs>"+
 "<graph gid='0'><value xid='1'>"+rate+"</value><value xid='2'></value></graph>"+
 "<graph gid='1'><value xid='2'>9</value></graph></graphs></chart>"}});

test('收盘候选只在当日 17:15 后且有交易日历时尝试',()=>{
 assert.equal(bondCloseReady(day,time('17:14')),false);
 assert.equal(bondCloseReady(day,time('17:15')),true);
 assert.equal(bondCloseReady(previous,time('17:16')),false);
 assert.equal(bondCloseReady('2026-12-12',new Date('2026-12-12T17:16:00+08:00')),false);
});

test('同一券种只计算两个收盘日的同期限到期收益率变化',async()=>{
 const calls=[];
 const curves=await loadBondCloseCurves(day,async(url,options)=>{
  const code=url.searchParams.get('bondType'),date=url.searchParams.get('interestRateDate');
  calls.push([code,date,options.method]);
  assert.equal(url.searchParams.get('maturityYield'),'1');
  if(code==='CYCC85A'&&date===previous)return {ok:false,status:403};
  if(code==='CYCC862'&&date===day&&calls.filter(row=>row[0]===code&&row[1]===date).length===1)return {ok:true,json:async()=>graph('')};
  return {ok:true,json:async()=>graph(date===day?'1.35':'1.40')};
 });
 assert.equal(calls.filter(row=>row.join(':')==='CYCC862:'+day+':POST').length,2);
 assert.equal(calls.filter(row=>row.join(':')==='CYCC85A:'+previous+':POST').length,1);
 assert.ok(Math.abs(curves.cd[.5]+.0005)<1e-12);
 assert.equal(curves.cd[1],undefined);
 assert.deepEqual(curves.bank,{});
});

test('收盘覆盖按已识别的金融券种和已披露的存单权重计算',()=>{
 const holdings={asOf:'2026-09-30',rows:[{code:'1',name:'25某银行二级01',weight:15}],disclosures:[{
  asOf:'2026-09-30',publishedAt:'2026-10-28',schema:1,stockWeight:0,
  categories:{government:0,financial:50,policy:0,corporate:0,commercialPaper:0,mtn:30,convertible:0,cd:20,other:0,total:100}
 }]};
 const result=estimateBondCurve(day,{name:'短债',base:{value:1,date:previous},holdings,closing:true,
  curves:{mtn:{1:-.001},cd:{0.5:-.001},bank:{1:-.001},bankCapital:{1:-.001}},time:'17:15',allowPartial:true});
 assert.equal(result.partial,true);
 assert.equal(result.coverage,.65);
 assert.deepEqual(result.contributions.map(c=>c.name),['中票','商业银行二级资本债','同业存单']);
});

test('收盘候选独立留档，只用发布前同区间的完整结果计误差',()=>{
 const record={};
 const sample={date:day,baseDate:previous,return:.0003,coverage:.95,partial:false};
 assert.equal(captureBondCloseTrial(record,{sample,baseline:{from:previous,return:.0004},target:day,baseDate:previous,now:time('17:16')}),true);
 assert.equal(captureBondCloseTrial(record,{sample:{...sample,return:0},target:day,baseDate:previous,now:time('17:17')}),false);
 record.actual={date:day,previousDate:previous,dailyReturn:.0002};
 record.firstActualSeenAt=time('20:00').toISOString();
 assert.equal(captureBondCloseTrial(record,{sample,target:day,baseDate:previous,now:time('21:00')}),false);
 const stats=bondCloseTrialStats({['460008:'+day]:record},day);
 assert.equal(stats.pairs,1);
 assert.ok(Math.abs(stats.candidate.mae-.0001)<1e-12);
 assert.equal(stats.qualified,false);
 assert.equal(bondCloseTrialStats({['460008:'+day]:{...record,firstActualSeenAt:time('17:16').toISOString()}},day).pairs,0);
});
