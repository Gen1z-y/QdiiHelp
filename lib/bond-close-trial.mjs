import {bondCloseReady} from './bond-close-curves.mjs';
import {previousNavDate} from './nav-observation.mjs';
import {validDate} from './model.mjs';

export const bondClosePilotCodes=new Set(['016662','016093','460008','007740','001299']);
const method='bond-curve-close-v2';
const finite=Number.isFinite;
const complete=sample=>sample?.partial===false&&finite(sample.return);
const span=(to,from)=>(Date.parse(to)-Date.parse(from))/86400000;
const mean=values=>values.reduce((sum,v)=>sum+v,0)/values.length;
const median=values=>{
 const sorted=values.slice().sort((a,b)=>a-b);
 return (sorted[Math.floor((sorted.length-1)/2)]+sorted[Math.floor(sorted.length/2)])/2;
};

function matchesActual(record,date,from,at){
 const {actual:a,firstActualSeenAt}=record;
 return a?.date===date&&validDate(date)&&from===previousNavDate(date)&&(a.returnFrom??a.previousDate)===from&&
  (a.returnTo??date)===date&&!a.adjustment&&!a.distribution&&!a.returnSource&&finite(a.dailyReturn)&&
  Date.parse(at)<Date.parse(firstActualSeenAt);
}

// The caller supplies the observations for one fund only. Never train on an
// earlier NAV that was first seen after the current prediction.
function observations(records,target){
 return Object.entries(records).filter(([key,{bondCloseTrial:s}])=>s?.date===key.slice(7)&&s.date<=target)
  .sort(([a],[b])=>b.localeCompare(a)).slice(0,60).map(([,r])=>r);
}
function settled(record){
 const s=record.bondCloseTrial;
 return matchesActual(record,s.date,s.from,s.at);
}
function price(sample,date,from){
 if(!complete(sample)||sample.date!==date||sample.baseDate!==from||sample.coverage<.8||
    !finite(sample.coverage)||!Array.isArray(sample.contributions)||!sample.contributions.length)return null;
 if(!sample.contributions.every(c=>finite(c?.return)))return null;
 const value=sample.contributions.reduce((sum,c)=>sum+c.return,0);
 return finite(value)?value:null;
}
function errors(rows,predict){
 if(!rows.length)return null;
 const values=rows.map(r=>predict(r)-r.actual.dailyReturn);
 const sorted=values.map(Math.abs).sort((a,b)=>a-b);
 const within=n=>sorted.filter(v=>v<=n/10000+1e-12).length;
 return {count:rows.length,mae:mean(sorted),bias:mean(values),p90:sorted[Math.ceil(rows.length*.9)-1],
  overFive:rows.length-within(5),withinOne:within(1)/rows.length,withinTwo:within(2)/rows.length,
  direction:rows.filter(r=>Math.sign(predict(r))===Math.sign(r.actual.dailyReturn)).length/rows.length};
}

function dynamicEstimate(trial,tenors,records){
 const {date,from,at,candidate}=trial,days=span(date,from);
 const prices={},estimates={};
 const result={method,days,prices,estimates,training:0,selected:null,return:null};
 const standard=price(candidate,date,from);
 if(standard===null||!validDate(candidate.disclosedAt))return result;
 prices.standard=standard;
 for(const name of ['short','medium','long']){
  const sample=tenors?.[name],value=price(sample,date,from);
  if(value!==null&&sample.disclosedAt===candidate.disclosedAt&&sample.coverage>=candidate.coverage)prices[name]=value;
 }
 const prior=observations(records,date).filter(r=>{
  const s=r.bondCloseTrial;
  return s.date<date&&s.candidate?.disclosedAt===candidate.disclosedAt&&complete(s.candidate)&&
   settled(r)&&Date.parse(r.firstActualSeenAt)<Date.parse(at);
 }).slice(0,30);
 // The residual includes net carry and unexplained price changes. Only use
 // price contributions here, never add this to a wealth index or old return.
 for(const [name,value] of Object.entries(prices)){
  const daily=[];
  for(const {bondCloseTrial:s,actual} of prior){
   const p=name==='standard'?price(s.candidate,s.date,s.from):s.dynamic?.method===method?s.dynamic.prices?.[name]:null;
   if(finite(p))daily.push((actual.dailyReturn-p)/span(s.date,s.from));
  }
  if(name==='standard')result.training=daily.length;
  if(daily.length>=10)estimates[name]=value+median(daily)*days;
 }
 if(!finite(estimates.standard))return result;
 let selected='standard',bestRatio=.95;
 // Compare saved, out-of-sample predictions on the same dates, not a refit
 // of today's residual against the days used to estimate it.
 const forecast=name=>r=>r.bondCloseTrial.dynamic.estimates[name];
 for(const name of Object.keys(estimates)){
  if(name==='standard')continue;
  const pairs=prior.filter(({bondCloseTrial:{dynamic:d}})=>d?.method===method&&finite(d.estimates?.[name])&&finite(d.estimates.standard));
  if(pairs.length<15)continue;
  const base=errors(pairs,forecast('standard')),next=errors(pairs,forecast(name));
  if(next.mae<base.mae*bestRatio&&next.p90<=base.p90&&
     errors(pairs.slice(0,5),forecast(name)).mae<=errors(pairs.slice(0,5),forecast('standard')).mae){
   selected=name;bestRatio=next.mae/base.mae;
   result.validation={pairs:pairs.length,mae:next.mae,standardMae:base.mae};
  }
 }
 return {...result,selected,return:estimates[selected],carry:estimates[selected]-prices[selected]};
}

