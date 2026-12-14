import {disclosureAt} from './bond-disclosure.mjs';
import {ADAPTIVE_BOND_FACTORS,bondWealthBars} from './bond-factors.mjs';
import {expectedCloseDate,shiftDate} from './calendar.mjs';

import {STABLE_BOND_MODEL,stableBondFit,stableBondChoice,bondReliability,bondPrediction} from './bond-stability.mjs';

import {DURATION_BOND_MODEL,durationDisclosures,validDurationHint,durationChoice} from './bond-duration.mjs';

export const ADAPTIVE_BOND_MODEL='bond-fit-v2';
export const BOND_VALIDATION_DAYS=30;
export const RECENT_BOND_MODEL='bond-fit-v5';
const holdingModels=new Set([ADAPTIVE_BOND_MODEL,STABLE_BOND_MODEL,DURATION_BOND_MODEL,RECENT_BOND_MODEL]);
export const isHoldingBondModel=method=>holdingModels.has(method);
const recentConfig=Object.freeze({window:60,halfLife:10,ridge:.01});
const configs=[{window:160,halfLife:60,ridge:.2},{window:90,halfLife:30,ridge:1},{window:160,halfLife:0,ridge:.05}];
const symbols=ADAPTIVE_BOND_FACTORS.map(f=>f.symbol);
const mean=a=>a.reduce((s,v)=>s+v,0)/a.length;
const predict=(c,x)=>c[0]+x.reduce((s,v,j)=>s+c[j+1]*v,0);
export function pureBondDisclosure(d){return d?.stockWeight===0&&d?.categories?.convertible===0;}
function prior(d,config){
 const c=d.categories;
 const ultra=config?.durationAware&&validDurationHint(d.durationHint,d)?d.durationHint.governmentWeight:0;
 return [(c.government-ultra)/200,(c.government-ultra)/200+c.other/100,ultra/100,c.policy/100,(c.corporate+c.commercialPaper)/100,(c.financial-c.policy)/100,c.mtn/100,c.cd/100];
}
// Standardized, non-negative ridge fit around disclosed NAV exposures. Weights
// above 100% remain above 100%. The intercept is a residual, not a second coupon.
export function fitBondRidge(rows,disclosure,config=configs[0]){
 if(rows.length<60||!pureBondDisclosure(disclosure))return null;
 const ps=rows.slice(-config.window),n=ps.length,k=symbols.length;
 const weights=ps.map((_,i)=>config.halfLife?2**((i-n+1)/config.halfLife):1);
 if(config.leverageCap){
  const median=a=>{const b=[...a].sort((a,b)=>a-b);return (b[Math.floor((b.length-1)/2)]+b[Math.ceil((b.length-1)/2)])/2;};
  const centers=symbols.map((_,j)=>median(ps.map(p=>p.x[j])));
  const scales=centers.map((m,j)=>Math.max(1e-8,1.4826*median(ps.map(p=>Math.abs(p.x[j]-m)))));
  ps.forEach((p,i)=>{const z=Math.max(...p.x.map((v,j)=>Math.abs(v-centers[j])/scales[j]));weights[i]*=Math.min(1,(config.leverageCap/Math.max(z,1e-8))**2);});
 }
 const w=weights,sw=w.reduce((s,v)=>s+v,0);
 const mx=Array.from({length:k},(_,j)=>ps.reduce((s,p,i)=>s+w[i]*p.x[j],0)/sw),my=ps.reduce((s,p,i)=>s+w[i]*p.y,0)/sw;
 const scale=mx.map((m,j)=>Math.sqrt(ps.reduce((s,p,i)=>s+w[i]*(p.x[j]-m)**2,0)/sw));
 if(scale.some(v=>!Number.isFinite(v)||v<1e-10))return null;
 const z=ps.map(p=>p.x.map((v,j)=>(v-mx[j])/scale[j]));
 const anchor=prior(disclosure,config).map((v,j)=>v*scale[j]),beta=[...anchor],a=Array.from({length:k},()=>Array(k).fill(0)),b=Array(k).fill(0);
 for(let i=0;i<n;i++)for(let j=0;j<k;j++){
  b[j]+=w[i]*z[i][j]*(ps[i].y-my);
  for(let l=0;l<k;l++)a[j][l]+=w[i]*z[i][j]*z[i][l];
 }
 const penalty=config.ridge*sw;
 for(let pass=0;pass<200;pass++){
  let delta=0;
  for(let j=0;j<k;j++){
   let rhs=b[j]+penalty*anchor[j];for(let l=0;l<k;l++)if(l!==j)rhs-=a[j][l]*beta[l];
   const next=Math.max(0,rhs/(a[j][j]+penalty));delta=Math.max(delta,Math.abs(next-beta[j]));beta[j]=next;
  }
  if(delta<1e-12)break;
 }
 const slopes=beta.map((v,j)=>v/scale[j]),coeffs=[my-slopes.reduce((s,v,j)=>s+v*mx[j],0),...slopes];
 const sst=ps.reduce((s,p)=>s+(p.y-my)**2,0),sse=ps.reduce((s,p)=>s+(p.y-predict(coeffs,p.x))**2,0);
 if(!(sst>0)||!coeffs.every(Number.isFinite)||slopes.reduce((s,v)=>s+v,0)>5)return null;
 return {coeffs,samples:n,r2:1-sse/sst,config};
}
export function adaptiveFitReturn(fit,date){
 if(!fit||fit.coeffs?.length!==symbols.length+1||!fit.coeffs.every(Number.isFinite)||fit.coeffs.slice(1).some(v=>v<0)||fit.factors?.length!==symbols.length)return null;
 const bars=symbols.map(s=>fit.factors.find(f=>f.symbol===s));
 if(bars.some(f=>!f||!Number.isFinite(f.dayReturn)||(date&&(f.date!==date||f.carried))))return null;
 const ret=predict(fit.coeffs,bars.map(f=>f.dayReturn));return Number.isFinite(ret)?ret:null;
}
function summary(errors){return {count:errors.length,mae:mean(errors.map(Math.abs)),worst:Math.max(...errors.map(Math.abs)),bias:mean(errors)};}

