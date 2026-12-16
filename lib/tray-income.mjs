import {investmentLedger,positionShares,money} from './portfolio.mjs';
import {navEstimate} from './nav-observation.mjs';
import {indexForFund} from './indices.mjs';
import {publishedPeriod} from './nav-period.mjs';
import {previousFundDate} from './fund-nav-calendar.mjs';
import {sealedBondReference} from '../public/bond-reference-display.js';

const finite=Number.isFinite;

// Only reuse forecasts and bond curve contributions saved before publication.
function savedEstimate(record,actual){
 const date=actual.date,forecast=record?.forecast;
 const candidate={...record,actual};
 const estimate=navEstimate({date,record:candidate});
 const saved=Date.parse(record?.firstForecastAt??record?.sealedAt);
 const calculated=Date.parse(forecast?.calculatedAt);
 const seen=Date.parse(record?.firstActualSeenAt);
 if(finite(estimate.return)&&!estimate.provisional&&!estimate.partial&&!estimate.referenceOnly&&
    !forecast.referenceOnly&&saved<seen&&calculated<seen)
  return {estimate:estimate.return,estimateFrom:estimate.from,estimateTo:date,estimateNote:'公布前保存的预估'};
 const ref=sealedBondReference(candidate,date);
 if(ref)return {estimate:ref.return,estimateFrom:ref.from,estimateTo:date,estimateNote:ref.message,estimateLabel:null};
 return {estimate:null,estimateFrom:null,estimateTo:null};
}

export function incomeGroup(view){
 if(view.bond)return '债基';
 const exposure=view.plan?.exposure;
 if(indexForFund(view.name??'')||exposure?.known&&exposure.markets.length===1&&exposure.markets[0]==='US')return '美股';
 return '其他';
}

export function incomeRow({item,view,position,series,records,today,allowEstimate,referenceOnly=false}){
 if(!position)return null;
 const row={...item},code=row.code;
 // Visibility uses all confirmed purchases, even when the first purchase earns nothing yet.
 const investment=investmentLedger(position,code,series,today);
 if(!(position.amount>0||investment.count>0))return null;
 const i=series.findIndex(n=>n.date===row.date),nav=series[i],previous=series[i+1];
 const published=nav&&publishedPeriod(nav);
 if(nav){
  const from=published.from??(previous?.date===previousFundDate(code,nav.date)?previous.date:null);
  row.actualFrom=from;
  row.actualTo=published.to;
  row.actual=published.to!==nav.date?null:published.return??(from&&from===previous?.date&&!nav.distribution&&!nav.adjustment?nav.value/previous.value-1:null);
  // Retain the forecast made before the official NAV was published.
  const record=records[code+':'+row.date]??view.record;
  Object.assign(row,savedEstimate(record,{...nav,previousDate:from}));
 }
 const from=nav?row.actualFrom:row.estimateFrom;
 const base=nav?previous:series[0];
 // Match fundTypeClass in public/app.js, independently of the income breakdown.
 const fundType=view.bond?'bond':view.index||view.indexQuote?'index':'stock';
 const result={...row,fundType,incomeGroup:incomeGroup(view),estimateIncome:null,actualIncome:null};
 if(nav&&row.date===position.date&&nav.value===position.value&&from===position.openingFrom&&finite(position.openingChange))
  return {...result,actualIncome:position.openingChange,incomeNote:'账户日收益'};
 if(row.date<=position.date||from<position.date)return {...result,incomeNote:'录入前'};
 if(!base||!from||base.date!==from||from>=row.date||nav&&published.to!==row.date)return {...result,incomeNote:'缺少基准'};
 // Reuse the portfolio's revision and distribution checks, with the shares held at interval start.
 const held=positionShares(position,series.slice(nav?i:0),investment,from);
 if(held.warning)return {...result,incomeNote:'需校准'};
 if(!held.shares)return {...result,incomeNote:'暂无份额'};
 if(nav&&finite(row.actual)&&row.actualTo===row.date)
  result.actualIncome=money(held.shares*(nav.value-base.value));
 if(finite(row.estimate)&&row.estimateFrom===from&&row.estimateTo===row.date){
  const amount=money(held.shares*base.value*row.estimate);
  // A partial curve is already weighted by the disclosed exposures. Do not scale it up to 100%.
  if(row.estimateLabel||(!nav&&referenceOnly)){
   result.referenceIncome=amount;
   result.incomeNote=(row.estimateLabel?row.estimateLabel+' ':'')+(amount>0?'+':'')+amount.toFixed(2)+' 元';
   result.estimateNote=[row.estimateNote,'参考金额未计入预估合计'].filter(Boolean).join('\n');
  }else if(nav||allowEstimate)result.estimateIncome=amount;
 }
 return result;
}

function incomeTotals(items){
 const sum=key=>{
  const values=items.map(item=>item[key]).filter(finite);
  return {count:values.length,value:values.length?money(values.reduce((a,b)=>a+b,0)):null};
 };
 return {estimate:sum('estimateIncome'),actual:sum('actualIncome')};
}

export function incomeGroups(items){
 return ['美股','债基','其他'].map(name=>({name,group:items.filter(item=>item.incomeGroup===name)}))
  .filter(({group})=>group.length);
}

export function incomeSnapshot(rows){
 const items=rows.filter(Boolean);
 const date=items.length&&items.every(item=>item.date===items[0].date)?items[0].date:null;
 const breakdown=[];
 for(const {name,group} of incomeGroups(items)){
  const pending=group.filter(item=>!item.actualTo&&!finite(item.actualIncome)).length;
  breakdown.push({name,...incomeTotals(group),pending});
 }
 return {items,total:{date,...incomeTotals(items)},breakdown};
}
