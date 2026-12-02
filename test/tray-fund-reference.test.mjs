import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('desktop preserves an expired same-day curve with its timestamp until the target rolls over',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'qdii-tray-reference-'));
 const target='2026-11-30',prior='2026-11-27';
 const codes=['111111','222222','333333'];
 process.env.PORT='0';
 process.env.QDII_STORAGE='json';
 process.env.QDII_DATA_FILE=path.join(root,'state.json');
 const actual={date:target,previousDate:prior,value:1.001,dailyReturn:.001};
 const records={
  ['111111:'+target]:{actual},
  ['222222:'+target]:{bondCurve:{date:target,time:'15:52',baseDate:prior,return:-.00004}},
  ['333333:'+target]:{actual,bondCurve:{date:target,time:'16:35',baseDate:prior,return:.0007}}
 };
 const lastView=Object.fromEntries(codes.map(code=>[code+':'+target,{
  code,name:'模拟基金 '+code,bond:true,date:target,asOf:target,record:records[code+':'+target],
  latestNav:{date:prior,value:1},checkedAt:target+'T08:00:00Z'
 }]));
 const reference=value=>({indexDate:target,return:value,factors:['000012','000013','000832'].map(symbol=>({symbol,date:target,dayReturn:0}))});
 fs.writeFileSync(process.env.QDII_DATA_FILE,JSON.stringify({version:1,watchlist:codes,records,lastView,bondRefs:{
  '111111':reference(.00044),
  '222222':{return:null,unavailable:'拟合质量不足（R² 0.21）'},
  '333333':{...reference(.00162),adaptive:{status:'unreliable'}}
 }}));
 let now=target+'T16:00:00+08:00',app;
 const RealDate=Date,fetchLocally=globalThis.fetch;
 globalThis.Date=class extends RealDate{
  constructor(...args){super(...(args.length?args:[now]));}
  static now(){return RealDate.parse(now);}
 };
 globalThis.fetch=async()=>{throw Error('This test must only read cached data');};
 try{
  app=await import('../server.mjs');
  await app.serverReady;
  const url='http://127.0.0.1:'+app.server.address().port+'/api/tray/funds';
  async function desktop(){
   const response=await fetchLocally(url);
   assert.equal(response.status,200);
   return (await response.json()).items;
  }
  const daytime=await desktop();
  assert.deepEqual(daytime.map(({code,estimate,estimateLabel})=>[code,estimate,estimateLabel]),[
   ['111111',.00044,'指数拟合参考'],
   ['222222',-.00004,'银行间曲线参考'],
   ['333333',.0007,'封存参考']
  ]);
  now=target+'T21:30:00+08:00';
  const evening=await desktop();
  assert.deepEqual(evening.map(item=>item.estimate),[.00044,-.00004,.0007]);
  assert.match(evening[1].estimateLabel,/已过期/);
  assert.match(evening[1].estimateNote,/15:52/);
  assert.equal(evening[1].actual,null);
  assert.equal(evening[2].actual,.001);
  assert.match(evening[2].estimateNote,/16:35/);

  now='2026-12-01T10:00:00+08:00';
  const nextDay=await desktop();
  assert.equal(nextDay[1].estimate,null);
 }finally{
  if(app)await app.shutdown();
  globalThis.Date=RealDate;
  globalThis.fetch=fetchLocally;
 }
});
