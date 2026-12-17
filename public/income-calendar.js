const pad=n=>String(n).padStart(2,'0');
const iso=d=>new Date(d).toISOString().slice(0,10);
const shift=(date,n)=>iso(Date.parse(date)+n*86400000);
const monthStart=(date,n=0)=>iso(Date.UTC(+date.slice(0,4),+date.slice(5,7)-1+n,1));
const short=date=>date.slice(5).replace('-','.');
const monday=date=>shift(date,-((new Date(date).getUTCDay()+6)%7));
const contains=(period,date)=>period.from<=date&&date<=period.to;

export function calendarPeriods(unit,anchor,first,today){
 const start=monthStart(anchor),end=shift(monthStart(anchor,1),-1),year=anchor.slice(0,4);
 const periods=[];
 if(unit==='日'){
  for(let d=start;d<=end;d=shift(d,1))periods.push({from:d,to:d,label:d===today?'今':Number(d.slice(8))});
 }else if(unit==='周'){
  for(let d=monday(start);d<=end;d=shift(d,7)){
   const to=shift(d,6);
   periods.push({from:d,to,label:short(d)+' – '+short(to)});
  }
 }else if(unit==='月'){
  for(let n=1;n<=12;n++){
   const from=year+'-'+pad(n)+'-01';
   periods.push({from,to:shift(monthStart(from,1),-1),label:n+'月'});
  }
 }else{
  for(let y=+first.slice(0,4);y<=+today.slice(0,4);y++)
   periods.push({from:y+'-01-01',to:y+'-12-31',label:y+'年'});
 }
 return periods;
}

// Sum rounded, published income in cents. An absent day differs from a flat day.
export function periodIncome(items,period){
 const rows=[];
 let cents=0;
 for(const item of items){
  const days=item.days?.filter(day=>contains(period,day.date));
  if(!days?.length)continue;
  const sum=days.reduce((n,d)=>n+Math.round(d.amount*100),0);
  cents+=sum;
  const count=new Set(days.map(d=>d.date)).size;
  rows.push({item,amount:sum/100,count,last:days.at(-1).date,navDates:days.map(d=>d.navDate).filter(Boolean)});
 }
 return {amount:rows.length?cents/100:null,rows:rows.sort((a,b)=>b.amount-a.amount)};
}

// Use a group total only when a member lacks income on that calendar date.
// Single-fund statement entries are already itemized.
export function statementItems(items){
 const funds=new Map(items.map(item=>[item.code,item]));
 const groups=[],used=new Set();
 for(const owner of items){
  const statement=owner.position?.calendarStatement;
  if(!statement)continue;
  const {codes,name,amounts}=statement;
  if(!Array.isArray(codes)||codes[0]!==owner.code||!amounts||new Set(codes).size!==codes.length)continue;
  const members=codes.map(code=>funds.get(code));
  if(members.some(m=>!m||used.has(m.code)||m.incomeGroup!==owner.incomeGroup))continue;
  const dates=Object.keys(amounts).sort();
  if(!dates.length||dates.some(date=>!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(amounts[date])))continue;
  const replace=new Set();
  if(codes.length===1){
   for(const date of dates)replace.add(date);
  }else{
   for(const member of members){
    const recorded=new Set((member.days??[]).filter(d=>Number.isFinite(d.amount)).map(d=>d.date));
    for(const date of dates)if(!recorded.has(date))replace.add(date);
   }
  }
  const days=dates.filter(date=>replace.has(date)).map(date=>({date,amount:amounts[date]}));
  for(const member of members){
   used.add(member.code);
   if(!days.length)continue;
   const original=member.days??[];
   const keep=original.filter(d=>!replace.has(d.date));
   if(codes.length===1){
    for(const day of days){
     const match=original.filter(d=>d.date===day.date);
     if(match.length===1&&match[0].navDate)day.navDate=match[0].navDate;
    }
    keep.push(...days);
    keep.sort((a,b)=>a.date.localeCompare(b.date));
   }
   funds.set(member.code,{...member,days:keep});
  }
  if(codes.length>1&&days.length)groups.push({name,memberCodes:codes,incomeGroup:owner.incomeGroup,cardClass:owner.cardClass,days});
 }
 return used.size?[...funds.values(),...groups]:items;
}

