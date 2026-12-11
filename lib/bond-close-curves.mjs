import {session} from './calendar.mjs';
import {chinaDate} from './model.mjs';
import {previousNavDate} from './nav-observation.mjs';
import {mapLimit} from './provider.mjs';

const endpoint='https://www.chinamoney.com.cn/ags/ms/cm-u-bk-currency/ClsYldCurvXml';
const types={
 government:'CYCC000',cdb:'CYCC021',eib:'CYCC024',adbc:'CYCC023',
 mtn:'CYCC82B',cd:'CYCC41B',bank:'CYCC85A',bankCapital:'CYCC862'
};
const terms=new Set([.5,1,2,3,5,7,10,20,30]);
const chinaTime=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});

export function bondCloseReady(target,now){
 const market=session(target,'CN');
 return target===chinaDate(now)&&market.known&&!market.closed&&chinaTime.format(now)>='17:15';
}

function termsFromChart(payload){
 const xml=payload?.data?.dataXml;
 if(payload?.head?.rep_code!=='200'||typeof xml!=='string'||xml.length>300000)return {};
 const axis=xml.match(/<xaxis>([\s\S]*?)<\/xaxis>/)?.[1];
 const graph=xml.match(/<graph\s+gid=['"]0['"][^>]*>([\s\S]*?)<\/graph>/)?.[1];
 if(!axis||!graph)return {};
 const values=part=>[...part.matchAll(/<value\s+xid=['"](\d+)['"][^>]*>\s*(\d+(?:\.\d+)?)\s*<\/value>/g)];
 const axisTerms=new Map(values(axis).map(([,id,term])=>[id,Number(term)]));
 const result={};
 for(const [,id,raw] of values(graph)){
  const term=axisTerms.get(id),rate=Number(raw);
  if(terms.has(term)&&rate>0&&rate<25)result[term]=rate/100;
 }
 return result;
}

export async function loadBondCloseCurves(target,fetcher=fetch){
 const previous=previousNavDate(target);
 if(!previous)return {};
 async function get(date,bondType){
  const url=new URL(endpoint);
  url.search=new URLSearchParams({lang:'CN',bondType,interestRateDate:date,maturityYield:'1',currentYield:'0',futureYield:'0'});
  for(let attempt=0;attempt<2;attempt++){
   try {
    const response=await fetcher(url,{method:'POST',signal:AbortSignal.timeout(4500)});
    if(response.status>=400&&response.status<500)return {};
    if(response.ok){
     const curve=termsFromChart(await response.json());
     if(Object.keys(curve).length)return curve;
    }
   } catch {}
  }
  return {};
 }
 const changes=await mapLimit(Object.entries(types),async ([kind,code])=>{
  const [base,close]=await Promise.all([get(previous,code),get(target,code)]);
  return [kind,Object.fromEntries(Object.keys(close).filter(term=>Number.isFinite(base[term])).map(term=>[term,close[term]-base[term]]))];
 },3);
 return Object.fromEntries(changes);
}
