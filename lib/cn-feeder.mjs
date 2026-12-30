import {chinaDate,validDate} from './model.mjs';
import {session,shiftDate,expectedCloseDate} from './calendar.mjs';

export const METHOD='cn-etf-feeder-v1';
// Historical forecasts without fundCode belong to the original 008163 model.
const original='008163',targets=new Map([[original,'515450'],['029712','515480']]);
export const feederTarget=code=>targets.get(code);
const exposure=.95; // 合同比较基准。股票明细仅供查看，不能与目标 ETF 重复计权。
const localMinutes=now=>Math.floor((now.getTime()/60000+480)%1440);
// The panel rolls over with domestic bond funds. Quotes still start at 09:30 Beijing time.
export const feederDay=now=>expectedCloseDate(chinaDate(now),'CN');
export const beforeDomesticOpen=now=>localMinutes(now)<570;
export function parseDividend(html,date){
 // 第二列为登记日，第三列为除息日。场内 ETF 两个日期可能不同。
 const rows=[...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(m=>
  [...m[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(c=>c[1].replace(/<[^>]+>/g,'').trim()));
 if(!rows.some(r=>validDate(r[2])&&r[3]?.includes('派现金')))
  return rows.some(r=>r.length===1&&/^暂无分红信息[!！]?$/.test(r[0]))?0:null;
 const row=rows.find(r=>r[2]===date);
 if(!row)return 0;
 const m=row[3]?.match(/^每([\d.]+)份派现金([\d.]+)元$/);
 return m&&Number(m[1])>0&&Number(m[2])>0?Number(m[2])/Number(m[1]):null;
}

// 008163 tracks SPCLLHCP. Never substitute a similarly named CSI index for it.
export const feederIndex=code=>code==='029712'?'930955':null;

function quoteTime(stamp,date,now){
 if(!/^\d{14}$/.test(stamp)||stamp.slice(0,8)!==date.replaceAll('-',''))throw Error('等待当日行情');
 const time=stamp.slice(8,10)+':'+stamp.slice(10,12)+':'+stamp.slice(12);
 const minutes=Number(stamp.slice(8,10))*60+Number(stamp.slice(10,12));
 const current=localMinutes(now);
 const cutoff=current<780?Math.min(current,690):Math.min(current,900);
 if(!Number.isFinite(Date.parse(date+'T'+time+'+08:00'))||minutes<570||minutes>current+1||
    minutes>=900&&current<900||minutes<cutoff-3||current>=900&&minutes<900)
  throw Error('行情时间不匹配，等待新报价');
 return time;
}

function quoteInput({ticker,sse,index},date,now,prior,cash,target,code){
 if(index){
  const id=feederIndex(code);
  if(!id||index.f57!==id||!(index.f43>0&&index.f60>0))throw Error('标的指数不匹配');
  const stamp=new Date(index.f86*1000+8*3600000).toISOString().slice(0,19).replace(/\D/g,'');
  return {source:'标的指数',provider:'东方财富',indexCode:id,time:quoteTime(stamp,date,now),
   current:Number(index.f43),previous:Number(index.f60),cash:0};
 }
 if(!(prior?.value>0)||cash==null)throw Error(target+' 基准净值或除息金额未核实');
 if(sse){
  const [id,clock,iopv]=sse.snap??[];
  if(sse.code!==target||id!==target||!(iopv>0))throw Error('上交所参考净值无效');
  const time=quoteTime(String(sse.date)+String(clock).padStart(6,'0'),date,now);
  return {source:'IOPV',provider:'上交所',time,previous:prior.value,current:iopv,cash};
 }
 const fields=ticker?.match(new RegExp('v_sh'+target+'="([^"]+)"'))?.[1].split('~');
 if(fields?.[2]!==target)throw Error('等待 '+target+' 当日行情');
 const time=quoteTime(fields[30],date,now);
 const price=Number(fields[3]),iopv=Number(fields[78]),premium=Number(fields[77]);
 // 场内成交价只校验腾讯的折溢价字段，不能替代参考净值。
 if(iopv>0&&price>0&&fields[77]?.trim()&&Math.abs((price/iopv-1)*100-premium)<.03)
  return {source:'IOPV',provider:'腾讯',time,previous:prior.value,current:iopv,cash};
 throw Error(target+' 腾讯参考净值无效');
}

export function retainFeeder(previous,code,date,base,now=new Date()){
 if(!previous?.intraday||previous.date!==date||date!==chinaDate(now)||localMinutes(now)>=900||
    previous.source==='场内价格'||previous.base?.date!==base?.date||previous.base?.value!==base?.value||
    base?.provisional||feederIssue(previous,code))return null;
 const age=+now-Date.parse(date+'T'+previous.etf.time+'+08:00');
 return age>=0&&age<=180000?{...previous,retained:true}:null;
}
export function feederEstimate({code=original,date,base,now=new Date(),etf,ticker,sse,index,fundCash,etfCash}){
 const target=feederTarget(code);
 if(!target)throw Error('未配置目标 ETF');
 if(!validDate(date)||session(date,'CN').closed||date!==chinaDate(now)||beforeDomesticOpen(now)||
    !base||base.provisional||base.date!==expectedCloseDate(shiftDate(date,-1),'CN')||!(base.value>0))
  throw Error('等待当日交易及前一交易日联接基金正式净值');
 const prior=etf.find(r=>r.date===base.date),today=etf.find(r=>r.date===date);
 if((!index&&!(prior?.value>0))||today?.adjustment)throw Error(target+' 基准净值缺失或发生折算');
 const intraday=localMinutes(now)<900;
 let input;
 if(today&&!intraday){
  if(!(prior?.value>0))throw Error('缺少目标 ETF 前日净值');
  const change=today.cumulativeNav-prior.cumulativeNav;
  const cash=today.cumulativeNav>0&&prior.cumulativeNav>0?Math.round((change-today.value+prior.value)*1e6)/1e6:etfCash;
  if(cash==null||cash<0)throw Error(target+' 除息金额未核实');
  input={source:'正式净值',previous:prior.value,current:today.value,cash};
 }else input=quoteInput({ticker,sse,index},date,now,prior,etfCash,target,code);
 const ret=exposure*((input.current+input.cash)/input.previous-1);
 const f={fundCode:code,date,base,calculatedAt:now.toISOString(),intraday,diagnostic:intraday,source:input.source,
  etf:{...input,code:target,date,baseDate:base.date},fundCash,
  model:{method:METHOD,coverage:95,return:ret,dailyReturn:ret,value:base.value*(1+ret)-(fundCash??0)}};
 const issue=feederIssue(f);if(issue)throw Error(issue);
 return f;
}
export function feederIssue(f,code=f.fundCode??original){
 const target=feederTarget(code);
 if(!target||code!==(f.fundCode??original))return '联接基金代码不符';
 const {model:m,etf:q,date,base,fundCash}=f,at=new Date(f.calculatedAt);
 if(!validDate(date)||session(date,'CN').closed||!Number.isFinite(+at)||chinaDate(at)!==date||
    localMinutes(at)<570||!!f.intraday!==(localMinutes(at)<900)||q?.date!==date||q.code!==target||
    q.baseDate!==expectedCloseDate(shiftDate(date,-1),'CN')||base?.date!==q.baseDate||base.provisional||
    !['正式净值','IOPV','标的指数','场内价格'].includes(q.source)||
    q.source==='标的指数'&&(!feederIndex(code)||q.indexCode!==feederIndex(code)||q.cash!==0)||q.source!==f.source)return '目标 ETF 或估值日期不符';
 const r=exposure*((q.current+q.cash)/q.previous-1);
 if(![q.previous,q.current,base.value,m?.value].every(v=>Number.isFinite(v)&&v>0)||
    !Number.isFinite(q.cash)||q.cash<0||fundCash!=null&&(!Number.isFinite(fundCash)||fundCash<0)||
    !Number.isFinite(r)||Math.abs(r)>.11||m.coverage!==95||m.return!==r||m.dailyReturn!==r||
    m.value!==base.value*(1+r)-(fundCash??0))return '目标 ETF 涨跌或联接基金净值异常';
 return null;
}
export function feederSource(f){
 if(f.source==='IOPV')return (f.etf.provider??'腾讯')+' IOPV';
 if(f.source==='标的指数')return '东方财富 · '+f.etf.indexCode;
 return f.source==='正式净值'?'ETF 正式净值':'场内价格（旧版）';
}

// Keep one observation per source/day. Failed refreshes never move a sample forward.
export function captureFeeder(record,estimates,now){
 if(record.actual||!estimates.length)return;
 const samples={...record.feederSamples};
 for(const f of estimates){
  if(f.retained||f.referenceOnly||f.base.provisional)continue;
  const source=feederSource(f);
  samples[source]={date:f.date,from:f.base.date,rate:f.model.return,observedAt:now,time:f.etf.time};
 }
 record.feederSamples=samples;
}

export function feederStats(code,records,through){
 const groups=new Map();
 for(const key of Object.keys(records).sort().reverse()){
  const r=records[key],a=r.actual,date=key.slice(7);
  if(!key.startsWith(code+':')||date>through||a?.date!==date||!Number.isFinite(a.dailyReturn))continue;
  const samples={...r.feederSamples};
  for(const f of [r.originalForecast,r.forecast]){
   if(f?.model?.method!==METHOD||f.referenceOnly||feederIssue(f,code))continue;
   const observedAt=f===r.forecast&&r.forecastRevisedAt?r.forecastRevisedAt:r.firstForecastAt;
   if(Date.parse(f.calculatedAt)<Date.parse(r.firstActualSeenAt))
    samples[feederSource(f)]??={date:f.date,from:f.base.date,rate:f.model.return,observedAt};
  }
  for(const [source,s] of Object.entries(samples)){
   if(s?.date!==date||!s.from||s.from!==a.previousDate||a.returnFrom&&a.returnFrom!==s.from||a.returnTo&&a.returnTo!==date||!Number.isFinite(s.rate)||
      !(Date.parse(s.observedAt)<Date.parse(r.firstActualSeenAt)))continue;
   const g=groups.get(source)??{source,count:0,total:0};
   if(g.count<30){g.count++;g.total+=Math.abs(s.rate-a.dailyReturn)*100;groups.set(source,g);}
  }
 }
 return Array.from(groups.values(),({source,count,total})=>({source,count,mae:total/count}));
}
