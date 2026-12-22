import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createNavPageLoader,navEndpoint} from '../lib/nav-source.mjs';

const row={FSRQ:'2026-12-18',DWJZ:'1.04',JZZZL:'1'};
const page=()=>Response.json({TotalCount:1,Data:{LSJZList:[row]}});
const blocked=signal=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));

test('主源无响应时一秒内启用有效备用净值',async()=>{
 const load=createNavPageLoader(async(url,{signal})=>{
  if(url.startsWith(navEndpoint))return blocked(signal);
  return Response.json({Success:true,ErrCode:0,TotalCount:1,Datas:[row]});
 },undefined,{latest:true});
 const start=performance.now();
 const data=await load(navEndpoint+'?fundCode=987654&pageIndex=1&pageSize=120');
 assert.equal(data.Data.LSJZList[0].DWJZ,'1.04');
 assert.ok(performance.now()-start<1100);
});

test('连续双源超时缩短后续等待，仍请求每只基金，下轮恢复正常等待',{timeout:35000},async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qdii-nav-timeout-'));
 const watchlist=Array.from({length:12},(_,i)=>String(920000+i));
 const profiles=Object.fromEntries(watchlist.map(code=>[code,{profile:{name:'测试股票基金',bond:false},fetchedAt:new Date().toISOString()}]));
 process.env.QDII_STORAGE='json';process.env.PORT='0';process.env.QDII_DATA_FILE=path.join(dir,'state.json');
 fs.writeFileSync(process.env.QDII_DATA_FILE,JSON.stringify({version:1,watchlist,profiles,records:{},lastView:{}}));
 const original=globalThis.fetch,seen=new Set(),logs=[];
 let app,recover=false;
 const log=console.log;
 console.log=(...args)=>{logs.push(args.join(' '));};
 globalThis.fetch=async(input,{signal}={})=>{
  const url=new URL(input);
  if(url.searchParams.get('pageSize')==='120'){
   if(!recover){
    seen.add(url.searchParams.get('fundCode')??url.searchParams.get('FCODE'));
    return blocked(signal);
   }
   if(url.hostname==='fundmobapi.eastmoney.com')return blocked(signal);
   await delay(3300,undefined,{signal});
   return page();
  }
  if(url.pathname==='/f10/lsjz')return page();
  throw Error('unavailable');
 };
 try{
  app=await import('../server.mjs');await app.serverReady;
  const start=performance.now();
  const result=await app.startRefresh({date:row.FSRQ}).promise;
  const elapsed=Math.round(performance.now()-start);
  t.diagnostic('12 funds, both sources unavailable: '+elapsed+' ms');
  assert.equal(result.refreshTask.counts.failed,12);
  assert.equal(seen.size,12);
  assert.ok(result.items.every(item=>/请求超时.*备用.*请求超时/.test(item.error)));
  assert.ok(elapsed<14500,'repeated full timeouts: '+elapsed+' ms');
  assert.ok(logs.some(line=>line.includes('api.fund.eastmoney.com')&&line.includes('超时')));
  assert.ok(logs.some(line=>line.includes('fundmobapi.eastmoney.com')&&line.includes('超时')));
  assert.ok(!logs.join('').includes('920000'));
  recover=true;
  const next=await app.startRefresh({date:row.FSRQ,codes:[watchlist[0]]}).promise;
  assert.equal(next.items[0].record.actual.value,1.04);
 }finally{
  if(app)await app.shutdown();
  console.log=log;globalThis.fetch=original;
  fs.rmSync(dir,{recursive:true,force:true});
 }
});
test('慢响应记录连接和响应耗时，日志不含请求参数',async t=>{
 const {createServer}=await import('node:http');
 const {once}=await import('node:events');
 const srv=createServer((req,res)=>setTimeout(()=>res.end(JSON.stringify({Data:{LSJZList:[row]}})),1100));
 srv.listen(0,'127.0.0.1');await once(srv,'listening');
 const lines=[],log=console.log;
 console.log=line=>lines.push(line);
 try{
  const load=createNavPageLoader(async(url,options)=>{
   if(!url.startsWith(navEndpoint))return blocked(options.signal);
   return fetch('http://127.0.0.1:'+srv.address().port,options);
  },undefined,{latest:true});
  await load(navEndpoint+'?fundCode=985678&pageIndex=1&pageSize=120');
  const line=lines.find(v=>v.includes('api.fund.eastmoney.com'));
  assert.match(line,/TCP=\d+ms/);
  assert.match(line,/响应头=1\d{3}ms/);
  assert.doesNotMatch(line,/985678|fundCode/);
 }finally{console.log=log;srv.close();srv.closeAllConnections();}
});
test('同轮双源连续超时后仍容许约两秒的域名解析延迟',async()=>{
 const {withNavBatch}=await import('../lib/nav-source.mjs');
 const load=createNavPageLoader(async(url,{signal})=>{
  if(!url.includes('981003'))throw new DOMException('timeout','TimeoutError');
  if(!url.startsWith(navEndpoint))return blocked(signal);
  await new Promise((resolve,reject)=>{
   const timer=setTimeout(resolve,2150);
   signal.addEventListener('abort',()=>{clearTimeout(timer);reject(signal.reason);},{once:true});
  });
  return page();
 },undefined,{latest:true});
 const get=code=>load(navEndpoint+'?fundCode='+code+'&pageIndex=1&pageSize=120');
 await withNavBatch(async()=>{
  await assert.rejects(get('981001'),/请求超时/);
  await assert.rejects(get('981002'),/请求超时/);
  assert.equal((await get('981003')).Data.LSJZList[0].DWJZ,'1.04');
 });
});
