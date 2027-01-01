import {session,shiftDate} from '../lib/calendar.mjs';
import {chinaDate,validDate} from '../lib/model.mjs';
import {fundCalendarDay} from '../lib/fund-nav-calendar.mjs';
import {reconcileObservation} from '../lib/nav-observation.mjs';
import {mergePublishedNav} from '../lib/nav-publication.mjs';
import {incomeGroup} from '../lib/tray-income.mjs';
import {mapLimit} from '../lib/provider.mjs';

export function publicationTarget(view,rule,now){
 const today=chinaDate(now),us=incomeGroup(view)==='美股';
 const minute=(now.getUTCHours()+8)%24*60+now.getUTCMinutes();
 const evening=minute>=1020;
 // QDII valuation date precedes the Beijing publication session. Closed
 // sessions still allow one catch-up for an outstanding former valuation.
 let day=shiftDate(today,(evening?0:-1)-(us?1:0));
 for(let i=0;i<45;i++,day=shiftDate(day,-1)){
  const cal=fundCalendarDay(view.code,day,rule);
  if(cal.closed||us&&session(day,'US').closed&&!cal.specialValuation)continue;
  return {day,minute,today,evening,limited:cal.uncertain||session(today,'CN').closed&&!cal.specialValuation};
 }
 return null;
}
function latest(data,view){
 const code=view.code;
 return [data.history[code]?.[0],view.latestNav,view.record?.actual,
  ...Object.entries(data.records).filter(([k])=>k.startsWith(code+':')).map(([,r])=>r.actual)]
  .filter(r=>validDate(r?.date)&&r.value>0).sort((a,b)=>b.date.localeCompare(a.date))[0];
}
// Save dates before mergeMobile links or updates the local objects in place.
export function baseline(data){
 const dates=new Map((data?.allCodes??data?.watchlist??[]).map(code=>[code,latest(data,{code})?.date]));
 for(const {code,latestNav:nav} of Object.values(data?.lastView??{})){
  if(dates.has(code)&&validDate(nav?.date)&&nav.value>0&&nav.date>(dates.get(code)??''))dates.set(code,nav.date);
 }
 return dates;
}
function change(view,previous,fresh,track,today){
 if(!previous||!fresh||fresh.date<=previous||fresh.date<shiftDate(today,-10)||fresh.date>today||
    fresh.date<=(track.notified??''))return;
 track.notified=fresh.date;
 return {code:view.code,name:view.name,date:fresh.date,value:fresh.value,group:incomeGroup(view)};
}

// Foreground sync can win the race with a sleeping or cancelled poll.
// Compare only the data already obtained, without launching extra requests.
export function syncReport(data,views,options,before,now=new Date()){
 const targets=views.filter(v=>!options.heldOnly||v.held);
 const changes=[];
 const today=chinaDate(now);
 for(const view of targets){
  const track=data.monitor[view.code]??{};
  const item=change(view,before.get(view.code),latest(data,view),track,today);
  if(item){
   data.monitor[view.code]=track;
   changes.push(item);
  }
 }
 return {changes,...pendingTargets(data,targets,now)};
}
export function schedule(data,view,now,quick=false){
 const code=view.code,track=data.monitor?.[code]??{};
 const t=publicationTarget(view,data.fundValuationRules?.[code],now);
 const last=latest(data,view);
 if(!t||last?.date>=t.day)return {pending:false,due:false,last,...t};
 const {minute,evening,limited,today}=t;
 const slot=today+(evening?'pm':'am');
 const delay=quick?(minute<1140?10:minute<1350?3:5):15;
 const samples=track.samples??[];
 const start=samples.length>=5?Math.min(1320,[...samples].sort((a,b)=>a-b)[Math.floor(samples.length/2)]-30):1020;
 const timeOk=evening||(minute>=480&&minute<540);
 const first=track.slot!==slot;
 const due=timeOk&&(first||(!limited&&evening?minute>=start:track.retry>0))&&
  (first||now.getTime()-track.at>=60000*Math.max(delay,track.retry??0));
 return {pending:true,due,slot,last,...t};
}

// A foreground refresh and a background poll must agree on which targets still need checks.
export function pendingTargets(data,targets,now){
 const remaining=[];
 let stopped=true;
 for(const view of targets){
  const plan=schedule(data,view,now);
  if(!plan.pending)continue;
  remaining.push(view);
  const track=data.monitor?.[view.code];
  if((plan.evening&&!plan.limited)||track?.slot!==plan.slot||track?.retry>0)stopped=false;
 }
 return {remaining:remaining.length,stopped};
}

export async function monitor(data,views,options,fetchRows,now=new Date()){
 const {quick,heldOnly}=options;
 const byCode=data.monitor??={};
 const targets=views.filter(v=>!heldOnly||v.held);
 const changes=[];
 let checked=0,failed=0;
 await mapLimit(targets,async view=>{
  const code=view.code,plan=schedule(data,view,now,quick);
  if(!plan.due)return;
  checked++;
  const track=byCode[code]??={},previous=track.at;
  track.at=now.getTime();
  try{
   const rows=await fetchRows(code);
   if(!rows.length||rows.some(r=>!validDate(r.date)||r.date>plan.today||!(r.value>0)||!Number.isFinite(r.value))||
     rows[0].date<plan.last?.date)throw Error('净值异常');
   const mapped=new Map(data.history[code].map(r=>[r.date,r]));
   const fresh=rows[0],stamp=now.toISOString();
   for(const row of rows){
    const prior=mapped.get(row.date);
    const nav=mergePublishedNav(prior,row);
    if(prior?.value===row.value){
     nav.cumulativeNav??=prior.cumulativeNav;
     nav.distribution||=prior.distribution;
     nav.adjustment||=prior.adjustment;
    }
    mapped.set(row.date,nav);
    const key=code+':'+row.date,old=data.records[key];
    if(!old&&row!==fresh&&row.date!==plan.day)continue;
    const record=reconcileObservation(old??{},null,nav,stamp,{target:row.date});
    data.records[key]=record;
    if(data.lastView[key])data.lastView[key].record=record;
   }
   data.history[code]=[...mapped.values()].sort((a,b)=>b.date.localeCompare(a.date));
   const known=Object.values(data.lastView).filter(v=>v.code===code);
   for(const v of known)if(!v.latestNav||v.latestNav.date<=fresh.date){
    v.latestNav=mapped.get(fresh.date);
    if(fresh.date>(plan.last?.date??""))v.checkedAt=stamp;
   }
   if(!known.length)data.lastView[code+':'+fresh.date]={code,name:view.name,date:fresh.date,bond:view.bond,index:view.index,latestNav:fresh,record:data.records[code+':'+fresh.date],checkedAt:stamp};
   const item=change(view,plan.last?.date,fresh,track,plan.today);
   if(item){
    changes.push(item);
    if(plan.evening&&fresh.date===plan.day&&previous&&previous<track.at&&track.at-previous<=25*60000&&!track.retry)
     track.samples=[...(track.samples??[]),plan.minute].slice(-20);
   }
   track.slot=plan.slot;
   track.retry=0;
  }catch{
   failed++;
   track.retry=Math.min(60,(track.retry||3)*2);
   track.slot=plan.slot;
  }
 },3);
 return {checked,failed,changes,total:targets.length,...pendingTargets(data,targets,now)};
}
