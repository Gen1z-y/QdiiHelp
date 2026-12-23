import {disclosureAt} from './bond-disclosure.mjs';
import {durationDisclosures} from './bond-duration.mjs';
import {pureBondDisclosure} from './bond-adaptive.mjs';
import {previousNavDate} from './nav-observation.mjs';

const mean=values=>values.reduce((sum,value)=>sum+value,0)/values.length;
const median=values=>{const a=[...values].sort((x,y)=>x-y);return (a[Math.floor((a.length-1)/2)]+a[Math.floor(a.length/2)])/2;};
const weightKeys=['government','financial','policy','corporate','commercialPaper','mtn','cd','other','total'];
const windows={morning:'上午',afternoon:'下午',late:'尾盘'};
const windowFor=time=>time<'11:30'?'morning':time<'15:00'?'afternoon':'late';
const tenorProfiles={
 short:{label:'短端',credit:[.5,1,2],government:[1,2,3]},
 medium:{label:'中端',credit:[3,5,7],government:[3,5,7]},
 long:{label:'长端',credit:[7,10],government:[7,10]}
};
export const BOND_CURVE_MODEL='bond-curve-v3';
const tenorMethod='bond-curve-v4';
const closingMethod='bond-curve-close-v1';
const minTenorPairs=15;
const shifted=(curve,terms)=>{
 const matches=terms.filter(term=>Number.isFinite(curve?.[term]));
 return matches.length?mean(matches.map(term=>-term*curve[term]/(1+.02*term/2))):null;
};

function bankBondWeights(holding,disclosure){
 const weights={bank:0,bankCapital:0};
 if(holding.asOf!==disclosure.asOf)return weights;
 const seen=new Set();
 for(const row of holding.rows??[]){
  if(!row.code||seen.has(row.code)||!Number.isFinite(row.weight)||row.weight<=0)continue;
  seen.add(row.code);
  if(/(?:银行|行|邮储|浦发|民生|兴业|光大|浙商|中信|平安|华夏)二级|二级资本债/.test(row.name))weights.bankCapital+=row.weight;
  else if(/银行(?:普通金融)?债/.test(row.name))weights.bank+=row.weight;
 }
 const unclassified=disclosure.categories.financial-disclosure.categories.policy;
 return weights.bank+weights.bankCapital<=unclassified+1e-8?weights:{bank:0,bankCapital:0};
}

export function estimateBondCurve(target,{name,holdings,history,base,curves,time,tenor,closing=false,allowPartial=false,proxyTrial=false}){
 const disclosure=disclosureAt(durationDisclosures(holdings),target),c=disclosure?.categories;
 if(base?.date!==previousNavDate(target)||base.provisional||!(base.value>0)||!pureBondDisclosure(disclosure)||!weightKeys.every(k=>Number.isFinite(c[k])&&c[k]>=0)||!(c.total>0)||c.policy>c.financial+.01)return null;
 const short=/中短债|短债|短期纯债/.test(name??'');
 const profile=tenorProfiles[tenor];
 const core=profile?.credit??(short?[1,2]:[2,3,5]);
 const government=profile?.government??(short?[1,2]:[3,5,7]);
 const longWeight=disclosure.durationHint?.governmentWeight??0;
 const policy=[curves.cdb,curves.eib,curves.adbc].map(c=>shifted(c,core)).filter(Number.isFinite);
 // Price each exposure only with its own curve. Unsupported weights stay in
 // the coverage denominator, so one rising curve cannot stand in for several.
 const movements=[
  ['国债',c.government-longWeight,shifted(curves.government,government)],
  ['超长国债',longWeight,shifted(curves.government,[20,30])],
  ['政策性金融债',c.policy,policy.length>=(closing?3:1)?mean(policy):null],
  ['中票',c.mtn,shifted(curves.mtn,core)],
  ['短融',c.commercialPaper,shifted(closing?curves.mtn:curves.paper,[.5,1])]
 ];
 if(closing){
  const weights=bankBondWeights(holdings,disclosure);
  movements.push(['商业银行普通金融债',weights.bank,shifted(curves.bank,core)],
   ['商业银行二级资本债',weights.bankCapital,shifted(curves.bankCapital,core)],
   ['同业存单',c.cd,shifted(curves.cd,[.5,1])]);
 }
 // Indirect exposures belong exclusively to the prospective daytime trial.
 // Never count them in direct coverage or add them to a close/wealth estimate.
 const proxies=[];
 if(proxyTrial&&!closing){
  const {bankCapital}=bankBondWeights(holdings,disclosure);
  const credit=shifted(curves.mtn,core);
  const shortCredit=shifted(curves.paper,[.5,1]);
  proxies.push(
   ['企业债',c.corporate,credit],
   ['非政策性金融债（不含已识别二级资本债）',Math.max(0,c.financial-c.policy-bankCapital),credit],
   ['已识别二级资本债',bankCapital,shifted(curves.mtn,short?[1,2]:[3,5,7])],
   ['同业存单',c.cd,shortCredit]
  );
 }
 const priced=movements.filter(([,weight,move])=>weight>0&&Number.isFinite(move));
 const coverage=Math.min(1,priced.reduce((sum,[,weight])=>sum+weight,0)/c.total);
 if(proxyTrial&&!closing){
  const indirect=proxies.filter(([,weight,move])=>weight>0&&Number.isFinite(move));
  const proxyWeight=indirect.reduce((sum,[,weight])=>sum+weight,0);
  const directWeight=priced.reduce((sum,[,weight])=>sum+weight,0);
  const ratio=(directWeight+proxyWeight)/c.total;
  if(ratio<.8||ratio>1.002||longWeight>=1&&!Number.isFinite(movements[1][2]))return null;
  const price=rows=>rows.reduce((sum,[,weight,move])=>sum+weight/100*move,0);
  return {asOf:disclosure.asOf,direct:coverage,proxy:proxyWeight/c.total,
   proxyKinds:indirect.map(([kind])=>kind),price:price(priced)+price(indirect)};
 }
 if(!priced.length)return null;
 const contributions=priced.map(([name,weight,move])=>({name,weight,return:weight/100*move}));
 const priceContribution=contributions.reduce((sum,row)=>sum+row.return,0);
 const method=closing?closingMethod:profile?tenorMethod:BOND_CURVE_MODEL;
 const sample={method,date:target,baseDate:base.date,time,coverage,directCoverage:coverage,disclosedAt:disclosure.asOf,contributions};
 const nav=(history?.rows??[]).filter(r=>r.date<target&&!r.adjustment&&!r.distribution&&!r.returnSource&&r.previousDate===previousNavDate(r.date)&&Number.isFinite(r.dailyReturn)).sort((a,b)=>a.date.localeCompare(b.date)).slice(-30);
 if(coverage<.8||longWeight>=1&&!Number.isFinite(movements[1][2])||nav.length<10)
  return allowPartial?{...sample,partial:true,return:priceContribution}:null;
 const carry=median(nav.map(r=>r.dailyReturn));
 return {...sample,return:carry+priceContribution,carry,...(closing?{partial:false}:{}),
  ...(profile?{tenor,tenorLabel:profile.label}:{})};
}

