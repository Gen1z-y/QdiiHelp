import {randomUUID} from 'node:crypto';
import {shiftDate} from './calendar.mjs';
import {fundCalendarDay} from './fund-nav-calendar.mjs';
import {validDate} from './model.mjs';

export const money=value=>value===0?0:Math.sign(value)*Math.round((Math.abs(value)+Number.EPSILON)*100)/100;
const validMoney=v=>Number.isFinite(v)&&Math.abs(v)<=1e12&&money(v)===v;
const validNav=row=>typeof row?.date==='string'&&validDate(row.date)&&Number.isFinite(row.value)&&row.value>0;

export function navSeries(history,view,records,today){
 const dates=new Map();
 // Prefer the historical series for corrections and dividend information.
 for(const row of [...records.map(r=>r.actual),view.latestNav,...history]){
  if(!validNav(row)||row.date>today)continue;
  const old=dates.get(row.date);
  dates.set(row.date,old?.value===row.value?{...old,...row}:row);
 }
 return [...dates.values()].sort((a,b)=>b.date.localeCompare(a.date));
}

export function makePosition(input,nav){
 const {amount,profit,date,value}=input;
 if(!validNav(nav)||date!==nav.date||value!==nav.value)throw Error('净值已更新或缺失，请重新读取并核对录入日期');
 if(!validMoney(amount)||amount<=0||!validMoney(profit)||profit>=amount)
  throw Error('请填写有效金额和收益，保留至多两位小数，持有金额和成本均须大于零');
 return {id:randomUUID(),date,value,amount,profit,cost:money(amount-profit),cumulativeNav:nav.cumulativeNav??null};
}

// Keep the original schedule anchor even when a month is short or a holiday shifts a purchase.
function scheduledDay({start,frequency},index){
 if(frequency!=='monthly')return shiftDate(start,index*({daily:1,weekly:7,biweekly:14}[frequency]));
 const [year,month,day]=start.split('-').map(Number);
 const last=new Date(Date.UTC(year,month+index,0));
 last.setUTCDate(Math.min(day,last.getUTCDate()));
 return last.toISOString().slice(0,10);
}

function* purchaseDates(plan,code){
 let previous=null;
 for(let i=0;;i++){
  let date=scheduledDay(plan,i);
  for(;;){
   const day=fundCalendarDay(code,date);
   if(!day.closed&&!day.nonOpen)break;
   date=shiftDate(date,1);
  }
  if(date===previous)continue;
  previous=date;
  yield date;
 }
}

// Rebuild purchases from immutable terms and published NAVs. Reads never compound the last result.
export function investmentLedger(position,code,rows,today){
 const byDate=new Map(rows.map(r=>[r.date,r.value]));
 const entries=[],skipped=new Set(position.skipped),paid=new Set(position.prepaidDates);
 let next=null,totalCents=0,count=0,waiting=0;
 const plans=position.plans??[],active=plans.find(p=>!p.end);
 for(const plan of plans){
  for(const date of purchaseDates(plan,code)){
   if(plan.end&&date>plan.end)break;
   if(date<=position.date&&position.amount>0)continue;
   if(date>today){next=date;break;}
   const value=byDate.get(date);
   const status=skipped.has(date)?'skipped':value?'booked':'waiting';
   const amount=plan.amount;
   if(status==='booked'){totalCents+=Math.round(amount*100);count++;}
   if(status==='waiting')waiting++;
   const prepaid=status==='waiting'&&paid.has(date);
   entries.push({date,amount,status,prepaid,value:value??null,shares:status==='booked'?amount/value:0});
  }
 }
 const last=entries.at(-1)?.date;
 const earliest=last?shiftDate(last,1):position.amount?shiftDate(position.date,1):position.date;
 const inTransit=money(entries.reduce((n,e)=>n+(e.prepaid?e.amount:0),0));
 return {active,next,entries,total:totalCents/100,count,waiting,earliest,inTransit};
}

