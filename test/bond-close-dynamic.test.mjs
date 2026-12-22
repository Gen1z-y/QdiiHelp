import test from 'node:test';
import assert from 'node:assert/strict';
import {captureBondCloseTrial,bondCloseTrialStats} from '../lib/bond-close-trial.mjs';
import {previousNavDate} from '../lib/nav-observation.mjs';

const dates=['2026-12-21'];
while(dates.length<42)dates.unshift(previousNavDate(dates[0]));
const time=(date,hour)=>new Date(date+'T'+hour+':00+08:00');
const stamp=(date,hour)=>time(date,hour).toISOString();
const days=d=>(Date.parse(d)-Date.parse(previousNavDate(d)))/86400000;
function curve(date,price){
 return {method:'bond-curve-close-v1',date,baseDate:previousNavDate(date),partial:false,
  disclosedAt:'2026-09-30',coverage:1,return:price+.0001,carry:.0001,contributions:[{name:'国债',return:price}]};
}
function add(records,date,i,override={}){
 const from=previousNavDate(date),record={},price=i%2?.0006:-.0006;
 const actual=price+.00006*days(date);
 const options={sample:curve(date,price*2),tenors:{short:curve(date,price),medium:curve(date,price*2),long:curve(date,price*3)},
  baseline:{from,return:actual+.0008},target:date,baseDate:from,now:time(date,'17:20'),records,...override};
 assert.equal(captureBondCloseTrial(record,options),true);
 record.actual={date,previousDate:from,dailyReturn:actual};
 record.firstActualSeenAt=stamp(date,'20:00');
 records['460008:'+date]=record;
 return record;
}
test('收盘试算先收集价格贡献，再按同基金已知的事前结果选期限，周末按自然日计残差',()=>{
 const records={};
 const samples=dates.map((d,i)=>add(records,d,i).bondCloseTrial);
 assert.equal(samples[9].dynamic.return,null);
 assert.equal(samples[10].dynamic.selected,'standard');
 assert.equal(samples[24].dynamic.selected,'standard');
 const last=samples.at(-1);
 assert.equal(last.dynamic.selected,'short');
 assert.equal(last.dynamic.days,3);
 assert.ok(Math.abs(last.dynamic.carry-.00018)<1e-12);
 assert.ok(Math.abs(last.dynamic.return-.00078)<1e-12);
 assert.equal(last.candidate.return,.0013);
 const stats=bondCloseTrialStats(records,dates.at(-1));
 assert.equal(stats.pairs,42);
 assert.equal(stats.dynamic.pairs,32);
 assert.equal(stats.dynamic.candidateDays,32);
 assert.equal(stats.dynamic.baselineDays,42);
 assert.equal(stats.dynamic.qualified,false);
 assert.equal(stats.dynamic.baseline.overFive,32);
 assert.equal(stats.dynamic.candidate.withinOne,17/32);
 assert.equal(stats.dynamic.candidate.withinTwo,17/32);
 assert.equal(stats.dynamic.candidate.direction,1);
 assert.equal(stats.dynamic.curvePairs,32);
});
test('未公布、迟到、除息、错区间、局部和异期样本均不能参与训练',()=>{
 const records={};
 const saved=dates.slice(0,15).map((d,i)=>add(records,d,i));
 saved[0].firstActualSeenAt=stamp(dates[15],'17:21');
 saved[1].actual.distribution=true;
 saved[2].actual.previousDate='2025-01-01';
 saved[3].bondCloseTrial.candidate.partial=true;
 saved[4].bondCloseTrial.candidate.disclosedAt='2026-06-30';
 saved[5].firstActualSeenAt=saved[5].bondCloseTrial.at;
 add(records,dates[17],17);
 const s=add(records,dates[15],15).bondCloseTrial;
 assert.equal(s.dynamic.training,9);
 assert.equal(s.dynamic.return,null);
 const partial=add(records,dates[16],16,{sample:{...curve(dates[16],0),partial:true}});
 assert.equal(partial.bondCloseTrial.dynamic.return,null);
 assert.deepEqual(partial.bondCloseTrial.dynamic.prices,{});
});
test('旧试算可估计默认期限日残差，不能补记动态成绩，无原预估仍能与原曲线核对',()=>{
 const records={};
 dates.slice(0,10).forEach((d,i)=>{
  const s=add(records,d,i).bondCloseTrial;
  delete s.dynamic;
 });
 const d=dates[10],trial=add(records,d,10,{baseline:null}).bondCloseTrial;
 assert.equal(trial.dynamic.training,10);
 assert.equal(trial.dynamic.selected,'standard');
 assert.deepEqual(Object.keys(trial.dynamic.estimates),['standard']);
 const stats=bondCloseTrialStats(records,d);
 assert.equal(stats.dynamic.curvePairs,1);
 assert.equal(stats.dynamic.pairs,0);
 assert.equal(stats.dynamic.observed,1);
 assert.equal(stats.dynamic.qualified,false);
});
test('历史封存误差单独统计，零收益方向独立，含边界值，排除事后预估',()=>{
 const records={};
 for(const [i,d] of dates.slice(0,5).entries()){
  const r=add(records,d,i);
  r.forecast={date:d,base:{date:previousNavDate(d)},calculatedAt:stamp(d,'16:10'),model:{method:'bond-fit-v1',return:[0,.0001,-.0002,.0005,.1][i]}};
  r.actual.dailyReturn=0;
  r.sealedAt=stamp(d,'16:12');
  r.firstForecastAt=i===4?r.firstActualSeenAt:stamp(d,'16:11');
 }
 const {formal}=bondCloseTrialStats(records,dates.at(-1));
 assert.equal(formal.count,4);
 assert.equal(formal.withinOne,.5);
 assert.equal(formal.withinTwo,.75);
 assert.equal(formal.direction,.25);
 assert.equal(formal.overFive,0);
 assert.ok(Math.abs(formal.bias-.0001)<1e-12);
});

test('动态试算只按同日完整配对达标，不替换封存结果，局部覆盖不能冒充全仓',()=>{
 const records={};
 dates.forEach((d,i)=>add(records,d,i,i<10?{baseline:null}:{}));
 const last=records['460008:'+dates.at(-1)];
 assert.equal(bondCloseTrialStats(records,dates.at(-1)).dynamic.qualified,true);
 assert.equal(last.forecast,undefined);
 const before=structuredClone(last.bondCloseTrial);
 last.bondCloseTrial.candidate.partial=true;
 const stats=bondCloseTrialStats(records,dates.at(-1)).dynamic;
 assert.equal(stats.pairs,31);
 assert.equal(stats.qualified,false);
 last.bondCloseTrial=before;
 delete last.actual;
 const date=dates.at(-1);
 assert.equal(captureBondCloseTrial(last,{sample:curve(date,0),records,target:date,baseDate:previousNavDate(date),now:time(date,'18:00')}),false);
 assert.deepEqual(last.bondCloseTrial,before);
});