export function estimateBondTenors(target,options){
 return Object.fromEntries(Object.keys(tenorProfiles).map(tenor=>[tenor,estimateBondCurve(target,{...options,tenor})]));
}

export function captureBondTenors(record,{date,time,legacy,candidates,baseline,now}){
 if(record.actual?.date===date||!time||!Number.isFinite(legacy?.return))return false;
 const window=windowFor(time),before=record.bondTenors?.[window]??{};
 const entries=Object.entries(candidates??{}).flatMap(([tenor,fit])=>{
  if(before[tenor]||!Number.isFinite(fit?.return))return [];
  return [[tenor,{date,time,at:now.toISOString(),asOf:fit.disclosedAt,method:fit.method,
   estimate:fit.return,legacy:legacy.return,index:Number.isFinite(baseline?.return)?baseline.return:null}]];
 });
 if(!entries.length)return false;
 record.bondTenors={...record.bondTenors,[window]:{...before,...Object.fromEntries(entries)}};
 return true;
}

function comparableActual(sample,actual,firstActualSeenAt){
 return actual?.date===sample.date&&!actual.adjustment&&!actual.returnSource&&actual.previousDate===previousNavDate(sample.date)
  &&Number.isFinite(actual.dailyReturn)&&Date.parse(sample.at)<Date.parse(firstActualSeenAt);
}

function errorStats(values){
 if(!values.length)return null;
 const ranked=[...values].sort((a,b)=>a-b);
 return {mae:mean(values),p90:ranked[Math.ceil(values.length*.9)-1]};
}

function improvesTenor(pairs,baseline){
 if(pairs.length<minTenorPairs)return false;
 const errors=pairs.map(pair=>pair.estimate),old=pairs.map(pair=>pair[baseline]);
 const candidate=errorStats(errors),reference=errorStats(old);
 return candidate.mae<reference.mae*.95&&candidate.p90<=reference.p90&&mean(errors.slice(0,5))<=mean(old.slice(0,5));
}