export function captureBondCloseTrial(record,{sample,tenors,baseline,target,baseDate,now,records={}}){
 if(record.actual||!bondCloseReady(target,now)||baseDate!==previousNavDate(target))return false;
 const existing=record.bondCloseTrial;
 const hasSample=sample?.date===target&&sample.baseDate===baseDate&&finite(sample.return);
 if(existing?.candidate&&(!existing.candidate.partial||!hasSample||sample.partial&&sample.coverage<=existing.candidate.coverage))return false;
 if(existing&&!hasSample)return false;
 const trial={date:target,from:baseDate,at:now.toISOString(),candidate:hasSample?sample:null,
  baseline:baseline?.from===baseDate&&finite(baseline.return)?baseline.return:null};
 trial.dynamic=dynamicEstimate(trial,tenors,records);
 record.bondCloseTrial=trial;
 return true;
}

function compare(days,predict){
 const rows=days.filter(settled);
 const original=r=>r.bondCloseTrial.baseline;
 const paired=rows.filter(r=>finite(predict(r))&&finite(original(r)));
 const candidate=errors(paired,predict),baseline=errors(paired,original);
 const candidateDays=rows.filter(r=>finite(predict(r))).length;
 const baselineDays=rows.filter(r=>finite(original(r))).length;
 return {observed:days.length,settled:rows.length,pairs:paired.length,candidateDays,baselineDays,candidate,baseline,
  qualified:paired.length>=30&&candidate.mae<=baseline.mae*.8&&candidate.p90<=baseline.p90&&
   candidate.overFive<baseline.overFive&&candidateDays>=baselineDays};
}

export function bondCloseTrialStats(records,target){
 const days=observations(records,target);
 const originalCurve=({bondCloseTrial:s})=>complete(s.candidate)?s.candidate.return:null;
 const adaptive=({bondCloseTrial:s})=>complete(s.candidate)?s.dynamic.return:null;
 const trials=days.filter(r=>r.bondCloseTrial.dynamic?.method===method);
 const both=trials.filter(r=>settled(r)&&finite(adaptive(r)));
 const formal=Object.entries(records).filter(([key,r])=>{
  const f=r.forecast;
  return f?.date===key.slice(7)&&f.date<=target&&f.model?.method&&finite(f.model.return)&&
   !f.referenceOnly&&!f.base?.provisional&&Date.parse(r.sealedAt)<Date.parse(r.firstActualSeenAt)&&
   Date.parse(r.firstForecastAt)<Date.parse(r.firstActualSeenAt)&&
   matchesActual(r,f.date,f.base?.date,f.calculatedAt);
 }).sort(([a],[b])=>b.localeCompare(a)).slice(0,30).map(([,r])=>r);
 return {...compare(days,originalCurve),formal:errors(formal,r=>r.forecast.model.return),
  dynamic:{...compare(trials,adaptive),curvePairs:both.length,curve:errors(both,originalCurve),againstCurve:errors(both,adaptive)}};
}
