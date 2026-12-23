import test from 'node:test';
import assert from 'node:assert/strict';
import {bondCheckpoint,captureCheckpoint,checkpointStats,daytimeTrial} from '../lib/bond-checkpoints.mjs';
import {estimateBondCurve} from '../lib/bond-intraday.mjs';
import {previousNavDate} from '../lib/nav-observation.mjs';
import {bondReferenceState} from '../public/bond-reference-display.js';

const date='2026-12-23',from=previousNavDate(date),asOf='2026-09-30';
const at=(time,d=date)=>new Date(d+'T'+time+':00+08:00');
const now=at('14:50'),time='14:48';
const days=[];
for(let d=from;days.length<35;d=previousNavDate(d))days.push(d);
const history={rows:days.map(date=>({date,previousDate:previousNavDate(date),dailyReturn:.0001}))};
const categories={government:20,financial:50,policy:0,corporate:10,commercialPaper:0,mtn:0,cd:20,other:0,total:100,convertible:0};
const holdings={asOf,rows:[{code:'123',name:'26某银行二级',weight:10}],disclosures:[{asOf,schema:1,publishedAt:'2026-10-21',stockWeight:0,categories}]};
const options={time,history,base:{date:from,value:1},holdings,curves:{government:{3:0},mtn:{3:-.0001},paper:{1:.0001}}};
const factors=estimateBondCurve(date,{...options,proxyTrial:true});
const inputs={date,from,now,time,factors,history,records:{}};

test('五个时点按北京时间只取五分钟内首个有效样本，拒绝跨日、休市、已公布和错误基准',()=>{
 for(const t of ['10:30','13:30','14:30','14:50','19:00'])assert.equal(bondCheckpoint(at(t)),t);
 assert.equal(bondCheckpoint(at('14:54')),'14:50');
 for(const t of ['14:49','14:55','15:00'])assert.equal(bondCheckpoint(at(t)),null);
 assert.equal(bondCheckpoint(at('14:50','2026-10-01')),null);
 const record={},data={date,from,now,original:0};
 for(const patch of [{date:from},{from:date},{original:null}])assert.equal(captureCheckpoint(record,{...data,...patch}),false);
 assert.equal(captureCheckpoint({actual:{}},data),false);
 assert.equal(captureCheckpoint(record,data),true);
 assert.equal(captureCheckpoint(record,{...data,original:1}),false);
 assert.equal(record.bondCheckpoints['14:50'].shown,0);
 assert.equal(captureCheckpoint(record,{...data,now:at('19:00'),trial:daytimeTrial(inputs)}),true);
 assert.equal(record.bondCheckpoints['19:00'].trial,undefined);
});

test('不把代理当作直接覆盖，避免银行债重复计价，行情不足时停算',()=>{
 const raw=estimateBondCurve(date,{...options,allowPartial:true});
 assert.equal(raw.coverage,.2);assert.equal(raw.return,0);assert.equal(raw.partial,true);
 assert.equal(factors.direct,.2);assert.equal(factors.proxy,.8);
 assert.ok(Math.abs(factors.price-(.6*.0003/1.03-.2*.0001/1.01))<1e-12);
 assert.equal(estimateBondCurve(date,{...options,proxyTrial:true,curves:{government:{3:0}}}),null);
 assert.equal(estimateBondCurve(date,{...options,proxyTrial:true,base:{...options.base,provisional:true}}),null);
 assert.equal(daytimeTrial({...inputs,time:'14:40'}),null);
 assert.equal(daytimeTrial({...inputs,now:at('15:00')}),null);
 assert.equal(daytimeTrial(inputs).preferred,false);
 assert.equal(daytimeTrial(inputs).carry,.0001);
});