export function incomeCalendar(source,today,state,{signed,escapeText,incomeDateBasis}){
 const items=statementItems(source);
 const first=items.map(i=>i.days?.[0]?.date).filter(Boolean).sort()[0];
 const last=items.map(i=>i.days?.at(-1)?.date).filter(Boolean).sort().at(-1);
 const {unit}=state;
 state.anchor??=last??today;
 const anchor=state.anchor;
 const periods=calendarPeriods(unit,anchor,first??today,today);
 const month=Number(anchor.slice(5,7)),year=anchor.slice(0,4);
 const heading=unit==='年'?'记录以来':year+'年'+(unit==='月'?'':month+'月');
 const step=unit==='月'?12:1;
 const nav=(n,label,disabled)=>'<button type="button" data-step="'+n*step+'" aria-label="'+label+'"'+(disabled?' disabled':'')+'>'+(n<0?'‹':'›')+'</button>';
 const controls='<div class="icTools"><div class="pfSwitch" role="group" aria-label="统计周期">'+
  ['日','周','月','年'].map(u=>'<button type="button" data-unit="'+u+'" aria-pressed="'+(unit===u)+'">'+u+'</button>').join('')+'</div>'+
  '<div class="icNav">'+(unit==='年'?heading:
   nav(-1,unit==='月'?'上一年':'上个月',!first||(unit==='月'?year<=first.slice(0,4):monthStart(anchor)<=first))+'<b>'+heading+'</b>'+
   nav(1,unit==='月'?'下一年':'下个月',(unit==='月'?year>=today.slice(0,4):monthStart(anchor,1)>today)))+'</div>'+
  '<button type="button" data-latest>回到最新</button></div>';
 const cells=periods.map(p=>({...p,...periodIncome(items,p)}));
 const selected=cells.find(p=>contains(p,state.date))??cells.findLast(p=>p.amount!=null);
 if(selected?.rows.length)state.date=selected.rows.map(r=>r.last).sort().at(-1);
 const headers=unit==='日'?Array.from('一二三四五六日',d=>'<span>'+d+'</span>').join('')+
  '<i></i>'.repeat((new Date(periods[0].from).getUTCDay()+6)%7):'';
 const grid='<div class="icGrid" data-scale="'+unit+'">'+headers+cells.map(p=>{
  const missing=p.amount==null;
  const hint=p.from>today?'':contains(p,today)?'未更新':'—';
  const value=missing?hint:signed(p.amount);
  return '<button type="button" class="'+(p.amount>0?'gain':p.amount<0?'loss':'')+'" data-period="'+p.from+
   '" aria-pressed="'+(p===selected)+'"'+(missing?' disabled':'')+'><span>'+p.label+'</span><b>'+value+'</b></button>';
 }).join('')+'</div>';
 let detail='<p>此时段暂无可统计的收益。</p>';
 if(selected){
  const {from,to,rows,amount}=selected;
  const title=unit==='日'?from:unit==='周'?from+' 至 '+to:unit==='月'?year+'年'+selected.label:selected.label;
  const countFunds=new Set(rows.flatMap(r=>r.item.memberCodes??[r.item.code])).size;
  const sums=new Map();
  for(const row of rows){
   const name=row.item.incomeGroup;
   sums.set(name,(sums.get(name)??0)+Math.round(row.amount*100));
  }
  const split=sums.size>1?'<div class="icSplit">'+['美股','债基','其他'].filter(name=>sums.has(name))
   .map(name=>'<span data-income-group="'+name+'">'+name+' '+signed(sums.get(name)/100)+'</span>').join('')+'</div>':'';
  detail='<div class="icTotal"><b>'+title+'</b><small>已公布收益（元）</small><strong>'+signed(amount)+'</strong>'+split+'</div>'+
   '<h3>收益明细 <small>'+countFunds+' / '+source.length+' 只基金有记录</small></h3>'+
   '<div class="icFundList" tabindex="0" aria-label="收益明细" role="region">'+
   (rows.length?'':'<p>所选分类在此时段没有收益记录。</p>')+
   rows.map(({item,amount,count,last,navDates})=>'<div class="icFund '+item.cardClass+'"><div>'+escapeText(item.name)+'<small>'+
    escapeText(item.incomeGroup)+' · '+(item.memberCodes?'补录 · '+item.memberCodes.length+' 只基金':escapeText(item.code))+
    (unit==='日'?(navDates.length?' · 净值日 '+escapeText(navDates.map(d=>d.slice(5)).join('、')):''):' · '+count+' 天，至 '+last.slice(5))+
    '</small></div><b>'+signed(amount)+'</b></div>').join('')+'</div>';
 }
 const excluded=source.filter(i=>i.result.warning).length;
 const range=first?'统计范围为 '+first+' 至 '+last+'。':'暂无可按日期统计的收益。';
 const hasUS=items.some(i=>i.incomeGroup==='美股');
 const byPublication=incomeDateBasis==='us-first-seen';
 const basis=hasUS&&byPublication?'美股按公布日统计，以本机首次获取正式净值的北京时间为准，可能晚于实际公布日。债基及其他基金按净值日统计。':'按净值日统计。';
 return (hasUS&&!byPublication?'<p class="pfWarning">当前后台仍按净值日统计美股收益。请通过托盘重启后台后重新读取。</p>':'')+
  '<div class="icLayout"><section class="icPanel">'+controls+grid+'</section>'+
  '<section class="icPanel icDetails" aria-live="polite">'+detail+'</section></div>'+
  (excluded?'<p class="pfWarning">'+excluded+' 只持仓需核对，仅保留此前校准时已保存的日收益。</p>':'')+
  '<p class="pfHelp">'+range+basis+'未公布、缺失和录入前的累计盈亏不计入。周一至周日为一周，跨月周显示整周。定投本金和预估不计入收益。</p>';
}

export function changeCalendar(state,button){
 const {unit,step,period,latest}=button.dataset;
 if(unit){
  if(state.date)state.anchor=state.date;
  state.unit=unit;
 }else if(step){
  state.pinned=true;
  state.anchor=monthStart(state.anchor,Number(step));
  state.date=null;
 }else if(period){
  state.pinned=true;
  state.date=period;
  // A cross-month week belongs to both grids. Keep the visible month in place.
  if(state.unit!=='周')state.anchor=period;
 }else if(latest!==undefined){state.pinned=false;state.anchor=state.date=null;}
 else return false;
 return true;
}
