export function bondReferenceState(f,now=new Date()){
 const r=f.bondReference;
 const published=f.record?.actual?.date===f.date;
 const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(now).map(x=>[x.type,x.value]));
 const today=`${p.year}-${p.month}-${p.day}`,minutes=Number(p.hour)*60+Number(p.minute);
 const marketMessage=f.date>today?'尚未到目标交易日':(f.domesticClosure&&(!published||f.domesticClosure.today===f.date))||[0,6].includes(new Date(f.date+'T12:00:00Z').getUTCDay())?'国内休市':f.date===today&&minutes<570?'国内市场未开盘':null;
 const message=marketMessage??r?.unavailable;
 const symbols=['bond-fit-v2','bond-fit-v3','bond-fit-v4'].includes(r?.method)?['cb:short','cb:long','cb:ultra','cb:policy','cb:credit','cb:bank','cb:mtn','cb:cd']:['000012','000013','000832'];
 const current=!message&&Number.isFinite(r?.return)&&!r.carried&&r.indexDate===f.date&&symbols.every(symbol=>r.factors?.some(x=>x.symbol===symbol&&x.date===f.date&&!x.carried&&Number.isFinite(x.dayReturn)));
 const sampleAge=sample=>{
  if(marketMessage||f.date!==today||published||sample?.date!==f.date||!Number.isFinite(sample.return)||!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(sample.time))return NaN;
  const [h,m]=sample.time.split(':').map(Number);
  return minutes-(h*60+m);
 };
 const fresh=age=>minutes<=1035&&age>=0&&age<=20;
 const blend=f.bondBlend;
 if(fresh(sampleAge(blend)))return {return:blend.return,label:'盘中综合参考',message:'指数与银行间曲线等权 · 行情截至 '+blend.time};
 const curve=f.bondCurve,curveAge=sampleAge(curve);
 if(fresh(curveAge)&&(!current||curve.preferred))return {return:curve.return,label:'银行间曲线参考',message:(curve.tenorLabel?curve.tenorLabel+' · ':'')+'银行间行情截至 '+curve.time};
 if(!current&&curveAge>20)return {return:curve.return,label:'曲线参考已过期',message:'银行间行情截至 '+curve.time+' · 已过期，等待更新'};
 if(current&&r.adaptive?.status==='unreliable')return {return:r.return,label:'低可信参考',message:'历史误差较大 · 仅供参考，暂停封存'};
 return {return:current?r.return:null,label:current?(!published&&f.date===today&&minutes<900?'盘中参考':'指数拟合参考'):(message??'等待指数行情'),message:current?(published?'已公布 · 保留原参考':'指数拟合参考 · 等待收盘 / 公布'):(message??'等待目标日债券指数行情')};
}
