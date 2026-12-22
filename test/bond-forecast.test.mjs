import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {bondFitForecast,BOND_MODEL} from '../lib/bond-forecast.mjs';
import {usableBondReference} from '../lib/bond-reference.mjs';
import {forecastIssue} from '../lib/forecast-policy.mjs';
import {replayForecast} from '../lib/replay-audit.mjs';
import {loadState} from '../lib/storage-format.mjs';

const goodFactors=()=>[
 {symbol:'000012',name:'上证国债指数',date:'2026-10-13',dayReturn:0.001,carried:false},
 {symbol:'000013',name:'上证企债指数',date:'2026-10-13',dayReturn:0.0012,carried:false},
 {symbol:'000832',name:'中证转债指数',date:'2026-10-13',dayReturn:0.005,carried:false}];
const goodRef=()=>({return:0.002,r2:0.9,samples:80,indexDate:'2026-10-13',carried:false,coeffs:[0,2,0,0],factors:goodFactors()});
const base={date:'2026-10-12',value:1.05};

test('盘中、休市、基准与指数异常时都不生成债基正式预估',async()=>{
 const preOpen=await bondFitForecast('2026-10-13',{base,reference:async()=>{throw Error('开盘前不应拟合');},now:new Date('2026-10-13T09:29:00+08:00')});
 assert.equal(preOpen.candidate,null);assert.match(preOpen.unavailable,/国内市场未开盘/);assert.doesNotMatch(preOpen.unavailable,/盘中/);
 const intraday=await bondFitForecast('2026-10-13',{base,reference:async()=>goodRef(),now:new Date('2026-10-13T14:00:00+08:00')});
 assert.equal(intraday.candidate,null);assert.match(intraday.unavailable,/盘中数值仅供参考/);
 const weekend=await bondFitForecast('2026-10-10',{base,reference:async()=>goodRef(),now:new Date('2026-10-10T16:30:00+08:00')});
 assert.equal(weekend.candidate,null);assert.match(weekend.unavailable,/国内休市/);
 const multiDay=await bondFitForecast('2026-10-13',{base:{date:'2026-10-09',value:1.05},reference:async()=>goodRef(),now:new Date('2026-10-13T16:30:00+08:00')});
 assert.equal(multiDay.candidate,null);assert.match(multiDay.unavailable,/跨多日/);
 const provisional=await bondFitForecast('2026-10-13',{base:{date:'2026-10-12',value:1.05,provisional:true},reference:async()=>goodRef(),now:new Date('2026-10-13T16:30:00+08:00')});
 assert.equal(provisional.candidate,null);assert.match(provisional.unavailable,/正式净值基准/);
 const carried=await bondFitForecast('2026-10-13',{base,reference:async()=>({...goodRef(),carried:true,indexDate:'2026-10-12'}),now:new Date('2026-10-13T16:30:00+08:00')});
 assert.equal(carried.candidate,null);assert.match(carried.unavailable,/国债指数收盘行情/);
 const unfit=await bondFitForecast('2026-10-13',{base,reference:async()=>({return:null,unavailable:'拟合样本不足（3/60）',samples:3}),now:new Date('2026-10-13T16:30:00+08:00')});
 assert.equal(unfit.candidate,null);assert.match(unfit.unavailable,/样本不足/);
});

test('收盘确认后生成可校验、可回放的 bond-fit-v1 候选',async()=>{
 const {candidate}=await bondFitForecast('2026-10-13',{base,reference:async()=>goodRef(),now:new Date('2026-10-13T16:30:00+08:00')});
 assert.equal(candidate.model.method,BOND_MODEL);
 assert.ok(Math.abs(candidate.model.return-0.002)<1e-12);
 assert.equal(candidate.model.dailyReturn,candidate.model.return);
 assert.ok(Math.abs(candidate.model.value-1.05*1.002)<1e-12);
 assert.deepEqual(candidate.base,{date:'2026-10-12',value:1.05});
 assert.equal(candidate.fit.factors.length,3);
 assert.equal(candidate.fit.factors[0].date,'2026-10-13');
 assert.equal(forecastIssue(candidate,'测试增强债券基金A'),null);
 const replayed=replayForecast(candidate);
 assert.ok(Math.abs(replayed.return-candidate.model.return)<1e-12);
 assert.ok(Math.abs(replayed.value-candidate.model.value)<1e-12);
});

