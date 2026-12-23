const chinaTime=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const validTime=time=>/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time??'');

function referenceTime(reference){
 const timestamp=Date.parse(reference?.capturedAt);
 return Number.isFinite(timestamp)?chinaTime.format(timestamp):null;
}

function validPartialCurve(sample){
 return sample?.partial===true&&sample.coverage>0&&sample.coverage<=1;
}

function curveReference(curve){
 return {return:curve.return,label:'银行间曲线参考',message:(curve.tenorLabel?curve.tenorLabel+' · ':'')+'银行间行情截至 '+curve.time};
}

function blendReference(blend){
 return {return:blend.return,label:'盘中综合参考',message:'指数与银行间曲线等权 · 行情截至 '+blend.time};
}

function savedIndexReference(index){
 return {return:index.return,label:index.lowConfidence?'低可信参考':'指数拟合参考',message:'已保存的指数参考 · '+referenceTime(index)};
}

function partialCurveReference(sample,sealed=false){
 const coverage=Math.round(sample.coverage*100)+'%';
 return {partial:true,from:sample.baseDate,return:sample.return,
  label:(sealed?'封存曲线预估':'曲线预估')+' · '+coverage,
  message:'已覆盖券种的价格贡献 · 债券仓位覆盖 '+coverage+' · 行情截至 '+sample.time+(sealed?' · 正式净值获取前保存':'')};
}

export function sealedBondReference(record,date){
 const actual=record?.actual;
 const from=actual?.returnFrom??actual?.previousDate;
 if(!from||actual.date!==date)return null;
 const {bondBlend:blend,bondCurve:curve,bondIndexReference:index}=record;
 const saved=[
  {sample:blend,time:blend?.time,description:'盘中综合参考 · 行情截至 '},
  {sample:curve,time:curve?.time,description:'银行间曲线参考 · 行情截至 '},
  {sample:index,time:referenceTime(index),description:(index?.lowConfidence?'低可信指数参考':'指数拟合参考')+' · 保存于 '}
 ].filter(({sample,time})=>sample?.baseDate===from&&sample.date===date&&Number.isFinite(sample.return)&&validTime(time))
  .sort((a,b)=>b.time.localeCompare(a.time))[0];
 if(saved)return {from,return:saved.sample.return,label:'封存参考',message:saved.description+saved.time+' · 正式净值获取前保存'};
 const partial=record.bondPartialCurve;
 if(!validPartialCurve(partial)||partial.date!==date||partial.baseDate!==from||!validTime(partial.time)||!Number.isFinite(partial.return))return null;
 return partialCurveReference(partial,true);
}

export function bondReferenceState(f,now=new Date(),{retainSameDay=false}={}){
 const r=f.bondReference;
 const actual=f.record?.actual,published=actual?.date===f.date;
 const {bondBlend:blend=f.record?.bondBlend,bondCurve:curve=f.record?.bondCurve,bondIndexReference:index=f.record?.bondIndexReference}=f;
 const indexTime=referenceTime(index);
 const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(now).map(x=>[x.type,x.value]));
 const today=`${p.year}-${p.month}-${p.day}`,minutes=Number(p.hour)*60+Number(p.minute);
 const marketMessage=f.date>today?'尚未到目标交易日':(f.domesticClosure&&(!published||f.domesticClosure.today===f.date))||[0,6].includes(new Date(f.date+'T12:00:00Z').getUTCDay())?'国内休市':f.date===today&&minutes<570?'国内市场未开盘':null;
 const message=marketMessage??r?.unavailable;
 const symbols=['bond-fit-v2','bond-fit-v3','bond-fit-v4','bond-fit-v5'].includes(r?.method)?['cb:short','cb:long','cb:ultra','cb:policy','cb:credit','cb:bank','cb:mtn','cb:cd']:['000012','000013','000832'];
 const current=!message&&Number.isFinite(r?.return)&&!r.carried&&r.indexDate===f.date&&symbols.every(symbol=>r.factors?.some(x=>x.symbol===symbol&&x.date===f.date&&!x.carried&&Number.isFinite(x.dayReturn)));
 const sealed=sealedBondReference(f.record,f.date);
 if(sealed&&(!sealed.partial||!current))return sealed;
 const sampleAge=sample=>{
  if(marketMessage||f.date!==today||published||sample?.date!==f.date||!Number.isFinite(sample.return)||!validTime(sample.time))return NaN;
  const [h,m]=sample.time.split(':').map(Number);
  return minutes-(h*60+m);
 };
 const partial=f.record?.bondPartialCurve;
 const validBase=sample=>sample?.baseDate&&(!f.base||f.base.date===sample.baseDate&&!f.base.provisional);
 const day=f.record?.bondDayTrial;
 const age=sampleAge({...day,return:day?.trial});
 if(day?.preferred&&day.method==='bond-day-v1'&&age>=0&&age<=10&&minutes<900&&day.from===f.base?.date&&!f.base?.provisional){
  return {return:day.trial,from:day.from,label:'分时校准参考',message:'行情截至 '+day.time+' · 直接覆盖 '+Math.round(day.direct*100)+'% · 代理 '+Math.round(day.proxy*100)+'%'};
 }
 if(retainSameDay){
  // Keep the latest eligible sample. On ties prefer the blend, then the full curve.
  const candidates=[
   [blend,blendReference],
   [!current||curve?.preferred?curve:null,curveReference],
   [!current&&index?{...index,time:indexTime}:null,savedIndexReference],
   [!current&&validPartialCurve(partial)?partial:null,partialCurveReference]
  ];
  const latest=candidates.filter(([sample])=>validBase(sample)&&sampleAge(sample)>=0)
   .sort(([a],[b])=>b.time.localeCompare(a.time))[0];
  if(latest){
   const [sample,describe]=latest;
   return {...describe(sample),from:sample.baseDate};
  }
 }else{
  const fresh=age=>minutes<=1035&&age>=0&&age<=20;
  if(fresh(sampleAge(blend)))return blendReference(blend);
  const curveAge=sampleAge(curve);
  if(fresh(curveAge)&&(!current||curve.preferred))return curveReference(curve);
  if(!current&&!marketMessage&&!published&&index?.date===f.date&&validTime(indexTime)&&Number.isFinite(index.return))
   return savedIndexReference(index);
  if(!current&&curveAge>20)return {...curveReference(curve),expired:true};
  const partialAge=sampleAge(partial);
  if(!current&&validPartialCurve(partial)&&partialAge>=0&&validBase(partial))
   return {...partialCurveReference(partial),expired:!fresh(partialAge)};
 }
 if(current&&r.adaptive?.status==='unreliable')return {return:r.return,label:'低可信参考',message:'历史误差较大 · 仅供参考，暂停封存'};
 return {return:current?r.return:null,label:current?(!published&&f.date===today&&minutes<900?'盘中参考':'指数拟合参考'):(message??'等待指数行情'),message:current?(published?'已公布 · 保留原参考':'指数拟合参考 · 等待收盘 / 公布'):(message??'等待目标日债券指数行情')};
}
