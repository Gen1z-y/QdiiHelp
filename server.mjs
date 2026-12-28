import {mobileSync} from './lib/mobile-sync.mjs';
import {mobileData} from './lib/mobile-data.mjs';
import {createFundRefresh} from './lib/fund-refresh.mjs';
import {feederStats} from './lib/cn-feeder.mjs';
import {incomeGroup,incomeGroups} from './lib/tray-income.mjs';
import {money,updateInvestment,makePosition,dailyIncome,assignIncomeDates,incomeThrough,portfolioSummary,navSeries} from './lib/portfolio.mjs';
import {sealedBondReference} from './public/bond-reference-display.js';
import {navObservation,navEstimate,previousNavDate} from './lib/nav-observation.mjs';
import {pendingPublications,marketProgress,publishedPeriod} from './lib/nav-period.mjs';
import {session} from './lib/calendar.mjs';
import {withNavBatch} from './lib/nav-source.mjs';
import {RefreshTasks} from './lib/refresh-tasks.mjs';
import {RefreshInputs} from './lib/refresh-inputs.mjs';
import {FundStatsCache} from './lib/fund-stats-cache.mjs';
import {calendarCoverage} from './lib/calendar-maintenance.mjs';
import {sourceStatus} from './lib/source-status.mjs';
import {officialFxSummary,isOfficialFx} from './lib/official-fx.mjs';
import {forecastHistory} from './lib/forecast-history.mjs';
import {compactArchives,compressMigrationBackup} from './lib/storage-maintenance.mjs';
import {reconstructForecast} from './lib/forecast-backfill.mjs';
import {globalMarkets} from './lib/global-markets.mjs';
import {configureQuoteCache,configureDatabaseQuoteCache} from './lib/quote-cache.mjs';
import {classifyBond} from './lib/bond-classification.mjs';
import {syncHoldings,syncFeeder,holdingsTargetCode,stockHoldingsReport,syncComparison,skipIndexHoldings} from './lib/holdings-sync.mjs';
import {holdingsAnnouncements} from './lib/holdings-announcements.mjs';
import {bondObservation} from './lib/bond-date.mjs';
import {captureEvidence,evidenceStats} from './lib/model-evidence.mjs';
import {publicView} from './lib/load-policy.mjs';
import {clearIndexCache} from './lib/indices.mjs';
import http from 'node:http';
import {gracefulLifecycle} from './lib/graceful-lifecycle.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {invalidateForecasts} from './lib/forecast-policy.mjs';
import {Store} from './lib/store.mjs';
import {PostgresStore} from './lib/postgres-store.mjs';
import {PostgresRuntime} from './lib/postgres-runtime.mjs';
import {PostgresBackups} from './lib/postgres-backups.mjs';
import {databaseConfig} from './lib/database-config.mjs';
import {legacyPath} from './lib/legacy-path.mjs';
import {Backups} from './lib/backups.mjs';
import {holdingsChanged,selectHoldingSnapshot} from './lib/holdings-version.mjs';
import {fetchHistory,buildComparison,savedHistory,configureHistoryStorage} from './lib/history.mjs';
import {navs,holdings,fundProfile,rowWithPrices,mapLimit,clearProviderCache,bondHoldings,configureFxStorage} from './lib/provider.mjs';
import {validDate,chinaDate} from './lib/model.mjs';
import {pruneOldObservations} from './lib/retention.mjs';
import {replaySealedForecasts} from './lib/replay-audit.mjs';
import {bondCheckpoint,checkpointStats} from './lib/bond-checkpoints.mjs';
import {mergeBondHolding} from './lib/bond-disclosure.mjs';
const root=path.dirname(fileURLToPath(import.meta.url));
const usePostgres=process.env.QDII_STORAGE==='postgres'||!process.env.QDII_DATA_FILE;
if(process.env.QDII_STORAGE==='json'&&!process.env.QDII_DATA_FILE)throw Error('旧 JSON 模式必须显式指定工程目录以外的 QDII_DATA_FILE');
const stateFile=process.env.QDII_DATA_FILE??'postgres:qdiihelp';
if(!usePostgres)legacyPath(stateFile);
// compactArchives already parses the manifest; hand it to Store instead of parsing the 20MB file twice more.
let startupManifest;
if(!usePostgres)try{startupManifest=compactArchives(stateFile).raw;compressMigrationBackup(stateFile);}catch(e){console.error('存储整理未完成：'+e.message);}
function removePersonalPositions(data){
 let changed=false;
 for(const key of ['positions','incomeAnchors','incomeRecords','rejectedIncomeRecords','positionImports','ledger']){if(Object.hasOwn(data,key)){delete data[key];changed=true;}}
 return changed;
}
const store=usePostgres?await PostgresStore.open(stateFile,databaseConfig()):new Store(stateFile,{preparsed:startupManifest});
if(usePostgres){store.runtime=await PostgresRuntime.open(databaseConfig());configureDatabaseQuoteCache(store.runtime);}
if(usePostgres)configureHistoryStorage({read:code=>store.historySummary(code),load:code=>store.readHistory(code),range:(code,range)=>store.readHistory(code,range),write:(code,data)=>store.saveHistory(code,data)});
configureFxStorage({read:key=>store.data.fxSnapshots?.[key],write:(key,value)=>{store.data.fxSnapshots??={};store.data.fxSnapshots[key]=value;store.deferSave();}});
if(removePersonalPositions(store.data))store.save();
const historyRoot=process.env.QDII_DATA_FILE?path.dirname(store.file):root;
if(!usePostgres)configureQuoteCache(path.join(path.dirname(store.file),'quote-cache'));
const backups=usePostgres?await PostgresBackups.open(store):new Backups(store);
const policyStats={};
if(invalidateForecasts(store.data,policyStats)){
 if(!usePostgres&&fs.existsSync(store.file))fs.copyFileSync(store.file,store.file+'.before-forecast-fix-'+Date.now()+'.bak');
 store.save();
}else if(policyStats.stamped&&(usePostgres||fs.existsSync(store.file)))store.save();
if(pruneOldObservations(store.data))store.save();
await store.flush?.();
let port=Number(process.env.PORT||8787), origin=`http://127.0.0.1:${port}`;
const inflight=new Map();
let recalculationTask=null;
let holdingsSyncTask=null;
let restoring=false;
let shuttingDown=false,maintenanceTask=null,startupPruneTask=null;
const activeRequests=new Set();
const listTasks=new Set();
const trayRefreshTasks=new Set();
const fxDisplayTasks=new Map();
const fundStatsCache=new FundStatsCache();
function fundRecords(code){store.data.records=fundStatsCache.bind(store.data.records);return fundStatsCache.forFund(code);}
const startedAt=new Date().toISOString(),runtimeErrors=[];
const recordError=message=>{runtimeErrors.unshift({at:new Date().toISOString(),message:String(message).slice(0,500)});runtimeErrors.length=Math.min(runtimeErrors.length,20);};
store.data.refreshRuns??=[];
const refreshTasks=new RefreshTasks({runs:store.data.refreshRuns,work:async({date='auto',group=null,codes=null},progress)=>{const data=await list(date,progress,{group,codes});for(const item of data.items)if(item.error)recordError(item.code+'：'+item.error);return data;},persist:async()=>{await store.save();await store.flush?.();}});
const {stampLatestNav,update,fundPlan,bondDisplayValues,portfolioMetrics,snapshotViews,trayFunds,profileIsBond,listImpl}=createFundRefresh({
 store,inflight,fundRecords,refreshTasks,profileFor,readHistory:usePostgres?store.readHistory.bind(store):null,
 savedHistory:code=>savedHistory(code,historyRoot),decorate,startHistorySync,startFxDisplay,savedDisplayFx,fxDisplayTasks,captureEvidence,navs
});
export function startRefresh(options={},progress=()=>{}){if(shuttingDown||restoring)throw Error('正在关闭或恢复数据，请稍后再试');return refreshTasks.start(options,progress);}
export async function refreshFromTray(progress=()=>{}){
 const task=(async()=>{
 const result=await startRefresh({date:'auto',source:'tray'},progress).promise;
 if(store.saveTimer)await store.save();await store.flush?.();
 return {...result.refreshTask,historyPending:!!historySyncTask,historyErrors:historySyncTask?[]:historySyncState.errors};
 })();trayRefreshTasks.add(task);try{return await task;}finally{trayRefreshTasks.delete(task);}
}
async function recalculate(date,onProgress){
  if(recalculationTask)throw new Error('正在重新计算，请等待本次完成');
  const task=(async()=>{
    await Promise.allSettled([...listTasks,...inflight.values()].filter(Boolean));
    await Promise.all([clearProviderCache(),clearIndexCache()]);
    const result=await list(date,onProgress,{force:true});
    return {...result,recalculated:true,summary:{estimated:result.items.filter(f=>Number.isFinite(f.navEstimate?.return)).length,actual:result.items.filter(f=>f.record?.actual).length,unavailable:result.items.filter(f=>!f.record?.actual&&!Number.isFinite(f.navEstimate?.return)&&!(f.bond&&Number.isFinite(f.bondReference?.return))).length}};
  })();
  recalculationTask=task;try{return await task;}finally{recalculationTask=null;}
}
function checkCode(code){if(!/^\d{6}$/.test(code))throw new Error('请输入6位基金代码');return code;}
function checkDate(date){if(!validDate(date)||date>chinaDate()||Date.now()-Date.parse(date)>100*86400000)throw new Error('请选择最近100天内且不晚于今天的净值日期');return date;}
function stats(code,historyRows,targetDate,validation=false) {
  fundRecords(code);return fundStatsCache.get(code,{historyRows,targetDate,historyDays:100000,validation});
}
async function profileFor(code,force=false,check=()=>{}){
 const saved=store.data.profiles?.[code];
 if(!force&&saved&&Date.now()-Date.parse(saved.fetchedAt)<3600000)return saved.profile;
 const profile=await fundProfile(code,{force,check});check();store.data.profiles??={};store.data.profiles[code]={profile,fetchedAt:new Date().toISOString()};return profile;
}
// Independent USD/CNY daily reference; each fund validates its own valuation FX.
async function fxSummary(date){
 return officialFxSummary(date);
}
function savedDisplayFx(date){const fx=store.data.fxDisplay?.[date];return isOfficialFx(fx)||fx?.error?fx:null;}
function startFxDisplay(date){
 if(fxDisplayTasks.has(date))return fxDisplayTasks.get(date);
 const task=fxSummary(date).catch(e=>{const saved=savedDisplayFx(date);return isOfficialFx(saved)?{...saved,updateError:e.message}:{date,error:'官方汇率暂不可用：'+e.message,savedAt:new Date().toISOString()};}).then(fx=>{store.data.fxDisplay??={};store.data.fxDisplay[date]=fx;store.deferSave();return fx;}).finally(()=>fxDisplayTasks.delete(date));
 fxDisplayTasks.set(date,task);return task;
}
function decorate(view,history,target,classificationDate=target){
 const ownRecords=fundRecords(view.code);
 const targetCode=holdingsTargetCode(view.code);
 const snapshot=store.data.holdingsSnapshots?.[view.code];
 if(targetCode&&snapshot?.targetCode===targetCode)view={...view,latestHoldings:snapshot};
 const item={...publicView(view),latestNav:stampLatestNav(view.code,view.latestNav),group:store.data.fundGroups?.[view.code]??'watch',lastSync:store.data.lastHoldingsSync?.items?.find(r=>r.code===view.code)?.status??null,stats:stats(view.code,history.rows,target),history:{count:history.totalCount??history.rows.length,fetchedAt:history.fetchedAt,source:history.source,stale:!!history.stale,error:history.error},bondReference:null};
 if(targetCode){
  item.holdingsTargetCode=targetCode;
  item.feederStats=feederStats(view.code,ownRecords,view.date);
  if(view.record?.forecastRevisionReason==='etf-nav')item.firstFeederReturn=view.record.originalForecast?.model?.return;
 }
 if(view.bond){
  item.bondClass=classifyBond(view.name,store.data.bondHoldingsSnapshots?.[view.code]??view.bondHoldings,classificationDate);
  Object.assign(item,bondDisplayValues(view,target,ownRecords));
  item.bondCheckpointStats=checkpointStats(ownRecords,target);
  item.bondReferenceHistory=Object.entries(ownRecords).flatMap(([key,record])=>{
   const date=key.slice(7);
   const reference=date<=view.date?sealedBondReference(record,date):null;
   if(!reference||Number.isFinite(navEstimate({date,record}).return))return [];
   return [{...reference,date,actual:publishedPeriod(record.actual).return}];
  }).sort((a,b)=>b.date.localeCompare(a.date)).slice(0,30);
 }
 item.recentObservations=Object.entries(ownRecords).filter(([key,r])=>key.slice(7)<view.date&&!session(key.slice(7),'CN').closed&&(r.forecast||r.actual))
  .sort(([a],[b])=>b.localeCompare(a)).slice(0,5).map(([key,r])=>({date:key.slice(7),estimate:navEstimate({date:key.slice(7),record:r}),actual:r.actual?.dailyReturn??null,actualSeenAt:r.firstActualSeenAt??null}));
 item.forecastHistory=forecastHistory(ownRecords,view.code);item.navEstimate=navEstimate(item);
 item.pendingPublications=pendingPublications(view.code,ownRecords,view.date);
 item.marketProgress=marketProgress(item);
 item.stages=Object.values(ownRecords).flatMap(r=>r.stages??[]).filter(s=>s.date<=view.date)
  .sort((a,b)=>b.date.localeCompare(a.date)).slice(0,120);
 item.officialPeriod=publishedPeriod(view.record?.actual);
 const periodFrom=item.navEstimate.from??previousNavDate(view.date),periodTo=item.navEstimate.asOf??view.date;
 const fxKey=`USD:${periodFrom}:${periodTo}`;
 const shown=store.data.fxSnapshots?.[fxKey];
 const cachedFx=store.data.fxDisplay?.[view.date];
 item.valuationFx=shown??(periodFrom===previousNavDate(view.date)&&periodTo===view.date&&cachedFx&&!cachedFx.error?{return:cachedFx.dailyReturn,base:{date:cachedFx.previousDate,close:cachedFx.previousClose},target:{date:cachedFx.closeDate,close:cachedFx.close},source:cachedFx.source}:null);
 const recordedForecast=view.record?.forecast??view.record?.partialForecast;
 const historicalFx=recordedForecast?.fx??recordedForecast?.rows?.find(r=>r.currency==='USD')?.fx;
 item.forecastFxDiffers=!!(historicalFx&&item.valuationFx&&(historicalFx.source!==item.valuationFx.source||Math.abs(historicalFx.return-item.valuationFx.return)>1e-12));
 item.forecastHistory=item.forecastHistory.filter(r=>!session(r.date,'CN').closed).map(r=>{const estimate=navEstimate({date:r.date,record:store.data.records[view.code+':'+r.date]});return {...r,value:estimate.partial?null:estimate.return};});
 item.stats={...item.stats,pairs:item.stats.pairs.filter(r=>!session(r.date,'CN').closed||Number.isFinite(r.actual)).map(r=>{const estimate=navEstimate({date:r.date,record:store.data.records[view.code+':'+r.date]});return {...r,forecast:estimate.partial?null:estimate.return};})};return item;
}
async function snapshot(date){
 if(usePostgres)await Promise.all(store.data.watchlist.map(code=>store.readHistory(code,{recent:true})));
 const items=snapshotViews(date).map(({view,fromSaved,requestedDate})=>{
  const history=savedHistory(view.code,historyRoot)??{rows:[]};
  return {...decorate(view,history,view.date,date==='auto'?chinaDate():date),...(date==='auto'&&view.bond?{domesticClosure:bondObservation(chinaDate(),view.latestNav?.date).closure}:{}),fromSaved,requestedDate};
 });
 return {date,items,serverTime:new Date().toISOString(),cached:true,fx:savedDisplayFx(date==='auto'?navObservation():date)};
}
// Personal balances stay out of public fund views, default tray responses.
async function portfolioRows(){
 const {watchlist,portfolioEntries={}}=store.data;
 const history=new Map();
 await mapLimit(watchlist,async code=>{
  const p=portfolioEntries[code];
  const h=usePostgres?await store.readHistory(code,p?{from:p.openingFrom??p.date}:{recent:true}):savedHistory(code,historyRoot);
  history.set(code,h?.rows??[]);
 },4);
 const now=new Date(),today=chinaDate(now);
 const savedViews=Object.values(store.data.lastView);
 const items=snapshotViews('auto',true).map(({view})=>{
  const {code,name}=view,position=portfolioEntries[code],records=fundRecords(code);
  const series=navSeries(history.get(code)??[],view,Object.values(records),today);
  const latest=series[0];
  const item={code,name,held:store.data.fundGroups?.[code]==='held',position,
   nav:latest?{date:latest.date,value:latest.value,cumulativeNav:latest.cumulativeNav}:null};
  if(!position)return item;
  item.incomeGroup=incomeGroup(view);
  Object.assign(item,portfolioMetrics(view,position,series,records,now,today));
  item.days=dailyIncome(item,series,store.data.fundValuationRules?.[code]);
  assignIncomeDates(item,records,series,savedViews,today);
  return item;
 });
 for(const [code,position] of Object.entries(portfolioEntries)){
  if(!watchlist.includes(code))items.push({code,name:position.name,position,result:{warning:'已移出基金列表，请重新添加或清除记录'}});
 }
 const recorded=items.filter(i=>i.result);
 const summarize=rows=>portfolioSummary(rows.map(i=>i.result));
 const breakdown=incomeGroups(recorded).map(({name,group})=>({name,...summarize(group)})).filter(s=>s.count);
 return {today,items,summary:summarize(recorded),breakdown,incomeDateBasis:'us-first-seen'};
}

