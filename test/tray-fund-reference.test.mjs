import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('托盘持续汇总同日曲线预估并保留行情时间，换日后不沿用',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'qdii-tray-reference-'));
 const target='2026-11-30',prior='2026-11-27';
 const codes=['111111','222222','333333','444444'];
 process.env.PORT='0';
 process.env.QDII_STORAGE='json';
 process.env.QDII_DATA_FILE=path.join(root,'state.json');
 const actual={date:target,previousDate:prior,value:1.001,dailyReturn:.001};
 const records={
  ['111111:'+target]:{actual},
  ['222222:'+target]:{bondCurve:{date:target,time:'15:52',baseDate:prior,return:-.00004}},
  ['333333:'+target]:{actual,bondCurve:{date:target,time:'16:35',baseDate:prior,return:.0007}},
  ['444444:'+target]:{
   bondCurve:{method:'bond-curve-v1',date:target,baseDate:prior,time:'15:52',return:.0008},
   bondBlend:{date:target,baseDate:prior,time:'15:53',return:.0009},
   bondIndexReference:{date:target,baseDate:prior,capturedAt:target+'T07:54:00Z',return:.001},
   bondPartialCurve:{date:target,baseDate:prior,time:'15:53',return:.00015,coverage:.36,partial:true}
  }
 };
 const lastView=Object.fromEntries(codes.map(code=>[code+':'+target,{
  code,name:'模拟基金 '+code,bond:true,date:target,asOf:target,record:records[code+':'+target],
  latestNav:{date:prior,value:1},checkedAt:target+'T08:00:00Z'
 }]));
 const reference=value=>({indexDate:target,return:value,factors:['000012','000013','000832'].map(symbol=>({symbol,date:target,dayReturn:0}))});
 fs.writeFileSync(process.env.QDII_DATA_FILE,JSON.stringify({version:1,watchlist:codes,records,lastView,
  fundGroups:{'111111':'held','222222':'watch','333333':'held','444444':'held'},
  portfolioEntries:{
   '222222':{amount:10000,cost:10000,date:prior,value:1},
   '333333':{amount:0,date:prior,value:1,plans:[{start:'2026-12-01',frequency:'daily',amount:100}]},
   '444444':{amount:0,date:prior,value:1,plans:[{start:prior,frequency:'weekly',amount:10000}]}
  },
  bondHoldingsSnapshots:{'444444':{disclosures:[{schema:1,asOf:'2026-09-30',publishedAt:'2026-10-27',stockWeight:0,
   categories:{government:10,financial:90,policy:90,convertible:0,total:100}}]}},bondRefs:{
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
  const panel=async()=>await (await fetchLocally(url+'?income=1')).json();
  const dayPanel=await panel();
  const panelOrder=['222222','444444'];
  assert.deepEqual(dayPanel.items.map(item=>item.code),panelOrder);
  assert.equal(dayPanel.items[1].estimateIncome,1.5);
  assert.equal(dayPanel.items[1].estimateLabel,null);
  assert.equal(dayPanel.items[1].incomeNote,undefined);
  assert.doesNotMatch(dayPanel.items[1].estimateNote,/局部/);
  assert.equal(dayPanel.items[0].estimateIncome,-0.4);
  assert.deepEqual(dayPanel.total.estimate,{count:2,value:1.1});
  assert.deepEqual(dayPanel.breakdown,[{name:'债基',estimate:dayPanel.total.estimate,actual:dayPanel.total.actual,pending:2}]);
  const {watchItems,...incomeOnly}=await (await fetchLocally(url+'?income=1&watch=1')).json();
  assert.deepEqual(incomeOnly,dayPanel);
  // A watch group with an actual position stays held. An unconfirmed plan stays below.
  assert.deepEqual(watchItems.map(f=>[f.code,f.fundType,f.estimate,f.actual]),[
   ['111111','bond',.00044,.001],['333333','bond',.0007,.001]
  ]);
  assert.ok(watchItems.every(f=>!('actualIncome' in f)&&!('estimateIncome' in f)&&!('position' in f)));
  const holdings=await (await fetchLocally(url.replace('/tray/funds','/portfolio'))).json();
  assert.equal(holdings.items[3].result.pending.amount,1.5);
  assert.equal(holdings.items[3].result.pending.label,'预估');
  const daytime=await desktop();
  assert.deepEqual(daytime.map(({code,estimate,estimateLabel})=>[code,estimate,estimateLabel]),[
   ['111111',.00044,null],
   ['222222',-.00004,null],
   ['333333',.0007,null],
   ['444444',.00015,null]
  ]);
  assert.match(daytime[0].estimateNote,/^指数拟合参考/);
  assert.match(daytime[1].estimateNote,/^银行间曲线参考/);
  assert.match(daytime[2].estimateNote,/^封存参考/);
  assert.match(daytime[3].estimateNote,/^曲线预估 · 36%/);
  for(const time of ['16:12','16:13','16:14','17:16']){
   now=target+'T'+time+':00+08:00';
   const snapshot=await panel();
   assert.deepEqual(snapshot.total.estimate,{count:2,value:1.1},time);
   assert.deepEqual(snapshot.breakdown[0].estimate,{count:2,value:1.1},time);
  }
  now=target+'T21:30:00+08:00';
  const evening=await desktop();
  const late=await panel();
  assert.deepEqual(late.items.map(item=>item.code),panelOrder);
  assert.deepEqual(late.items.map(item=>item.estimateIncome),[-0.4,1.5]);
  assert.match(late.items[0].estimateNote,/15:52/);
  assert.match(late.items[1].estimateNote,/15:53/);
  for(const item of late.items){
   assert.equal(item.estimateLabel,null);
   assert.doesNotMatch(item.estimateNote,/未计入/);
   assert.doesNotMatch(item.estimateNote,/过期/);
  }
  const lateHoldings=await (await fetchLocally(url.replace('/tray/funds','/portfolio'))).json();
  assert.equal(lateHoldings.items[3].result.pending.label,'预估');
  assert.deepEqual(late.total.estimate,{count:2,value:1.1});
  assert.deepEqual(evening.map(item=>item.estimate),[.00044,-.00004,.0007,.00015]);
  assert.equal(evening[1].estimateLabel,null);
  assert.doesNotMatch(evening[1].estimateNote,/过期/);
  assert.doesNotMatch(evening[3].estimateNote,/过期/);
  assert.match(evening[3].estimateNote,/15:53/);
  assert.equal(evening[3].estimateFrom,prior);
  assert.match(evening[1].estimateNote,/15:52/);
  assert.equal(evening[1].actual,null);
  assert.equal(evening[2].actual,.001);
  assert.match(evening[2].estimateNote,/16:35/);

  now='2026-12-01T10:00:00+08:00';
  const nextDay=await desktop();
  assert.equal(nextDay[1].estimate,null);
  assert.deepEqual((await panel()).total.estimate,{count:0,value:null});
 }finally{
  if(app)await app.shutdown();
  globalThis.Date=RealDate;
  globalThis.fetch=fetchLocally;
 }
});
