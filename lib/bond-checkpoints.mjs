import {session} from './calendar.mjs';
import {previousNavDate} from './nav-observation.mjs';
import {chinaDate,validDate} from './model.mjs';

const slots=['10:30','13:30','14:30','14:50','19:00'];
const method='bond-day-v1';
const clock=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const minute=t=>Number(t.slice(0,2))*60+Number(t.slice(3,5));
const span=(to,from)=>(Date.parse(to)-Date.parse(from))/86400000;
const finite=Number.isFinite;
const sum=values=>values.reduce((s,v)=>s+v,0);
function median(values){
 const v=[...values].sort((a,b)=>a-b);
 return (v[Math.floor((v.length-1)/2)]+v[Math.floor(v.length/2)])/2;
}

export function bondCheckpoint(now){
 const day=session(chinaDate(now),'CN');
 // An unknown weekday may only collect the separate matched-quote trial.
 if(day.closed||(!day.known&&clock.format(now)>='15:00'))return null;
 const current=minute(clock.format(now));
 return slots.find(t=>current>=minute(t)&&current<minute(t)+5)??null;
}

// Only settle values actually observed before the first NAV. An earlier
// NAV date alone does not mean that NAV was known when training the model.
function settled(records,target,slot,cutoff=Infinity){
 const pairs=[];
 for(const [key,r] of Object.entries(records)){
  const s=r.bondCheckpoints?.[slot],a=r.actual;
  if(!s||s.method!==method||s.date!==key.slice(7)||s.date>target||!validDate(s.date)||
     a?.date!==s.date||a.adjustment||a.distribution||a.returnSource||!finite(a.dailyReturn)||
     (a.returnFrom??a.previousDate)!==s.from||(a.returnTo??a.date)!==s.date||s.from!==previousNavDate(s.date))continue;
  const seen=Date.parse(r.firstActualSeenAt),at=Date.parse(s.at);
  const start=Date.parse(s.date+'T'+slot+':00+08:00');
  if(!(at<seen&&seen<cutoff&&at>=start&&at<start+300000))continue;
  pairs.push({...s,actual:a.dailyReturn});
 }
 return pairs.sort((a,b)=>b.date.localeCompare(a.date)).slice(0,60);
}

function errors(rows,key){
 const pairs=rows.filter(r=>finite(r[key]));
 if(!pairs.length)return null;
 const abs=pairs.map(r=>Math.abs(r[key]-r.actual)).sort((a,b)=>a-b);
 return {count:pairs.length,mae:sum(abs)/pairs.length,p90:abs[Math.ceil(abs.length*.9)-1],
  direction:pairs.filter(r=>Math.sign(r[key])===Math.sign(r.actual)).length/pairs.length};
}
export function checkpointStats(records,target){
 const evening=settled(records,target,'19:00');
 const closingByDate=new Map(evening.map(r=>[r.date,r.shown]));
 return slots.map(slot=>{
  const rows=slot==='19:00'?evening:settled(records,target,slot);
  const matched=slot==='14:50'?rows.filter(r=>finite(r.shown)&&finite(closingByDate.get(r.date)))
   .map(r=>({...r,evening:closingByDate.get(r.date)})):[];
  const paired=rows.filter(r=>finite(r.original)&&finite(r.trial));
  return {slot,shown:errors(rows,'shown'),trial:errors(rows,'trial'),
   vsEvening:matched.length?{day:errors(matched,'shown'),evening:errors(matched,'evening')}:null,
   paired:errors(paired,'trial'),original:errors(paired,'original')};
 });
}

// Freeze predictions before scoring. Compare against the actual alternative
// (including a partial price contribution) and a zero-change control.
function qualifies(rows){
 const pairs=rows.filter(r=>finite(r.original)&&finite(r.trial));
 if(pairs.length<15)return false;
 const trial=errors(pairs,'trial'),old=errors(pairs,'original');
 return trial.mae<old.mae*.95&&trial.mae<sum(pairs.map(r=>Math.abs(r.actual)))/pairs.length*.95&&
  trial.mae<=.0003&&trial.p90<=old.p90&&trial.direction>=old.direction&&
  errors(pairs.slice(0,5),'trial').mae<=errors(pairs.slice(0,5),'original').mae;
}

