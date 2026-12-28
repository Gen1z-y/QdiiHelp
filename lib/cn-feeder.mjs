import {chinaDate,validDate} from './model.mjs';
import {session,shiftDate,expectedCloseDate} from './calendar.mjs';

export const METHOD='cn-etf-feeder-v1';
// Historical forecasts without fundCode belong to the original 008163 model.
const original='008163',targets=new Map([[original,'515450'],['029712','515480']]);
export const feederTarget=code=>targets.get(code);
const exposure=.95; // 合同比较基准。股票明细仅供查看，不能与目标 ETF 重复计权。
const localMinutes=now=>Math.floor((now.getTime()/60000+480)%1440);
export function feederDay(now){
 const today=chinaDate(now);
 return expectedCloseDate(localMinutes(now)<570?shiftDate(today,-1):today,'CN');
}
export function parseDividend(html,date){
 // 第二列为登记日，第三列为除息日。场内 ETF 两个日期可能不同。
 const rows=[...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(m=>
  [...m[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(c=>c[1].replace(/<[^>]+>/g,'').trim()));
 if(!rows.some(r=>validDate(r[2])&&r[3]?.includes('派现金')))return null;
 const row=rows.find(r=>r[2]===date);
 if(!row)return 0;
 const m=row[3]?.match(/^每([\d.]+)份派现金([\d.]+)元$/);
 return m&&Number(m[1])>0&&Number(m[2])>0?Number(m[2])/Number(m[1]):null;
}

function quoteInput(text,date,now,prior,cash,target){
 const fields=text?.match(new RegExp('v_sh'+target+'="([^"]+)"'))?.[1].split('~');
 const stamp=fields?.[30];
 if(fields?.[2]!==target||!/^\d{14}$/.test(stamp)||stamp.slice(0,8)!==date.replaceAll('-','')||chinaDate(now)!==date)
  throw Error('等待 '+target+' 当日行情');
 const time=stamp.slice(8,10)+':'+stamp.slice(10,12)+':'+stamp.slice(12);
 const minutes=Number(stamp.slice(8,10))*60+Number(stamp.slice(10,12));
 const current=localMinutes(now);
 const cutoff=current<780?Math.min(current,690):Math.min(current,900);
 if(!Number.isFinite(Date.parse(date+'T'+time+'+08:00'))||minutes<570||minutes>current+1||minutes>=900&&current<900||minutes<cutoff-10||current>=900&&minutes<900)
  throw Error(target+' 行情时间不匹配，等待新报价');
 const price=Number(fields[3]),reference=Number(fields[4]),iopv=Number(fields[78]),premium=Number(fields[77]);
 // 腾讯同时给出参考净值和溢价率。仅在二者与现价一致时使用。
 if(iopv>0&&price>0&&fields[77]&&Math.abs((price/iopv-1)*100-premium)<.03&&cash!=null)
  return {source:'IOPV',time,previous:prior.value,current:iopv,cash};
 if(!(price>0&&reference>0))throw Error(target+' 缺少有效参考净值或场内价格');
 // 除息日场内行情按交易所前收参考价计算，不再叠加分红。
 return {source:'场内价格',time,previous:reference,current:price,cash:0};
}
export function feederEstimate({code=original,date,base,now=new Date(),etf,ticker,fundCash,etfCash}){
 const target=feederTarget(code);
 if(!target)throw Error('未配置目标 ETF');
 if(!validDate(date)||session(date,'CN').closed||date!==chinaDate(now)||localMinutes(now)<570||
    !base||base.provisional||base.date!==expectedCloseDate(shiftDate(date,-1),'CN')||!(base.value>0))
  throw Error('等待当日交易及前一交易日联接基金正式净值');
 const prior=etf.find(r=>r.date===base.date),today=etf.find(r=>r.date===date);
 if(!(prior?.value>0)||today?.adjustment)throw Error(target+' 基准净值缺失或发生折算');
 const intraday=localMinutes(now)<900;
 let input;
 if(today&&!intraday){
  const change=today.cumulativeNav-prior.cumulativeNav;
  const cash=today.cumulativeNav>0&&prior.cumulativeNav>0?Math.round((change-today.value+prior.value)*1e6)/1e6:etfCash;
  if(cash==null||cash<0)throw Error(target+' 除息金额未核实');
  input={source:'正式净值',previous:prior.value,current:today.value,cash};
 }else input=quoteInput(ticker,date,now,prior,etfCash,target);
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
    !['正式净值','IOPV','场内价格'].includes(q.source)||q.source!==f.source)return '目标 ETF 或估值日期不符';
 const r=exposure*((q.current+q.cash)/q.previous-1);
 if(![q.previous,q.current,base.value,m?.value].every(v=>Number.isFinite(v)&&v>0)||
    !Number.isFinite(q.cash)||q.cash<0||fundCash!=null&&(!Number.isFinite(fundCash)||fundCash<0)||
    !Number.isFinite(r)||Math.abs(r)>.11||m.coverage!==95||m.return!==r||m.dailyReturn!==r||
    m.value!==base.value*(1+r)-(fundCash??0))return '目标 ETF 涨跌或联接基金净值异常';
 return null;
}