export async function adaptiveBondReference(target,{history,holdings,baseline,legacy,quote=bondWealthBars}={}){
 const weakBaseline=!Number.isFinite(baseline?.return);
 let fallbackErrors;
 const fallback=(reason,validation)=>{
  const reliability=fallbackErrors?bondReliability(fallbackErrors):null,low=reliability?.level==='low';
  if(weakBaseline)return {...baseline,adaptive:{status:'fallback',reason:baseline.unavailable,...(validation?{validation}:{})}};
  return {...baseline,...(reliability?{reliability}:{}),adaptive:{status:low?'unreliable':'fallback',reason:reason+(low?'；原模型历史误差也较大，仅供参考，暂停封存':''),...(validation?{validation}:{})}};
 };
 const disclosures=holdings?.disclosures;
 const current=disclosureAt(disclosures,target);
 const durationPeriods=durationDisclosures(holdings),currentDuration=disclosureAt(durationPeriods,target),hasDuration=validDurationHint(currentDuration?.durationHint,currentDuration);
 if(!current)return fallback('缺少目标日前已公布的有效券种配置；请同步债券持仓');
 if(!pureBondDisclosure(current))return fallback('披露组合含股票或转债，保留原三指数模型');
 const loaded=await Promise.allSettled(symbols.map(s=>quote(s,target)));
 if(loaded.some(r=>r.status==='rejected'))return fallback('中债财富因子获取失败，保留原模型');
 const maps=loaded.map(r=>new Map(r.value.map(b=>[b.date,b])));
 const targetBars=maps.map(m=>m.get(target));
 const previous=expectedCloseDate(shiftDate(target,-1),'CN');
 if(targetBars.some(b=>!b||b.carried||!Number.isFinite(b.dayReturn)||b.previousDate!==previous))return {...baseline,adaptive:{status:'pending',reason:'等待中债财富指数目标日及前一交易日收盘值；暂不封存原模型'}};
 const src=(history?.rows??[]).filter(r=>r.date<target).sort((a,b)=>a.date.localeCompare(b.date));
 const rows=[];
 for(let i=1;i<src.length;i++){
  const r=src[i],previous=src[i-1],expected=expectedCloseDate(shiftDate(r.date,-1),'CN');
  if(!Number.isFinite(r.dailyReturn)||r.adjustment||r.distribution||r.returnSource||previous.date!==expected||(r.previousDate&&r.previousDate!==expected))continue;
  const bs=maps.map(m=>m.get(r.date));
  if(bs.some(b=>!b||b.carried||!Number.isFinite(b.dayReturn)||b.previousDate!==previous.date))continue;
  rows.push({date:r.date,x:bs.map(b=>b.dayReturn),y:r.dailyReturn});
 }
 const dates=rows.slice(-BOND_VALIDATION_DAYS),evaluations=[];
 for(const row of dates){
  const d=disclosureAt(disclosures,row.date);if(!pureBondDisclosure(d))continue;
  const past=rows.filter(p=>p.date<row.date);
  const fits=configs.map(c=>fitBondRidge(past,d,c));if(fits.some(f=>!f))continue;
  const old=await legacy(row.date);if(!Number.isFinite(old?.return)||old.carried||(old.indexDate&&old.indexDate!==row.date))continue;
  const fast=fitBondRidge(past,d,recentConfig);
  const stable=stableBondFit(past,d,fitBondRidge);
  const duration=hasDuration?configs.map(c=>fitBondRidge(past,disclosureAt(durationPeriods,row.date),{...c,durationAware:true})):null;
  evaluations.push({date:row.date,flatError:-row.y,fastError:fast?predict(fast.coeffs,row.x)-row.y:null,
   baselineError:old.return-row.y,errors:fits.map(f=>predict(f.coeffs,row.x)-row.y),stableError:stable?predict(stable.coeffs,row.x)-row.y:null,durationErrors:duration?.every(Boolean)?duration.map(f=>predict(f.coeffs,row.x)-row.y):null});
 }
 if(evaluations.length<BOND_VALIDATION_DAYS)return fallback('逐日验证样本不足（'+evaluations.length+'/'+BOND_VALIDATION_DAYS+'），暂用原模型');
 fallbackErrors=evaluations.map(e=>e.baselineError);
 const old=summary(fallbackErrors),flat=summary(evaluations.map(e=>e.flatError));
 const ranked=configs.map((config,i)=>({config,index:i,...summary(evaluations.map(e=>e.errors[i]))})).sort((a,b)=>a.mae-b.mae);
 const best=ranked[0],recent=evaluations.slice(-10),recentOld=mean(recent.map(e=>Math.abs(e.baselineError)));
 const stability=stableBondChoice(evaluations);
 const eligible=errors=>{
  const s=summary(errors),last=mean(errors.slice(-10).map(Math.abs));
  return (!weakBaseline||s.mae<flat.mae*.95)&&s.mae<old.mae*.95&&s.worst<=old.worst*1.1&&last<=recentOld*1.05;
 };
 let method=ADAPTIVE_BOND_MODEL,errors=evaluations.map(e=>e.errors[best.index]),fit;
 const durationValidation=hasDuration?durationChoice(evaluations,best.index):null;
 if(durationValidation?.accepted&&eligible(evaluations.map(e=>e.durationErrors[durationValidation.index]))){
  const next=fitBondRidge(rows,currentDuration,{...configs[durationValidation.index],durationAware:true});
  if(next&&next.r2>=.3){fit=next;method=DURATION_BOND_MODEL;errors=evaluations.map(e=>e.durationErrors[durationValidation.index]);}
 }
 const stableErrors=evaluations.map(e=>e.stableError);
 const stableSummary=stability?.accepted?summary(stableErrors):null;
 if(method===ADAPTIVE_BOND_MODEL&&stability?.accepted&&eligible(stableErrors)&&stableSummary.mae<best.mae*.95&&stableSummary.worst<=best.worst*1.1&&mean(stableErrors.slice(-10).map(Math.abs))<=mean(evaluations.slice(-10).map(e=>Math.abs(e.errors[best.index])))*1.05){
  fit=stableBondFit(rows,current,fitBondRidge);
  if(fit){method=STABLE_BOND_MODEL;errors=evaluations.map(e=>e.stableError);}
 }
 // Compare against the incumbent on identical dates. Do not replace it
 // for a rounding difference. A second rule only ranks low-confidence references.
 const fastErrors=evaluations.map(e=>e.fastError);
 let comparison;
 if(fastErrors.every(Number.isFinite)&&eligible(fastErrors)){
  const incumbent=summary(errors),fast=summary(fastErrors);
  const recentIncumbentMae=mean(errors.slice(-10).map(Math.abs));
  if(improvesRecentFit(fast.mae,fast.worst,mean(fastErrors.slice(-10).map(Math.abs)),incumbent.mae,incumbent.worst,recentIncumbentMae)){
   const next=fitBondRidge(rows,current,recentConfig);
   if(next&&next.r2>=.3){
    comparison={incumbentMae:incumbent.mae,incumbentWorst:incumbent.worst,recentIncumbentMae};
    fit=next;method=RECENT_BOND_MODEL;errors=fastErrors;
   }
  }
 }
 const selected=summary(errors),recentNew=mean(errors.slice(-10).map(Math.abs));
 const validation={...comparison,...(weakBaseline?{weakBaseline,flatMae:flat.mae}:{}),count:evaluations.length,from:evaluations[0].date,to:evaluations.at(-1).date,baselineMae:old.mae,candidateMae:selected.mae,baselineWorst:old.worst,candidateWorst:selected.worst,recentBaselineMae:recentOld,recentCandidateMae:recentNew,unit:'return',reconstructed:true};
 if(!eligible(errors))return fallback('候选未同时改善总体、近期及较大误差，保留原模型',validation);
 fit??=fitBondRidge(rows,current,best.config);
 if(!fit||fit.r2<.3)return fallback('当前候选拟合质量不足，保留原模型',validation);
 const factors=ADAPTIVE_BOND_FACTORS.map((f,i)=>({symbol:f.symbol,name:f.name,date:target,dayReturn:targetBars[i].dayReturn,previousDate:targetBars[i].previousDate,carried:false}));
 const ret=adaptiveFitReturn({...fit,factors},target);
 if(!Number.isFinite(ret))return fallback('候选输入无效，保留原模型',validation);
 const memberReturns=(fit.members??[]).map(f=>bondPrediction(f.coeffs,targetBars.map(b=>b.dayReturn)));
 const reliability=bondReliability(errors,memberReturns);
 return {return:ret,method,...fit,factors,indexDate:target,carried:false,
  disclosure:method===DURATION_BOND_MODEL?currentDuration:current,validation,reliability,...(method===DURATION_BOND_MODEL?{durationValidation}:{}),...(method===STABLE_BOND_MODEL?{stability}:{}),
  adaptive:{status:reliability.level==='low'?'unreliable':'selected',reason:reliability.level==='low'?'历史平均误差超过0.03个百分点、最大误差超过0.10个百分点或组合分歧过大；仅供参考，暂停封存':method===RECENT_BOND_MODEL?'近期加权拟合降低了此前30日平均误差，最大及近期误差未增加':method===DURATION_BOND_MODEL?'已披露超长国债配置候选降低历史误差，最大及近期误差未增加':method===STABLE_BOND_MODEL?'稳定组合通过20日选择及后续10日独立确认':'持仓约束候选通过最近30日逐日选择门槛；稳定组合未满足额外门槛'},
  source:'持仓约束的中债财富指数滚动拟合（盘中仅参考）'};
}