function sampleDays(n){
 const records={};
 for(const d of days.slice(0,n).reverse()){
  const prev=previousNavDate(d),args={...inputs,date:d,from:prev,now:at('14:50',d),records};
  const trial=daytimeTrial(args),record={};
  captureCheckpoint(record,{...args,trial,original:-.0002});
  record.actual={date:d,previousDate:prev,dailyReturn:factors.price+.00005*(Date.parse(d)-Date.parse(prev))/86400000};
  record.firstActualSeenAt=at('20:00',d).toISOString();
  records['006337:'+d]=record;
 }
 return records;
}
test('按基金、时点和报告期学习净残差，足够的事前配对达标才切换，恶化后退出',()=>{
 const records=sampleDays(25);
 const fit=daytimeTrial({...inputs,records});
 assert.equal(fit.training,25);assert.ok(Math.abs(fit.carry-.00005)<1e-12);assert.equal(fit.preferred,true);
 assert.equal(daytimeTrial({...inputs,records:sampleDays(24)}).preferred,false);
 assert.equal(daytimeTrial({...inputs,records,time:'14:56',now:at('14:58')}).preferred,true);
 assert.equal(daytimeTrial({...inputs,records,factors:{...factors,asOf:'2026-06-30'}}).training,0);
 assert.equal(daytimeTrial({...inputs,records,time:'14:28',now:at('14:30')}).training,0);
 const f={date,base:options.base,record:{bondDayTrial:fit}};
 for(const retainSameDay of [false,true]){
  assert.equal(bondReferenceState(f,now,{retainSameDay}).return,fit.trial);
  assert.equal(bondReferenceState(f,at('19:00'),{retainSameDay}).return,null);
 }
 const latest=records['006337:'+from];
 latest.actual.dailyReturn=-.01;
 assert.equal(daytimeTrial({...inputs,records}).preferred,false);
 latest.firstActualSeenAt=at('20:00').toISOString();
 assert.equal(daytimeTrial({...inputs,records}).training,24);
});
test('统计不混用未公布、分红、调整、非同区间或公布后采样的数据',()=>{
 const records=sampleDays(10),rows=Object.values(records);
 rows[0].actual.distribution='分红';rows[1].actual.adjustment=true;rows[2].actual.returnSource='other';
 rows[3].firstActualSeenAt=rows[3].bondCheckpoints['14:50'].at;
 rows[4].actual.previousDate=from;delete rows[5].actual;
 const stats=checkpointStats(records,date);
 assert.equal(stats[3].paired.count,4);assert.equal(stats[3].shown.direction,0);assert.equal(stats[3].trial.direction,1);
 assert.equal(stats[4].shown,null);
});

test('14:50 与 19:00 按同日比较，独有日期不混入，缺晚间预估保留白天记录',()=>{
 const records=sampleDays(4),r=records['006337:'+from];
 const evening={};
 captureCheckpoint(evening,{date:from,from:previousNavDate(from),now:at('19:00',from),original:r.actual.dailyReturn});
 Object.assign(r.bondCheckpoints,evening.bondCheckpoints);
 const stats=checkpointStats(records,date);
 assert.equal(stats[3].shown.count,4);assert.equal(stats[3].vsEvening.day.count,1);
 assert.equal(stats[3].vsEvening.evening.mae,0);assert.equal(stats[4].shown.count,1);
});

test('价格敏感度按本基金历史校准，缺日历的工作日只采集独立试算',async()=>{
 const records=sampleDays(20);
 Object.values(records).forEach((r,i)=>{
  const s=r.bondCheckpoints['14:50'];
  s.price=(i-10)*.0001;
  r.actual.dailyReturn=s.price*1.5;
 });
 const model=daytimeTrial({...inputs,records});
 assert.ok(model.scale>1&&model.scale<=1.5);
 const {bondCurveTime}=await import('../lib/bond-curves.mjs');
 const unknown='2031-02-11',now=at('14:50',unknown);
 assert.equal(bondCurveTime(unknown,now),null);
 assert.equal(bondCurveTime(unknown,now,{trialOnly:true}),'14:48');
 assert.equal(bondCheckpoint(at('19:00',unknown)),null);
 const data={date:unknown,from:previousNavDate(unknown),now,original:.0002};
 assert.equal(captureCheckpoint({},data),false);
 const trial=daytimeTrial({...inputs,...data,factors:{...factors,asOf:'2030-12-31'}});
 assert.equal(trial.preferred,false);
 const record={};
 assert.equal(captureCheckpoint(record,{...data,trial,original:null}),true);
 assert.equal(record.bondCheckpoints['14:50'].shown,null);
});