export function updateInvestment(input,item,today){
 const {action,start,frequency,amount,date}=input;
 const {nav,code,name}=item;
 if(!nav)throw Error('请先刷新正式净值');
 const position=item.position??{date:nav.date,value:nav.value,cumulativeNav:nav.cumulativeNav??null,amount:0,profit:0,cost:0,name};
 const ledger=item.investment??investmentLedger(position,code,[],today);
 const result={...position,id:randomUUID()};
 if(action==='skip'||action==='restore'){
  const entry=ledger.entries.find(e=>e.date===date);
  if(!entry||(entry.status==='skipped')!==(action==='restore'))throw Error('请核对定投记录后重试');
  const skipped=new Set(position.skipped);
  if(action==='skip')skipped.add(date);else skipped.delete(date);
  result.skipped=[...skipped];
  return result;
 }
 if(action==='pause'&&!ledger.active)throw Error('当前没有进行中的定投');
 // End the previous terms at the last scheduled installment, including ones still awaiting a NAV.
 const last=ledger.entries.at(-1)?.date;
 result.plans=(position.plans??[]).filter(p=>p.end||last>=p.start).map(p=>p.end?p:{...p,end:last});
 if(action==='pause')return result;
 if(action!=='plan'||!['daily','weekly','biweekly','monthly'].includes(frequency))throw Error('请选择定投频率');
 if(!validMoney(amount)||amount<=0)throw Error('每期金额应大于零且最多两位小数');
 if(typeof start!=='string'||!validDate(start)||start<ledger.earliest||start>'2099-12-31')
  throw Error('首次定投日不能早于 '+ledger.earliest+'，请避免重复计入本金');
 result.plans.push({start,frequency,amount});
 return result;
}

export function positionShares(position,rows,investment,through=rows[0]?.date){
 // A plan started from zero has no exposure to distributions before its first purchase.
 const first=position.amount?position.date:investment?.entries.find(e=>e.status==='booked'&&e.date<=through)?.date;
 if(!first)return {shares:0,priorShares:0};
 const base=rows.find(row=>row.date===first);
 if(!base||(position.amount&&base.value!==position.value))return {warning:'录入日净值缺失或修订，请重新核对'};
 const cashGap=nav=>Number.isFinite(nav.cumulativeNav)?nav.cumulativeNav-nav.value:null;
 const gap=position.amount?cashGap(position)??cashGap(base):cashGap(base);
 const after=rows.filter(row=>row.date>first);
 if(after.some(row=>row.adjustment||row.distribution||
  (gap!=null&&cashGap(row)!=null&&Math.abs(cashGap(row)-gap)>1e-6)))
  return {warning:'可能发生分红或份额折算，请按最新账户重新录入'};
 const exact=position.confirmedShares;
 let shares=exact>0&&money(exact*position.value)===position.amount?exact:position.amount/position.value;
 let priorShares=shares;
 for(const entry of investment?.entries??[]){
  if(entry.date>through)continue;
  shares+=entry.shares;
  if(entry.date<rows[0].date)priorShares+=entry.shares;
 }
 return {shares,priorShares};
}

export function positionResult(position,rows,view,estimate,investment){
 const latest=rows[0],holding=positionShares(position,rows,investment);
 if(holding.warning)return holding;
 const {shares,priorShares}=holding;
 if(!shares)return {amount:0,profit:0,cost:0,shares:0,rate:null,change:null,pending:null};
 // Imported balances may include funded orders awaiting a NAV. Count that cash once, with no market exposure.
 const inTransit=investment?.inTransit??0,investedCost=money(position.cost+(investment?.total??0));
 const cost=money(investedCost+inTransit),invested=money(shares*latest.value);
 const amount=money(invested+inTransit),profit=money(amount-cost);
 // A reported opening gain is independent of any purchase that settled at that close.
 const prev=rows[1],from=latest.returnFrom??latest.previousDate;
 const opening=latest.date===position.date&&Number.isFinite(position.openingChange)&&prev&&position.openingFrom===prev.date;
 const change=opening?position.openingChange:prev&&prev.date>=position.date&&(!from||from===prev.date)?money(priorShares*(latest.value-prev.value)):null;
 const pending=validDate(view.date)&&view.date>latest.date&&!view.error&&!view.stale&&
  !view.record?.actual&&estimate?.from===latest.date&&!estimate.partial&&Number.isFinite(estimate.return)
   ?{date:view.date,amount:money(invested*estimate.return),label:estimate.label}:null;
 return {date:latest.date,amount,profit,cost,shares,inTransit,rate:investedCost?profit/investedCost:null,
  reportedRate:opening&&Number.isFinite(position.openingRate)?position.openingRate:null,
  change,changeFrom:change==null?null:prev.date,pending};
}

export function portfolioSummary(results){
 const valid=results.filter(r=>!r.warning&&r.cost>0);
 const sum=fn=>money(valid.reduce((total,r)=>total+fn(r),0));
 const amount=sum(r=>r.amount),cost=sum(r=>r.cost),profit=money(amount-cost);
 const same=valid.length>0&&valid.every(r=>r.date===valid[0].date);
 const comparable=same&&valid.every(r=>r.change!=null&&r.changeFrom===valid[0].changeFrom);
 return {count:valid.length,excluded:results.filter(r=>r.warning).length,amount,cost,profit,rate:cost?profit/cost:null,
  date:same?valid[0].date:null,change:comparable?sum(r=>r.change):null,changeFrom:comparable?valid[0].changeFrom:null};
}
