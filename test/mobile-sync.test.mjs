import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createDecipheriv} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {mobileSync,seal} from '../lib/mobile-sync.mjs';
import {mobileData,mergeMobile} from '../lib/mobile-data.mjs';
import {calculate} from '../android/engine.mjs';

const code='021000',date='2026-12-23';
async function example(){
 const data={watchlist:[code,'111111'],profiles:{[code]:{profile:{name:'测试纳斯达克100指数'}}},
  portfolioEntries:{[code]:{date,value:1,amount:10000,profit:0}},records:{'111111:2026-12-22':{secret:42}},privateNotes:'secret'};
 return {...await mobileData(data,()=>[{date,value:1}]),revision:1,exportedAt:'2026-12-25T00:00:00Z'};
}

test('仅导出持仓，配对后加密上传，跳过重复数据，重试失败并支持停用',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qdii-mobile-test-'));
 try{
  const data=await example(),file=path.join(dir,'mobile.bin');
  assert.deepEqual(data.watchlist,[code]);assert.doesNotMatch(JSON.stringify(data),/secret|111111/);
  let count=0,raw,config;
  const sync=mobileSync({file,crypt:x=>x,busy:()=>false,snapshot:async()=>data,write:async(c,b)=>{
   if(++count===1)throw Error('network');config=c;raw=b;
  }});
  assert.equal(sync.sync(),null);sync.configure({account:'test@example.invalid',password:'demo'});
  await sync.sync();assert.ok(sync.status().error);
  await sync.sync(true);assert.equal(sync.status().error,null);
  await sync.sync();assert.equal(count,2);
  const pair=sync.pair();assert.match(pair.image,/^data:image\/gif;base64,/);
  assert.deepEqual(JSON.parse(Buffer.from(pair.text.slice(5),'base64url')),config);
  assert.equal(raw.includes(Buffer.from(code)),false);
  function read(bytes){
   const dec=createDecipheriv('aes-256-gcm',Buffer.from(config.key,'base64'),bytes.subarray(4,16));
   dec.setAAD(bytes.subarray(0,4));dec.setAuthTag(bytes.subarray(-16));
   return JSON.parse(gunzipSync(Buffer.concat([dec.update(bytes.subarray(16,-16)),dec.final()])));
  }
  assert.deepEqual(read(raw).portfolioEntries,data.portfolioEntries);
  raw[17]^=1;assert.throws(()=>read(raw));assert.notDeepEqual(raw,seal(data,config.key));
  sync.disable();assert.equal(fs.existsSync(file),false);assert.equal(sync.status().enabled,false);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('手机以电脑持仓为准，旧行情不会覆盖手机新增净值，云端删除基金也生效',async()=>{
 const local=await example(),remote=await example();
 local.history[code].unshift({date:'2026-12-24',value:1.1});
 remote.revision=2;remote.portfolioEntries[code].amount=12345;
 const next=mergeMobile(local,remote);
 assert.equal(next.portfolioEntries[code].amount,12345);assert.equal(next.history[code][0].value,1.1);
 assert.equal(mergeMobile(next,await example()),next);
 const removed=mergeMobile(next,{...await mobileData({watchlist:[]},()=>[]),revision:3});
 assert.deepEqual(removed.watchlist,[]);assert.deepEqual(removed.history,{});
});

test('电脑离线时手机独立刷新美股指数、汇率和正式收益，重开保留公布前预估',async()=>{
 const Original=Date,real=globalThis.fetch;
 let published=false,now='2026-12-25T10:00:00+08:00';
 globalThis.Date=class extends Original{
  constructor(...args){super(...(args.length?args:[now]));}static now(){return Original.parse(now)}
 };
 const hits=[];
 globalThis.fetch=async input=>{
  const url=String(input);hits.push(new URL(url).hostname);
  let data;
  if(url.includes('/lsjz'))data={Data:{LSJZList:[
    ...(published?[{FSRQ:'2026-12-24',DWJZ:'1.004',JZZZL:'0.4'}]:[]),
    {FSRQ:date,DWJZ:'1',JZZZL:'0'},{FSRQ:'2026-12-22',DWJZ:'1',JZZZL:'0'}]}};
  else if(url.includes('usfqkline'))data={data:{usNDX:{qt:{usNDX:[0,0,'.NDX']},day:[[date,100,100],['2026-12-24',101,101]]}}};
  else if(url.includes('kline/get'))data={data:{klines:[date+',7,7','2026-12-24,7,7']}};
  else return new Response('',{status:404});
  return Response.json(data);
 };
 try{
  const synced=await calculate(null,await example(),false);
  const before=await calculate(synced.state,null,true);
  assert.equal(before.result.items[0].estimateIncome,100,JSON.stringify(before.result));
  assert.equal(before.result.items[0].actualIncome,null);
  published=true;now='2026-12-25T11:00:00+08:00';
  const after=await calculate(before.state,null,true);
  assert.equal(after.result.items[0].actualIncome,40);
  const cached=await calculate(JSON.parse(JSON.stringify(after.state)),null,false);
  assert.deepEqual(cached.result.total,after.result.total);
  assert.equal(cached.result.total.estimate.value,100);
  assert.ok(hits.includes('web.ifzq.gtimg.cn')&&hits.includes('push2his.eastmoney.com'));
  assert.equal(hits.some(h=>h==='localhost'||h==='127.0.0.1'||h==='dav.jianguoyun.com'),false);
 }finally{globalThis.fetch=real;globalThis.Date=Original;}
});

test('债基按区间起点份额计入定投，单独重新同步不重复增加份额',async()=>{
 const Original=Date,real=globalThis.fetch;
 globalThis.Date=class extends Original{
  constructor(...args){super(...(args.length?args:['2026-12-25T21:00:00+08:00']));}static now(){return Original.parse('2026-12-25T21:00:00+08:00')}
 };
 const bond='006337';
 globalThis.fetch=async input=>{
  if(!String(input).includes('/lsjz'))return new Response('',{status:404});
  return Response.json({Data:{LSJZList:[
   {FSRQ:'2026-12-25',DWJZ:'0.999',JZZZL:'-0.1'},
   {FSRQ:'2026-12-24',DWJZ:'1',JZZZL:'0'},
   {FSRQ:date,DWJZ:'1',JZZZL:'0'}
  ]}});
 };
 try{
  const data={watchlist:[bond],profiles:{[bond]:{profile:{name:'测试短债',bond:true}}},
   portfolioEntries:{[bond]:{amount:10000,date,value:1,plans:[{start:'2026-12-24',frequency:'daily',amount:100}]}}};
  const cloud={...await mobileData(data,()=>[{date,value:1}]),revision:5};
  const a=await calculate(null,cloud,true);
  assert.equal(a.result.items[0].actualIncome,-10.1);
  assert.equal(a.result.breakdown[0].name,'债基');
  assert.equal(a.result.items[0].fundType,'bond');
  const b=await calculate(a.state,null,false);
  assert.equal(b.result.total.actual.value,-10.1);
  const c=await calculate(b.state,{...cloud,revision:6,portfolioEntries:{[bond]:{amount:20000,date,value:1}}},false);
  assert.equal(c.result.total.actual.value,-20);
 }finally{globalThis.fetch=real;globalThis.Date=Original;}
});

test('仅允许向固定 WebDAV 文件上传密文，禁用重定向，不在错误中回显账号和应用密码',async()=>{
 const {upload}=await import('../lib/mobile-sync.mjs');
 const real=globalThis.fetch;
 try{
  let request;
  globalThis.fetch=async(url,opt)=>{request={url,opt};return new Response('',{status:401});};
  await assert.rejects(upload({account:'nobody',password:'secret',id:'demo'},Buffer.from('cipher')),e=>
   e.message.includes('401')&&!/nobody|secret/.test(e.message));
  assert.equal(request.url,'https://dav.jianguoyun.com/dav/QdiiHelp/QdiiHelp-demo.enc');
  assert.equal(request.opt.redirect,'error');assert.equal(request.opt.method,'PUT');
  assert.equal(request.opt.body.toString(),'cipher');
 }finally{globalThis.fetch=real;}
});

test('坚果云缺少同步目录时自动创建后重试，兼容目录已经存在',async()=>{
 const {upload}=await import('../lib/mobile-sync.mjs');
 const real=globalThis.fetch,dir='https://dav.jianguoyun.com/dav/QdiiHelp/',key='a'.repeat(32);
 const file=dir+'QdiiHelp-'+key+'.enc',payload=Buffer.from('cipher');
 const android=fs.readFileSync(new URL('../android/src/Storage.kt',import.meta.url),'utf8');
 assert.ok(android.includes(dir+'QdiiHelp-"+id+".enc'));
 try{
  for(const sequence of [[404,201,201],[409,405,204],[404,405,404],[404,403]]){
   const calls=[];
   globalThis.fetch=async(url,options)=>{
    calls.push([url,options.method,options.body]);
    return new Response(null,{status:sequence[calls.length-1]});
   };
   const task=upload({id:key,account:'demo',password:'mock'},payload);
   if(sequence.at(-1)===404)await assert.rejects(task,/QdiiHelp 同步文件夹/);
   else if(sequence.at(-1)===403)await assert.rejects(task,/目录写权限/);
   else await task;
   assert.deepEqual(calls,[[file,'PUT',payload],[dir,'MKCOL',undefined],[file,'PUT',payload]].slice(0,sequence.length));
  }
 }finally{globalThis.fetch=real;}
});

test('手机同步在定投管理右侧且只有一个入口',()=>{
 const html=fs.readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
 assert.equal(html.match(/id="openMobile"/g)?.length,1);
 assert.match(html,/<span>定投管理<\/span><\/button><button[^>]+id="openMobile"[^>]+aria-controls="mobileDialog"/);
});
