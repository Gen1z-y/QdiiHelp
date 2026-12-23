import {incomeGroup,incomeGroups,incomeRow,incomeSnapshot} from './lib/tray-income.mjs';
import {money,investmentLedger,updateInvestment,makePosition,positionResult,dailyIncome,assignIncomeDates,incomeThrough,portfolioSummary,navSeries} from './lib/portfolio.mjs';
import {bondReferenceState,sealedBondReference} from './public/bond-reference-display.js';
import {navObservation,navEstimate,navSnapshot,observationPlan,previousNavDate,reconcileObservation,planForFund} from './lib/nav-observation.mjs';
import {PERIOD_VERSION,pendingPublications,marketProgress,publishedPeriod} from './lib/nav-period.mjs';
import {session} from './lib/calendar.mjs';
import {sharedUpdate} from './lib/update-task.mjs';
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
import {syncHoldings,stockHoldingsReport,syncComparison,skipIndexHoldings} from './lib/holdings-sync.mjs';
import {holdingsAnnouncements} from './lib/holdings-announcements.mjs';
import {annotateNavPeriods,hasPublishedReturn} from './lib/nav-publication.mjs';
import {bondObservation} from './lib/bond-date.mjs';
import {modelQuality,residualCandidate,captureEvidence,evidenceStats} from './lib/model-evidence.mjs';
import {canReuseView,blocksStockModel,publicView} from './lib/load-policy.mjs';
import {indexForFund,indexClose,estimateMarketIndex,clearIndexCache} from './lib/indices.mjs';
import http from 'node:http';
import {gracefulLifecycle} from './lib/graceful-lifecycle.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {FORECAST_POLICY_VERSION,forecastIssue,invalidateForecasts} from './lib/forecast-policy.mjs';
import {Store} from './lib/store.mjs';
import {PostgresStore} from './lib/postgres-store.mjs';
import {PostgresRuntime} from './lib/postgres-runtime.mjs';
import {PostgresBackups} from './lib/postgres-backups.mjs';
import {databaseConfig} from './lib/database-config.mjs';
import {legacyPath} from './lib/legacy-path.mjs';
import {Backups} from './lib/backups.mjs';
import {holdingsChanged,selectHoldingSnapshot,forecastHoldingsChanged} from './lib/holdings-version.mjs';
import {holdingDateIssue,STOCK_ALLOCATION_ISSUE} from './lib/estimation-rules.mjs';
import {fetchHistory,buildComparison,savedHistory,configureHistoryStorage} from './lib/history.mjs';
import {navs,holdings,fundProfile,rowWithPrices,mapLimit,fxMovement,usableFx,clearProviderCache,navCrossCheck,bondHoldings,configureFxStorage} from './lib/provider.mjs';
import {estimateMarket,reconcile,previousWeekday,validDate,chinaDate} from './lib/model.mjs';
import {quoteDateMatches,marketId,marketStatus} from './lib/calendar.mjs';
import {pruneOldObservations} from './lib/retention.mjs';
import {replaySealedForecasts} from './lib/replay-audit.mjs';
import {bondReference,checkLegacyBondProxy,usableBondReference} from './lib/bond-reference.mjs';
import {bondFitForecast} from './lib/bond-forecast.mjs';
import {bondCheckpoint,captureCheckpoint,checkpointStats,daytimeTrial} from './lib/bond-checkpoints.mjs';
import {bondCurveTime,loadBondCurves} from './lib/bond-curves.mjs';
import {bondCloseReady,loadBondCloseCurves} from './lib/bond-close-curves.mjs';
import {bondClosePilotCodes,bondCloseTrialStats,captureBondCloseTrial} from './lib/bond-close-trial.mjs';
import {BOND_CURVE_MODEL,blendBondReference,bondComparisonStats,captureBondComparison,captureBondTenors,estimateBondCurve,estimateBondTenors,preferBondCurve,selectBondTenor} from './lib/bond-intraday.mjs';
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
function stampLatestNav(code,row,observedAt){
  if(!hasPublishedReturn(row)||row.firstReturnSeenAt)return row;
  const record=store.data.records[code+':'+row.date];
  let first=record?.firstReturnSeenAt??(hasPublishedReturn(record?.actual)?record.firstActualSeenAt:null);
  for(const view of Object.values(store.data.lastView)){
    if(view.code!==code||view.latestNav?.date!==row.date||!hasPublishedReturn(view.latestNav))continue;
    const stamp=view.latestNav.firstReturnSeenAt??view.checkedAt;
    if(Number.isFinite(Date.parse(stamp))&&(!first||Date.parse(stamp)<Date.parse(first)))first=stamp;
  }
  return {...row,firstReturnSeenAt:first??observedAt??null};
}
async function update(code,targetDate,{force=false,onStage=()=>{},onOfficial=()=>{},asOf=targetDate,preserveHistory=false,syncHoldingsForecast=false,inputs=null,plan=null,deadlineAt,checkParent=()=>{}}={}) {
  const date=asOf;
  const previous=store.data.lastView[code+':'+targetDate];
  if(previous?.asOf===asOf&&(!plan||previous.periodVersion===PERIOD_VERSION&&JSON.stringify(previous.plan)===JSON.stringify(plan))&&canReuseView(previous,store.data.holdingsSnapshots?.[code],{force,forecastPolicyVersion:FORECAST_POLICY_VERSION}))return previous;
  const key=code+':'+targetDate;
  const failure=e=>{const old=store.data.lastView[key];return {...(old??{code,name:store.data.profiles?.[code]?.profile?.name??code,date:targetDate,asOf,record:store.data.records[key]??{},latestHoldings:null}),error:e.message,stale:!!old};};
  return sharedUpdate(inflight,key,onStage,async({report:onStage,check})=>{
    try {
      onStage('获取正式净值与基金资料');
      const navPromise=inputs?inputs.nav(code,()=>navs(code,true)):navs(code,true);
      const [nav,profile]=await Promise.all([navPromise,inputs?inputs.profile(code,()=>profileFor(code,force,check)):profileFor(code,force,check)]);
      check();const initialActual=nav.find(n=>n.date===targetDate);
      const observedAt=new Date().toISOString(),initialLatest=stampLatestNav(code,nav[0],observedAt);
      onOfficial({code,name:profile.name,bond:profile.bond,index:!!indexForFund(profile.name)||/联接|指数/.test(profile.name),group:store.data.fundGroups?.[code]??'watch',date:targetDate,actual:initialActual?{...initialActual,previousDate:nav.find(n=>n.date<targetDate)?.date}:null,latestNav:initialLatest});
      check();
      let navWarning=null;try{const cross=await navCrossCheck(code,nav);if(cross&&!cross.ok)navWarning=cross.reason;}catch{}
      check();
      // One NAV response can settle several older observations without recomputing predictions.
      for(let i=0;i<nav.length;i++){
        const priorKey=code+':'+nav[i].date,prior=store.data.records[priorKey];
        if(!prior||(preserveHistory&&Number.isFinite(prior.actual?.dailyReturn)&&!prior.actual.returnSource))continue;
        const actual={...nav[i],previousDate:nav[i+1]?.date};
        store.data.records[priorKey]=reconcileObservation(prior,null,actual,new Date().toISOString(),{target:nav[i].date});
        if(store.data.lastView[priorKey])store.data.lastView[priorKey].record=store.data.records[priorKey];
      }
      const indexId=indexForFund(profile.name);let indexQuote=null;
      if(indexId&&!plan?.indexMarketClosed){onStage('获取指数行情');try{indexQuote=await indexClose(indexId,date,session(targetDate,'CN').closed?nav.find(n=>n.date<targetDate)?.date:plan?.expectedBase??previousNavDate(targetDate));}catch(e){const cached=store.data.lastView[key]?.indexQuote;indexQuote={...(cached||{id:indexId,name:indexId==='NDX'?'纳斯达克100':'标普500'}),stale:!!cached,error:e.message};}}
      let holdingError=null;
      onStage('读取披露持仓');
      const nonStock=profile.allocation?.stock===0&&profile.allocation.date<=date;
      // Refresh never fetches disclosures: holdings live in the Fund Holdings
      // dialog (manual sync plus the idle daily disclosure check).
      const savedHolding=store.data.holdingsSnapshots?.[code];
      const stockFund=!profile.bond&&!indexId&&!/联接|指数/.test(profile.name)&&!nonStock;
      if(stockFund&&!savedHolding)holdingError='暂无持仓资料：请先在“基金持仓”中同步最新披露';
      const h=stockFund?(savedHolding??{name:profile.name,rows:[],asOf:null}):{name:profile.name,rows:[],asOf:null};
      check();
      const actual=nav.find(n=>n.date===targetDate)??null;
      const expectedBase=actual||session(targetDate,'CN').closed?nav.find(n=>n.date<targetDate)?.date:plan?.expectedBase??previousNavDate(targetDate);
      let base=nav.find(n=>n.date===expectedBase);
      if(!base){const prior=store.data.records[code+':'+expectedBase]?.forecast;
        if(prior?.model?.value>0&&prior.date===expectedBase)base={date:expectedBase,value:prior.model.value,provisional:true};
      }
      // Missing expected publications remain outstanding; expose a longer
      // interval from a real NAV instead of silently calling it one day.
      if(!base&&plan)base=nav.find(n=>n.date<date);
      const old=store.data.records[key];
      const oldForecast=previous?.record?.forecast;
      // A validated forecast for a fully closed session cannot change anymore:
      // reuse it until an actual NAV, a holdings change or a new base arrives.
      const settledForecast=!!oldForecast?.rows?.length&&oldForecast.rows.every(r=>r.secid&&marketStatus(targetDate,marketId(r.secid)).state==='complete');
      if(!force&&!indexId&&!actual&&previous?.periodVersion===PERIOD_VERSION&&JSON.stringify(previous.plan)===JSON.stringify(plan)&&oldForecast?.model?.method==='market-close-v4'&&!previous.error&&!previous.modelError
        &&(Date.now()-Date.parse(oldForecast.calculatedAt)<3600000||settledForecast)&&base?.date===oldForecast.base?.date&&base?.value===oldForecast.base?.value
        &&!holdingsChanged(h,previous.latestHoldings)&&JSON.stringify(profile.allocation)===JSON.stringify(previous.allocation)){
        const view={...previous,latestNav:initialLatest,checkedAt:new Date().toISOString()};store.data.lastView[key]=view;store.deferSave();return view;
      }
      let candidate=null,analysis=null,modelError=null,challenger=null,challengerError=null,quality=null,bondHoldingsInfo=null,bondIndexReference=null;
      if(profile.bond){
        // The bond fit only becomes a forecast after the CN close confirms the
        // index bar; intraday values stay a display reference (bondRefs).
        modelError=actual?null:'债基暂无法生成拟合预估';
        bondHoldingsInfo=store.data.bondHoldingsSnapshots?.[code]??null;
        if(!actual&&!session(targetDate,'CN').closed){
          try{
            const fit=await bondFitForecast(targetDate,{history:savedHistory(code,historyRoot)??{rows:[]},nav,holdings:bondHoldingsInfo,name:profile.name,base,reference:(date,options)=>inputs?inputs.bond(code,date,()=>bondReference(date,options)):bondReference(date,options)});
            if(fit.candidate){candidate=fit.candidate;analysis={...candidate,diagnostic:true};modelError=null;}
            else{
              modelError=fit.unavailable??'债基拟合预估暂不可用';
              const capturedAt=new Date(),ref=fit.ref;
              if(targetDate===chinaDate(capturedAt)&&!old?.forecast&&ref?.indexDate===targetDate&&!ref.carried&&Number.isFinite(ref.return)){
                bondIndexReference={date:targetDate,baseDate:base.date,return:ref.return,capturedAt:capturedAt.toISOString(),
                  method:ref.method,reliability:ref.reliability,lowConfidence:ref.adaptive?.status==='unreliable'};
              }
            }
          }catch(e){modelError='债基拟合预估失败：'+e.message;}
        }
      }
      else if(indexId){
        if(!plan?.indexMarketClosed)try{
          if(!base)throw new Error('缺少净值基准');
          if(!quoteDateMatches(indexQuote.date,date,'US')||indexQuote.stale)throw new Error('等待对应交易日指数收盘数据');
          onStage('获取指数与汇率');
          const dailyFx=await fxMovement('USD',indexQuote.valuationPreviousDate,date);
          if(!usableFx(dailyFx,indexQuote.valuationPreviousDate,date))throw new Error('单日汇率不可用');
          candidate=estimateMarketIndex(date,base,indexQuote,await fxMovement('USD',base.date,date),dailyFx);
          const reason=forecastIssue(candidate,profile.name);if(reason)throw new Error(reason);
          analysis=candidate;
        }catch(e){candidate=null;modelError=e.message;}
      }
      else if(/联接|指数/.test(profile.name)) modelError='指数及ETF联接基金尚未接入对应指数或目标ETF估值，暂停股票持仓估算';
      else if(nonStock) modelError=STOCK_ALLOCATION_ISSUE;
      else if(holdingError) modelError=holdingError;
      else if(!base) modelError='缺少早于目标日期的正式净值';
      else if(holdingDateIssue(h.asOf,date))modelError=holdingDateIssue(h.asOf,date);
      else {
        const holdingsRows=h.rows.filter(row=>row.weight>0);let collected=0;
        onStage(`股票行情与汇率 0 / ${holdingsRows.length}`);
        const rows=await mapLimit(holdingsRows,async row=>{check();const value=await rowWithPrices(row,base.date,date);onStage(`股票行情与汇率 ${++collected} / ${holdingsRows.length}`);return value;},6);
        candidate={date,base,holdingsDate:h.asOf,rows,model:{...estimateMarket(base,rows),method:'market-close-v4'},calculatedAt:new Date().toISOString()};
        analysis={...candidate,diagnostic:true};
        const reason=forecastIssue(candidate,profile.name);if(reason){modelError=reason;candidate=null;}
        if(candidate){
          quality=modelQuality(candidate,profile.allocation);
          if(h.expansionError){quality.reasons.push('完整持仓获取失败：'+h.expansionError);if(quality.level==='覆盖较充分')quality.level='存在缺口';}
          const usd=rows.find(r=>r.currency==='USD'&&Number.isFinite(r.rmbReturn));
          const usWeight=rows.filter(r=>r.currency==='USD'&&Number.isFinite(r.rmbReturn)).reduce((n,r)=>n+r.weight,0);
          if(usd&&candidate.model.coverage>=20&&usWeight/candidate.model.coverage>=.8&&profile.allocation?.stock>candidate.model.coverage){
            try{const q=await indexClose('SPX',date,base.date);if(q.stale||!quoteDateMatches(q.date,date,'US'))throw new Error('代理指数日期不匹配');challenger=residualCandidate(candidate,profile.allocation,q,usd.fx,usd.dailyFx);}
            catch(e){challengerError=e.message;}
          }
        }
      }
      // Recheck before snapshotting: an actual observed during collection must win.
      onStage('计算预估并核对最新净值');
      const latest=(candidate||bondIndexReference)&&!actual?await navs(code,true):nav;
      check();
      const published=latest.find(n=>n.date===targetDate)??actual;
      const publishedPreviousDate=latest.find(n=>n.date<targetDate)?.date;
      const now=new Date().toISOString();
      if(candidate&&plan)Object.assign(candidate,{periodVersion:PERIOD_VERSION,valuationBaseDate:expectedBase,
        referenceOnly:base?.date!==expectedBase||plan.targetConfirmed===false});
      const reviseHoldings=syncHoldingsForecast&&forecastHoldingsChanged(old?.forecast,h);
      const keepObservation=preserveHistory&&Number.isFinite(old?.actual?.dailyReturn)&&!old.actual.returnSource||plan?.indexMarketClosed&&!published;
      const record=keepObservation?old??{}:{...old,...reconcileObservation(old,old?.actual?null:candidate,published?{...published,previousDate:publishedPreviousDate}:null,now,{target:targetDate,asOf,reviseHoldings})};
      // Keep the reference for comparison without treating it as a scored forecast.
      if(bondIndexReference&&!record.actual&&!record.forecast)record.bondIndexReference=bondIndexReference;
      const revised=record.forecastRevisedAt===now&&record.forecast!==old?.forecast;
      if(!profile.bond&&!published&&!old?.actual&&!old?.sealedAt&&blocksStockModel({indexId,nonStock,holdingsDate:h.asOf,date})){
        if(record.forecast){record.rejectedForecasts??=[];record.rejectedForecasts.push({forecast:record.forecast,reason:modelError,invalidatedAt:now});record.forecast=null;record.firstForecastAt=null;}
      }
      captureEvidence(record,published||asOf<targetDate||old?.sealedAt&&!revised||candidate?.base?.provisional?null:candidate,{allocation:profile.allocation,candidate:challenger,holdingSource:{source:h.source,expanded:h.expanded,expansionError:h.expansionError}},now);
      if(indexQuote&&!(preserveHistory&&old?.actual))record.indexClose=indexQuote;
      if(!plan?.indexMarketClosed||old||published)store.data.records[key]=record;
      const latestNav=hasPublishedReturn(initialLatest)&&initialLatest.date===latest[0]?.date
        ?{...latest[0],firstReturnSeenAt:initialLatest.firstReturnSeenAt}:stampLatestNav(code,latest[0],now);
      const view={code,name:profile.name,bond:profile.bond,index:!!indexId||/联接|指数/.test(profile.name),date:targetDate,asOf,indexQuote,latestNav,base,latestHoldings:h,analysis,record,holdingsReestimated:revised,modelError,navWarning,allocation:profile.allocation,quality,challenger,challengerError,bondHoldings:bondHoldingsInfo,plan,periodVersion:PERIOD_VERSION,
        checkedAt:new Date().toISOString(),calculationPolicyVersion:FORECAST_POLICY_VERSION,error:null};
      store.data.lastView[key]=view;store.deferSave();return view;
    } catch(e) {
      const old=store.data.lastView[key];
      return {...(old??{code,name:code,date:targetDate,asOf,record:store.data.records[key]??{},latestHoldings:null}),error:e.message,stale:!!old};
    }
  },{deadlineAt,checkParent}).catch(failure);
}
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
function fundPlan(code,nav=null,now=new Date()){
 const profile=store.data.profiles?.[code]?.profile;
 const known=nav??[...(savedHistory(code,historyRoot)?.rows??[]),...Object.entries(fundRecords(code)).flatMap(([,r])=>r.actual?[r.actual]:[])];
 return planForFund({code,holding:store.data.holdingsSnapshots?.[code],indexId:indexForFund(profile?.name??''),
  nav:known,rule:store.data.fundValuationRules?.[code]},now);
}
function bondDisplayValues(view,target,ownRecords,now=new Date()){
 const holdings=store.data.bondHoldingsSnapshots?.[view.code];
 const bondReference=usableBondReference(target,store.data.bondRefs?.[view.code]??null,now,holdings);
 const record=view.record;
 const {bondCurve:curve,bondBlend:blend,bondIndexReference:index}=record??{};
 const published=record?.actual?.date===target;
 const oldCurve=['bond-curve-v1','bond-curve-v2'].includes(curve?.method);
 const bondComparison=bondComparisonStats(ownRecords,target,published&&oldCurve?'bond-curve-v1':BOND_CURVE_MODEL);
 const checkedIndex=published?index:checkLegacyBondProxy(target,index,holdings);
 return {bondReference:bondReference??(checkedIndex?.proxyMismatch?checkedIndex:null),bondComparison,
  ...(bondClosePilotCodes.has(view.code)?{bondCloseStats:bondCloseTrialStats(ownRecords,target)}:{}),
  bondIndexReference:checkedIndex?.proxyMismatch?null:index??null,
  bondBlend:blend?.date===target&&(published||blend.curveMethod===BOND_CURVE_MODEL)?blend:null,
  bondCurve:curve?.date===target&&Number.isFinite(curve.return)&&(published||!oldCurve)?{...curve,preferred:preferBondCurve(curve,bondComparison)}:null};
}
function decorate(view,history,target,classificationDate=target){
 const ownRecords=fundRecords(view.code);
 const item={...publicView(view),latestNav:stampLatestNav(view.code,view.latestNav),group:store.data.fundGroups?.[view.code]??'watch',lastSync:store.data.lastHoldingsSync?.items?.find(r=>r.code===view.code)?.status??null,stats:stats(view.code,history.rows,target),history:{count:history.totalCount??history.rows.length,fetchedAt:history.fetchedAt,source:history.source,stale:!!history.stale,error:history.error},bondReference:null};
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
function snapshotViews(date,includeUnloaded=false,codes=store.data.watchlist){
 const attempts=refreshTasks.list().flatMap(run=>run.items??[]);
 return codes.flatMap(code=>{
  const known=Object.values(store.data.lastView).filter(v=>v.code===code).sort((a,b)=>(b.checkedAt??'').localeCompare(a.checkedAt??''))[0];
  const bond=known?.bond??(includeUnloaded&&profileIsBond(code));
  const plan=date==='auto'&&!bond?fundPlan(code):null;
  const target=date==='auto'?(bond?bondObservation(chinaDate(),known?.latestNav?.date).date:plan.target):date;
  let view=store.data.lastView[code+':'+target]??(known?(date==='auto'?navSnapshot(known,target,store.data.records[code+':'+target]):known):null);
  const lastAttempt=attempts.find(item=>item.code===code&&item.date===target);
  if(!view&&!lastAttempt?.error&&!plan?.indexMarketClosed&&!includeUnloaded)return [];
  if(!view)view={code,name:store.data.profiles?.[code]?.profile?.name??code,date:target,record:store.data.records[code+':'+target]??{},latestHoldings:store.data.holdingsSnapshots?.[code]??null,modelError:plan?.indexMarketClosed?null:'尚未成功获取数据，请点击刷新数据',index:!!plan?.indexMarketClosed,bond:profileIsBond(code)};
  if(plan)view={...view,plan,asOf:plan.asOf};
  if(lastAttempt?.error)view={...view,error:lastAttempt.error,stale:!!known};
  if(date==='auto'&&known?.bond&&known.latestNav?.date===target&&view.date!==target){const record=store.data.records[code+':'+target]??{};view={...known,date:target,record:{...record,actual:record.actual??known.latestNav}};}
  return [{view,fromSaved:!!known,requestedDate:target}];
 });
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
  const estimate=navEstimate(view);
  let pending=null;
  if(Number.isFinite(estimate.return)){
   if(!estimate.provisional&&!estimate.referenceOnly&&!estimate.partial&&estimate.targetConfirmed)
    pending={from:estimate.from,return:estimate.return,label:'预估'};
  }else if(view.bond){
   const ref=bondReferenceState({...view,...bondDisplayValues(view,view.date,records,now),
    domesticClosure:bondObservation(today,view.latestNav?.date).closure},now);
   if(Number.isFinite(ref.return)){
    pending={from:ref.from??view.base?.date??estimate.from,return:ref.return,label:ref.partial?'预估':ref.label};
   }
  }
  item.investment=investmentLedger(position,code,series,today);
  item.result=positionResult(position,series,view,pending,item.investment);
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

async function trayFunds(income=false){
 const positions=store.data.portfolioEntries??{},history=new Map();
 const codes=income?store.data.watchlist.filter(code=>positions[code]):store.data.watchlist;
 await mapLimit(codes,async code=>{
  const h=usePostgres?await store.readHistory(code,{recent:true}):income?savedHistory(code,historyRoot):null;
  if(!income)return;
  const start=positions[code]?.date;
  const full=usePostgres&&start&&(!h?.rows?.length||start<h.rows.at(-1).date)?await store.readHistory(code,{from:start}):h;
  history.set(code,full?.rows??[]);
 },4);
 const now=new Date(),today=chinaDate(now);
 const rows=snapshotViews('auto',true,codes).map(({view})=>{
  const estimate=navEstimate(view),actual=publishedPeriod(view.record?.actual);
  const reference=view.bond&&estimate.return===null?bondReferenceState({
   ...view,...bondDisplayValues(view,view.date,fundRecords(view.code),now),
   domesticClosure:bondObservation(chinaDate(now),view.latestNav?.date).closure
  },now,{retainSameDay:true}):null;
  const hasReference=Number.isFinite(reference?.return);
  const item={code:view.code,name:view.name,date:view.date,estimate:estimate.return??reference?.return??null,actual:actual.return,
   estimateLabel:null,estimateNote:hasReference?[reference.label,reference.message].filter(Boolean).join('\n'):reference?.message??null,
   estimateFrom:estimate.from??reference?.from??null,estimateTo:hasReference?view.date:estimate.asOf,estimateClosed:estimate.status==='closed',
   actualFrom:actual.from,actualTo:actual.to};
  if(!income)return item;
  const records=fundRecords(view.code);
  const series=navSeries(history.get(view.code)??[],view,Object.values(records),today);
  if(hasReference)item.estimateFrom=reference.from??view.base?.date??estimate.from;
  if(view.bond&&Number.isFinite(item.estimate)&&(view.stale||view.error))item.estimateLabel='缓存';
  const allowEstimate=!view.error&&!view.stale&&(hasReference||
   !estimate.provisional&&!estimate.referenceOnly&&!estimate.partial&&estimate.targetConfirmed);
  return incomeRow({item,view,position:positions[view.code],series,records,today,allowEstimate});
 });
 if(!income)return {items:rows};
 return incomeSnapshot(rows);
}
async function list(...args){
 if(holdingsSyncTask)await holdingsSyncTask;
 if(recalculationTask&&!args[2]?.force)await recalculationTask;
 const task=withNavBatch(()=>listImpl(...args));listTasks.add(task);try{return await task;}finally{listTasks.delete(task);}
}
function profileIsBond(code){return !!store.data.profiles?.[code]?.profile?.bond;}
// Split four workers between bonds and other funds. When one queue empties,
// its workers take the other queue. Completion order never changes list order.
async function refreshInOrder(codes,work){
 const bonds=[],others=[],items=new Array(codes.length);
 const knownBonds=new Set(Object.values(store.data.lastView).filter(v=>v.bond).map(v=>v.code));
 codes.forEach((code,i)=>{
  const bond=store.data.profiles?.[code]?.profile?.bond??(knownBonds.has(code)||!!store.data.bondHoldingsSnapshots?.[code]);
  (bond?bonds:others).push(i);
 });
 async function worker(preferred,other){
  while(preferred.length||other.length){
   const i=preferred.shift()??other.shift();
   items[i]=await work(codes[i]);
  }
 }
 await Promise.all([worker(others,bonds),worker(others,bonds),worker(bonds,others),worker(bonds,others)]);
 return items;
}
async function listImpl(date,onProgress=()=>{},{force=false,preserveHistory=false,holdingsForecastCodes=new Set(),group=null,codes:onlyCodes=null}={}) {const codes=store.data.watchlist.filter(code=>(!onlyCodes||onlyCodes.includes(code))&&(!group||(group==='bond'?(profileIsBond(code)||Object.values(store.data.lastView).some(v=>v.code===code&&v.bond)):(store.data.fundGroups?.[code]??'watch')===group)));let completed=0;onProgress({completed,total:codes.length});
 const stockTarget=date==='auto'?navObservation():date,inputs=new RefreshInputs();
 if(group!=='bond'||!onlyCodes)startFxDisplay(stockTarget);
 const fundTasks=new Map();
 const items=await refreshInOrder(codes,async c=>{
  const onStage=stage=>onProgress({completed,total:codes.length,code:c,name:store.data.profiles?.[c]?.profile?.name??c,stage});
  let target=date==='auto'?null:date,plan=null;
  const item=await sharedUpdate(fundTasks,c,onStage,async({report:onStage,check,deadlineAt})=>{
   if(usePostgres)await store.readHistory(c,{recent:true});
   check();onStage('检查目标净值，已公布则复用');
   if(date==='auto'){
    const profile=store.data.profiles?.[c]?.profile??await inputs.profile(c,()=>profileFor(c,force,check)).catch(()=>null);
    check();
    if(profile?.bond){
     const known=Object.values(store.data.lastView).filter(v=>v.code===c).sort((a,b)=>(b.checkedAt??'').localeCompare(a.checkedAt??''))[0];
     const nav=await inputs.nav(c,()=>navs(c,true)).catch(()=>null);
     check();target=bondObservation(chinaDate(),nav?.[0]?.date??known?.latestNav?.date).date;
    }
    else {const nav=await inputs.nav(c,()=>navs(c,true)).catch(()=>null);check();plan=fundPlan(c,nav);target=plan.target;}
   }
   if(!preserveHistory&&plan&&!profileIsBond(c)&&plan.partial){
    const prior=store.data.records[c+':'+plan.from];
    if(!prior?.forecast&&!prior?.actual)await update(c,plan.from,{onStage,inputs,deadlineAt,checkParent:check});
    check();
   }
   const checkedBefore=store.data.lastView[c+':'+target]?.checkedAt;
   const view=await update(c,target,{force,preserveHistory,syncHoldingsForecast:holdingsForecastCodes.has(c),onStage,inputs,plan,deadlineAt,checkParent:check,onOfficial:official=>onProgress({completed,total:codes.length,code:c,name:official.name,stage:'正式净值已获取，预估更新中',official}),asOf:plan&&!profileIsBond(c)?plan.asOf:target}),history=savedHistory(c,historyRoot)??{rows:[]};
   check();
   if(view.bond&&!view.error&&!(view.record?.actual?.date===target&&!force)){
    const holdings=store.data.bondHoldingsSnapshots?.[c];
    const now=new Date(),trialOnly=!session(target,'CN').known;
    const time=!force&&!view.record?.actual&&(!trialOnly||bondCheckpoint(now))?bondCurveTime(target,now,{trialOnly}):null;
    const reference=inputs.bond(c,target,()=>bondReference(target,{history,holdings,now})).catch(()=>null);
    const closing=!force&&!view.record?.actual&&bondClosePilotCodes.has(c)&&bondCloseReady(target,now)
     &&view.record?.bondCloseTrial?.candidate?.partial!==false;
    const checkpoint=!force&&target===chinaDate(now)&&bondCheckpoint(now);
    const navCheck=time||closing||checkpoint?inputs.nav(c,()=>navs(c,true)).catch(()=>null):Promise.resolve(null);
    const curve=(time||closing)&&holdings&&view.base&&!view.base.provisional?async()=>{
     const nav=await navCheck;
     if(!nav||nav.some(row=>row.date===target))return null;
     const returns=annotateNavPeriods([...new Map([...history.rows,...nav].map(row=>[row.date,row])).values()].sort((a,b)=>b.date.localeCompare(a.date)).slice(0,40));
     const sourceTime=closing?'17:15':time;
     const curves=await inputs.curve(target,sourceTime,()=>closing?loadBondCloseCurves(target):loadBondCurves(target,time));
     const options={name:view.name,holdings,history:{rows:returns},base:view.base,curves,time:sourceTime,closing};
     const sample=trialOnly?null:estimateBondCurve(target,{...options,allowPartial:true});
     if(closing)return {close:sample,tenors:sample?.partial===false?estimateBondTenors(target,options):null};
     const factors=time&&time<'15:00'?estimateBondCurve(target,{...options,proxyTrial:true}):null;
     return {factors,history:options.history,...(sample?.partial?{partial:sample}:sample?{legacy:sample,candidates:estimateBondTenors(target,options)}:{})};
    }:()=>null;
    if(closing)onStage('采集银行间收盘曲线候选');
    else if(time)onStage('比较银行间收益率曲线与债券指数');
    const [ref,curves,nav]=await Promise.all([reference,Promise.resolve().then(curve).catch(()=>null),navCheck]);
    check();
    // The official NAV can arrive while the shared close curves are in flight.
    const navBeforeCapture=((closing&&curves?.close)||checkpoint)?await navs(c,true).catch(()=>null):nav;
    check();
    if(ref){store.data.bondRefs??={};store.data.bondRefs[c]=ref;}
    const key=c+':'+target,record=store.data.records[key];
    if(closing&&record&&!record.actual&&navBeforeCapture&&!navBeforeCapture.some(row=>row.date===target)){
     const next={...record},capturedAt=new Date();
     const savedEstimate=navEstimate(view);
     const referenceState=bondReferenceState({...view,...bondDisplayValues(view,target,fundRecords(c),capturedAt)},capturedAt);
     const baseline=Number.isFinite(savedEstimate.return)&&!savedEstimate.partial&&!savedEstimate.referenceOnly?savedEstimate:
      referenceState.partial?null:{from:referenceState.from??view.base?.date,return:referenceState.return};
     if(captureBondCloseTrial(next,{sample:curves?.close,tenors:curves?.tenors,records:fundRecords(c),baseline,target,baseDate:view.base?.date,now:capturedAt})){
      store.data.records[key]=view.record=next;
      if(store.data.lastView[key])store.data.lastView[key].record=next;
      store.deferSave();
     }
    }
    if((time&&!closing||checkpoint==='19:00')&&record&&!record.actual&&navBeforeCapture&&!navBeforeCapture.some(row=>row.date===target)){
     const next={...record};
     const baseline=usableBondReference(target,ref,now,holdings),capturedAt=new Date();
     const legacy=curves?.legacy,candidates=curves?.candidates;
     const saved=!!time&&!trialOnly&&captureBondComparison(next,{date:target,time,curve:legacy,baseline,now:capturedAt,curveMethod:BOND_CURVE_MODEL});
     const savedTenors=captureBondTenors(next,{date:target,time,legacy,candidates,baseline,now:capturedAt});
     const records=legacy?fundRecords(c):null;
     const comparison=records?bondComparisonStats(records,target,BOND_CURVE_MODEL):null;
     const blend=blendBondReference(legacy,baseline,comparison);
     const newerBlend=blend&&(!next.bondBlend||blend.time>next.bondBlend.time);
     if(newerBlend)next.bondBlend=blend;
     let estimate=legacy;
     if(legacy&&candidates){
      const selected=selectBondTenor(candidates,records,target,time);
      const keepLegacy=selected&&!selected.preferred&&Number.isFinite(baseline?.return)&&preferBondCurve(legacy,comparison);
      if(selected&&!keepLegacy)estimate=selected;
     }
     const newer=estimate&&(!next.bondCurve||estimate.time>next.bondCurve.time);
     if(newer)next.bondCurve=estimate;
     const partial=curves?.partial;
     const newerPartial=partial&&(!next.bondPartialCurve||partial.time>next.bondPartialCurve.time);
     if(newerPartial)next.bondPartialCurve=partial;
     const own=records??fundRecords(c),from=view.base?.date;
     const trial=curves?.factors?daytimeTrial({date:target,from,time,now:capturedAt,
      factors:curves.factors,history:curves.history,records:own}):null;
     const updateTrial=trial&&(!next.bondDayTrial||trial.time>next.bondDayTrial.time);
     if(updateTrial)next.bondDayTrial=trial;
     let captured=false;
     if(checkpoint&&checkpoint===bondCheckpoint(capturedAt)&&!view.base?.provisional&&!next.bondCheckpoints?.[checkpoint]){
      const candidate={...view,record:{...next,bondDayTrial:null}};
      const formal=navEstimate(candidate);
      const refState=bondReferenceState({...candidate,...bondDisplayValues(candidate,target,own,capturedAt)},capturedAt);
      const official=Number.isFinite(formal.return)&&!formal.partial&&!formal.provisional&&formal.from===from;
      // A stale afternoon quote must not be scored as a fresh 19:00 estimate.
      const usable=!refState.expired&&(!refState.from||refState.from===from);
      const original=trialOnly?null:official?formal.return:usable?refState.return:null;
      captured=captureCheckpoint(next,{date:target,from,now:capturedAt,trial,original,kind:official?'收盘预估':refState.label});
     }
     if(saved||savedTenors||newer||newerBlend||newerPartial||updateTrial||captured){
      store.data.records[key]=next;
      view.record=next;
      if(store.data.lastView[key])store.data.lastView[key].record=next;
      store.deferSave();
     }
    }
   }
   check();const result=decorate(plan?{...view,plan}:view,history,target,date==='auto'?chinaDate():date);
   result.refreshReused=!view.error&&!!checkedBefore&&view.checkedAt===checkedBefore;
   if(date==='auto'&&view.bond)result.domesticClosure=bondObservation(chinaDate(),view.latestNav?.date).closure;
   return result;
  }).catch(error=>{
   const known=Object.values(store.data.lastView).filter(v=>v.code===c).sort((a,b)=>(b.checkedAt??'').localeCompare(a.checkedAt??''))[0];
   if(date==='auto'&&!known?.bond&&!profileIsBond(c))plan??=fundPlan(c);
   target??=plan?.target??bondObservation(chinaDate(),known?.latestNav?.date).date;
   const old=store.data.lastView[c+':'+target];
   const view={...(old??{code:c,name:store.data.profiles?.[c]?.profile?.name??c,date:target,record:store.data.records[c+':'+target]??{},latestHoldings:null,bond:profileIsBond(c)}),error:error.message,stale:!!old};
   return decorate(plan?{...view,plan}:view,savedHistory(c,historyRoot)??{rows:[]},target,date==='auto'?chinaDate():date);
  });
  onProgress({completed:++completed,total:codes.length,code:c,name:item.name,item});return item;
 });if(store.saveTimer)store.save();if(!preserveHistory)startHistorySync(codes);return {date,items,serverTime:new Date().toISOString(),historySync:!preserveHistory,fx:savedDisplayFx(stockTarget),fxUpdating:fxDisplayTasks.has(stockTarget)};}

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
async function handleRequest(req,res){
  try{
    if(req.headers.host!==`127.0.0.1:${port}` && req.headers.host!==`localhost:${port}`){send(res,403,{error:'仅允许本机访问'});return;}
    const url=new URL(req.url,origin);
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
        await Promise.allSettled([holdingsSyncTask,recalculationTask,historySyncTask,...fxDisplayTasks.values(),...listTasks,...refreshTasks.pending(),...inflight.values()].filter(Boolean));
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
      else if(skipIndexHoldings(profile))sync={code,name,status:'unsupported',previousDate:null,date:null,count:0,message:'指数及ETF联接基金无披露持仓可同步'};
      else try{
        if(profile.bond){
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
    if(url.pathname==='/api/tray/funds'&&req.method==='GET')return send(res,200,await trayFunds(url.searchParams.get('income')==='1'));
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
    const files={'/':'index.html','/request.js':'request.js','/estimation-rules.mjs':'../lib/estimation-rules.mjs','/global-markets.js':'global-markets.js','/holdings-ui.js':'holdings-ui.js','/app.js':'app.js','/portfolio.js':'portfolio.js','/income-calendar.js':'income-calendar.js','/forecast-chart.js':'forecast-chart.js','/forecast-details.js':'forecast-details.js','/bond-reference-display.js':'bond-reference-display.js','/history.js':'history.js','/inputs.js':'inputs.js','/style.css':'style.css'};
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
server.on('close',()=>{clearInterval(maintenanceTimer);clearInterval(checkpointTimer);void closeStorage().catch(e=>console.error('数据库关闭失败：'+e.message));});
export function runtimeStatus(){return {busy:!!(restoring||holdingsSyncTask||recalculationTask||listTasks.size||inflight.size||[...activeRequests].some(r=>!r.passive)||backups.task||historySyncTask||maintenanceTask||startupPruneTask||refreshTasks.pending().length||trayRefreshTasks.size||fxDisplayTasks.size),shuttingDown,operations:{refreshes:refreshTasks.pending().length,holdingsSync:!!holdingsSyncTask,recalculation:!!recalculationTask,historySync:!!historySyncTask,fxReference:fxDisplayTasks.size>0,backup:!!backups.task,restoring,maintenance:!!maintenanceTask}};}
export const shutdown=gracefulLifecycle({
 begin(){shuttingDown=true;clearInterval(maintenanceTimer);clearInterval(checkpointTimer);},
 pending(){return [...activeRequests].map(r=>r.task).concat([...listTasks,...fxDisplayTasks.values(),...trayRefreshTasks,...refreshTasks.pending(),...inflight.values(),holdingsSyncTask,recalculationTask,historySyncTask,maintenanceTask,startupPruneTask,backups.task]);},
 async close(){
  await new Promise((resolve,reject)=>{server.close(error=>error?reject(error):resolve());server.closeIdleConnections?.();});
  await closeStorage();
 }
});