test('政策性金融债占主导时暂停未经逐日验证的旧三指数预估和盘中参考',async()=>{
 const target='2026-10-13',now=new Date(target+'T16:30:00+08:00');
 const holding=(categories,publishedAt='2026-07-22')=>({disclosures:[{schema:1,asOf:'2026-06-30',publishedAt,stockWeight:0,categories}]});
 const holdings=holding({government:9.08,corporate:0,financial:88.32,policy:88.32,convertible:0,total:97.4});
 const ref={...goodRef(),adaptive:{status:'fallback',reason:'逐日验证样本不足（12/30）'}};
 const result=await bondFitForecast(target,{base,now,holdings,reference:async()=>ref});
 assert.equal(result.candidate,null);
 assert.equal(result.ref.return,null);
 assert.match(result.unavailable,/主要券种.*逐日验证/);
 assert.equal(usableBondReference(target,ref,now,holdings).return,null);
 assert.equal(usableBondReference(target,{...ref,adaptive:{status:'pending'}},now,holdings).return,null);
 const validated={...ref,reliability:{count:30,level:'reference'}};
 assert.equal((await bondFitForecast(target,{base,now,holdings,reference:async()=>validated})).candidate.model.method,BOND_MODEL);
 assert.equal(usableBondReference(target,ref,now,holding({government:100,convertible:0,total:100})).return,ref.return);
 assert.equal(usableBondReference(target,ref,now,holding(holdings.disclosures[0].categories,target)).return,ref.return);
});

test('forecastIssue 拒绝被篡改或未收盘生成的债基预估',()=>{
 const valid=()=>({date:'2026-10-13',base:{date:'2026-10-12',value:1.05},model:{return:0.002,dailyReturn:0.002,value:1.05*1.002,method:'bond-fit-v1'},fit:{coeffs:[0,2,0,0],factors:goodFactors(),samples:80,r2:0.9},calculatedAt:'2026-10-13T16:30:00+08:00'});
 assert.equal(forecastIssue(valid()),null);
 const ret=valid();ret.model.return=0.003;assert.match(forecastIssue(ret),/债基拟合预估无效/);
 const early=valid();early.calculatedAt='2026-10-13T14:00:00+08:00';assert.match(forecastIssue(early),/收盘确认/);
 const weak=valid();weak.fit.r2=0.1;assert.match(forecastIssue(weak),/拟合输入不完整/);
 const few=valid();few.fit.samples=30;assert.match(forecastIssue(few),/拟合输入不完整/);
 const stale=valid();stale.fit.factors[0].date='2026-10-12';assert.match(forecastIssue(stale),/拟合输入不完整/);
 const span=valid();span.base.date='2026-10-09';assert.match(forecastIssue(span),/前一交易日基准/);
 const holiday=valid();holiday.date='2026-10-07';assert.match(forecastIssue(holiday),/国内休市/);
});

