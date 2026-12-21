import test from 'node:test';
import assert from 'node:assert/strict';
import {fxMovement,configureFxStorage,clearProviderCache} from '../lib/provider.mjs';
import {configureQuoteCache} from '../lib/quote-cache.mjs';

test('T日中间价优先于更快备用，排除T+1汇率，同一区间并发与重读共用快照',async()=>{
 const real=globalThis.fetch;let official=0,backup=0;const saved=new Map();configureQuoteCache(null);configureFxStorage({read:k=>saved.get(k),write:(k,v)=>saved.set(k,v)});
 try{
  globalThis.fetch=async url=>{
   if(String(url).includes('frankfurter')){backup++;return {ok:true,text:async()=>JSON.stringify({rates:{'2026-10-09':{USD:1/7},'2026-10-12':{USD:1/7.1}}})};}
   official++;await new Promise(r=>setTimeout(r,2800));return {ok:true,text:async()=>JSON.stringify({data:{klines:['2026-10-09,0,7,0,0','2026-10-12,0,6.93,0,0','2026-10-13,0,6,0,0']}})};
  };
  const [a,b]=await Promise.all([fxMovement('USD','2026-10-09','2026-10-12'),fxMovement('USD','2026-10-09','2026-10-12')]);
  assert.equal(a,b);assert.equal(a.target.date,'2026-10-12');assert.equal(a.target.close,6.93);assert.ok(Math.abs(a.return+.01)<1e-12);assert.equal(a.source,'人民币中间价');assert.equal(official,1);assert.equal(backup,0);
  globalThis.fetch=async()=>{throw Error('offline');};assert.equal(await fxMovement('USD','2026-10-09','2026-10-12'),a);
 }finally{globalThis.fetch=real;configureFxStorage(null);await clearProviderCache();}
});

test('中间价失败才启用备用并明确标记参考口径',async()=>{
 const real=globalThis.fetch;configureQuoteCache(null);
 try{
  globalThis.fetch=async url=>{if(!String(url).includes('frankfurter'))throw Error('offline');return {ok:true,text:async()=>JSON.stringify({rates:{'2026-10-09':{USD:1/7},'2026-10-12':{USD:1/7.1}}})};};
  const rate=await fxMovement('USD','2026-10-09','2026-10-12');assert.equal(rate.referenceOnly,true);assert.match(rate.source,/ECB/);
 }finally{globalThis.fetch=real;await clearProviderCache();}
});

test('慢中间价期间并行准备备用，优先保留有效中间价，另一币种失败时可共用备用',async t=>{
 const real=globalThis.fetch;
 const rates=new Map(),primary=new Map(),backups=[];
 t.mock.timers.enable({apis:['setTimeout']});
 configureQuoteCache(null);
 configureFxStorage({read:key=>rates.get(key),write:(key,value)=>rates.set(key,value)});
 t.after(async()=>{for(const gate of [...primary.values(),...backups])gate.reject(Error('cleanup'));globalThis.fetch=real;configureFxStorage(null);await clearProviderCache();});
 globalThis.fetch=async(url,{signal})=>{
  const gate=Promise.withResolvers();
  if(String(url).includes('frankfurter'))backups.push({...gate,signal});
  else primary.set(new URL(url).searchParams.get('secid'),gate);
  return gate.promise;
 };
 const usd=fxMovement('USD','2026-10-09','2026-10-12');
 const hkd=fxMovement('HKD','2026-10-09','2026-10-12');
 const flush=()=>new Promise(resolve=>setImmediate(resolve));
 await flush();
 t.mock.timers.tick(3000);await flush();
 assert.equal(backups.length,1);
 primary.get('120.USDCNYC').resolve(Response.json({data:{klines:['2026-10-09,0,7','2026-10-12,0,6.93']}}));
 assert.equal((await usd).target.close,6.93);
 assert.equal(backups[0].signal.aborted,false);
 backups[0].resolve(Response.json({rates:{'2026-10-09':{HKD:1/0.9},'2026-10-12':{HKD:1/0.91}}}));
 await flush();
 assert.equal(rates.size,1,'未确认主源失败前不能封存备用值');
 primary.get('120.HKDCNYC').reject(Error('offline'));
 const value=await hkd;
 assert.equal(value.referenceOnly,true);
 assert.ok(Math.abs(value.target.close-0.91)<1e-10);
 assert.equal(backups.length,1);
});

test('慢主源成功时取消无人等待的备用请求，不让备用先返回的值覆盖主源',async t=>{
 const real=globalThis.fetch;
 configureQuoteCache(null);
 t.mock.timers.enable({apis:['setTimeout']});
 t.after(async()=>{globalThis.fetch=real;await clearProviderCache();});
 for(const fast of [true,false]){
  const main=Promise.withResolvers();
  let backupSignal;
  globalThis.fetch=async(url,{signal})=>{
   if(!String(url).includes('frankfurter'))return main.promise;
   backupSignal=signal;
   if(fast)return Response.json({rates:{'2026-10-09':{USD:1/7},'2026-10-12':{USD:1/7.1}}});
   return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
  };
  const pending=fxMovement('USD','2026-10-09','2026-10-12');
  t.mock.timers.tick(3000);await new Promise(resolve=>setImmediate(resolve));
  main.resolve(Response.json({data:{klines:['2026-10-09,0,7','2026-10-12,0,6.95']}}));
  const value=await pending;
  assert.ok(backupSignal);
  assert.equal(value.source,'人民币中间价');
  assert.equal(value.target.close,6.95);
  if(!fast)assert.ok(backupSignal.aborted,'没有等待者时取消尚未完成的备用请求');
  await clearProviderCache();
 }
});
