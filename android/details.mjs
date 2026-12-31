import './network.mjs';
import {comparisonHistory} from './comparison.mjs';

const $=id=>document.getElementById(id);
const esc=s=>String(s??'—').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num=(v,n=2)=>Number.isFinite(v)?v.toFixed(n):'—';
const signed=(v,percent=false)=>Number.isFinite(v)?'<span class="'+(v>0?'up':v<0?'down':'')+'">'+(v>0?'+':'')+num(percent?v*100:v)+(percent?'%':'')+'</span>':'—';
const pct=v=>signed(v,true);
const weight=v=>Number.isFinite(v)?num(v)+'%':'—';
const swatches=['#d25835','#357ce0','#14805e','#9b50b6','#ad7b00','#c34f88','#168eaa','#596579'];
const table=(head,rows)=>'<div class="scroll"><table><thead><tr>'+head.map(s=>'<th>'+s+'</th>').join('')+'</tr></thead><tbody>'+
 rows.map(row=>'<tr>'+row.map(s=>'<td>'+s+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
const grid=cells=>'<div class="grid">'+cells.map(([title,v])=>'<div><small>'+title+'</small><b>'+v+'</b></div>').join('')+'</div>';
const balances=r=>grid([['持有金额（元）',num(r.amount)],['持有收益（元）',signed(r.profit)],['持有成本（元）',num(r.cost)],[r.reportedRate!=null?'账户收益率':'持有收益率',pct(r.reportedRate??r.rate)]]);
const fundsLabel=f=>f.income?'计入收益':f.position?'待确认份额':'未录入持仓';
const panel=JSON.parse(Native.panel());
$('back').onclick=()=>Native.close();
$('legacy').hidden=panel.hasCatalog;

function section(title,labels,show){
 $('title').textContent=title;
 $('reset').style.visibility='hidden';
 const pane=$('portfolio');
 pane.hidden=false;
 pane.innerHTML='<nav>'+labels.map((s,i)=>'<button data-tab="'+i+'">'+(s==='美股'?'<i class="dot us"></i>':s==='债基'?'<i class="dot debt"></i>':s==='其他'?'<i class="dot other"></i>':'')+s+'</button>').join('')+'</nav><div id="cards"></div>';
 const tabs=pane.querySelectorAll('[data-tab]');
 function select(i){
  tabs.forEach((b,k)=>b.setAttribute('aria-pressed',String(k===i)));
  $('cards').innerHTML=show(i);
  scrollTo(0,0);
 }
 tabs.forEach((b,i)=>b.onclick=()=>select(i));
 select(0);
}
const heading=f=>'<h3 class="'+f.type+'">'+esc(f.name)+'<small>'+esc(f.code)+' · '+esc(f.group)+'</small></h3>';
function plans(){
 const all=panel.funds.filter(f=>f.hasPlan&&f.position);
 const active=all.filter(f=>f.position.investment.active);
 const next=active.map(f=>f.position.investment.next).filter(Boolean).sort()[0];
 const due=active.filter(f=>next&&f.position.investment.next===next).reduce((n,f)=>n+f.position.investment.active.amount,0);
 const waiting=all.reduce((n,f)=>n+f.position.investment.waiting,0);
 const transit=all.reduce((n,f)=>n+f.position.investment.inTransit,0);
 section('定投管理',['全部 '+all.length,'进行中 '+active.length,'已暂停 '+(all.length-active.length)],i=>{
  const rows=all.filter(f=>!i||!!f.position.investment.active===(i===1));
  return '<section><h2>下次定投 · '+esc(next??'暂无计划')+'</h2>'+grid([['计划投入（元）',num(due)],['进行中',active.length+' 只'],['等待净值',waiting+' 期'],['在途资金（元）',num(transit)]])+'<p>以上为全部计划汇总。计划与扣款状态由电脑维护。</p></section>'+
   (rows.map(f=>{
    const l=f.position.investment,a=l.active;
    const entries=[...l.entries].reverse().map(e=>[esc(e.date),num(e.amount),e.status==='booked'?num(e.shares,4)+' 份':e.status==='skipped'?'已跳过':e.prepaid?'在途':'待确认']);
    return '<section>'+heading(f)+'<div class="row">'+(a?({daily:'每个交易日',weekly:'每周',biweekly:'每两周',monthly:'每月'}[a.frequency]??'每期')+' '+num(a.amount)+' 元<b>进行中</b>':'已暂停')+'</div>'+
     '<div class="row">下次定投<b>'+esc(l.next)+'</b></div><div class="row">已确认 '+l.count+' 期<b>'+num(l.total)+' 元</b></div>'+
     (l.waiting?'<div class="row">等待确认 '+l.waiting+' 期<b>在途 '+num(l.inTransit)+' 元</b></div>':'')+
     (entries.length?'<details><summary>定投明细</summary>'+table(['净值日','金额（元）','份额 / 状态'],entries)+'</details>':'<p>尚无定投记录</p>')+'</section>';
   }).join('')||'<section>本分类暂无定投计划</section>');
 });
}
function portfolio(){
 const all=panel.funds.filter(f=>f.position),names=['全部','美股','债基'];
 if(all.some(f=>f.group==='其他'))names.push('其他');
 section('持仓收益',names,i=>{
  const rows=all.filter(f=>!i||f.group===names[i]);
  const total=i?panel.portfolio.groups.find(g=>g.name===names[i]):panel.portfolio;
  const warning=rows.filter(f=>f.position.warning).length;
  return '<section><h2>'+names[i]+'持仓 · '+(total?.count??0)+' 只</h2>'+
   (total?.count?balances(total)+'<div class="row">最近同区间收益（元）<b>'+signed(total.change)+'</b></div>':'<p>暂无计入金额</p>')+
   '<p>按各基金最新正式净值计算，日期不同不合计最近收益。'+(warning?warning+' 只待核对，未计入合计。':'')+'</p></section>'+
   rows.map(f=>{
    const p=f.position;
    return '<section>'+heading(f)+(p.warning?'<p class="warning">'+esc(p.warning)+'</p>':!f.income?'<p>等待确认份额</p>':balances(p)+
     '<div class="row">正式收益　'+esc(p.date)+'<b>'+signed(p.change)+'</b></div>'+
     '<div class="row">待公布参考　'+(p.pending?esc(p.pending.date):'')+'<b>'+signed(p.pending?.amount)+'</b></div>'+
     '<details><summary>净值与份额</summary><div class="row">确认份额<b>'+num(p.shares,4)+'</b></div><div class="row">单位净值<b>'+num(p.nav,4)+'</b></div><div class="row">含在途资金<b>'+num(p.inTransit)+' 元</b></div></details>')+'</section>';
   }).join('');
 });
}
function metrics(funds){
 const head=funds.map(f=>'<span class="'+f.type+'">'+esc(f.name)+'</span><br>'+f.code);
 const rows=[
  ['预估涨跌',f=>f.estimateClosed?'休市':pct(f.estimate)],['净值日期',f=>esc(f.date)],['预估日期范围',f=>esc(f.period)],
  ['公布涨跌',f=>pct(f.actual)],['公布比较区间',f=>esc(f.published)],
  ['估算资产占比',f=>f.type==='bond'?'不适用（指数拟合）':weight(f.coverage)],['估算持仓日期',f=>esc(f.holdingsDate)],
  ['已对比次数',f=>esc(f.pairedCount)],['近 30 次平均相差（百分点）',f=>num(f.mae)]
 ];
 $('metrics').innerHTML='<h2>估算与公布涨跌</h2><p>请核对日期范围。对比次数和平均偏差来自电脑上次上传，表格可左右滑动。</p>'+
  table(['指标',...head],rows.map(([label,fn])=>[label,...funds.map(fn)]));
 const stocks=new Map();
 for(const fund of funds)for(const row of fund.holdings??[]){
  const key=row.secid??row.code;
  if(!key)continue;
  if(!stocks.has(key))stocks.set(key,{row,weights:new Map()});
  stocks.get(key).weights.set(fund.code,row.weight);
 }
 const shared=[...stocks.values()].filter(x=>x.weights.size>=2);
 $('holdings').innerHTML='<h2>共同重仓股 · '+shared.length+' 只</h2><p>按最新披露的净资产占比，未披露不代表未持有。</p>'+
  (shared.length?table(['股票',...funds.map(f=>f.code)],shared.map(({row,weights})=>[esc(row.name)+'<br>'+esc(row.code),
    ...funds.map(f=>weights.has(f.code)?weight(weights.get(f.code)):'未披露')])):'未发现共同披露持仓。');
}

function chart(result){
 const {series,dates}=result,mode=$('mode').value;
 const values=series.flatMap(s=>s.points.map(p=>p[mode])).filter(Number.isFinite);
 const min=values.reduce((a,b)=>Math.min(a,b),0),max=values.reduce((a,b)=>Math.max(a,b),0),span=max-min||.02;
 const lo=min-span*.1,hi=max+span*.1;
 const x=i=>65+i*288/(dates.length-1),y=v=>10+166*(hi-v)/(hi-lo);
 let svg='<svg viewBox="0 0 360 204" role="img" aria-label="历史涨跌幅曲线">';
 for(let i=0;i<=4;i++){
  const v=lo+(hi-lo)*i/4;
  svg+='<path stroke="#dce8e7" d="M65 '+y(v)+'h288"/><text x="59" y="'+(y(v)+4)+'" text-anchor="end" font-size="11" fill="#567278">'+num(v*100,1)+'%</text>';
 }
 svg+='<path stroke="#8faead" stroke-dasharray="3 3" d="M65 '+y(0)+'h288"/>';
 series.forEach((s,n)=>{
  let d='',op='M';
  s.points.forEach((p,i)=>{
   if(!Number.isFinite(p[mode])){op='M';return;}
   d+=op+num(x(i))+' '+num(y(p[mode]));op='L';
  });
  svg+='<path fill="none" stroke="'+swatches[n]+'" stroke-width="1.8" d="'+d+'"/>';
 });
 $('chart').innerHTML=svg+'<path stroke="#557979" stroke-dasharray="3 2" id="cursor"/><g font-size="11" fill="#567278"><text x="65" y="197">'+
  esc(result.base)+'</text><text x="353" y="197" text-anchor="end">'+esc(result.end)+'</text></g></svg>';
 const slider=$('slider');
 slider.hidden=false;
 slider.max=dates.length-1;
 function inspect(i){
  slider.value=i;
  $('date').textContent=dates[i];
  $('cursor').setAttribute('d','M'+x(i)+' 9v168');
  $('legend').innerHTML=series.map((s,n)=>'<div class="row"><i class="dot" style="background:'+swatches[n]+'"></i><span>'+esc(s.name)+'<small>'+s.code+'</small></span><b>'+pct(s.points[i][mode])+'</b></div>').join('');
 }
 slider.oninput=()=>inspect(Number(slider.value));
 $('chart').onpointerdown=$('chart').onpointermove=e=>{
  const rect=e.currentTarget.getBoundingClientRect(),ratio=((e.clientX-rect.left)*360/rect.width-65)/288;
  inspect(Math.round(Math.max(0,Math.min(1,ratio))*(dates.length-1)));
 };
 inspect(dates.length-1);
 $('summary').innerHTML=table(['基金','区间涨跌','最大回撤','历史更新时间'],series.map(s=>[s.code,pct(s.totalReturn),pct(s.maxDrawdown),
  esc(s.fetchedAt?new Date(s.fetchedAt).toLocaleString('zh-CN'):'—')+(s.stale?'（缓存）':'')]));
}

function compare(){
 const all=panel.funds,selected=new Set();
 let history,days=90;
 const funds=()=>all.filter(f=>selected.has(f.code));
 $('compare').hidden=false;
 function picker(){
  const q=$('search').value.trim().toLowerCase();
  const visible=all.filter(f=>(f.code+' '+f.name).toLowerCase().includes(q));
  $('picker').innerHTML=visible.map(f=>'<label class="'+f.type+'"><input type="checkbox" value="'+f.code+'"><span>'+esc(f.name)+
   '<small>'+f.code+' · '+fundsLabel(f)+(f.error?' · '+esc(f.error):'')+'</small></span></label>').join('')||'<p>未找到匹配的基金</p>';
  selection();
 }
 function selection(){
  const boxes=$('picker').querySelectorAll('input');
  $('count').textContent='找到 '+boxes.length+' 只 · 已选 '+selected.size+' / 8 只';
  for(const box of boxes){
   box.checked=selected.has(box.value);
   box.parentElement.classList.toggle('picked',box.checked);
  }
  $('chosen').innerHTML=funds().map(f=>'<button class="'+f.type+'" value="'+f.code+'" aria-label="移除 '+esc(f.name)+' '+f.code+'"><span>'+esc(f.name)+'</span><small>'+f.code+'</small></button>').join('')+
   (selected.size<2?'<p>请选择 2–8 只基金，未持仓也可对比。</p>':'');
 }
 function draw(note=''){
  const list=funds();
  $('results').hidden=list.length<2;
  if(list.length<2)return;
  metrics(list);
  try{
   history??=comparisonHistory(JSON.parse(Native.state()),Native);
   const result=history.draw(list,days);
   $('message').textContent=note+result.base+' 至 '+result.end+' · '+result.dates.length+' 个共同净值日'+
    (result.series.some(s=>!s.historyComplete||s.stale)?' · 部分历史不全或来自缓存，可更新历史数据':'')+
    (result.series.some(s=>s.derivedDates.length)?' · 部分涨跌幅由净值补算':'');
   chart(result);
  }catch(e){
   $('message').textContent=note+e.message+'，请尝试更新历史数据或更换基金。';
   for(const id of ['chart','summary','legend','date'])$(id).textContent='';
   $('slider').hidden=true;
  }
 }
 function expand(open){
  $('picker').hidden=!open;
  $('toggle').setAttribute('aria-expanded',String(open));
  $('toggle').textContent=open?'收起列表':'选择基金';
 }
 $('toggle').onclick=()=>expand($('picker').hidden);
 $('search').oninput=()=>{expand(true);picker();};
 $('reset').onclick=()=>{selected.clear();$('search').value='';expand(true);picker();draw();};
 $('picker').onchange=e=>{
  const t=e.target;
  if(t.checked&&selected.size===8){t.checked=false;$('count').textContent='最多选择 8 只，请先移除一只';return;}
  if(t.checked)selected.add(t.value);else selected.delete(t.value);
  selection();draw();
 };
 $('chosen').onclick=e=>{
  const button=e.target.closest('button');
  if(button){selected.delete(button.value);selection();draw();}
 };
 $('ranges').innerHTML=[[30,'近1月'],[90,'近3月'],[180,'近6月'],[365,'近1年'],[1095,'近3年'],[1825,'近5年'],[0,'成立以来']]
  .map(([n,s])=>'<button value="'+n+'" class="'+(n===days?'active':'')+'">'+s+'</button>').join('');
 $('ranges').onclick=e=>{
  if(!e.target.value)return;
  days=Number(e.target.value);
  for(const b of $('ranges').children)b.classList.toggle('active',Number(b.value)===days);
  draw();
 };
 $('mode').onchange=()=>draw();
 $('refresh').onclick=async()=>{
  const list=funds(),button=$('refresh');
  let n=0;
  button.disabled=true;button.textContent='更新中…';
  try{
   const failed=await history.refresh(list,()=>button.textContent='更新 '+(++n)+' / '+list.length);
   draw(failed.length?failed.join('、')+' 更新失败，保留缓存。':'历史已更新。');
  }finally{button.disabled=false;button.textContent='更新历史数据';}
 };
 picker();
}
if(Native.plans())plans();else if(Native.portfolio())portfolio();else compare();