test('债基当天预估当天：盘中仅参考，收盘封存，公布后计入独立准确性统计',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qdii-bond-forecast-'));
 process.env.PORT='8817';process.env.QDII_DATA_FILE=path.join(dir,'state.json');
 fs.writeFileSync(process.env.QDII_DATA_FILE,JSON.stringify({version:1,watchlist:['123456','654321','460008'],records:{},lastView:{},
  bondHoldingsSnapshots:{'654321':{asOf:'2026-06-30',rows:[],disclosures:[{schema:1,asOf:'2026-06-30',publishedAt:'2026-07-22',stockWeight:0,categories:{government:100,convertible:0,total:100}}]},
  '460008':{asOf:'2026-06-30',rows:[],disclosures:[{schema:1,asOf:'2026-06-30',publishedAt:'2026-07-22',stockWeight:0,
    categories:{government:9.08,corporate:0,financial:88.32,policy:88.32,convertible:0,commercialPaper:0,mtn:0,cd:0,other:0,total:97.4}}]}}}));
 const RealDate=Date,realFetch=globalThis.fetch;
 let clock='2026-10-13T10:00:00+08:00',navDay='2026-10-12',server;
 globalThis.Date=class extends RealDate{constructor(...args){super(...(args.length?args:[clock]));}static now(){return RealDate.parse(clock);}};
 const cnHolidays=new Set(['2026-05-01','2026-05-04','2026-05-05','2026-06-19','2026-09-25','2026-10-01','2026-10-02','2026-10-05','2026-10-06','2026-10-07']);
 const dates=[];
 for(let d=new RealDate('2026-05-04T12:00:00Z');d<=new RealDate('2026-10-13T12:00:00Z');d.setUTCDate(d.getUTCDate()+1)){
  const s=d.toISOString().slice(0,10);
  if(![0,6].includes(d.getUTCDay())&&!cnHolidays.has(s))dates.push(s);
 }
 const idxReturn=i=>i===0?0:i%2?-0.0005:0.001;
 const j=dates.indexOf('2026-10-13'),expected=2*idxReturn(j),baseValue=1+(j-1)*0.001;
 globalThis.fetch=async(input,options)=>{
  const url=String(input);if(url.startsWith('http://127.0.0.1:'))return realFetch(input,options);
  if(url.includes('pingzhongdata'))return {ok:true,text:async()=> 'var fS_name = "测试增强债券基金A";'};
  let value;
  if(url.includes('lsjz')){
   const u=new URL(url),page=Number(u.searchParams.get('pageIndex')),size=Number(u.searchParams.get('pageSize'));
   const pub=dates.filter(d=>d<=navDay).map(d=>{const i=dates.indexOf(d);return {FSRQ:d,DWJZ:String(1+i*0.001),JZZZL:d==='2026-10-13'&&navDay==='2026-10-13'?'0.25':i===0?'0':i%2?'-0.1':'0.2'};}).reverse();
   value={TotalCount:pub.length,Data:{LSJZList:pub.slice((page-1)*size,page*size)}};
  }
  else if(url.includes('ifzq.gtimg.cn')){
   const sym=(url.match(/param=sh(\d{6})/)||[])[1];
   const fn={'000012':idxReturn,'000013':i=>idxReturn(i)+(i%3?0.0002:-0.0003),'000832':i=>idxReturn(i)+[0.004,-0.003,0.002,-0.002,0.001][i%5]}[sym];
   let close=100;
   value={code:0,msg:'',data:{['sh'+sym]:{day:dates.map((d,i)=>{close*=1+(i===0?0:fn(i));const c=String(close);return [d,c,c,c,c,'1'];})}}};
  }
  else if(url.includes('singleIndexQueryResult'))value={CFZS_00:{
   [RealDate.parse('2026-10-09T00:00:00+08:00')]:100,
   [RealDate.parse('2026-10-12T00:00:00+08:00')]:101
  }};
  else if(url.includes('RtimeYldCurv')){
   const {searchParams}=new URL(url),date=searchParams.get('qttndate'),time=searchParams.get('qttntime');
   const mid=date==='2026-10-13'?'1.49':'1.50';
   value={head:{rep_code:'200'},data:{date,time,dataterms:[[1,7]],data:searchParams.get('bondType')==='100101'?
    [['','','','3','','1.52',mid,'1.48']]:[]}};
  }
  else if(url.includes('ClsYldCurvXml')){
   const u=new URL(url),rate=u.searchParams.get('interestRateDate')==='2026-10-13'?'1.49':'1.50';
   value={head:{rep_code:'200'},data:{dataXml:"<chart><xaxis><value xid='1'>2</value><value xid='2'>3</value><value xid='3'>5</value><value xid='4'>7</value></xaxis><graphs><graph gid='0'><value xid='1'>"+rate+"</value><value xid='2'>"+rate+"</value><value xid='3'>"+rate+"</value><value xid='4'>"+rate+"</value></graph></graphs></chart>"}};
  }
  else if(url.includes('stock/kline'))value={data:null};
  else throw Error('Unexpected upstream '+url);
  return {ok:true,json:async()=>value,text:async()=>JSON.stringify(value)};
 };
 const get=async u=>{const r=await realFetch('http://127.0.0.1:8817'+u);const b=await r.json();assert.equal(r.status,200,JSON.stringify(b));return b;};
 try{
  ({server}=await import('../server.mjs'));if(!server.listening)await new Promise(r=>server.once('listening',r));
  // 盘中：只有拟合参考，不生成正式预估。
  let body=await get('/api/funds?date=auto');
  let view=body.items[0];
  assert.equal(view.date,'2026-10-13');
  assert.ok(!view.record?.forecast);assert.equal(view.navEstimate.return,null);
  assert.match(view.modelError,/等待A股收盘确认/);
  assert.match(view.bondReference?.unavailable??'',/样本不足/);
  while((await get('/api/history-sync')).running)await new Promise(r=>setTimeout(r,20));
  clock='2026-10-13T10:10:00+08:00';
  view=(await get('/api/funds?date=auto')).items[0];
  assert.ok(Number.isFinite(view.bondReference.return),'intraday index bar feeds the display reference');
  assert.ok(Math.abs(view.bondReference.return-expected)<1e-9);
  assert.ok(!view.record?.forecast);assert.equal(view.navEstimate.return,null);
  const partialView=(await get('/api/funds?date=auto&cached=1')).items.find(f=>f.code==='460008');
  assert.equal(partialView.record.bondPartialCurve.partial,true);
  assert.ok(partialView.record.bondPartialCurve.return>0);
  assert.equal(partialView.record.bondCurve,undefined);
  assert.equal(partialView.navEstimate.return,null);
  const partialTray=(await get('/api/tray/funds')).items.find(f=>f.code==='460008');
  assert.equal(partialTray.estimateLabel,null);
  assert.match(partialTray.estimateNote,/^曲线预估.*9%/);
  assert.equal(partialTray.estimate,partialView.record.bondPartialCurve.return);
  // A cached reference from an earlier refresh must also obey the clock.
  clock='2026-10-13T09:29:00+08:00';
  const cached=(await get('/api/funds?date=auto&cached=1')).items[0];
  assert.equal(cached.bondReference.return,null);assert.match(cached.bondReference.unavailable,/国内市场未开盘/);
  clock='2026-10-13T10:10:00+08:00';
  // 收盘确认后：生成正式预估并封存，预估净值 = 基准 × (1+拟合变动)。
  clock='2026-10-13T16:30:00+08:00';
  const recalc=await realFetch('http://127.0.0.1:8817/api/recalculate',{method:'POST',body:JSON.stringify({date:'auto'})});
  view=(await recalc.json()).items[0];
  assert.equal(view.record.forecast.model.method,BOND_MODEL);
  assert.ok(view.record.sealedAt,'sealed before publication');
  assert.equal(view.navEstimate.status,'sealed');
  assert.ok(Math.abs(view.navEstimate.return-expected)<1e-9);
  assert.ok(Math.abs(view.navEstimate.value-baseValue*(1+expected))<1e-9);
  assert.equal(view.record.forecast.base.date,'2026-10-12');
  const saved=view.record.forecast;
  const referenceView=(await get('/api/funds?date=auto&cached=1')).items.find(f=>f.code==='654321');
  assert.equal(referenceView.navEstimate.return,null);
  assert.match(referenceView.modelError,/等待中债财富指数/);
  assert.ok(Math.abs(referenceView.record.bondIndexReference?.return-expected)<1e-9);
  const paused=(await get('/api/funds?date=auto&cached=1')).items.find(f=>f.code==='460008');
  assert.equal(paused.navEstimate.return,null);
  assert.equal(paused.bondReference.return,null);
  assert.equal(paused.record.bondIndexReference,undefined);
  assert.match(paused.modelError,/主要券种.*逐日验证/);
  assert.equal(forecastIssue(saved,view.name),null);
  assert.equal(paused.record.bondCloseTrial,undefined);
  clock='2026-10-13T17:16:00+08:00';
  const trialRefresh=await get('/api/funds?date=auto');
  const trialView=trialRefresh.items.find(f=>f.code==='460008');
  const beforePublication=trialRefresh.items.find(f=>f.code==='654321').record.bondIndexReference;
  const trial=trialView.record.bondCloseTrial;
  assert.equal(trial.candidate.partial,false);
  assert.equal(trial.candidate.time,'17:15');
  assert.ok(trial.candidate.coverage>=.99);
  assert.equal(trial.baseline,null);
  assert.equal(trial.dynamic.return,null);
  assert.ok(Number.isFinite(trial.dynamic.prices.standard));
  assert.ok(Number.isFinite(trial.dynamic.prices.medium));
  assert.equal(trialView.navEstimate.return,null);
  assert.equal((await get('/api/tray/funds')).items.find(f=>f.code==='460008').estimate,partialTray.estimate);
  // 当晚公布：封存值保留，样本计入 bond-fit-v1 独立分组。
  clock='2026-10-13T20:00:00+08:00';navDay='2026-10-13';
  view=(await get('/api/funds?date=auto')).items[0];
  assert.equal(view.navEstimate.status,'published');
  assert.deepEqual(view.record.forecast,saved);
  assert.ok(Math.abs(view.record.actual.dailyReturn-0.0025)<1e-12);
  assert.equal(view.record.actual.previousDate,'2026-10-12');
  assert.equal(view.stats.pairedCount,1);
  const publishedReference=(await get('/api/funds?date=auto&cached=1')).items.find(f=>f.code==='654321');
  assert.deepEqual(publishedReference.record.bondIndexReference,beforePublication);
  assert.equal(publishedReference.stats.pairedCount,0);
  assert.deepEqual(publishedReference.bondReferenceHistory?.map(r=>[r.date,r.from,r.actual]),[['2026-10-13','2026-10-12',.0025]]);
  assert.ok(Math.abs(publishedReference.bondReferenceHistory[0].return-expected)<1e-9);
  assert.deepEqual(view.bondReferenceHistory,[]);
  const tray=(await get('/api/tray/funds')).items.find(f=>f.code==='654321');
  assert.ok(Math.abs(tray.estimate-expected)<1e-9);
  assert.equal(tray.estimateLabel,null);
  assert.match(tray.estimateNote,/^封存参考/);
  const afterClose=(await get('/api/funds?date=auto&cached=1')).items.find(f=>f.code==='460008');
  assert.deepEqual(afterClose.record.bondPartialCurve,partialView.record.bondPartialCurve);
  assert.equal(afterClose.stats.pairedCount,0);
  assert.deepEqual(afterClose.record.bondCloseTrial,trial);
  assert.equal(afterClose.bondCloseStats.dynamic.settled,1);
  assert.equal(afterClose.bondCloseStats.dynamic.pairs,0);
  assert.equal(afterClose.bondCloseStats.candidateDays,1);
  assert.equal(afterClose.bondCloseStats.baselineDays,0);
  assert.equal(afterClose.bondCloseStats.pairs,0);
  assert.equal(afterClose.bondReferenceHistory[0].partial,true);
  const afterCloseTray=(await get('/api/tray/funds')).items.find(f=>f.code==='460008');
  assert.equal(afterCloseTray.estimate,partialTray.estimate);
  assert.equal(afterCloseTray.actual,.0025);
  assert.equal(afterCloseTray.estimateLabel,null);
  assert.match(afterCloseTray.estimateNote,/^封存曲线预估.*9%/);
  const group=view.stats.groups.find(g=>g.method===BOND_MODEL);
  assert.ok(group,'bond method forms its own accuracy group');
  assert.equal(group.windows[0].count,1);
  assert.ok(Math.abs(group.windows[0].mae-Math.abs(expected-0.0025)*100)<1e-6);
  const restored=loadState(process.env.QDII_DATA_FILE);
  assert.equal(restored.records['123456:2026-10-13'].forecast.model.method,BOND_MODEL);
  assert.ok(restored.records['123456:2026-10-13'].sealedAt);
  assert.deepEqual(restored.records['460008:2026-10-13'].bondCloseTrial,trial);
  assert.deepEqual(restored.records['654321:2026-10-13'].bondIndexReference,beforePublication);
 }finally{if(server)await new Promise(r=>server.close(r));globalThis.fetch=realFetch;globalThis.Date=RealDate;assert.ok(path.basename(dir).startsWith('qdii-bond-forecast-'));fs.rmSync(dir,{recursive:true,force:true});}
});
