import {setTimeout as delay} from 'node:timers/promises';
import {dnsErrorCode,fetchWithEastmoneyDns,networkErrorCodes} from './eastmoney-dns.mjs';

const navHost='api.fund.eastmoney.com';
const mobileHost='fundmobapi.eastmoney.com';
export const navEndpoint='https://'+navHost+'/f10/lsjz';
const headers={Referer:'https://fundf10.eastmoney.com/','User-Agent':'Mozilla/5.0 QdiiHelp/1.0'};
const retryableCodes=new Set(['EAI_AGAIN','ECONNRESET','ECONNREFUSED','ETIMEDOUT','UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT','UND_ERR_SOCKET']);
const retryableStatuses=new Set([500,502,503,504,514]);

async function requestNav(host,load,signal){
 for(let attempt=0;;attempt++){
  signal?.throwIfAborted();
  try{return await load();}
  catch(error){
   const codes=networkErrorCodes(error);
   const transient=retryableStatuses.has(error.status)||codes.some(code=>retryableCodes.has(code))||error.name==='TimeoutError'||(!codes.length&&error.message==='fetch failed');
   const timedOut=error.name==='TimeoutError'||codes.some(code=>code==='ETIMEDOUT'||code.endsWith('_TIMEOUT'));
   if(!attempt&&transient&&!(signal&&(timedOut||signal.aborted))){
    await delay(500,undefined,{signal});continue;
   }
   const reason=dnsErrorCode(error)?'域名解析失败':timedOut?'请求超时':error.message==='fetch failed'?'网络连接失败':error.message;
   const detail=codes.length?'（'+[...new Set(codes)].join('、')+'）':'';
   throw new Error('天天基金净值接口 '+host+' 请求失败：'+reason+detail,{cause:error});
  }
 }
}

function validNavRow(row){
 return row&&/^\d{4}-\d{2}-\d{2}$/.test(row.FSRQ)&&Number.isFinite(Number(row.DWJZ))&&Number(row.DWJZ)>0;
}

function normalizeMobilePage(data){
 const {Datas,TotalCount,Expansion}=data??{};
 const bonus=Expansion?.BonusList;
 if(data?.Success!==true||data.ErrCode!==0||!Array.isArray(Datas)||!Number.isInteger(TotalCount)||TotalCount<Datas.length
    ||Datas.some(row=>!validNavRow(row))
    ||(bonus!=null&&!Array.isArray(bonus))){
  throw new Error('返回的正式净值格式异常');
 }
 const distribution=new Map();
 for(const event of bonus??[]){
  if(!event?.Remarks)continue;
  const prev=distribution.get(event.FSRQ);
  distribution.set(event.FSRQ,prev?prev+'；'+event.Remarks:event.Remarks);
 }
 return {TotalCount,Data:{LSJZList:Datas.map(row=>({...row,FHSP:distribution.get(row.FSRQ)??row.FHSP}))}};
}

function mobilePage(primary,page){
  const mobile=new URL('https://'+mobileHost+'/FundMNewApi/FundMNHisNetList');
  mobile.search=new URLSearchParams({
   FCODE:primary.searchParams.get('fundCode'),pageIndex:page,pageSize:primary.searchParams.get('pageSize'),
   deviceid:'qdiihelp',plat:'Android',product:'EFund',version:'6.5.5',
  }).toString();
  return mobile;
}

function latestDate(page){
 const rows=page?.Data?.LSJZList;
 if(!Array.isArray(rows))return '';
 return rows.reduce((date,row)=>validNavRow(row)&&row.FSRQ>date?row.FSRQ:date,'');
}

// Only the single-page refresh races sources. History must keep its page sequence.
async function latestNav(primary,load,previous){
 const lastDate=latestDate(previous);
 function validate(page){
  const date=latestDate(page);
  if(!date)throw Error('未获取到有效正式净值');
  if(date<lastDate)throw Error('返回的净值日期早于已获取的 '+lastDate);
 }
 const controller=new AbortController();
 const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(7500)]);
 const first=requestNav(navHost,async()=>{
  const page=await load(primary.href,false,signal);
  validate(page);
  return page;
 },signal);
 const second=async()=>{
  const needed=await Promise.race([first.then(()=>false,()=>true),delay(1500,true,{signal})]);
  if(!needed)return first;
  signal.throwIfAborted();
  const mobile=mobilePage(primary,'1');
  return requestNav(mobileHost,async()=>{
   const page=normalizeMobilePage(await load(mobile.href,true,signal));
   validate(page);
   return page;
  },signal);
 };
 try{return await Promise.any([first,second()]);}
 catch(error){
  const [main,backup]=error.errors;
  throw new Error(main.message+'；备用'+backup.message,{cause:error});
 }finally{controller.abort();}
}

export function createNavPageLoader(fetcher=fetch,decode=response=>response.json(),{latest=false,previous}={}){
 let firstDnsError;
 async function load(url,recoverDns=false,signal=AbortSignal.timeout(14000)){
  const options={headers,signal};
  const response=await (recoverDns?fetchWithEastmoneyDns(fetcher,url,options):fetcher(url,options));
  if(!response.ok)throw Object.assign(new Error('数据源返回 HTTP '+response.status),{status:response.status});
  return decode(response);
 }
 return async url=>{
  const primary=new URL(url);
  const page=primary.searchParams.get('pageIndex');
  if(latest&&page==='1')return latestNav(primary,load,previous);
  if(!firstDnsError){
   try{return await requestNav(navHost,()=>load(url));}
   catch(error){
    // Keep all pages of a history download on the same source.
    if(page!=='1'||!dnsErrorCode(error.cause))throw error;
    firstDnsError=error;
   }
  }
  const mobile=mobilePage(primary,page);
  try{return await requestNav(mobileHost,async()=>normalizeMobilePage(await load(mobile.href,true)));}
  catch(error){throw new Error(firstDnsError.message+'；备用'+error.message,{cause:error});}
 };
}
