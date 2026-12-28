import {METHOD as feederMethod,feederTarget} from './cn-feeder.mjs';
// Keep the legacy portfolio list separate from the optional comparison universe.
const pick=(obj,keys)=>Object.fromEntries(keys.filter(k=>obj?.[k]!==undefined).map(k=>[k,obj[k]]));
const recent=(obj,code,n)=>Object.keys(obj??{}).filter(k=>k.startsWith(code+':')).sort().slice(-n);
const viewFields='code name date asOf bond index plan indexQuote latestNav base checkedAt periodVersion calculationPolicyVersion modelError error stale allocation'.split(' ');
const recordFields='actual firstActualSeenAt firstReturnSeenAt firstForecastAt sealedAt forecast partialForecast bondBlend bondCurve bondPartialCurve bondIndexReference bondCheckpoints bondDayTrial bondComparisons bondTenors bondCloseTrial'.split(' ');

export async function mobileData(data,history,comparisonStats){
 const watchlist=data.watchlist.filter(code=>data.portfolioEntries?.[code]);
 const out={version:1,watchlist,records:{},lastView:{},history:{}};
 const codes=comparisonStats?data.watchlist:data.allCodes??watchlist;
 if(comparisonStats||data.allCodes){
  out.allCodes=[...codes];
  out.comparison=comparisonStats?{}:data.comparison;
 }
 for(const field of ['portfolioEntries','profiles','holdingsSnapshots','bondHoldingsSnapshots','fundValuationRules','bondRefs']){
  out[field]=pick(data[field],codes);
 }
 for(const code of codes){
  for(const key of recent(data.records,code,out.profiles[code]?.profile?.bond?100:8)){
   out.records[key]=pick(data.records[key],recordFields);
  }
  for(const key of recent(data.lastView,code,4)){
   const view=data.lastView[key];
   out.lastView[key]=pick(view,viewFields);
   const live=view.analysis;
   // Preserve only the current ETF input, never convert a live estimate to a sealed forecast.
   if(live?.intraday&&live.model?.method===feederMethod&&live.date===view.date&&live.etf?.code===feederTarget(code)){
    out.lastView[key].analysis=pick(live,['fundCode','date','base','calculatedAt','intraday','diagnostic','source','etf','fundCash','model']);
   }else if(live)out.lastView[key].analysis={holdingsDate:view.analysis.holdingsDate,model:pick(view.analysis.model,['coverage'])};
  }
  const position=out.portfolioEntries[code];
  const start=position?.openingFrom??position?.date;
  const source=await history(code,start);
  let rows=source?.rows??source??[];
  if(comparisonStats){
   // Keep full NAV details for accounting and recent quotes, compact older points.
   const end=rows.findIndex((r,i)=>i>=161&&(!start||r.date<start));
   const older=end<0?[]:rows.slice(end);
   if(end>=0)rows=rows.slice(0,end);
   out.comparison[code]={
    ...pick(source,['fetchedAt','fullFetchedAt','historyComplete','stale']),
    ...pick(comparisonStats(code,rows),['pairedCount','mae']),
    older:older.map(r=>[r.date,r.value,r.dailyReturn,r.cumulativeNav,!!r.adjustment])
   };
  }
  out.history[code]=rows.map(r=>pick(r,['date','value','dailyReturn','cumulativeNav','distribution','adjustment','previousDate','returnFrom','returnTo','intervalReturn','navSource','returnSource','firstReturnSeenAt']));
 }
 return out;
}

export function mergeMobile(local,cloud){
 if(!cloud||local&&cloud.revision===local.revision&&(local.allCodes||!cloud.allCodes))return linkMobile(local);
 if(cloud.version!==1||!Number.isSafeInteger(cloud.revision)||!Array.isArray(cloud.watchlist)||
    cloud.watchlist.some(c=>!/^\d{6}$/.test(c)||!cloud.portfolioEntries?.[c]||!Array.isArray(cloud.history?.[c])))throw Error('同步数据格式不兼容');
 if(cloud.allCodes&&(!Array.isArray(cloud.allCodes)||!cloud.comparison||
    cloud.allCodes.some(c=>!/^\d{6}$/.test(c)||!Array.isArray(cloud.history[c])||!Array.isArray(cloud.comparison[c]?.older))||
    cloud.watchlist.some(c=>!cloud.allCodes.includes(c))))throw Error('基金对比数据格式不兼容');
 if(local&&cloud.revision<local.revision)return linkMobile(local);
 // Membership and purchase terms always come from the desktop. Retain newer
 // locally observed prices when a PC has been offline or has older quotes.
 for(const c of cloud.allCodes??cloud.watchlist){
  const latest=cloud.history[c][0]?.date??'';
  const oldest=cloud.history[c].at(-1)?.date;
  const rows=new Map(cloud.history[c].map(r=>[r.date,r]));
  for(const r of local?.history[c]??[]){
   if(cloud.comparison?.[c]?.historyComplete&&oldest&&r.date<oldest)continue;
   if(r.date>latest||!rows.has(r.date)||local.pricedAt>cloud.exportedAt&&r.date>=latest)rows.set(r.date,r);
  }
  cloud.history[c]=[...rows.values()].sort((a,b)=>b.date.localeCompare(a.date));
  for(const k of recent(local?.lastView,c,4)){
   if((local.lastView[k].checkedAt??'')>(cloud.lastView[k]?.checkedAt??'')){
    cloud.lastView[k]=local.lastView[k];
    if(local.records[k]&&(!cloud.records[k]?.actual||local.records[k].actual))cloud.records[k]=local.records[k];
    if(local.bondRefs?.[c])cloud.bondRefs[c]=local.bondRefs[c];
   }
  }
 }
 cloud.pricedAt=local?.pricedAt;
 return linkMobile(cloud);
}

function linkMobile(cloud){
 if(!cloud)return null;
 for(const c of cloud.allCodes??cloud.watchlist){
  for(const k of recent(cloud.lastView,c,8)){
   const v=cloud.lastView[k];
   v.record=cloud.records[k]??{};
   v.latestHoldings??=cloud.holdingsSnapshots[c];
  }
 }
 return cloud;
}