// Estimate sensitivity to the whole price signal for this fund and slot.
// Shrink toward the reported weights. Flat/missing signals cannot amplify carry.
function priceScale(prior){
 const x=prior.map(r=>r.price),y=prior.map(r=>r.actual);
 const centerX=median(x),centerY=median(y);
 const range=Math.max(.0001,3*median(x.map(v=>Math.abs(v-centerX))));
 let weight=.0003**2*10,cross=weight;
 for(let i=0;i<x.length;i++){
  const dx=x[i]-centerX,dy=y[i]-centerY;
  const w=Math.min(1,range/Math.max(Math.abs(dx),Math.abs(dy),1e-12))**2;
  weight+=w*dx*dx;
  cross+=w*dx*dy;
 }
 return Math.max(0,Math.min(2,cross/weight));
}

export function daytimeTrial({date,from,now,time,factors,history,records}){
 const current=clock.format(now);
 if(session(date,'CN').closed||current<'09:32'||!factors||!finite(factors.price)||!validDate(factors.asOf)||!time||current>='15:00'||
    date!==chinaDate(now)||from!==previousNavDate(date)||minute(current)-minute(time)>5||time>current)return null;
 // A manual quote in the last minutes before 15:00 still uses the 14:50
 // model. It cannot replace the first recorded 14:50 prediction.
 const checkpoint=bondCheckpoint(now);
 const slot=checkpoint??slots.slice(0,4).reduce((a,b)=>Math.abs(minute(a)-minute(current))<Math.abs(minute(b)-minute(current))?a:b);
 const prior=settled(records,date,slot,now.getTime()).filter(r=>r.date<date&&r.asOf===factors.asOf&&finite(r.price)).slice(0,30);
 const learned=prior.length>=10;
 const scale=learned?priceScale(prior):1;
 const daily=learned?prior.map(r=>(r.actual-scale*r.price)/span(r.date,r.from)):
  history.rows.filter(r=>validDate(r.date)&&r.date<date&&r.previousDate===previousNavDate(r.date)&&
   (!r.returnFrom||r.returnFrom===r.previousDate)&&(!r.returnTo||r.returnTo===r.date)&&
   !r.distribution&&!r.adjustment&&!r.returnSource&&finite(r.dailyReturn)).sort((a,b)=>b.date.localeCompare(a.date)).slice(0,30)
   .map(r=>r.dailyReturn/span(r.date,r.previousDate));
 if(daily.length<10)return null;
 const carry=median(daily)*span(date,from);
 const value=scale*factors.price+carry;
 if(!finite(value))return null;
 return {...factors,method,date,from,slot,time,at:now.toISOString(),training:prior.length,
  scale,carry,trial:value,preferred:(!!checkpoint||current>='14:55')&&session(date,'CN').known&&learned&&qualifies(prior.filter(r=>r.training>=10))};
}

export function captureCheckpoint(record,{date,from,now,original,kind,trial}){
 const slot=bondCheckpoint(now);
 if(!slot||record.actual||record.firstActualSeenAt||date!==chinaDate(now)||from!==previousNavDate(date)||
    record.bondCheckpoints?.[slot])return false;
 const model=trial?.date===date&&trial.from===from&&trial.slot===slot&&slot!=='19:00'&&finite(trial.trial)?trial:null;
 if(!session(date,'CN').known&&(!model||finite(original)))return false;
 if(!finite(original)&&!model)return false;
 const shown=model?.preferred?model.trial:original;
 const sample={...model,method,date,from,at:now.toISOString(),kind,
  original:finite(original)?original:null,shown:finite(shown)?shown:null};
 record.bondCheckpoints={...record.bondCheckpoints,[slot]:sample};
 return true;
}