let savingPosition=false;
async function changePosition(input,remove){
 if(savingPosition)throw Error('正在保存持仓，请稍后再试');
 savingPosition=true;
 try{
  const code=checkCode(input.code);
  if(typeof code!=='string')throw Error('基金代码无效');
  const before=store.data.portfolioEntries??{};
  if((before[code]?.id??null)!==input.id)throw Error('持仓已在其他页面修改，请重新读取');
  const next={...before};
  if(remove){
   if(!before[code])throw Error('未找到持仓记录');
   delete next[code];
  }else{
   const {items,today}=await portfolioRows();
   const item=items.find(row=>row.code===code);
   if(!item||!store.data.watchlist.includes(code))throw Error('请先将基金添加到列表');
   if(input.action){
    next[code]=updateInvestment(input,item,today);
   }else{
    const inTransit=item.investment?.inTransit??0;
    if(inTransit&&input.inTransit!==inTransit)throw Error('在途金额已更新，请重新读取持仓');
    const confirmed=inTransit&&typeof input.amount==='number'?{...input,amount:money(input.amount-inTransit)}:input;
    const position={...makePosition(confirmed,item.nav),name:item.name};
    if(item.position?.calendarStatement)position.calendarStatement=item.position.calendarStatement;
    const history=incomeThrough(item,position.date);
    if(history.length)position.incomeHistory=history;
    // Calibration subsumes all purchases through the new baseline, retaining future terms.
    if(item.position?.plans){
     position.plans=item.position.plans.filter(p=>!p.end||p.end>position.date);
     position.skipped=item.position.skipped?.filter(date=>date>position.date)??[];
     if(item.position.prepaidDates)position.prepaidDates=item.position.prepaidDates.filter(date=>date>position.date);
    }
    next[code]=position;
   }
  }
  store.data.portfolioEntries=next;
  try{await store.save();}catch(e){store.data.portfolioEntries=before;throw e;}
 }finally{savingPosition=false;}
}

