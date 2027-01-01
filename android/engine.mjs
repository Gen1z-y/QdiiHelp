import {createFundRefresh} from '../lib/fund-refresh.mjs';
import {mobileData,mergeMobile} from '../lib/mobile-data.mjs';
import {navs,fundProfile} from '../lib/provider.mjs';
import {withNavBatch} from '../lib/nav-source.mjs';

import {monitor,pendingTargets,baseline,syncReport} from './monitor.mjs';
import {chinaDate} from '../lib/model.mjs';
import {navEstimate} from '../lib/nav-observation.mjs';
import {navSeries,portfolioSummary} from '../lib/portfolio.mjs';
import {incomeGroup,incomeGroups,incomeRow} from '../lib/tray-income.mjs';
import {navPeriodLabel,forecastInputs} from '../public/forecast-details.js';

function fundDetails(data,engine,panel){
 const now=new Date(),today=chinaDate(now),results=[];
 const rows=new Map([...panel.items,...panel.watchItems].map(row=>[row.code,row]));
 const income=new Set(panel.items.map(item=>item.code));
 const views=engine.snapshotViews('auto',true).map(({view})=>view);
 const evening=(now.getUTCHours()+8)%24>=17;
 const watch=evening?{slot:today+'pm',all:pendingTargets(data,views,now).stopped,
  held:pendingTargets(data,views.filter(v=>income.has(v.code)),now).stopped}:null;
 const funds=views.map(view=>{
  const {code,name,date}=view;
  // Display the desktop observation. Notification catch-up has its own date.
  const row=rows.get(code);
  const waiting=!row.actualTo&&!Number.isFinite(row.actualIncome);
  row.waiting=waiting;
  const estimate=navEstimate(view),input=forecastInputs(view),actual=view.record?.actual;
  const interval=!Number.isFinite(actual?.dailyReturn)&&Number.isFinite(actual?.intervalReturn);
  const from=actual?.returnFrom??actual?.previousDate,to=actual?.returnTo??actual?.date??date;
  const stats=data.comparison?.[code];
  const fund={code,name,date,group:incomeGroup(view),waiting,hasPlan:!!data.portfolioEntries[code]?.plans?.length,type:row.fundType,
   estimate:row.estimate,estimateClosed:row.estimateClosed,estimateLabel:row.estimateLabel,estimateNote:row.estimateNote,
   period:navPeriodLabel({...estimate,from:row.estimateFrom,to:row.estimateTo??date},date),actual:row.actual,
   published:interval&&from&&from!==to?from+' → '+to:to,
   coverage:input?.model?.coverage,holdingsDate:input?.holdingsDate,pairedCount:stats?.pairedCount,mae:stats?.mae,
   holdings:(view.latestHoldings??data.holdingsSnapshots?.[code])?.rows?.filter(r=>r.weight>0).map(({secid,code,name,weight})=>({secid,code,name,weight})),
   income:income.has(code),error:view.error};
  const position=data.portfolioEntries[code];
  if(position){
   const records=Object.fromEntries(Object.entries(data.records).filter(([k])=>k.startsWith(code+':')));
   const series=navSeries(data.history[code],view,Object.values(records),today);
   const {investment:ledger,result}=engine.portfolioMetrics(view,position,series,records,now,today);
   results.push({...result,incomeGroup:incomeGroup(view)});
   fund.position={...result,nav:series[0]?.value,investment:ledger};
  }
  return fund;
 });

 const groups=incomeGroups(results).map(({name,group})=>({name,...portfolioSummary(group)})).filter(g=>g.count);
 return {layout:2,funds,watch,portfolio:{...portfolioSummary(results),groups},hasCatalog:!!data.allCodes};
}

