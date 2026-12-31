import {fundType} from '../public/holdings-ui.js';
import {feederTarget,feederDay,beforeDomesticOpen,retainFeeder,captureFeeder,feederSource} from './cn-feeder.mjs';
import {incomeRow,incomeSnapshot} from './tray-income.mjs';
import {navSeries,investmentLedger,positionResult} from './portfolio.mjs';
import {bondReferenceState} from '../public/bond-reference-display.js';
import {navObservation,navEstimate,navSnapshot,previousNavDate,reconcileObservation,planForFund} from './nav-observation.mjs';
import {PERIOD_VERSION,publishedPeriod} from './nav-period.mjs';
import {session,quoteDateMatches,marketId,marketStatus} from './calendar.mjs';
import {sharedUpdate} from './update-task.mjs';
import {RefreshInputs} from './refresh-inputs.mjs';
import {annotateNavPeriods,hasPublishedReturn} from './nav-publication.mjs';
import {bondObservation} from './bond-date.mjs';
import {modelQuality,residualCandidate} from './model-evidence.mjs';
import {canReuseView,blocksStockModel} from './load-policy.mjs';
import {indexForFund,indexClose,estimateMarketIndex} from './indices.mjs';
import {FORECAST_POLICY_VERSION,forecastIssue} from './forecast-policy.mjs';
import {holdingsChanged,forecastHoldingsChanged} from './holdings-version.mjs';
import {holdingDateIssue,STOCK_ALLOCATION_ISSUE} from './estimation-rules.mjs';
import {feederForecast,rowWithPrices,mapLimit,fxMovement,usableFx,navCrossCheck} from './provider.mjs';
import {estimateMarket,chinaDate} from './model.mjs';
import {bondReference,checkLegacyBondProxy,usableBondReference} from './bond-reference.mjs';
import {bondFitForecast} from './bond-forecast.mjs';
import {bondCheckpoint,captureCheckpoint,daytimeTrial} from './bond-checkpoints.mjs';
import {bondCurveTime,loadBondCurves} from './bond-curves.mjs';
import {bondCloseReady,loadBondCloseCurves} from './bond-close-curves.mjs';
import {bondClosePilotCodes,bondCloseTrialStats,captureBondCloseTrial} from './bond-close-trial.mjs';
import {BOND_CURVE_MODEL,blendBondReference,bondComparisonStats,captureBondComparison,captureBondTenors,estimateBondCurve,estimateBondTenors,preferBondCurve,selectBondTenor} from './bond-intraday.mjs';

const beforeOpenMessage='国内市场未开盘';

// Apply the same age limit on provider failures, task timeouts and tray reads.
function limitFailedFeeder(view){
 if(!feederTarget(view.code)||!view.analysis?.intraday)return view;
 if(!view.error&&!view.stale&&!view.analysis.retained&&view.analysis.source!=='场内价格')return view;
 const analysis=retainFeeder(view.analysis,view.code,view.date,view.base);
 return {...view,analysis,modelError:analysis?'行情暂不可用，沿用 '+analysis.etf.time+' 的预估':'暂无有效盘中行情，请刷新数据'};
}