async function list(...args){
 if(holdingsSyncTask)await holdingsSyncTask;
 if(recalculationTask&&!args[2]?.force)await recalculationTask;
 const task=withNavBatch(()=>listImpl(...args));listTasks.add(task);try{return await task;}finally{listTasks.delete(task);}
}
let historySyncTask=null;
const historySyncQueue=new Set(),historySyncScheduled=new Set();
let historySyncState={running:false,completed:0,total:0,errors:[]};
function startHistorySync(codes){
 if(!historySyncTask){historySyncScheduled.clear();historySyncState={running:false,completed:0,total:0,errors:[]};}
 for(const code of codes)if(!historySyncScheduled.has(code)){historySyncScheduled.add(code);historySyncQueue.add(code);historySyncState.total++;}
 if(historySyncTask||!historySyncQueue.size)return;
 historySyncState.running=true;
 historySyncTask=(async()=>{
  while(historySyncQueue.size){
   const batch=[...historySyncQueue];historySyncQueue.clear();
   await mapLimit(batch,async code=>{try{
    const latestDate=Object.values(store.data.lastView).filter(v=>v.code===code).map(v=>v.latestNav?.date).filter(Boolean).sort().at(-1);
    const result=await fetchHistory(code,historyRoot,{latestDate});if(result.error)historySyncState.errors.push(code+'：'+result.error);
   }catch(e){historySyncState.errors.push(code+'：'+e.message);}finally{historySyncState.completed++;}},4);
  }
 })().finally(()=>{historySyncState.running=false;historySyncTask=null;if(historySyncQueue.size)startHistorySync([...historySyncQueue]);});
}
// Daily disclosure check: keeps holdings fresh without touching saved results.
function maybeAutoHoldingsSync(){
 if(shuttingDown||holdingsSyncTask||recalculationTask||restoring||listTasks.size||inflight.size||activeRequests.size||backups.task)return;
 // Only after the user has synced once manually: auto-check continues an
 // established habit instead of surprising a fresh install (or a test fixture).
 if(!store.data.lastHoldingsSync)return;
 const last=Date.parse(store.data.lastHoldingsSync?.serverTime??'')||0;
 if(Date.now()-last<20*3600000)return;
 holdingsSyncTask=syncHoldings(store)
  .then(report=>{console.log(`自动持仓检查完成：更新 ${report.summary.updated} 只，无新披露 ${report.summary.unchanged} 只，失败 ${report.summary.failed} 只，不适用 ${report.summary.unsupported} 只`);return report;})
  .catch(e=>{console.error('自动持仓检查失败：'+e.message);return null;})
  .finally(()=>{holdingsSyncTask=null;});
}
const send=async(res,status,data)=>{try{if(store.saveTimer)await store.save();await store.flush?.();}catch(e){status=503;data={error:'数据库保存失败：'+e.message};}res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data));};
async function streamFunds(res,operation,initial=null){
 res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
 const emit=(type,data)=>{if(!res.destroyed)res.write(JSON.stringify({type,...data})+'\n');};
 emit('progress',{completed:0,total:null});
 if(initial)emit('snapshot',{data:initial});
 try{const data=await operation(progress=>emit('progress',progress));await store.flush?.();emit('result',{data});}
 catch(e){recordError(e.message);emit('error',{error:e.message});}finally{res.end();}
}