export async function calculate(local,remote,refresh,progress=()=>{},options=null){
 const before=options?.foreground?baseline(local):null;
 const data=mergeMobile(local,remote);
 if(!data)throw Error('还没有持仓数据，请先在电脑上传并配对');
 if(data.allCodes)data.watchlist=data.allCodes;
 data.monitor=Object.fromEntries(data.watchlist.filter(c=>local?.monitor?.[c]).map(c=>[c,local.monitor[c]]));
 const attempts=[],failures=new Map();
 const history=code=>({rows:data.history[code]??[]});
 const engine=createFundRefresh({
  store:{data,deferSave(){}},inflight:new Map(),
  fundRecords:code=>Object.fromEntries(Object.entries(data.records).filter(([key])=>key.startsWith(code+':'))),
  refreshTasks:{list:()=>[{items:attempts}]},
  savedHistory:history,decorate:view=>({...view}),
  startHistorySync(){},startFxDisplay(){},savedDisplayFx:()=>null,fxDisplayTasks:new Set(),
  async profileFor(code){
   if(!data.profiles[code]?.profile)data.profiles[code]={profile:await fundProfile(code)};
   return data.profiles[code].profile;
  },
  async navs(code){
   // 非自选的目标 ETF 只提供行情，不写入自选基金的历史缓存。
   if(!data.watchlist.includes(code))return navs(code,true);
   let fresh;
   try{
    fresh=await navs(code,true);
    if(fresh[0].date<data.history[code][0]?.date)throw Error('净值源落后于缓存');
    failures.delete(code);
   }catch(e){
    failures.set(code,e.message);
    throw e;
   }
   const rows=new Map(data.history[code].map(row=>[row.date,row]));
   for(const row of fresh){
    const prev=rows.get(row.date);
    if(prev?.value===row.value){
     row.cumulativeNav??=prev.cumulativeNav;
     row.distribution||=prev.distribution;
     row.adjustment||=prev.adjustment;
    }
    rows.set(row.date,row);
   }
   data.history[code]=[...rows.values()].sort((a,b)=>b.date.localeCompare(a.date));
   return fresh;
  }
 });
 if(refresh){
  const run=await withNavBatch(()=>engine.listImpl('auto',p=>progress(p.completed,p.total)));
  for(const item of run.items){
   if(failures.has(item.code))item.error=failures.get(item.code);
   attempts.push(item);
  }
  if(attempts.some(item=>!item.error))data.pricedAt=new Date().toISOString();
 }
 let report;
 if(options){
  const held=new Set((await engine.trayFunds(true)).items.map(i=>i.code));
  const views=engine.snapshotViews('auto',true).map(({view})=>({...view,held:held.has(view.code)}));
  report=before?syncReport(data,views,options,before):await monitor(data,views,options,c=>navs(c,true));
 }
 const panel=await engine.trayFunds(true,true);
 const details=fundDetails(data,engine,panel);
 for(const row of panel.items){
  const item=attempts.find(i=>i.code===row.code);
  row.error=item?.error??null;
  row.note=row.error||row.incomeNote||row.estimateNote||item?.modelError||'';
 }
 if(report?.changes.length){
  const amounts=report.changes.map(({code,date})=>{
   const item=panel.items.find(r=>r.code===code);
   if(!item||item.date===date)return item?.actualIncome;
   // A late NAV may arrive on a closed day. Only its notification uses the earlier date.
   const records=Object.fromEntries(Object.entries(data.records).filter(([k])=>k.startsWith(code+':')));
   const view={...item,date,record:records[code+':'+date],bond:item.fundType==='bond'};
   const today=chinaDate(),series=navSeries(data.history[code],view,Object.values(records),today);
   return incomeRow({item:{code,date},view,position:data.portfolioEntries[code],series,records,today,allowEstimate:false})?.actualIncome;
  }).filter(Number.isFinite);
  if(amounts.length)report.amountText=amounts.length+' 只已确认收益 '+amounts.reduce((a,b)=>a+b,0).toFixed(2)+' 元';
 }
 // The unheld rows are included in funds for the native list and the comparison view.
 const {watchItems,...heldPanel}=panel;
 const result={report,...heldPanel,...details,samePortfolio:local?.revision===data.revision&&!!local?.allCodes===!!data.allCodes,exportedAt:data.exportedAt,pricedAt:data.pricedAt,
  count:attempts.length,failed:attempts.filter(i=>i.error).length};
 const state=await mobileData(data,c=>data.history[c]);
 return {result,state:{...state,monitor:data.monitor,revision:data.revision,exportedAt:data.exportedAt,pricedAt:data.pricedAt}};
}
