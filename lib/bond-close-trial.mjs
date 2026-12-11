import {bondCloseReady} from './bond-close-curves.mjs';
import {previousNavDate} from './nav-observation.mjs';

export const bondClosePilotCodes=new Set(['016662','016093','460008','007740','001299']);

export function captureBondCloseTrial(record,{sample,baseline,target,baseDate,now}){
 if(record.actual||!bondCloseReady(target,now)||baseDate!==previousNavDate(target))return false;
 const existing=record.bondCloseTrial;
 const hasSample=sample?.date===target&&sample.baseDate===baseDate&&Number.isFinite(sample.return);
 if(existing?.candidate&&(!existing.candidate.partial||!hasSample||sample.partial&&sample.coverage<=existing.candidate.coverage))return false;
 if(existing&&!hasSample)return false;
 record.bondCloseTrial={date:target,from:baseDate,at:now.toISOString(),candidate:hasSample?sample:null,
  baseline:baseline?.from===baseDate&&Number.isFinite(baseline.return)?baseline.return:null};
 return true;
}

function errors(values){
 if(!values.length)return null;
 const sorted=values.slice().sort((a,b)=>a-b);
 return {mae:values.reduce((sum,v)=>sum+v,0)/values.length,p90:sorted[Math.ceil(values.length*.9)-1],overFive:values.filter(v=>v>.0005).length};
}

export function bondCloseTrialStats(records,target){
 const days=Object.values(records).filter(r=>r.bondCloseTrial?.date<=target)
  .sort((a,b)=>b.bondCloseTrial.date.localeCompare(a.bondCloseTrial.date)).slice(0,60);
 const settled=days.filter(({bondCloseTrial:s,actual,firstActualSeenAt})=>
  actual?.date===s.date&&s.from===previousNavDate(s.date)&&(actual.returnFrom??actual.previousDate)===s.from&&
  !actual.adjustment&&!actual.distribution&&!actual.returnSource&&Number.isFinite(actual.dailyReturn)&&
  Date.parse(s.at)<Date.parse(firstActualSeenAt));
 const complete=sample=>sample?.partial===false&&Number.isFinite(sample.return);
 const paired=settled.filter(({bondCloseTrial:s})=>complete(s.candidate)&&Number.isFinite(s.baseline));
 const candidate=errors(paired.map(({bondCloseTrial:s,actual})=>Math.abs(s.candidate.return-actual.dailyReturn)));
 const baseline=errors(paired.map(({bondCloseTrial:s,actual})=>Math.abs(s.baseline-actual.dailyReturn)));
 const candidateDays=settled.filter(({bondCloseTrial:s})=>complete(s.candidate)).length;
 const baselineDays=settled.filter(({bondCloseTrial:s})=>Number.isFinite(s.baseline)).length;
 return {observed:days.length,settled:settled.length,pairs:paired.length,candidateDays,baselineDays,candidate,baseline,
  qualified:paired.length>=30&&candidate.mae<=baseline.mae*.8&&candidate.p90<=baseline.p90&&
   candidate.overFive<baseline.overFive&&candidateDays>=baselineDays};
}