export function improvesRecentFit(mae,worst,recent,other,otherWorst,otherRecent){
 if(![mae,worst,recent,other,otherWorst,otherRecent].every(x=>Number.isFinite(x)&&x>=0))return false;
 if(mae<other*.95&&other-mae>=.000025&&worst<=otherWorst&&recent<=otherRecent)return true;
 // Both still exceed the sealing limit. Prefer smaller tail and recent
 // errors at near-equal 30-day MAE, never promote on this rule alone.
 return worst>.001&&worst<otherWorst*.95&&recent<otherRecent*.9&&mae<=other*1.05;
}

export function recentFitIssue(fit,previous){
 const v=fit.validation,r=fit.reliability;
 if(!r||r.level!=='reference'||fit.samples!==recentConfig.window||Object.entries(recentConfig).some(([key,value])=>fit.config?.[key]!==value)
  ||!Array.isArray(fit.factors)||fit.factors.some(f=>f?.previousDate!==previous)
  ||Math.abs(r.mae-v.candidateMae)>1e-12||r.worst!==v.candidateWorst
  ||!improvesRecentFit(v.candidateMae,v.candidateWorst,v.recentCandidateMae,v.incumbentMae,v.incumbentWorst,v.recentIncumbentMae))
  return '近期加权拟合验证不完整';
 return null;
}