async function body(req,limit=2048) {let raw='';for await(const c of req){raw+=c;if(raw.length>limit)throw new Error('请求过大');}return JSON.parse(raw||'{}');}
const mobile=mobileSync({
 file:path.join(usePostgres?path.join(root,'config'):historyRoot,'mobile.local.bin'),
 busy:()=>shuttingDown||restoring||!!(store.saveTimer||holdingsSyncTask||recalculationTask||listTasks.size||historySyncTask||refreshTasks.pending().length),
 async snapshot(){
  await store.flush?.();
  if(usePostgres)await mapLimit(store.data.watchlist,code=>store.readHistory(code,{recent:true}),4);
  const targets=new Map(snapshotViews('auto',true).map(({view})=>[view.code,view.date]));
  return mobileData(store.data,
   code=>usePostgres?store.readHistory(code):savedHistory(code,historyRoot),
   (code,rows)=>stats(code,savedHistory(code,historyRoot)?.rows??rows,targets.get(code)));
 }
});
let mobileStamp;
const mobileTimer=setInterval(async()=>{
 const status=mobile.status();
 if(!status.enabled||status.uploading)return;
 const stamp=store.lastSavedAt;
 if(!status.error&&status.uploaded&&mobileStamp===stamp)return;
 const task=mobile.sync();
 if(task&&await task)mobileStamp=stamp;
},10000).unref();
function stopMobile(){clearInterval(mobileTimer);mobile.close();}

