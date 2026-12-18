import {confirmFundAction} from './request.js?v=20261217-confirm';

const escapeText=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const format=new Intl.NumberFormat('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
const money=n=>Number.isFinite(n)?format.format(n):'—';
const signed=(n,percent=false)=>Number.isFinite(n)
 ?'<span class="'+(n>0?'up':n<0?'down':'')+'">'+(n>0?'+':'')+(percent?(n*100).toFixed(2)+'%':money(n))+'</span>':'—';
const metric=(title,body,note='')=>'<div><small>'+title+'</small><strong>'+body+'</strong><small>'+note+'</small></div>';

const frequencyNames={daily:'每个交易日',weekly:'每周',biweekly:'每两周',monthly:'每月'};
function planInfo(inv){
 const plan=inv?.active;
 return plan?frequencyNames[plan.frequency]+' '+money(plan.amount)+' 元 · 下次 '+inv.next:'定投已暂停';
}
function investmentDetails({code,investment:inv,result}){
 if(!inv)return '';
 const rows=inv.entries.slice().reverse().map(({date,status,amount,value,shares,prepaid})=>{
  const skipped=status==='skipped';
  const text=skipped?'已跳过':prepaid?'已扣款 · 等待净值':status==='waiting'?'等待正式净值':'净值 '+value.toFixed(4)+' · 新增 '+shares.toFixed(4)+' 份';
  return '<li><span>'+date+'　'+money(amount)+' 元</span><span>'+text+'</span>'+
   '<button type="button" data-action="neutral" data-installment="'+code+'" data-date="'+date+'" data-op="'+(skipped?'restore':'skip')+'">'+(skipped?'恢复本期':'跳过本期')+'</button></li>';
 }).join('');
 return '<details class="pfLedger"><summary>定投明细　已确认 '+inv.count+' 期，共 '+money(inv.total)+' 元'+
  (inv.waiting?'　<span class="pfWarning">'+inv.waiting+' 期等待净值</span>':'')+'</summary>'+
  '<small>自最近录入或校准起统计'+(result.warning?'，请先校准持仓':' · 当前成本 '+money(result.cost)+' 元 · 推算总份额 '+result.shares.toFixed(4)+' 份')+'</small>'+
  (rows?'<ul>'+rows+'</ul>':'<p class="pfHelp">首期定投日后在这里查看明细。</p>')+'</details>';
}

function investmentForm(available,open){
 return '<details id="pfPlan"'+(open?' open':'')+'><summary>新建或修改计划</summary>'+
  '<form autocomplete="off"><div class="pfInputs">'+
  '<label>基金<select name="code" required><option value="">请选择基金</option>'+
  available.map(i=>'<option value="'+i.code+'">'+i.code+' · '+escapeText(i.name)+(i.investment?.active?'（定投中）':'')+'</option>').join('')+
  '</select></label><label>每期金额（元）<input name="amount" type="number" min="0.01" step="0.01" required placeholder="输入定投金额"></label>'+
  '<label>定投频率<select name="frequency">'+Object.entries(frequencyNames).map(([v,label])=>'<option value="'+v+'">'+label+'</option>').join('')+'</select></label>'+
  '<label>起投日期<input name="start" type="date" max="2099-12-31" required></label></div>'+
  '<p id="pfPlanInfo" aria-live="polite"></p><div class="pfActions"><button type="submit" data-action="create" disabled>保存定投</button>'+
  '<button type="button" data-action="neutral" id="pfPause" hidden>暂停定投</button></div></form>'+
  '<p class="pfHelp">每周按首次定投的星期重复，每月遇短月取月末，已知休市日顺延，同一天只计一次。净值未公布时等待，不按预估入账。若实际未买入，可展开明细跳过。</p></details>';
}

function investmentsMarkup({items}){
 const available=items.filter(i=>i.nav).sort((a,b)=>Number(b.held)-Number(a.held));
 const plans=items.filter(i=>i.investment&&(i.investment.active||i.investment.entries.length||i.position?.plans));
 const active=plans.filter(i=>i.investment.active);
 const next=active.map(i=>i.investment.next).sort()[0];
 const due=active.filter(i=>i.investment.next===next);
 const waiting=plans.reduce((sum,i)=>sum+i.investment.waiting,0);
 const transit=plans.reduce((sum,i)=>sum+i.investment.inTransit,0);
 const summary='<section class="pfSummary">'+metric('进行中',active.length+' 只','共 '+plans.length+' 只基金')+
  metric('下次定投（元）',next?money(due.reduce((n,i)=>n+i.investment.active.amount,0)):'—',next?next+' · '+due.length+' 只':'暂无计划')+
  metric('等待净值',waiting+' 期','净值公布后计算份额')+
  metric('在途资金（元）',money(transit),'已扣款，尚未计入份额')+'</section>';
 return summary+investmentForm(available,!plans.length)+
  plans.sort((a,b)=>(b.investment.active?.amount??0)-(a.investment.active?.amount??0)).map(i=>{
   const inv=i.investment;
   return '<article class="planCard '+i.cardClass+'"><div class="planHead"><div class="pfName"><b>'+escapeText(i.name)+'</b><small>'+i.code+'</small></div>'+
    '<div class="planTerms">'+(inv.active?frequencyNames[inv.active.frequency]+' <b>'+money(inv.active.amount)+' 元</b><small>下次 '+inv.next+'</small>':'已暂停')+'</div>'+
    '<button type="button" data-action="view" data-plan="'+i.code+'">'+(inv.active?'修改计划':'重新设置')+'</button>'+
    (inv.active?'<button type="button" data-action="neutral" data-pause="'+i.code+'">暂停</button>':'')+'</div>'+
    investmentDetails(i)+'</article>';
  }).join('')+
  '<p class="pfHelp">每期新增份额按当期投入金额除以该期正式净值推算，未扣除申购费。明细按四位小数展示，汇总用未舍入份额计算。仅在本机记账，不执行交易。</p>';
}

function recentNote(s,items){
 if(s.changeFrom){
  const dates=items.filter(i=>i.result?.cost>0).map(i=>i.days?.find(day=>day.navDate===s.date)?.date);
  const published=dates[0]&&dates.every(d=>d===dates[0])?dates[0].slice(5)+' 公布 · ':'';
  return published+s.changeFrom.slice(5)+' → '+s.date.slice(5);
 }
 if(!s.count)return '—';
 return s.date?'等待公布或区间不同':'净值日期不同';
}

function incomeBreakdown(groups,items){
 if(!groups?.length)return '';
 return '<section class="pfBreakdown" aria-label="分类收益">'+groups.map(s=>
  '<article class="pfSubtotal" data-income-group="'+escapeText(s.name)+'"><div><h3>'+escapeText(s.name)+'</h3><small>已计入 '+s.count+' 只</small></div>'+
  metric('持有金额（元）',money(s.amount),'成本 '+money(s.cost))+
  metric('持有收益（元）',signed(s.profit),signed(s.rate,true))+
  metric('最近收益（元）',signed(s.change),recentNote(s,items.filter(i=>i.incomeGroup===s.name)))+
  metric('待公布参考（元）',signed(s.pending?.amount),s.pending?s.pending.date.slice(5)+' 参考':'暂无同区间合计')+
  '</article>'
 ).join('')+'</section>';
}

function positionRow({code,name,nav,position,result:r,incomeGroup,cardClass,days},total){
 code=escapeText(code);
 const group=incomeGroup?escapeText(incomeGroup)+' · ':'';
 const title='<div class="pfName"><b>'+escapeText(name)+'</b><small>'+group+code+' · '+(nav?nav.date+' 净值 '+nav.value.toFixed(4):'暂无净值')+'</small></div>';
 const actions='<div class="pfActions">'+(nav?'<button type="button" data-edit="'+code+'" data-action="view">校准</button>':'')+
  '<button type="button" data-action="delete" data-clear="'+code+'">清除</button></div>';
 if(r.warning)return '<article class="pfRow '+cardClass+'">'+title+'<div class="pfWarning">'+escapeText(r.warning)+'，不计入汇总。上次录入 '+money(position.amount)+' 元，收益 '+money(position.profit)+' 元。</div>'+actions+'</article>';
 const p=r.pending;
 return '<article class="pfRow '+cardClass+'">'+title+
  metric('持有金额',money(r.amount),r.inTransit?'含在途 '+money(r.inTransit)+' 元':total?'占比 '+(r.amount/total*100).toFixed(1)+'%':'—')+
  metric('持有收益',signed(r.profit),r.reportedRate!=null?'账户 '+signed(r.reportedRate,true):signed(r.rate,true))+
  metric('最近收益',signed(r.change),r.changeFrom?recentNote(r,[{days,result:r}]):'等待下次公布')+
  metric('待公布参考',signed(p?.amount),p?p.date.slice(5)+' '+escapeText(p.label):'—')+actions+'</article>';
}

function overviewMarkup(recorded,s,breakdown){
 const total=s.count>0;
 const overview='<section class="pfSummary">'+
  metric('持有总额（元）',total?money(s.amount):'—',total?'成本 '+money(s.cost):recorded.length?'暂无计入金额':'尚未录入')+
  metric('持有收益（元）',signed(total?s.profit:null),total?'已计入 '+s.count+' 只':'')+
  metric('持有收益率',signed(s.rate,true),'按总成本计算')+
  metric('最近收益（元）',signed(s.change),recentNote(s,recorded))+'</section>';
 return overview+incomeBreakdown(breakdown,recorded)+(s.excluded?'<p class="pfWarning">'+s.excluded+' 只需核对，未计入汇总</p>':'')+
  '<section class="pfList">'+recorded.map(item=>positionRow(item,s.amount)).join('')+'</section>';
}

function markup({items,breakdown}){
 const available=items.filter(i=>i.nav).sort((a,b)=>Number(!!a.position)-Number(!!b.position)||Number(b.held)-Number(a.held));
 const choices=(key,labels)=>labels.map((label,i)=>'<button type="button" data-'+key+'="'+label+'" aria-pressed="'+(i===0)+'">'+label+'</button>').join('');
 const groups=['全部','美股','债基'];
 if(items.some(i=>i.incomeGroup==='其他'))groups.push('其他');
 const controls=breakdown?'<div class="pfTools"><div class="pfSwitch" role="group" aria-label="持仓视图">'+choices('view',['持仓总览','收益日历'])+
  '</div><div class="pfSwitch" role="group" aria-label="收益分类">'+choices('group',groups)+'</div></div>':
  '<p class="pfHelp">通过托盘重启后台并刷新后可查看分类收益和收益日历。</p>';
 return controls+'<div id="pfContent"></div><div id="pfEditor">'+
  '<form id="pfForm" autocomplete="off"><h3 id="pfTitle">录入持仓</h3>'+
  '<div class="pfInputs"><label>基金<select name="code" required><option value="">请选择基金</option>'+
  available.map(i=>'<option value="'+i.code+'">'+i.code+' · '+escapeText(i.name)+(i.position?'（已录入）':'')+'</option>').join('')+
  '</select></label><label>持有金额（元）<input name="amount" type="number" step="0.01" min="0.01" required placeholder="含已有收益"></label>'+
  '<label>已有收益（元）<input name="profit" type="number" step="0.01" required placeholder="亏损填负数，无收益填 0"></label>'+
  '<button type="submit" data-action="create" disabled>保存持仓</button></div>'+
  '<p id="pfBasis"></p><p id="pfPreview" aria-live="polite"></p></form>'+
  '<p class="pfHelp">按正式净值推算份额，金额可能有舍入差异。计划外加减仓、分红或折算后，请按账户最新金额和收益重新校准。最近收益从录入后的下一次净值公布开始计算，汇总仅比较相同区间。待公布参考不计入正式收益，债券曲线覆盖不足时只计算已覆盖券种的价格贡献。</p>'+
  '<p class="pfHelp">金额保存在本机，随项目备份。点主页“刷新数据”更新净值，再打开这里查看。</p></div>';
}

export function openPortfolio(api){
 const state={view:'持仓总览',group:'全部',unit:'日'};
 return openLedger(api,'portfolio',markup,(body,data,write,calendar)=>bindHoldings(body,data,write,state,calendar));
}
export const openInvestments=api=>openLedger(api,'investment',investmentsMarkup,bindInvestments);

async function openLedger(api,prefix,render,bind){
 let epoch=0;
 const dialog=document.querySelector('#'+prefix+'Dialog');
 if(dialog.open)return;
 const status=dialog.querySelector('#'+prefix+'Status'),body=dialog.querySelector('#'+prefix+'Body');
 const reload=dialog.querySelector('#'+prefix+'Reload'),close=dialog.querySelector('#'+prefix+'Close');
 const url='/api/portfolio';
 let busy=false;
 function message(text,error=false){status.textContent=text;status.classList.toggle('pfWarning',error);}
 function lock(value){
  busy=value;reload.disabled=value;close.disabled=value&&!!body.childElementCount;
  body.inert=value;
 }
 dialog.oncancel=e=>{if(close.disabled)e.preventDefault();};
 close.onclick=()=>dialog.close();
 dialog.onclose=()=>{epoch++;body.replaceChildren();message('');body.onclick=null;reload.onclick=null;};
 dialog.showModal();
 async function read(note=''){
  const id=++epoch;
  lock(true);message(prefix==='investment'?'正在读取定投计划…':'正在读取本机持仓…');
  try{
   const data=await api(url);
   // An already-running backend may not serve the calendar module until restart.
   const calendar=prefix==='portfolio'&&data.breakdown?await import('./income-calendar.js?v=20261216-income-dates'):null;
   if(id!==epoch||!dialog.open)return;
   body.innerHTML=render(data);
   bind(body,data,write,calendar);
   async function write(method,item,fields={}){
    if(busy)return;
    lock(true);message('正在保存…');
    try{
     await api(url,{method,body:JSON.stringify({code:item.code,id:item.position?.id??null,...fields})});
     body.replaceChildren();dialog.scrollTop=0;
     const notice={plan:'已保存定投计划。',pause:'已暂停后续定投。',skip:'已跳过本期。',restore:'已恢复本期。'}[fields.action];
     await read(notice??(method==='DELETE'?'已清除持仓记录，基金仍在原列表。':'已保存 '+item.name+' 的持仓。'));
    }catch(e){message(e.message,true);lock(false);}
   }
   message(note);
  }catch(e){if(id===epoch)message((note?note+' ':'')+'读取失败，请重新读取。'+e.message,true);}
  finally{if(id===epoch)lock(false);}
 }
 reload.onclick=()=>read();
 await read();
}

function bindHoldings(body,data,write,state,calendarModule){
 if(!state.pinned)state.anchor=state.date=null;
 if(!calendarModule){state.view='持仓总览';state.group='全部';}
 const content=body.querySelector('#pfContent'),editor=body.querySelector('#pfEditor');
 if(!body.querySelector('[data-group="其他"]')&&state.group==='其他')state.group='全部';
 function renderView(){
  const calendar=state.view==='收益日历',all=state.group==='全部';
  const rows=data.items.filter(i=>i.position&&(all||i.incomeGroup===state.group));
  const summary=all?data.summary:data.breakdown.find(s=>s.name===state.group)??{count:0,excluded:rows.filter(i=>i.result.warning).length};
  body.querySelectorAll('.pfTools button').forEach(button=>{
   button.setAttribute('aria-pressed',String(button.dataset.view===state.view||button.dataset.group===state.group));
  });
  editor.hidden=calendar;
  if(!all&&!rows.length)content.innerHTML='<p class="empty">暂无'+escapeText(state.group)+'持仓。</p>';
  else content.innerHTML=calendar?calendarModule.incomeCalendar(rows,data.today,state,{signed,escapeText,incomeDateBasis:data.incomeDateBasis}):
   overviewMarkup(rows,summary,all?data.breakdown:null);
 }
 renderView();
 const form=body.querySelector('#pfForm'),{code,amount,profit}=form.elements,save=form.querySelector('button[type=submit]');
 const basis=body.querySelector('#pfBasis'),preview=body.querySelector('#pfPreview');
 const current=()=>data.items.find(i=>i.code===code.value);
 function calculate(){
  const a=amount.valueAsNumber-(current()?.investment?.inTransit??0),p=profit.valueAsNumber;
  preview.textContent=a>0&&Number.isFinite(p)?a>p?'已确认成本 '+money(a-p)+' 元 · 持有收益率 '+(100*p/(a-p)).toFixed(2)+'%':'持有收益须小于持有金额。':'';
 }
 function select(){
  const item=current(),r=item?.result;
  form.querySelector('h3').textContent=item?.position?'校准持仓':'录入持仓';
  save.textContent=item?.position?'保存校准':'保存持仓';
  save.disabled=!item?.nav;
  amount.value=r?.amount?.toFixed(2)??'';profit.value=r?.profit?.toFixed(2)??'';
  basis.textContent=item?'请核对账户金额对应 '+item.nav.date+' 的正式净值 '+item.nav.value.toFixed(4)+'。'+(item.position?'保存将替换 '+item.position.date+' 的录入基准，保留可核对的历史日收益。':''):
   '选择基金后填写账户中显示的持有金额和收益。未找到基金时，请先在主页添加并刷新净值。';
  if(item?.investment?.inTransit)basis.textContent+=' 请填写含在途 '+money(item.investment.inTransit)+' 元的总额，计算份额时自动扣除在途资金。';
  calculate();
 }
 code.onchange=select;amount.oninput=profit.oninput=calculate;select();
 form.onsubmit=async e=>{
  e.preventDefault();
  const item=current();if(!item?.nav)return;
  const fields={amount:amount.valueAsNumber,profit:profit.valueAsNumber,inTransit:item.investment?.inTransit??0,date:item.nav.date,value:item.nav.value};
  if(item.position&&!await confirmFundAction(item,{
   title:'校准持仓？',accept:'确认校准',
   message:'将以 '+fields.date+' 的持有金额 '+money(fields.amount)+' 元、持有收益 '+money(fields.profit)+' 元替换原基准。'+
    (item.position.plans?.length?'校准日及之前的定投将合并到新金额，明细清空，后续计划保留。':'')
  }))return;
  void write('PUT',item,fields);
 };
 body.onclick=async e=>{
  const button=e.target.closest('button');
  if(!button)return;
  const {edit,clear,view,group}=button.dataset;
  if(view||group||calendarModule?.changeCalendar(state,button)){
   if(view)state.view=view;
   if(group){state.group=group;if(!state.pinned)state.anchor=state.date=null;}
   renderView();
   if(!button.isConnected){
    const key=Object.keys(button.dataset)[0];
    const target=[...content.querySelectorAll('button')].find(b=>b.dataset[key]===button.dataset[key]&&!b.disabled);
    target?.focus({preventScroll:true});
   }
   return;
  }
  if(edit){code.value=edit;select();amount.focus();amount.select();}
  if(clear){
   const item=data.items.find(i=>i.code===clear);
   if(!item?.position)return;
   const grouped=data.items.some(i=>i.position?.calendarStatement?.codes?.includes(clear)&&i.position.calendarStatement.codes.length>1);
   if(await confirmFundAction(item,{
    title:'清除持仓记录？',accept:'确认清除',danger:true,
    message:'将删除这只基金的持仓、历史日收益、定投计划和明细。'+
     (grouped?'相关组合的补录合计也将不再显示。':'')+'不会删除基金或执行赎回。'
   }))void write('DELETE',item);
  }
 };
}

function bindInvestments(body,data,write){
 const panel=body.querySelector('#pfPlan'),planForm=panel.querySelector('form');
 const fields=planForm.elements,planSave=planForm.querySelector('[type=submit]'),pause=panel.querySelector('#pfPause');
 const planItem=()=>data.items.find(i=>i.code===fields.code.value);
 function selectPlan(){
  const item=planItem(),inv=item?.investment,plan=inv?.active;
  const earliest=inv?.earliest??item?.nav?.date??data.today??'';
  fields.amount.value=plan?.amount??'';
  fields.frequency.value=plan?.frequency??'weekly';
  fields.start.min=earliest;
  fields.start.value=plan&&plan.start>=earliest?plan.start:inv?.next??(data.today>earliest?data.today:earliest);
  planSave.disabled=!item||!!item.result?.warning;
  planSave.textContent=plan?'更新定投':'保存定投';
  pause.hidden=!plan;
  panel.querySelector('#pfPlanInfo').textContent=!item?'选择基金，设置一次后持续记账。':
   item.result?.warning?'请先校准持仓。':plan?planInfo(inv)+'。更新只替换未来计划，已到定投日的记录保留。':
   item.position?'最早可从 '+earliest+' 开始。选择过去的日期会自动补记。':'将从零持仓开始。已有本金时请先录入持仓，避免漏计。';
 }
 fields.code.onchange=selectPlan;selectPlan();
 planForm.onsubmit=async e=>{
  e.preventDefault();
  const item=planItem();if(!item||planSave.disabled)return;
  const start=fields.start.value,frequency=fields.frequency.value,amount=fields.amount.valueAsNumber;
  const updating=!!item.investment?.active,backfill=start<data.today;
  if((updating||backfill)&&!await confirmFundAction(item,{
   title:updating?'更新定投计划？':'补记定投？',accept:updating?'确认更新':'确认补记',
   message:'从 '+start+' 起'+frequencyNames[frequency]+'定投 '+money(amount)+' 元。'+
    (updating?'将替换原计划的后续安排，保留已到期的记录。':'')+(backfill?'过去的期次会自动补记。':'')
  }))return;
  void write('PUT',item,{action:'plan',start,frequency,amount});
 };
 const pausePlan=async item=>{
  if(item&&await confirmFundAction(item,{
   title:'暂停定投？',accept:'确认暂停',message:'将暂停后续定投。已到定投日的记录会保留，包括仍在等待净值的期次。'
  }))void write('PUT',item,{action:'pause'});
 };
 pause.onclick=()=>pausePlan(planItem());
 body.onclick=async e=>{
  const {plan,installment,date,op,pause:code}=e.target.dataset;
  if(code)return pausePlan(data.items.find(i=>i.code===code));
  if(plan){
   panel.open=true;fields.code.value=plan;selectPlan();fields.amount.focus();fields.amount.select();
   panel.scrollIntoView({block:'nearest'});
  }
  if(installment){
   const item=data.items.find(i=>i.code===installment);
   const skip=op==='skip';
   if(item&&await confirmFundAction(item,{
    title:skip?'跳过本期定投？':'恢复本期定投？',accept:skip?'确认跳过':'确认恢复',
    message:date+' 的定投将'+(skip?'不再':'重新')+'计入持仓及收益计算，其他期次不变。'
   }))void write('PUT',item,{action:op,date});
  }
 };
}