export function selectBondTenor(candidates,records,target,time){
 const window=windowFor(time);
 const days=Object.entries(records).filter(([key,record])=>key.slice(7)<target&&record.bondTenors?.[window])
  .sort(([a],[b])=>b.localeCompare(a)).slice(0,60);
 const qualified=Object.entries(candidates).flatMap(([tenor,fit])=>{
  if(!fit)return [];
  const pairs=days.flatMap(([,record])=>{
   const sample=record.bondTenors[window][tenor];
   if(!sample||(sample.method??'bond-curve-v2')!==fit.method||sample.asOf!==fit.disclosedAt||!comparableActual(sample,record.actual,record.firstActualSeenAt)
      ||!Number.isFinite(sample.estimate)||!Number.isFinite(sample.legacy))return [];
   const actual=record.actual.dailyReturn;
   return [{estimate:Math.abs(sample.estimate-actual),legacy:Math.abs(sample.legacy-actual),index:Number.isFinite(sample.index)?Math.abs(sample.index-actual):null}];
  });
  if(!improvesTenor(pairs,'legacy'))return [];
  const validation={pairs:pairs.length,candidate:errorStats(pairs.map(p=>p.estimate)),legacy:errorStats(pairs.map(p=>p.legacy))};
  return [{...fit,validation,preferred:improvesTenor(pairs.filter(p=>p.index!==null),'index')}];
 });
 // Compare relative improvement because some curves are missing on different days.
 return qualified.sort((a,b)=>a.validation.candidate.mae/a.validation.legacy.mae-b.validation.candidate.mae/b.validation.legacy.mae)[0]??null;
}

// Keep the first available pair per session, so later refreshes cannot choose
// the best-looking estimate after the publication comes in.
export function captureBondComparison(record,{date,time,curve,baseline,now,curveMethod=curve?.method??'bond-curve-v1'}){
 if(record.actual?.date===date||!time)return false;
 const window=windowFor(time),before=record.bondComparisons?.[window];
 const hasCurve=Number.isFinite(curve?.return),hasBaseline=Number.isFinite(baseline?.return);
 const curveSeen=hasCurve||before?.curveSeen===true,baselineSeen=hasBaseline||before?.baselineSeen===true;
 const paired=hasCurve&&hasBaseline;
 if(before?.paired)return false;
 if(before&&!paired&&curveSeen===before.curveSeen&&baselineSeen===before.baselineSeen)return false;
 record.bondComparisons={...record.bondComparisons,[window]:{
  date,time,curveMethod,at:now.toISOString(),curve:hasCurve?curve.return:null,baseline:hasBaseline?baseline.return:null,paired,curveSeen,baselineSeen
 }};
 return true;
}

export function bondComparisonStats(records,target,curveMethod='bond-curve-v1'){
 const days=Object.entries(records).filter(([key,record])=>record.bondComparisons&&key.slice(7)<=target).sort(([a],[b])=>b.localeCompare(a));
 return Object.fromEntries(Object.entries(windows).map(([window,label])=>{
  const observations=days.flatMap(([,r])=>{
   const sample=r.bondComparisons[window];
   return sample&&(sample.curveMethod??'bond-curve-v1')===curveMethod?[[sample,r]]:[];
  }).slice(0,60);
  const pairs=observations.flatMap(([sample,{actual,firstActualSeenAt}])=>{
   if(!sample.paired||!Number.isFinite(sample.curve)||!Number.isFinite(sample.baseline)||!comparableActual(sample,actual,firstActualSeenAt))return [];
   const value=actual.dailyReturn;
   const blended=(sample.curve+sample.baseline)/2;
   return [[Math.abs(sample.curve-value),Math.abs(sample.baseline-value),Math.abs(blended-value)]];
  });
  const error=column=>errorStats(pairs.map(row=>row[column]));
  const curve=error(0),baseline=error(1),blend=error(2);
  // Use a fixed weight and compare only paired observations from this session.
  const blendPreferred=pairs.length>=6&&blend.mae<Math.min(curve.mae,baseline.mae)*.95
    &&blend.p90<=Math.min(curve.p90,baseline.p90)*1.05;
  return [window,{label,observed:observations.length,curveDays:observations.filter(([s])=>s.curveSeen).length,baselineDays:observations.filter(([s])=>s.baselineSeen).length,pairs:pairs.length,curve,baseline,blend,blendPreferred,
   preferred:pairs.length>=15&&curve.mae<baseline.mae*.95&&curve.p90<=baseline.p90}];
 }));
}

export function blendBondReference(curve,index,comparison){
 if(!['bond-curve-v1',BOND_CURVE_MODEL].includes(curve?.method)||!curve.time||index?.indexDate!==curve.date||index.carried||index.adaptive?.status==='unreliable'
    ||!Number.isFinite(curve.return)||!Number.isFinite(index.return))return null;
 const stats=comparison?.[windowFor(curve.time)];
 if(!stats?.blendPreferred)return null;
 return {date:curve.date,time:curve.time,baseDate:curve.baseDate,curveMethod:curve.method,return:(curve.return+index.return)/2,
  validation:{pairs:stats.pairs,mae:stats.blend.mae}};
}

export function preferBondCurve(curve,comparison){
 if(['bond-curve-v2',tenorMethod].includes(curve?.method))return curve.preferred===true;
 return !!curve&&comparison?.[windowFor(curve.time)]?.preferred===true;
}