async function handleRequest(req,res){
  try{
    if(req.headers.host!==`127.0.0.1:${port}` && req.headers.host!==`localhost:${port}`){send(res,403,{error:'仅允许本机访问'});return;}
    const url=new URL(req.url,origin);
    if(url.pathname==='/api/mobile'){
     if(req.method!=='POST'||req.headers.origin!=='http://'+req.headers.host||req.headers['content-type']!=='application/json')
      return send(res,403,{error:'请在本机页面操作'});
     const input=await body(req,4096);
     switch(input.action){
      case 'status':break;
      case 'pair':return send(res,200,mobile.pair());
      case 'disable':mobile.disable();break;
      case 'configure':mobile.configure(input);break;
      case 'upload':await mobile.sync(true);break;
      default:return send(res,400,{error:'未知同步操作'});
     }
     return send(res,200,mobile.status());
    }
    if(url.pathname==='/api/runtime'&&req.method==='GET')return send(res,200,{version:'2026.10.15-speed',startedAt,now:new Date().toISOString(),...runtimeStatus(),storage:store.backend??'json',lastSavedAt:store.lastSavedAt??null,saveError:store.lastError?.message??store.runtime?.error?.message??null,historySync:historySyncState,refreshes:refreshTasks.list().slice(0,5),calendars:calendarCoverage(),sources:sourceStatus(Object.values(store.data.lastView)),errors:runtimeErrors,memory:{heapUsed:process.memoryUsage().heapUsed,rss:process.memoryUsage().rss},historyCache:{fullFunds:store.history?.size??0,summaryFunds:store.historyRecent?.size??0}});
    if(url.pathname==='/api/refresh'&&req.method==='GET')return send(res,200,{runs:url.searchParams.get('brief')==='1'?refreshTasks.list().slice(0,5).map(r=>({...r,items:r.items.filter(item=>item.error),brief:true})):refreshTasks.list()});
    const refreshRoute=/^\/api\/refresh\/([^/]+)(\/retry)?$/.exec(url.pathname);
    if(refreshRoute&&req.method==='GET'&&!refreshRoute[2]){
     const run=refreshTasks.get(refreshRoute[1]);
     if(!run)return send(res,404,{error:'刷新记录不存在'});
     if(url.searchParams.has('after')){
      const after=Number(url.searchParams.get('after'));
      if(!Number.isSafeInteger(after)||after<0)return send(res,400,{error:'无效的刷新进度'});
      return send(res,200,{id:run.id,status:run.status,completedItems:refreshTasks.completedItems(run.id,after)});
     }
     return send(res,200,run);
    }
    if(url.pathname==='/api/history-sync'&&req.method==='GET'){const date=navObservation();return send(res,200,{...historySyncState,fx:savedDisplayFx(date),fxUpdating:fxDisplayTasks.has(date)});}
    if(url.pathname==='/api/global-markets' && req.method==='GET'){
      const force=url.searchParams.get('refresh')==='1';
      if(url.searchParams.get('stream')==='1')return await streamFunds(res,progress=>globalMarkets(force,progress));
      return send(res,200,await globalMarkets(force));
    }
    if(url.pathname==='/api/history' && req.method==='GET'){
      const codes=[...new Set((url.searchParams.get('codes')||store.data.watchlist.slice(0,8).join(',')).split(',').filter(Boolean))];
      if(codes.length<1||codes.length>8)throw new Error('请选择1–8只基金');codes.forEach(checkCode);
      const days=Number(url.searchParams.get('days')||90);if(![0,30,90,180,365,1095,1825].includes(days))throw new Error('不支持的时间范围');
      const all=await mapLimit(codes,async code=>{
        const from=days>0&&url.searchParams.get('format')!=='detail'?new Date(Date.parse(chinaDate())-days*86400000).toISOString().slice(0,10):null;
        const h=await fetchHistory(code,historyRoot,{force:url.searchParams.get('refresh')==='1',from,to:from?chinaDate():null});
        const last=Object.values(store.data.lastView).find(v=>v.code===code);
        return {...h,name:last?.name??code};
      },2);
      if(url.searchParams.get('format')==='detail'){if(codes.length!==1)throw Error('详情只支持一只基金');const validation=url.searchParams.get('validation')==='1';return send(res,200,{...all[0],stats:stats(codes[0],all[0].rows,null,validation),...(validation?{evidenceStats:evidenceStats(fundRecords(codes[0]),codes[0])}:{})});}
      return send(res,200,buildComparison(all,days));
    }
    if(!['GET','HEAD'].includes(req.method) && req.headers.origin && ![origin,`http://localhost:${port}`].includes(req.headers.origin)){send(res,403,{error:'拒绝跨站修改'});return;}
    if(url.pathname==='/api/portfolio'){
      if(req.method==='GET')return send(res,200,await portfolioRows());
      if(req.method==='PUT'||req.method==='DELETE'){
       await changePosition(await body(req),req.method==='DELETE');
       return send(res,200,{ok:true});
      }
    }
    if(url.pathname==='/api/refresh'&&req.method==='POST'){
     const {group=null}=await body(req);if(group&&!['held','watch','bond'].includes(group))throw Error('无效的基金分组');
     const task=startRefresh({date:'auto',group,source:'page'});return send(res,202,task.report);
    }
    if(refreshRoute?.[2]&&req.method==='POST'){const task=refreshTasks.retry(refreshRoute[1]);return send(res,202,task.report);}
    if(url.pathname==='/api/backups'&&req.method==='GET')return send(res,200,{items:backups.list(),error:backups.lastError});
    if(url.pathname==='/api/backups'&&req.method==='POST')return send(res,200,await backups.create());
    if(url.pathname==='/api/backups/inspect'&&req.method==='POST'){const {id}=await body(req);return send(res,200,await backups.inspect(id));}
    if(url.pathname==='/api/backups/restore'&&req.method==='POST'){
      const {id,confirmed}=await body(req);if(confirmed!==true)throw new Error('请先核对备份并确认恢复');
      if(restoring)throw new Error('正在恢复，请稍候');
      restoring=true;
      try{
        await Promise.allSettled([...activeRequests].filter(r=>r.res!==res).map(r=>r.task));
        await Promise.allSettled([mobile.pending(),holdingsSyncTask,recalculationTask,historySyncTask,...fxDisplayTasks.values(),...listTasks,...refreshTasks.pending(),...inflight.values()].filter(Boolean));
        const data=await backups.read(id);
        const safety=await backups.create('before-restore');
        removePersonalPositions(data);
        if(!usePostgres)delete data.$backupHistory;
        await store.replace(data);
        store.data.refreshRuns??=[];refreshTasks.reset(store.data.refreshRuns);
        await Promise.all([clearProviderCache(),clearIndexCache()]);
        return send(res,200,{ok:true,safetyBackup:safety.id});
      }finally{restoring=false;}
    }
    if(url.pathname==='/api/forecasts/backfill'&&req.method==='POST'){
      const {code,dates}=await body(req);checkCode(code);
      if(!store.data.watchlist.includes(code)||!Array.isArray(dates)||!dates.length||dates.length>10)throw new Error('请选择已有基金的 1–10 个历史日期');
      dates.forEach(checkDate);
      const profile=await profileFor(code);
      if(profile.bond||/联接|指数/.test(profile.name)||profile.allocation?.stock===0)throw new Error('该基金不支持股票持仓补算');
      const holding=store.data.holdingsSnapshots?.[code]??await holdings(code),nav=await navs(code,true),results=[];
      for(const date of [...new Set(dates)]){
        const key=code+':'+date;
        if(Number.isFinite(store.data.records[key]?.forecast?.model?.dailyReturn)){results.push({date,status:'已有预估，保留原记录'});continue;}
        try{
          const reconstruction=await reconstructForecast({date,name:profile.name,holdings:holding,nav,rowWithPrices});
          const record=store.data.records[key]??={};record.reconstruction=reconstruction;
          results.push({date,status:'已补算',...reconstruction});
        }catch(e){results.push({date,status:'补算失败',error:e.message});}
      }
      store.save();return send(res,200,{code,results});
    }
    if(url.pathname==='/api/fund-profile' && req.method==='GET')return send(res,200,await fundProfile(checkCode(url.searchParams.get('code')||'')));
    if(url.pathname==='/api/holdings/announcements' && req.method==='GET'){
      const code=checkCode(url.searchParams.get('code')||'');
      const dates=[url.searchParams.get('date'),url.searchParams.get('previousDate')].filter(Boolean);
      if(!dates.length||dates.some(d=>!validDate(d)))return send(res,400,{error:'披露日期无效'});
      return send(res,200,await holdingsAnnouncements(code,dates));
    }
    if(url.pathname==='/api/holdings/sync' && req.method==='GET')return send(res,200,stockHoldingsReport(store.data.lastHoldingsSync,store.data));
    if(url.pathname==='/api/holdings/sync-one'&&req.method==='POST'){
      if(holdingsSyncTask||recalculationTask)throw new Error('正在更新或计算，请等待本次完成');
      const {code,stream=false}=await body(req);checkCode(code);
      if(!store.data.watchlist.includes(code))throw new Error('基金不在列表中，无法同步');
      const operation=async onProgress=>{
      if(holdingsSyncTask||recalculationTask)throw Error('正在更新或计算，请等待本次完成');
      const task=(async()=>{
      const stage=text=>onProgress({code,stage:text,completed:0,total:1});
      stage('等待正在执行的更新完成');
      await Promise.allSettled([...listTasks,...inflight.values()].filter(Boolean));
      stage('获取基金资料');
      const profile=await profileFor(code,true).catch(()=>null);
      const name=profile?.name??store.data.profiles?.[code]?.profile?.name??code;
      const viewHolding=Object.values(store.data.lastView).filter(v=>v.code===code&&v.latestHoldings?.asOf).map(v=>v.latestHoldings).sort((a,b)=>b.asOf.localeCompare(a.asOf))[0];
      const storedHolding=store.data.holdingsSnapshots?.[code];
      const previous=profile?.bond?store.data.bondHoldingsSnapshots?.[code]:(storedHolding&&(!viewHolding||storedHolding.asOf>=viewHolding.asOf)?storedHolding:viewHolding);
      let sync;
      if(!profile)sync={code,name,status:'failed',previousDate:previous?.asOf??null,date:null,count:0,message:'未能获取基金资料'};
      else if(skipIndexHoldings(profile,code))sync={code,name,status:'unsupported',previousDate:null,date:null,count:0,message:'指数及ETF联接基金无披露持仓可同步'};
      else try{
        if(holdingsTargetCode(code))sync=await syncFeeder(store,code,name,previous,holdings,stage);
        else if(profile.bond){
          stage('获取披露债券持仓');
          const latest=await bondHoldings(code,{force:true});
          if(!/^\d{4}-\d{2}-\d{2}$/.test(latest.asOf)||!latest.rows?.length)throw new Error('未获取到有效披露债券持仓');
          selectHoldingSnapshot(previous,latest);
          const changed=holdingsChanged(previous,latest);
          store.data.bondHoldingsSnapshots??={};store.data.bondHoldingsSnapshots[code]={...mergeBondHolding(previous,latest),fetchedAt:new Date().toISOString()};
          sync={code,name,bond:true,status:changed?'updated':'unchanged',previousDate:previous?.asOf??null,date:latest.asOf,count:latest.rows.length,bonds:latest.rows.map(r=>({name:r.name,code:r.code,weight:r.weight})),message:changed?'已更新披露债券持仓':'已是数据源最新披露债券持仓'};
        }else{
          const remote=await holdings(code,{force:true,onStage:stage});
          const saved=previous;
          const choice=selectHoldingSnapshot(saved,remote),chosen=choice.holding;
          if(!/^\d{4}-\d{2}-\d{2}$/.test(chosen.asOf)||!chosen.rows?.length)throw new Error('未获取到有效披露持仓');
          const changed=holdingsChanged(saved,chosen);
          store.data.holdingsSnapshots??={};store.data.holdingsSnapshots[code]={...chosen,fetchedAt:new Date().toISOString(),source:'东方财富 · 基金披露股票持仓'};
          sync={code,name,status:changed?'updated':'unchanged',previousDate:saved?.asOf??null,date:chosen.asOf,count:chosen.rows.length,message:(changed?'已更新':'已是数据源最新披露')+(choice.warning?'；'+choice.warning:chosen.expansionError?'；只取得重仓股，完整明细获取失败：'+chosen.expansionError:'')};
        }
      }catch(e){sync={code,name,status:'failed',previousDate:previous?.asOf??null,date:previous?.asOf??null,count:previous?.rows?.length??0,message:e.message};}
      let item=null;
      try{
        stage('持仓处理完成，正在刷新该基金估算');
        const inputs=new RefreshInputs();
        const nav=await inputs.nav(code,()=>navs(code,true)).catch(()=>null);
        const known=Object.values(store.data.lastView).filter(v=>v.code===code).sort((x,y)=>(y.checkedAt??'').localeCompare(x.checkedAt??''))[0];
        const plan=profile?.bond?null:fundPlan(code,nav);
        const target=profile?.bond?bondObservation(chinaDate(),nav?.[0]?.date??known?.latestNav?.date).date:plan.target;
        const view=await update(code,target,{force:true,preserveHistory:true,syncHoldingsForecast:['updated','unchanged'].includes(sync.status),onStage:stage,inputs,plan,asOf:profile?.bond?target:plan.asOf});
        item=decorate(view,savedHistory(code,historyRoot)??{rows:[]},target,chinaDate());
        sync.calculationMessage=item.record?.actual?'实际已公布，保留历史净值与预测':item.error||item.modelError||(item.holdingsReestimated?'已按最新持仓重算预估':'预估处理完成');
      }catch(e){sync.message=(sync.message?sync.message+'；':'')+'估算刷新失败：'+e.message;}
      const latest=profile?.bond?store.data.bondHoldingsSnapshots?.[code]:store.data.holdingsSnapshots?.[code];
      Object.assign(sync,syncComparison(previous,latest?.asOf===sync.date?latest:previous));
      sync=stockHoldingsReport({items:[sync]},store.data).items[0]??sync;
      store.data.lastHoldingsSync??={items:[],summary:{},serverTime:sync.syncedAt};
      if(store.data.lastHoldingsSync){
        const report=store.data.lastHoldingsSync,index=report.items.findIndex(r=>r.code===code);
        for(const row of report.items)row.syncedAt??=report.serverTime;
        if(index>=0)report.items[index]={...report.items[index],...sync};else report.items.push(sync);
        report.serverTime=sync.syncedAt;
        report.summary=Object.fromEntries(['updated','unchanged','failed','unsupported'].map(status=>[status,report.items.filter(r=>r.status===status).length]));
      }
      store.save();
      onProgress({code,completed:1,total:1,stage:sync.status==='failed'?'同步失败，已保留旧持仓':'处理完成'});
      return {sync,item};
      })();holdingsSyncTask=task;
      try{return await task;}finally{if(holdingsSyncTask===task)holdingsSyncTask=null;}
      };
      if(stream)return await streamFunds(res,operation);
      return send(res,200,await operation(()=>{}));
    }
    if(url.pathname==='/api/holdings/sync' && req.method==='POST'){
      if(holdingsSyncTask||recalculationTask)throw new Error('正在更新或计算，请等待本次完成');
      const {stream=false,date='auto'}=await body(req),target=date==='auto'?'auto':checkDate(date);
      const operation=async progress=>{
        if(holdingsSyncTask||recalculationTask)throw new Error('正在更新或计算，请等待本次完成');
        const task=(async()=>{
          await Promise.allSettled([...listTasks,...inflight.values()].filter(Boolean));
          await Promise.all([clearProviderCache(),clearIndexCache()]);
          const report=await syncHoldings(store,p=>progress({...p,phase:'holdings'}));
          // Call the implementation directly: list() waits for this holdings task.
          // Refresh every fund, including unchanged holdings, bonds and indices.
          const holdingsForecastCodes=new Set(report.items.filter(r=>['updated','unchanged'].includes(r.status)).map(r=>r.code));
          const data=await listImpl(target,p=>progress({...p,phase:'recalculate'}),{force:true,preserveHistory:true,holdingsForecastCodes});
          for(const row of report.items){
            const view=data.items.find(f=>f.code===row.code);
            row.recalculation=view?.record?.actual?'published':Number.isFinite(target==='auto'?view?.navEstimate?.return:view?.record?.forecast?.model?.return)?'updated':'unavailable';
            row.calculationMessage=view?.record?.actual?'实际已公布，保留历史净值与预测':view?.error||view?.modelError||(row.recalculation==='unavailable'?'暂无有效预估':view?.holdingsReestimated?'已按最新持仓重算预估':view?.record?.sealedAt?'已保留收盘封存预估':'预估已更新');
          }
          report.recalculation=Object.fromEntries(['updated','published','unavailable'].map(s=>[s,report.items.filter(r=>r.recalculation===s).length]));
          report.refreshSummary={total:data.items.length,estimated:data.items.filter(f=>Number.isFinite(f.navEstimate?.return)).length,actual:data.items.filter(f=>f.record?.actual).length,unavailable:data.items.filter(f=>!f.record?.actual&&!Number.isFinite(f.navEstimate?.return)&&!(f.bond&&Number.isFinite(f.bondReference?.return))).length};
          report.targetDate=target;report.completedAt=new Date().toISOString();store.save();
          return {...stockHoldingsReport(report,store.data),data};
        })();holdingsSyncTask=task;
        try{return await task;}finally{holdingsSyncTask=null;}
      };
      if(stream)return await streamFunds(res,operation);return send(res,200,await operation(()=>{}));
    }
    if(url.pathname==='/api/tray/funds'&&req.method==='GET')return send(res,200,await trayFunds(url.searchParams.get('income')==='1',url.searchParams.get('watch')==='1'));
    if(url.pathname==='/api/funds' && req.method==='GET'){const group=url.searchParams.get('group');if(group&&!['held','watch','bond'].includes(group))return send(res,400,{error:'无效的基金分组'});const date=url.searchParams.get('date')||'auto',target=date==='auto'?'auto':checkDate(date);if(url.searchParams.get('cached')==='1')return send(res,200,await snapshot(target));if(url.searchParams.get('stream')==='1')return await streamFunds(res,progress=>startRefresh({date:target,group,source:'page'},progress).promise,await snapshot(target));return send(res,200,await startRefresh({date:target,group,source:'page'}).promise);}
    if(url.pathname==='/api/recalculate' && req.method==='POST'){
      if(holdingsSyncTask)throw new Error('正在更新基金持仓，请等待完成');
      const {date='auto',stream=false}=await body(req),target=date==='auto'?'auto':checkDate(date);if(stream)return await streamFunds(res,progress=>recalculate(target,progress));return send(res,200,await recalculate(target));
    }
    if(url.pathname==='/api/order' && req.method==='PUT'){const {codes}=await body(req);store.reorder(codes);return send(res,200,{codes:store.data.watchlist});}
    if(url.pathname==='/api/funds' && req.method==='POST'){
      const {code,group}=await body(req);checkCode(code);
      if(!['held','watch'].includes(group))throw new Error('请选择加入自选或持有');
      if(store.data.watchlist.length>=60&&!store.data.watchlist.includes(code))throw new Error('最多保存60只基金');
      await Promise.all([navs(code),fundProfile(code)]);store.add(code,group);return send(res,200,{ok:true,group});
    }
    const match=url.pathname.match(/^\/api\/funds\/(\d{6})$/);
    if(match && req.method==='DELETE'){store.remove(match[1]);return send(res,200,{ok:true});}
    if(url.pathname==='/api/health')return send(res,200,{ok:true,app:'qdii-help',storageVersion:usePostgres?4:3,storage:store.backend??'json',build:usePostgres?'postgres-v1':'shared-storage-v3',date:navObservation()});
    const files={'/mobile.js':'mobile.js','/':'index.html','/request.js':'request.js','/estimation-rules.mjs':'../lib/estimation-rules.mjs','/global-markets.js':'global-markets.js','/holdings-ui.js':'holdings-ui.js','/app.js':'app.js','/portfolio.js':'portfolio.js','/income-calendar.js':'income-calendar.js','/forecast-chart.js':'forecast-chart.js','/forecast-details.js':'forecast-details.js','/bond-reference-display.js':'bond-reference-display.js','/history.js':'history.js','/inputs.js':'inputs.js','/style.css':'style.css'};
    if(req.method!=='GET'||!files[url.pathname])return send(res,404,{error:'页面不存在'});
    const name=files[url.pathname];res.writeHead(200,{'Content-Type':name.endsWith('.html')?'text/html; charset=utf-8':name.endsWith('.css')?'text/css; charset=utf-8':'text/javascript; charset=utf-8','Cache-Control':'no-cache','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'"});
    res.end(fs.readFileSync(path.join(root,'public',name)));
  }catch(e){recordError(e.message);send(res,400,{error:e.message});}
}
export const server=http.createServer((req,res)=>{
 if(shuttingDown){res.writeHead(503,{'Content-Type':'application/json; charset=utf-8','Connection':'close'});res.end(JSON.stringify({error:'程序正在关闭，请稍后重试'}));return;}
 if(restoring){send(res,503,{error:'正在恢复备份，请稍后重试'});return;}
 const entry={res,passive:req.method==='GET'&&(/^(\/api\/(runtime|health|history-sync|refresh))(?:[/?]|$)/.test(req.url)||req.url.includes('cached=1'))};activeRequests.add(entry);
 entry.task=handleRequest(req,res).finally(()=>activeRequests.delete(entry));
});
export const serverReady=new Promise((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});
serverReady.catch(()=>{});
server.listen(port,'127.0.0.1',()=>{
 port=server.address().port;origin=`http://127.0.0.1:${port}`;
 startupPruneTask=Promise.resolve(backups.prune()).catch(e=>console.error('备份保留上限检查失败：'+e.message)).finally(()=>{startupPruneTask=null;});
 console.log(`QdiiHelp 已启动：${origin}\n数据存储：${usePostgres?'PostgreSQL · qdiihelp':store.file}\n债基分时采样：${sampleBonds?'开启':'关闭'}。`);

});
server.on('error',e=>{console.error(e.code==='EADDRINUSE'?`端口${port}已占用，请打开现有页面或设置 PORT。`:e);process.exitCode=1;});
// Use the normal supervised refresh queue, including its shutdown/restore guards.
// No backfilling after sleep. A busy instance can retry within the five-minute window.
const sampleBonds=process.env.QDII_BOND_CHECKPOINTS!=='0';
let lastBondSlot=null;
function sampleBondGroup(){
 if(!sampleBonds||shuttingDown||!server.listening)return;
 const now=new Date(),slot=bondCheckpoint(now),date=chinaDate(now);
 if(!slot||lastBondSlot===date+slot||runtimeStatus().busy)return;
 const known=new Set(Object.values(store.data.lastView).filter(v=>v.bond).map(v=>v.code));
 const codes=store.data.watchlist.filter(c=>{
  const r=store.data.records[c+':'+date];
  return (profileIsBond(c)||known.has(c))&&!r?.actual&&!r?.bondCheckpoints?.[slot];
 });
 if(!codes.length)return;
 lastBondSlot=date+slot;
 startRefresh({date:'auto',group:'bond',codes,source:'bond-checkpoint'}).promise.catch(e=>recordError('债基分时采样失败：'+e.message));
}
const checkpointTimer=setInterval(sampleBondGroup,15000).unref();
let lastMaintenance=Date.now();
const maintenanceTimer=setInterval(()=>{
 if(shuttingDown||maintenanceTask)return;
 maintenanceTask=(async()=>{
 maybeAutoHoldingsSync();
 if(Date.now()-lastMaintenance<6*3600000)return;
 if(restoring||holdingsSyncTask||recalculationTask||listTasks.size||inflight.size||activeRequests.size||backups.task)return;
 try{
  if(pruneOldObservations(store.data))store.save();
  const audit=replaySealedForecasts(store.data);
  store.data.replayAudit=audit;
  if(audit.mismatches.length){
   console.error('回放审计发现封存预测与输入重算不一致：'+JSON.stringify(audit.mismatches));
   if(usePostgres)store.runtime.log('replay-audit',JSON.stringify(audit));
   else try{const logDir=path.join(path.dirname(store.file),'logs');fs.mkdirSync(logDir,{recursive:true});fs.appendFileSync(path.join(logDir,'replay-audit.log'),JSON.stringify(audit)+'\n');}catch{}
  }
  await store.compact();if(!usePostgres)compressMigrationBackup(store.file);lastMaintenance=Date.now();
  if(usePostgres){store.runtime.prune();await store.runtime.maintainLogs();}
 }catch(e){console.error('存储整理失败：'+e.message);}
 })().finally(()=>{maintenanceTask=null;});
},17*60000).unref();
setTimeout(maybeAutoHoldingsSync,60000).unref?.();
let storageCloseTask;
function closeStorage(){return storageCloseTask??=(async()=>{if(usePostgres)await store.close();else if(store.saveTimer)store.save();})();}
server.on('close',()=>{stopMobile();clearInterval(maintenanceTimer);clearInterval(checkpointTimer);void closeStorage().catch(e=>console.error('数据库关闭失败：'+e.message));});
export function runtimeStatus(){return {busy:!!(mobile.pending()||restoring||holdingsSyncTask||recalculationTask||listTasks.size||inflight.size||[...activeRequests].some(r=>!r.passive)||backups.task||historySyncTask||maintenanceTask||startupPruneTask||refreshTasks.pending().length||trayRefreshTasks.size||fxDisplayTasks.size),shuttingDown,operations:{refreshes:refreshTasks.pending().length,holdingsSync:!!holdingsSyncTask,recalculation:!!recalculationTask,historySync:!!historySyncTask,fxReference:fxDisplayTasks.size>0,backup:!!backups.task,restoring,maintenance:!!maintenanceTask}};}
export const shutdown=gracefulLifecycle({
 begin(){shuttingDown=true;stopMobile();clearInterval(maintenanceTimer);clearInterval(checkpointTimer);},
 pending(){return [...activeRequests].map(r=>r.task).concat([mobile.pending(),...listTasks,...fxDisplayTasks.values(),...trayRefreshTasks,...refreshTasks.pending(),...inflight.values(),holdingsSyncTask,recalculationTask,historySyncTask,maintenanceTask,startupPruneTask,backups.task]);},
 async close(){
  await new Promise((resolve,reject)=>{server.close(error=>error?reject(error):resolve());server.closeIdleConnections?.();});
  await closeStorage();
 }
});
