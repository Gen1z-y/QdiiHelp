import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../lib/store.mjs';

test('持仓独立保存、重载、旧页面保护、跨站保护和清除',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qdii-positions-'));
 const file=path.join(dir,'state.json'),date='2026-12-10',code='123456',key=code+':'+date;
 const nav={date,value:1.2,dailyReturn:.01};
 process.env.QDII_STORAGE='json';process.env.PORT='0';process.env.QDII_DATA_FILE=file;
 fs.writeFileSync(file,JSON.stringify({version:1,watchlist:[code],fundGroups:{[code]:'held'},
  profiles:{[code]:{profile:{name:'测试债基',bond:true}}},
  lastView:{[key]:{code,name:'测试债基',date,bond:true,latestNav:nav}},records:{[key]:{actual:nav}}}));
 const app=await import('../server.mjs');await app.serverReady;
 try{
  const root='http://127.0.0.1:'+app.server.address().port;
  // An OS-assigned test port may be on the browser fetch blocklist.
  const requestJson=async(route,method='GET',data,headers={},status=200)=>{
   const res=await new Promise((resolve,reject)=>{
    const payload=JSON.stringify(data)??'';
    http.request(root+route,{method,headers:{...headers,'Content-Length':Buffer.byteLength(payload)}},resolve).on('error',reject).end(payload);
   });
   res.setEncoding('utf8');
   let raw='';for await(const part of res)raw+=part;
   assert.equal(res.statusCode,status,raw);return JSON.parse(raw);
  };
  const api=(...args)=>requestJson('/api/portfolio',...args);
  const request={code,amount:12345,profit:-200,date,value:1.2,id:null};
  assert.deepEqual((await api()).breakdown,[]);
  assert.equal((await api()).summary.count,0);
  await api('PUT',request,{Origin:'https://example.org'},403);
  await api('PUT',{...request,code:'666666'},{},400);
  await api('PUT',{...request,value:1},{},400);
  await api('PUT',request);
  const saved=await api(),id=saved.items[0].position.id;
  assert.equal(saved.items[0].incomeGroup,'债基');
  assert.deepEqual(saved.breakdown,[{name:'债基',...saved.summary}]);
  assert.equal(saved.summary.profit,-200);assert.equal(saved.summary.cost,12545);
  assert.equal(new Store(file).data.portfolioEntries[code].id,id);
  assert.equal(JSON.stringify(await requestJson('/api/funds?cached=1')).includes(id),false);
  await api('PUT',request,{},400);
  await api('PUT',{...request,profit:500,id});
  const updated=await api();assert.equal(updated.summary.profit,500);
  const history=path.join(dir,'data','history');
  fs.mkdirSync(history,{recursive:true});
  fs.writeFileSync(path.join(history,code+'.json'),JSON.stringify({schema:2,code,rows:[{date:'2026-12-11',value:1.212},nav]}));
  const after=await api();
  assert.equal(after.summary.change,123.45);
  assert.deepEqual(after.items[0].days,[{date:'2026-12-11',amount:123.45}]);
  assert.equal(after.summary.profit,623.45);
  assert.equal(after.summary.amount,12468.45);
  assert.deepEqual((await api()).summary,after.summary);
  await api('PUT',{...request,id:updated.items[0].position.id},{},400);
  await api('DELETE',{code,id},{},400);
  const terms={code,id:updated.items[0].position.id,action:'plan',frequency:'weekly',amount:606,start:'2026-12-11'};
  await api('PUT',terms);
  await api('PUT',terms,{},400);
  const invested=await api(),holding=invested.items[0];
  assert.equal(invested.summary.amount,13074.45);
  assert.equal(invested.summary.profit,623.45);
  assert.equal(invested.summary.change,123.45);
  const originalTray=await requestJson('/api/tray/funds');
  assert.equal('actualIncome' in originalTray.items[0],false);
  const panel=await requestJson('/api/tray/funds?income=1');
  assert.equal('history' in panel,false);
  assert.equal('difference' in panel.items[0],false);
  assert.equal(panel.total.date,panel.items[0].date);
  assert.equal(panel.total.actual.value,panel.items[0].actualIncome);
  assert.equal(JSON.stringify(panel).includes(invested.items[0].position.id),false);
  assert.equal(new Store(file).data.portfolioEntries[code].plans[0].amount,606);
  assert.deepEqual((await api()).summary,invested.summary);
  await api('PUT',{code,id:holding.position.id,action:'skip',date:terms.start});
  const skipped=await api();
  assert.deepEqual(skipped.summary,after.summary);
  await api('PUT',{code,id:skipped.items[0].position.id,action:'restore',date:terms.start});
  const restored=await api();
  assert.deepEqual(restored.summary,invested.summary);
  await api('PUT',{code,id:restored.items[0].position.id,amount:13074.45,profit:623.45,date:terms.start,value:1.212});
  const calibrated=await api();
  assert.equal(calibrated.summary.amount,13074.45);
  assert.deepEqual(calibrated.items[0].days,after.items[0].days);
  assert.equal(calibrated.items[0].investment.active.frequency,'weekly');
  assert.equal(calibrated.items[0].investment.entries.some(e=>e.date===terms.start),false);
  await api('DELETE',{code,id:calibrated.items[0].position.id});
  assert.deepEqual((await api()).breakdown,[]);
  assert.equal((await api()).summary.count,0);
  const empty=await requestJson('/api/tray/funds?income=1');
  assert.deepEqual(empty.items,[]);
  assert.deepEqual(empty.breakdown,[]);
  assert.equal(empty.total.date,null);
  assert.deepEqual(empty.total.actual,{count:0,value:null});
  assert.deepEqual(empty.total.estimate,{count:0,value:null});
  const disk=new Store(file).data;
  assert.deepEqual(disk.portfolioEntries,{});assert.deepEqual(disk.watchlist,[code]);
 }finally{await app.shutdown();}
});