// Shared by the desktop server and the Android offline engine. I/O and desktop-only work are injected.
export function createFundRefresh({store,inflight,fundRecords,refreshTasks,profileFor,readHistory,savedHistory,decorate,startHistorySync,startFxDisplay,savedDisplayFx,fxDisplayTasks,captureEvidence,navs}){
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
  if(!feederTarget(code)&&previous?.asOf===asOf&&(!plan||previous.periodVersion===PERIOD_VERSION&&JSON.stringify(previous.plan)===JSON.stringify(plan))&&canReuseView(previous,store.data.holdingsSnapshots?.[code],{force,forecastPolicyVersion:FORECAST_POLICY_VERSION}))return previous;
  const key=code+':'+targetDate;
  const failure=e=>{
    const old=store.data.lastView[key];
    return limitFailedFeeder({...(old??{code,name:store.data.profiles?.[code]?.profile?.name??code,date:targetDate,asOf,record:store.data.records[key]??{},latestHoldings:null}),error:e.message,stale:!!old});
  };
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
      const h=(stockFund||feederTarget(code))?(savedHolding??{name:profile.name,rows:[],asOf:null}):{name:profile.name,rows:[],asOf:null};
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
      const feederSamples=[];
      let candidate=null,analysis=null,modelError=null,challenger=null,challengerError=null,quality=null,bondHoldingsInfo=null,bondIndexReference=null;
      if(profile.bond){
        // The bond fit only becomes a forecast after the CN close confirms the
        // index bar; intraday values stay a display reference (bondRefs).
        modelError=actual?null:'债基暂无法生成拟合预估';
        bondHoldingsInfo=store.data.bondHoldingsSnapshots?.[code]??null;
        if(!actual&&!session(targetDate,'CN').closed){
          try{
            const fit=await bondFitForecast(targetDate,{history:savedHistory(code)??{rows:[]},nav,holdings:bondHoldingsInfo,name:profile.name,base,reference:(date,options)=>inputs?inputs.bond(code,date,()=>bondReference(date,options)):bondReference(date,options)});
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
      else if(feederTarget(code)){
        if(!actual&&!old?.actual&&(!old?.sealedAt||old.forecast?.source!=='正式净值')){
          const clock=new Date();
          if(date!==chinaDate(clock)||date!==feederDay(clock)||date!==targetDate)modelError='等待 A 股交易日行情，不回填历史预估';
          else if(beforeDomesticOpen(clock))modelError=beforeOpenMessage;
          else try{
            onStage('获取目标 ETF '+feederTarget(code)+' 行情与分红');
            analysis=await feederForecast(code,date,base,navs,{officialOnly:!!old?.sealedAt,samples:feederSamples});
            if(analysis&&!analysis.intraday)candidate=analysis;
          }catch(e){
            analysis=retainFeeder(previous?.analysis,code,date,base);
            modelError=analysis?'行情暂不可用，沿用 '+analysis.etf.time+' 的预估':e.message;
          }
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
      const latest=(candidate||analysis?.intraday||bondIndexReference)&&!actual?await navs(code,true):nav;
      check();
      const published=latest.find(n=>n.date===targetDate)??actual;
      if(feederTarget(code)&&published)analysis=null;
      const publishedPreviousDate=latest.find(n=>n.date<targetDate)?.date;
      const now=new Date().toISOString();
      if(candidate&&plan)Object.assign(candidate,{periodVersion:PERIOD_VERSION,valuationBaseDate:expectedBase,
        referenceOnly:base?.date!==expectedBase||plan.targetConfirmed===false});
      const reviseHoldings=syncHoldingsForecast&&forecastHoldingsChanged(old?.forecast,h);
      const keepObservation=preserveHistory&&Number.isFinite(old?.actual?.dailyReturn)&&!old.actual.returnSource||plan?.indexMarketClosed&&!published;
      const record=keepObservation?old??{}:{...old,...reconcileObservation(old,old?.actual?null:candidate,published?{...published,previousDate:publishedPreviousDate}:null,now,{target:targetDate,asOf,reviseHoldings})};
      if(feederSamples.length&&!published&&!old?.actual&&plan?.targetConfirmed!==false)captureFeeder(record,feederSamples,now);
      // Keep the reference for comparison without treating it as a scored forecast.
      if(bondIndexReference&&!record.actual&&!record.forecast)record.bondIndexReference=bondIndexReference;
      const revised=record.forecastRevisedAt===now&&record.forecast!==old?.forecast;
      if(!feederTarget(code)&&!profile.bond&&!published&&!old?.actual&&!old?.sealedAt&&blocksStockModel({indexId,nonStock,holdingsDate:h.asOf,date})){
        if(record.forecast){record.rejectedForecasts??=[];record.rejectedForecasts.push({forecast:record.forecast,reason:modelError,invalidatedAt:now});record.forecast=null;record.firstForecastAt=null;}
      }
      captureEvidence?.(record,published||asOf<targetDate||old?.sealedAt&&!revised||candidate?.base?.provisional?null:candidate,{allocation:profile.allocation,candidate:challenger,holdingSource:{source:h.source,expanded:h.expanded,expansionError:h.expansionError}},now);
      if(indexQuote&&!(preserveHistory&&old?.actual))record.indexClose=indexQuote;
      if(!plan?.indexMarketClosed||old||published)store.data.records[key]=record;
      const latestNav=hasPublishedReturn(initialLatest)&&initialLatest.date===latest[0]?.date
        ?{...latest[0],firstReturnSeenAt:initialLatest.firstReturnSeenAt}:stampLatestNav(code,latest[0],now);
      const view={code,name:profile.name,bond:profile.bond,index:!!indexId||/联接|指数/.test(profile.name),date:targetDate,asOf,indexQuote,latestNav,base,latestHoldings:h,analysis,record,holdingsReestimated:revised,modelError,navWarning,allocation:profile.allocation,quality,challenger,challengerError,bondHoldings:bondHoldingsInfo,plan,periodVersion:PERIOD_VERSION,
        checkedAt:new Date().toISOString(),calculationPolicyVersion:FORECAST_POLICY_VERSION,error:null};
      store.data.lastView[key]=view;store.deferSave();return view;
    } catch(e) {
      return failure(e);
    }
  },{deadlineAt,checkParent}).catch(failure);
}
function fundPlan(code,nav=null,now=new Date()){
 const profile=store.data.profiles?.[code]?.profile;
 const known=nav??[...(savedHistory(code)?.rows??[]),...Object.entries(fundRecords(code)).flatMap(([,r])=>r.actual?[r.actual]:[])];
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
function portfolioMetrics(view,position,series,records,now,today){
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
  const investment=investmentLedger(position,view.code,series,today);
  return {investment,result:positionResult(position,series,view,pending,investment)};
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
  if(feederTarget(code))view={...view,latestHoldings:store.data.holdingsSnapshots?.[code]??view.latestHoldings};
  if(lastAttempt?.error)view={...view,error:lastAttempt.error,stale:!!known};
  if(date==='auto'&&known?.bond&&known.latestNav?.date===target&&view.date!==target){const record=store.data.records[code+':'+target]??{};view={...known,date:target,record:{...record,actual:record.actual??known.latestNav}};}
  return [{view:limitFailedFeeder(view),fromSaved:!!known,requestedDate:target}];
 });
}
async function trayFunds(income=false,includeWatch=false){
 const positions=store.data.portfolioEntries??{},history=new Map();
 const codes=income&&!includeWatch?store.data.watchlist.filter(code=>positions[code]):store.data.watchlist;
 const watchItems=[];
 await mapLimit(codes,async code=>{
  const h=readHistory?await readHistory(code,{recent:true}):income?savedHistory(code):null;
  if(!income||!positions[code])return;
  const start=positions[code].date;
  const full=readHistory&&start&&(!h?.rows?.length||start<h.rows.at(-1).date)?await readHistory(code,{from:start}):h;
  history.set(code,full?.rows??[]);
 },4);
 const now=new Date(),today=chinaDate(now);
 const domestic=session(today,'CN');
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
  const feeder=view.record?.forecast??view.analysis;
  if(feederTarget(view.code)&&feeder?.etf&&Number.isFinite(estimate.return)){
   item.estimateNote=(feeder.retained?'沿用上次行情 · ':'')+feederSource(feeder)+' '+(feeder.etf.time??feeder.etf.date);
  }
  // A cached morning snapshot may be opened again after 09:30 without a refresh.
  if((view.bond||feederTarget(view.code))&&!Number.isFinite(item.estimate)&&!actual.to&&view.date===today&&domestic.known&&!domestic.closed){
   if(beforeDomesticOpen(now))item.estimateNote=beforeOpenMessage;
   else if(view.bond){
    if(item.estimateNote===beforeOpenMessage)item.estimateNote='等待当日债券指数行情';
    if(bondCurveTime(today,now))item.estimateNote=['暂无可用的当日债券曲线预估',item.estimateNote].filter(Boolean).join('\n');
   }else item.estimateNote=view.modelError&&view.modelError!==beforeOpenMessage?view.modelError:'等待当日 ETF 行情';
  }
  if(!income)return item;
  const position=positions[view.code];
  const records=position?fundRecords(view.code):null;
  const series=position?navSeries(history.get(view.code)??[],view,Object.values(records),today):[];
  if(hasReference)item.estimateFrom=reference.from??view.base?.date??estimate.from;
  if(view.bond&&Number.isFinite(item.estimate)&&(view.stale||view.error))item.estimateLabel='缓存';
  const allowEstimate=!view.error&&!view.stale&&(hasReference||
   !estimate.provisional&&!estimate.referenceOnly&&!estimate.partial&&estimate.targetConfirmed);
  const held=incomeRow({item,view,position,series,records,today,allowEstimate});
  // Keep percentages separate from income rows, including plans without confirmed shares.
  if(includeWatch&&!held)watchItems.push({...item,fundType:fundType(view)});
  return held;
 });
 if(!income)return {items:rows};
 const result=incomeSnapshot(rows);
 if(includeWatch)result.watchItems=watchItems;
 return result;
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
   if(readHistory)await readHistory(c,{recent:true});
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
   const view=await update(c,target,{force,preserveHistory,syncHoldingsForecast:holdingsForecastCodes.has(c),onStage,inputs,plan,deadlineAt,checkParent:check,onOfficial:official=>onProgress({completed,total:codes.length,code:c,name:official.name,stage:'正式净值已获取，预估更新中',official}),asOf:plan&&!profileIsBond(c)?plan.asOf:target}),history=savedHistory(c)??{rows:[]};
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
   return decorate(limitFailedFeeder(plan?{...view,plan}:view),savedHistory(c)??{rows:[]},target,date==='auto'?chinaDate():date);
  });
  onProgress({completed:++completed,total:codes.length,code:c,name:item.name,item});return item;
 });if(store.saveTimer)store.save();if(!preserveHistory)startHistorySync(codes);return {date,items,serverTime:new Date().toISOString(),historySync:!preserveHistory,fx:savedDisplayFx(stockTarget),fxUpdating:fxDisplayTasks.has(stockTarget)};}


return {stampLatestNav,update,fundPlan,bondDisplayValues,portfolioMetrics,snapshotViews,trayFunds,profileIsBond,listImpl};
}
