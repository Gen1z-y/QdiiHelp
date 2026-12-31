import {bondReferenceState} from './bond-reference-display.js?v=20261223-bond-day';
import {requestJson,readLines,mountOperations,refreshSummary,refreshFailureNotice,confirmFundAction} from './request.js?v=20261221-refresh';
import {reliability,reliabilityPanel,bondErrorPanel} from './forecast-details.js?v=20261228-etf';
import {fundType,feederTarget,pageRows,pagination,holdingsRows,holdingsResultRow,holdingsReadState,holdingsComparison,holdingsAnnouncementLinks,holdingsDateSummary,holdingsUpdatedFunds} from './holdings-ui.js?v=20261231-colors';
import {forecastChart,detailHistoryChart} from './forecast-chart.js?v=20261022-period';
import {forecastInputs,fundFxImpact,accuracyPanel,contributionPanel,indexContributionRows,quoteStatusBadge,dateStatus,navPeriodLabel,estimateLabel,intervalNote,observationPanel} from './forecast-details.js?v=20261228-etf';
const $=s=>document.querySelector(s);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num=(v,d=4)=>Number.isFinite(v)?v.toFixed(d):'—';
const pct=v=>Number.isFinite(v)?`${v>0?'+':''}${(v*100).toFixed(2)}%`:'—';
const color=v=>v>0?'up':v<0?'down':'';
const inFundGroup=(f,group)=>group==='bond'?!!f.bond:(f.group??'watch')===group;
const preferredWatchFund=f=>/华夏|易方达|嘉实/.test(f.name??'');
function orderedGroupFunds(funds,group,query=''){
 const list=funds.filter(f=>inFundGroup(f,group)&&fundMatches(f,query));
 if(sortMode!=='manual')return list.sort(sorters[sortMode]??sorters.estimate);
 return group==='watch'?list.sort((a,b)=>Number(preferredWatchFund(b))-Number(preferredWatchFund(a))):list;
}
const fundTypeClass=f=>fundType(f)+'card';
const time=s=>s?new Date(s).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):'—';
let items=[],selected=null,busy=false,activeDate='',sequence=0,holdingsBusy=false,forceRefreshing=false;
const comparing=new Set();
let sorting=false;
let activeFundGroup='held';
let contributionMode='cumulative',quoteFilter='all',detailDays=90,detailChartMode='periodic';
const detailHistories=new Map(),detailRequests=new Map();
async function loadDetailHistory(code,validation=false){
 const token={};detailRequests.set(code,token);
 try{const h=await requestJson('/api/history?format=detail&codes='+code+(validation?'&validation=1':''),{},600000);if(detailRequests.get(code)!==token)return;h.validationLoaded=validation;detailHistories.set(code,h);queueCardUpdate(code);if(selected===code)renderDetail(items.find(f=>f.code===code));}
 catch(e){if(selected===code&&detailRequests.get(code)===token){const panel=$('#detail').querySelector('[data-dtabpanel="'+detailTab+'"]');if(panel)panel.insertAdjacentHTML('beforeend','<p class="note">历史数据更新失败：'+esc(e.message)+'</p>');}}
}
let contributionPage=1,holdingsPage=1,holdingsReport=null,holdingsQuery='',holdingsUpdatedOnly=false;
const holdingsRead=holdingsReadState({getItem:key=>localStorage.getItem(key),setItem:(key,value)=>localStorage.setItem(key,value)});
document.querySelector('footer p:nth-child(2)').textContent='预估仅供参考，以基金公司公布为准。只计算有数据的持仓，未单独扣除费用；持仓资料超过190天时暂停预估。点击“刷新数据”获取最新结果，不会自动刷新。';
async function api(url,options={}) {
  return requestJson(url,{...options,headers:{'Content-Type':'application/json',...options.headers}});
}
function notice(text){$('#notice').textContent=text;$('#notice').hidden=!text;}
function loadingProgress(p){
 const bar=$('#fundProgress'),label=$('#fundProgressText');$('#fundLoading').hidden=false;
 if(p.total===null){bar.removeAttribute('value');label.textContent='正在准备获取基金信息…';return;}
 bar.max=p.total||1;bar.value=p.completed;
 label.textContent=`获取基金信息：${p.completed} / ${p.total} 只 · ${p.total?Math.floor(p.completed/p.total*100):100}%${p.code?' · '+p.code+' '+p.name:''}${p.stage?' · '+p.stage:''}`;
 if($('#holdingsDialog').open&&forceRefreshing)$('#recalculateStatus').textContent=label.textContent;
}
const historySyncLabel=document.createElement('span');historySyncLabel.className='sr';historySyncLabel.setAttribute('role','status');$('#refresh').after(historySyncLabel);historySyncLabel.id='historySyncStatus';$('#refresh').setAttribute('aria-describedby',historySyncLabel.id);
function renderFxBar(fx,updating=false){
 const block=$('#fxBlock');block.hidden=false;
 $('#fxLabel').textContent='美元/人民币 · 官方中间价';
 $('#fxNote').title='';
 const v=$('#fxValue');v.className='';
 if(!fx){v.textContent=updating?'更新中…':'待获取';$('#fxNote').textContent='点击“刷新数据”获取官方汇率';return;}
 if(fx.error){v.textContent='暂不可用';$('#fxNote').textContent=fx.error;return;}
 if(fx.authority!=='CFETS'||fx.sourceUrl!=='https://www.chinamoney.com.cn/chinese/bkccpr/'){
  v.textContent='待获取';$('#fxNote').textContent='请通过托盘重启后台，再刷新获取官方数据';return;
 }
 const cd=fx.closeDate??'';
 $('#fxLabel').textContent=(cd?cd+' · ':'')+'美元/人民币 · 官方中间价';
 v.textContent=pct(fx.dailyReturn);v.className=color(fx.dailyReturn);
 $('#fxNote').title=fx.source+'；比较日期：'+(fx.previousDate??'未知')+' → '+(cd||'未知');
 $('#fxNote').textContent='1美元 = '+num(fx.close,4)+'元'+(fx.carried?' · 查询日 '+fx.date+'，沿用最近公布值':'')+(updating?' · 更新中':'')+(fx.updateError?' · 更新失败，保留官方缓存':'');
}
function setHistorySyncStatus(state,text){
 historySyncLabel.textContent=text;$('#refresh').title=text;
}
async function watchHistorySync(seq,date,startedAt=Date.now()){
 if(seq!==sequence)return;
 if(Date.now()-startedAt>=600000){setHistorySyncStatus('warning','历史同步等待超过10分钟，已停止轮询；后台可能仍在继续，可稍后刷新查看');return;}
 try{
  const state=await api('/api/history-sync');if(seq!==sequence)return;
  if(Object.hasOwn(state,'fx'))renderFxBar(state.fx,state.fxUpdating);
  setHistorySyncStatus(state.running?'syncing':state.errors.length?'warning':'complete',state.running?`历史净值后台同步：${state.completed} / ${state.total} 只，当前预估已可查看`:state.errors.length?'历史净值部分同步失败，已保留缓存：'+state.errors.join('；'):'历史净值同步完成');
  if(state.running||state.fxUpdating){setTimeout(()=>watchHistorySync(seq,date,startedAt),1500);return;}
  const saved=await api('/api/funds?cached=1&date='+encodeURIComponent(date));if(seq!==sequence)return;
  for(const item of items){const fresh=saved.items.find(f=>f.code===item.code&&f.date===item.date);if(fresh){item.history=fresh.history;item.stats=fresh.stats;detailHistories.delete(item.code);detailRequests.delete(item.code);}}
  render();if(selected)void loadDetailHistory(selected,detailTab==='accuracy');
 }catch(e){if(seq===sequence)setHistorySyncStatus('warning','历史同步状态暂不可用：'+e.message);}
}
function applyCompletedFund(item){
 const found=items.findIndex(f=>f.code===item.code);
 if(found>=0)items[found]=item;else items.push(item);
 queueCardUpdate(item.code);
}
async function fundStream(date,force,seq,holdingsSync=false,group=null){
 let result;
 const consume=line=>{if(!line.trim())return;const event=JSON.parse(line);if(event.type==='error')throw new Error(event.error);if(event.type==='progress'){if(holdingsSync){const bar=$('#holdingsProgress');if(event.total===null)bar.removeAttribute('value');else{bar.max=event.total||1;bar.value=event.completed;}$('#holdingsProgressText').textContent=`${event.phase==='recalculate'?'正在重新估算':'正在获取持仓'}：${event.completed} / ${event.total??'…'} 只${event.code?' · '+event.code+' '+event.name:''}${event.stage?' · '+event.stage:''}`;}else if(seq===sequence)loadingProgress(event);}if(!holdingsSync&&seq===sequence){if(event.type==='snapshot'&&!group&&event.data.items.length){items=event.data.items;activeDate=date;render();$('#status').textContent='已显示本机保存的结果，正在更新行情…';}if(event.type==='progress'&&event.item)applyCompletedFund(event.item);}if(event.type==='progress'&&event.official&&seq===sequence){const p=event.official,found=items.findIndex(f=>f.code===p.code),old=found>=0?items[found]:null;const same=old?.date===p.date;const next={...(same?old:{}),code:p.code,name:p.name,bond:p.bond,bondClass:same?old.bondClass:undefined,index:p.index,group:p.group,date:p.date,record:{...(same?old?.record:{}),...(p.actual?{actual:p.actual}:{})},latestNav:p.latestNav,refreshing:true};if(found>=0)items[found]=next;else items.push(next);queueCardUpdate(p.code);}if(event.type==='result')result=event.data;};
 await readLines(holdingsSync?'/api/holdings/sync':force?'/api/recalculate':'/api/funds?stream=1&date='+encodeURIComponent(date)+(group?'&group='+encodeURIComponent(group):''),force||holdingsSync?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({date,stream:true})}:{},consume);
 if(!result)throw new Error('数据连接中断，请重新刷新');return result;
}
function fundMatches(f,query){return !query||f.code.includes(query)||f.name.toLowerCase().includes(query)||!!f.bondClass?.label.includes(query);}
let sortMode='manual';
try{sortMode=localStorage.getItem('qdii-sort')||'manual';}catch{}
const sorters={
 estimate:(a,b)=>(b.navEstimate?.return??-Infinity)-(a.navEstimate?.return??-Infinity),
 coverage:(a,b)=>((forecastInputs(b)?.model?.coverage??-1)-(forecastInputs(a)?.model?.coverage??-1)),
 pending:(a,b)=>(Number(!hasPublishedReturn(b.record?.actual))-Number(!hasPublishedReturn(a.record?.actual)))||((b.navEstimate?.return??-Infinity)-(a.navEstimate?.return??-Infinity))
};
$('#fundSearch').oninput=()=>{
 const query=$('#fundSearch').value.trim().toLowerCase();
 const matches=items.filter(f=>fundMatches(f,query));
 if(matches.length&&!matches.some(f=>activeFundGroup==='bond'?f.bond:(f.group??'watch')===activeFundGroup))activeFundGroup=matches[0].group??'watch';
 render();
};
const fundSortSelect=$('#fundSort');
if(fundSortSelect){fundSortSelect.value=sortMode;fundSortSelect.onchange=e=>{sortMode=e.target.value;try{localStorage.setItem('qdii-sort',sortMode);}catch{}render();};}
let seenMap={};try{seenMap=JSON.parse(localStorage.getItem('qdii-seen')||'{}');}catch{}
const cardReadKey=(f,group)=>group+':'+f.code;
const cardSeen=(f,group)=>{
 const states=[seenMap[f.code],...['held','watch','bond'].map(g=>seenMap[cardReadKey(f,g)])].filter(Boolean);
 if(!states.length)return undefined;
 const merged=Object.assign({},...states);
 for(const field of ['actual','holdings','pendingActual'])merged[field]=states.map(s=>s[field]??'').sort().at(-1);
 if(!merged.holdings)delete merged.holdings;
 if(!merged.pendingActual||merged.pendingActual<merged.actual)delete merged.pendingActual;
 return merged;
};
let navAlerts={};try{navAlerts=JSON.parse(localStorage.getItem('qdii-nav-alerts')||'{}')||{};}catch{}
const notificationDateFormat=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'});
function notificationActive(f,date){
 const today=notificationDateFormat.format(new Date()),old=navAlerts[f.code];
 if(old?.date>date)return false;
 const latest=f.latestNav,record=f.record;
 const stamps=[
  latest?.date===date?latest.firstReturnSeenAt:null,
  record?.actual?.date===date&&hasPublishedReturn(record.actual)?record.firstReturnSeenAt??record.firstActualSeenAt:null
 ].map(Date.parse).filter(Number.isFinite);
 const checked=Date.parse(f.checkedAt);
 // Older backends may only have the saved view's timestamp.
 const day=stamps.length?notificationDateFormat.format(Math.min(...stamps))
  :Number.isFinite(checked)?notificationDateFormat.format(checked):f.fromSaved?date:today;
 const firstDay=old?.date===date&&old.day<day?old.day:day;
 if(old?.date!==date||old.day!==firstDay){
  navAlerts[f.code]={date,day:firstDay};
  try{localStorage.setItem('qdii-nav-alerts',JSON.stringify(navAlerts));}catch{}
 }
 return firstDay===today;
}

function hasPublishedReturn(row){
 return !!row&&Number.isFinite(row.value)&&row.value>0&&(Number.isFinite(row.dailyReturn)||Number.isFinite(row.intervalReturn));
}
function navReturnValue(row){return Number.isFinite(row?.dailyReturn)?row.dailyReturn:row?.intervalReturn;}
function latestPublication(f){
 return [f.latestNav,f.record?.actual].filter(r=>/^\d{4}-\d{2}-\d{2}$/.test(r?.date??'')&&Number.isFinite(r.value)&&r.value>0)
  .sort((a,b)=>b.date.localeCompare(a.date)||Number(hasPublishedReturn(b))-Number(hasPublishedReturn(a)))[0];
}
function latestPublishedDate(f){
 const row=latestPublication(f);return hasPublishedReturn(row)?row.date:'';
}
function rememberIncomplete(f,state){
 const row=latestPublication(f);
 if(row&&!hasPublishedReturn(row)&&row.date>=(state.actual??'')&&row.date>(state.pendingActual??''))state.pendingActual=row.date;
}
function initializeReadState(funds){
 let changed=false;
 for(const f of funds){
  const saved=cardSeen(f),next={...saved};
  if(!saved||saved.dotTestUnread&&!saved.actual)next.actual=latestPublishedDate(f);
  delete next.dotTestUnread;rememberIncomplete(f,next);
  if(JSON.stringify(next)!==JSON.stringify(seenMap[f.code])){
   seenMap[f.code]=next;
   for(const group of ['held','watch','bond'])seenMap[cardReadKey(f,group)]={...next};
   changed=true;
  }
 }
 if(changed)try{localStorage.setItem('qdii-seen',JSON.stringify(seenMap));}catch{}
}
function unseen(f,group){
 const s=cardSeen(f,group);if(!s)return false;
 const date=latestPublishedDate(f);return !!date&&(date>(s.actual??'')||date===s.pendingActual)&&notificationActive(f,date);
}
function markSeen(f,group){
 if(!f)return;const s={...cardSeen(f,group)},actual=latestPublishedDate(f);
 if(actual>(s.actual??''))s.actual=actual;
 if(actual&&actual>=(s.pendingActual??''))delete s.pendingActual;
 rememberIncomplete(f,s);
 if(f.latestHoldings?.asOf>(s.holdings??''))s.holdings=f.latestHoldings.asOf;
 delete s.dotTestUnread;seenMap[f.code]=s;
 for(const g of ['held','watch','bond'])seenMap[cardReadKey(f,g)]={...s};
 try{localStorage.setItem('qdii-seen',JSON.stringify(seenMap));}catch{}
}
function navReturnLabel(row){return !Number.isFinite(row?.dailyReturn)&&Number.isFinite(row?.intervalReturn)&&row.returnPeriod!=='fund-valuation'?'公布区间涨跌':'正式涨跌';}
function navReturnDate(row,date){const to=row?.returnTo??row?.date??date,from=row?.returnFrom??row?.previousDate;return !Number.isFinite(row?.dailyReturn)&&Number.isFinite(row?.intervalReturn)&&from&&from!==to?from+' → '+to:to;}
function navReturnSourceNote(row){
 if(row?.navSource)return row.navSource+' · 待天天基金核对';
 return row?.returnSource==='公布净值计算'?'由相邻公布净值计算':row?.returnSource?row.returnSource+' · 同日净值已核对':'';
}
function officialReturnTile(f){
 const row=f.record?.actual;
 return '<div class="tile"><small>'+esc(navReturnLabel(row))+' · '+esc(navReturnDate(row,f.date))+'</small><strong class="'+color(navReturnValue(row))+'">'+pct(navReturnValue(row))+'</strong>'+(row?.returnSource?'<small>'+esc(navReturnSourceNote(row))+'</small>':row&&!hasPublishedReturn(row)?'<small>单位净值 '+num(row.value,4)+' · 涨跌幅待补全</small>':'')+'</div>';
}
let detailTab='overview';
function detailTabs(sections){
 const active=sections.some(s=>s.id===detailTab)?detailTab:sections[0].id;
 return `<div class="detailTabs" role="tablist" aria-label="详情分区">${sections.map(s=>`<button data-action="view" type="button" role="tab" data-dtab="${s.id}" aria-selected="${s.id===active}">${s.label}</button>`).join('')}</div>`+sections.map(s=>`<section class="detailTabPanel" data-dtabpanel="${s.id}" ${s.id===active?'':'hidden'}>${s.html}</section>`).join('');
}

function cardState(f,reference){
 if(f.refreshing)return '正在更新预估…';
 if(f.error||f.stale)return f.stale?'刷新异常，保留上次结果':'刷新失败，可重试';
 if(f.record?.actual){
  if(!hasPublishedReturn(f.record.actual))return '净值已公布 · 涨跌幅待补全';
  if(Number.isFinite(f.record.actual.intervalReturn)&&!Number.isFinite(f.record.actual.dailyReturn))return f.record.actual.returnPeriod==='fund-valuation'?f.record.actual.returnReason+'假期后公布 · 较上一公布净值':'公布区间涨跌 · 单日涨跌未公布';
  if(f.record.actual.navSource)return '正式净值已公布 · '+f.record.actual.navSource;
  return f.record.actual.returnSource?'涨跌幅已补全 · '+f.record.actual.returnSource:'正式净值已公布';
 }
 if(f.navEstimate?.status==='closed')return '';
 if(f.navEstimate?.intraday)return '盘中参考 · 刷新后更新';
 if(f.navEstimate?.partial)return '阶段预估 · 行情截至 '+(f.navEstimate.asOf??'待更新');
 if(f.navEstimate?.referenceOnly)return '区间参考 · 等待正式基准或估值安排确认';
 if(Number.isFinite(f.navEstimate?.return))return '预估已保存 · 等待公布';
 if(f.bond)return reference.message;
 if(/等待.*收盘|盘中|国内休市|休市.*不生成/.test(f.modelError??''))return '等待收盘 / 公布';
 return reliability(f).attention?'暂不可估算 · 详情查看原因':'等待数据更新';
}
function fundCard(f,index,list,group,query=''){
 const actual=f.record?.actual,marketClosed=f.navEstimate?.status==='closed';
 const reference=f.bond?bondReferenceState(f):null;
 const usesReference=!Number.isFinite(f.navEstimate?.return)&&Number.isFinite(reference?.return);
 const value=usesReference?reference.return:f.navEstimate?.return;
 const partial=usesReference&&reference.partial;
 const status=cardState(f,reference);
 const estimateCaption=f.analysis?.retained&&!f.refreshing?'沿用 '+f.analysis.etf.time:marketClosed?'预估涨跌':usesReference?reference.label:f.refreshing?'预估更新中':
  f.error&&!Number.isFinite(value)?(f.stale?'刷新异常':'刷新失败'):
  reference&&!actual&&!Number.isFinite(value)?reference.label:estimateLabel(f);
 const estimateDetails=[
  usesReference?reference.message:!actual?status:null,
  f.navEstimate?.mode==='cumulative'?navPeriodLabel(f.navEstimate,f.date)+'合计':null,
  usesReference?null:intervalNote(f),f.error??f.modelError
 ].filter(Boolean).join('\n');
 const actualCaption=navReturnLabel(actual);
 const actualDetails=[
  `${actualCaption} · ${navReturnDate(actual,f.date??'—')}`,
  actual?status:'待公布',actual?.returnSource?navReturnSourceNote(actual):null,
  f.latestNav?.date&&f.latestNav.date!==f.date?`最近公布 ${f.latestNav.date} · ${pct(navReturnValue(f.latestNav))}`:null
 ].filter(Boolean).join('\n');
 const disabled=query||sortMode!=='manual'||busy||holdingsBusy;
 const boundary=step=>group==='watch'&&list[index+step]&&preferredWatchFund(f)!==preferredWatchFund(list[index+step]);
 return `<article class="fundcard ${fundTypeClass(f)}" data-fund-code="${f.code}" data-card-group="${group}">
  ${unseen(f,group)?'<span class="dot" title="上次查看后有新的公布涨跌结果" aria-label="有新公布结果"></span>':''}
  <div class="cardhead">
   <button data-action="view" class="fundbtn" data-select="${f.code}" title="${esc(f.name)}"><span class="fundName">${esc(f.name)}</span><small>${f.code} · ${f.bond?esc(f.bondClass?.label??'债券基金'):f.index||f.indexQuote?'指数基金':'按持仓估算'}</small></button>
   <div class="cardActions">
    <button data-action="update" data-move="${f.code}" data-move-group="${group}" data-step="-1" data-order-disabled="${!!(query||sortMode!=='manual'||index===0||boundary(-1))}" aria-label="上移 ${esc(f.name)}" ${disabled||index===0||boundary(-1)?'disabled':''}>↑</button>
    <button data-action="update" data-move="${f.code}" data-move-group="${group}" data-step="1" data-order-disabled="${!!(query||sortMode!=='manual'||index===list.length-1||boundary(1))}" aria-label="下移 ${esc(f.name)}" ${disabled||index===list.length-1||boundary(1)?'disabled':''}>↓</button>
    <button data-action="delete" class="remove" data-remove="${f.code}">移除</button>
   </div>
  </div>
  <p class="dateStatus">${marketClosed?'对应美东日期':'目标净值日'} · ${esc(f.date??'—')}</p>
  <div class="navpair dailyOnly">
   <div title="${esc(estimateDetails)}">
    <small>${esc(estimateCaption)}</small>
    <span class="estimateValue"><strong class="${color(value)}${marketClosed?' estimateClosed':''}">${marketClosed?estimateLabel(f):pct(value)}</strong>${partial?'':calibrationBadge(f,value)}</span>
   </div>
   <div title="${esc(actualDetails)}"><small>${esc(actualCaption)}</small><strong class="${color(navReturnValue(actual))}">${pct(navReturnValue(actual))}</strong></div>
  </div>
 </article>`;
}
let cardTimer=null;const pendingCards=new Set();
function queueCardUpdate(code){pendingCards.add(code);if(cardTimer===null)cardTimer=setTimeout(flushCardUpdates,80);}
function cancelCardUpdates(){clearTimeout(cardTimer);cardTimer=null;pendingCards.clear();}
function flushCardUpdates(){
 initializeReadState(items);
 cardTimer=null;const codes=[...pendingCards];pendingCards.clear();
 if(sortMode!=='manual'){render();return;}
 const query=$('#fundSearch').value.trim().toLowerCase();
 for(const code of codes){const f=items.find(f=>f.code===code);if(!f)continue;
  for(const group of ['held','watch','bond']){
   const grid=$('#panel-'+group+' .fundgrid');if(!grid)continue;
   const list=orderedGroupFunds(items,group,query),index=list.findIndex(f=>f.code===code);
   const old=grid.querySelector('[data-fund-code="'+code+'"]');if(index<0){old?.remove();if(!grid.querySelector('.fundcard')&&!grid.querySelector('.empty'))grid.innerHTML='<p class="empty">未找到符合筛选条件的基金</p>';continue;}
   const template=document.createElement('template');template.innerHTML=fundCard(f,index,list,group,query);const node=template.content.firstElementChild;
   if(old)old.replaceWith(node);else{grid.querySelector('.empty')?.remove();const next=list.slice(index+1).map(f=>grid.querySelector('[data-fund-code="'+f.code+'"]')).find(Boolean);grid.insertBefore(node,next??null);}
  }
 }
 $('#count').textContent=items.length;$('#predicted').textContent=items.filter(f=>Number.isFinite(f.navEstimate?.return)).length;
 const actual=items.filter(f=>hasPublishedReturn(f.record?.actual)),held=actual.filter(f=>f.group==='held').length;$('#published').innerHTML=actual.length+'<small class="metricSub">持有 '+held+' · 自选 '+(actual.length-held)+'</small>';
 for(const group of ['held','watch','bond']){const count=$('#tab-'+group+' span');if(count)count.textContent=items.filter(f=>inFundGroup(f,group)).length;}
 if(selected&&codes.includes(selected))renderDetail(items.find(f=>f.code===selected));
}
function closeTrialPanel(f){
 const close=f.bondCloseStats;
 if(!close)return '';
 const trial=f.record?.bondCloseTrial,sample=trial?.candidate,current=trial?.dynamic,d=close.dynamic;
 const eggs=v=>Number.isFinite(v)?(v*10000).toFixed(1):'—';
 const rate=v=>Number.isFinite(v)?(v*100).toFixed(1)+'%':'—';
 const table=rows=>'<div class="tablewrap"><table class="bondCloseMetrics"><thead><tr><th>方法</th><th>平均绝对误差</th><th>平均偏差</th><th>P90 误差</th><th>超过 5 个蛋</th><th>方向一致</th><th>≤ 1 个蛋</th><th>≤ 2 个蛋</th></tr></thead><tbody>'+
  rows.map(([label,r])=>'<tr><td>'+label+'</td><td>'+eggs(r.mae)+'</td><td>'+eggs(r.bias)+'</td><td>'+eggs(r.p90)+'</td><td>'+r.overFive+' 次</td><td>'+rate(r.direction)+'</td><td>'+rate(r.withinOne)+'</td><td>'+rate(r.withinTwo)+'</td></tr>').join('')+'</tbody></table></div>';
 const pair=(label,s,expanded=false)=>'<p>'+(expanded?'':label+'与原预估 · 同日对照 '+s.pairs+' 日 · ')+'已结算 '+s.settled+' 日 · '+label+'可用 '+s.candidateDays+' 日 · 原预估可用 '+s.baselineDays+' 日</p>'+
  (s.pairs?table([[label,s.candidate],['原预估',s.baseline]]):'')+
  (s.qualified?'<p class="muted">已达到试算门槛，待复核</p>':'');
 const tenor={standard:'默认期限',short:'短端',medium:'中端',long:'长端'};
 let status='交易日 17:15 后、正式净值公布前刷新数据，可采集收盘曲线。';
 if(trial)status=esc(trial.date)+' · '+(sample?(sample.partial?'已覆盖券种贡献':'原收盘曲线')+' '+pct(sample.return)+' · 仓位覆盖 '+Math.round(sample.coverage*100)+'%':'缺少同区间收盘曲线');
 if(current&&sample?.partial===false){
  status+=Number.isFinite(current.return)?' · 动态试算 '+eggs(current.return)+' 个蛋（'+(tenor[current.selected]??'分期限')+'，含 '+current.days+' 个自然日的估计残差 '+eggs(current.carry)+' 个蛋）':
   ' · 动态试算待积累同报告期样本（'+current.training+'/10）';
 }
 return '<section><h3>收盘估算试算</h3><p>'+status+'</p>'+
  '<p class="muted">试算不计入持仓收益。原预估取采集时可用的完整预估或参考。误差以蛋为单位，1 个蛋为 0.01 个百分点。平均偏差为正表示高估，方向区分涨、平、跌。</p>'+
  (close.formal?'<p>最近 '+close.formal.count+' 次封存预估与公布值对照</p>'+table([['正式预估',close.formal]]):'')+
  (d?pair('动态试算',d):'')+
  (d?.curvePairs?'<details><summary>动态试算与原收盘曲线 · 同日对照 '+d.curvePairs+' 日</summary>'+table([['动态试算',d.againstCurve],['原收盘曲线',d.curve]])+'</details>':'')+
  (d?'<details><summary>原收盘曲线与原预估 · 同日对照 '+close.pairs+' 日'+(close.qualified?' · 待复核':'')+'</summary>'+pair('原收盘曲线',close,true)+'</details>':pair('原收盘曲线',close))+
  (d?'<details><summary>如何判断试算效果</summary><p>最近 60 次收盘采集按同一净值区间配对。动态试算先用过往实际涨跌扣除曲线价格贡献，估计每日残差。分期限试算至少对照 15 次才参与期限选择。与原预估配对至少 30 次、平均绝对误差降低至少 20%、超过 5 个蛋的次数减少，且 P90 误差和可用天数不变差，才进入人工复核。</p></details>':'')+
  '</section>';
}
function checkpointPanel(f){
 if(!f.bondCheckpointStats?.length)return '';
 const eggs=v=>Number.isFinite(v)?(v*10000).toFixed(1):'—';
 const hit=s=>s?Math.round(s.direction*100)+'%':'—';
 const matched=f.bondCheckpointStats.find(row=>row.slot==='14:50')?.vsEvening;
 const summary=matched?'<p><strong>14:50 与 19:00</strong> · 同日核对 '+matched.day.count+' 天，采用值平均绝对误差分别为 '+eggs(matched.day.mae)+' 和 '+eggs(matched.evening.mae)+' 个蛋。</p>':'';
 const table=f.bondCheckpointStats.map(({slot,shown,trial,paired,original})=>{
  const key=slot==='14:50'?'<strong>14:50</strong>':esc(slot);
  const pair=paired?eggs(original.mae)+' / '+eggs(paired.mae)+'（'+paired.count+' 日）':'—';
  return '<tr><td>'+key+'</td><td>'+(shown?.count??0)+'</td><td>'+eggs(shown?.mae)+'</td><td>'+hit(shown)+'</td><td>'+pair+'</td><td>'+eggs(trial?.mae)+'</td><td>'+hit(trial)+'</td></tr>';
 }).join('');
 const samples=Object.entries(f.record?.bondCheckpoints??{}).sort(([a],[b])=>a.localeCompare(b));
 const today=samples.map(([slot,s])=>'<tr><td>'+esc(slot)+'</td><td>'+esc(s.kind??'—')+'</td><td>'+eggs(s.original)+'</td><td>'+eggs(s.trial)+'</td><td>'+eggs(s.shown)+'</td></tr>').join('');
 const day=f.record?.bondDayTrial;
 const detail=day&&day.date===f.date?'<p>最近试算 '+esc(day.time)+' · '+eggs(day.trial)+' 个蛋 · 直接覆盖 '+Math.round(day.direct*100)+'% · 代理 '+Math.round(day.proxy*100)+'%'+
  (day.proxyKinds?.length?'（'+esc(day.proxyKinds.join('、'))+'）':'')+' · 价格系数 '+num(day.scale,2)+' · 含 '+eggs(day.carry)+' 个蛋基础收益估计 · 同时段有效样本 '+day.training+' 日</p>':'';
 return '<section><h3>债基分时准确性</h3>'+summary+detail+
  (today?'<div class="tablewrap"><table><thead><tr><th>时点</th><th>原参考类型</th><th>原参考</th><th>试算</th><th>当时采用</th></tr></thead><tbody>'+today+'</tbody></table></div>':'')+
  '<p class="muted">单位为蛋，1 个蛋等于 0.01 个百分点。每个时点起 5 分钟内取第一次有效刷新，按本基金最近 60 个已核对日统计。19:00 保留晚间估算。</p>'+
  '<div class="tablewrap"><table><thead><tr><th>时点</th><th>采用天数</th><th>平均绝对误差</th><th>方向命中</th><th>同日误差 · 原参考 / 试算</th><th>试算误差</th><th>试算方向</th></tr></thead><tbody>'+table+'</tbody></table></div>'+
  '<p class="muted">原参考含局部曲线。代理使用中票或短融行情推算，基础收益含未解释的价格变化。积累 10 日后按时段校准，再与原参考同日对照至少 15 日，达标才采用。缺失数据不补算。</p></section>';
}
function accuracyContent(f){
 const stats=Object.values(f.bondComparison??{});
 const error=value=>Number.isFinite(value)?(value*100).toFixed(4):'—';
 const intraday=f.bond?'<section><h3>债基盘中对照</h3><p class="muted">各时段取首组同次刷新的原曲线和指数参考，净值公布后核对。分期限曲线另与原曲线比较。误差单位为百分点。</p>'+(stats.some(row=>row.observed)?'<div class="tablewrap"><table><thead><tr><th>时段</th><th>曲线可用</th><th>指数可用</th><th>已核对</th><th>曲线平均误差</th><th>指数平均误差</th><th>曲线 / 指数 P90误差</th></tr></thead><tbody>'+stats.map(row=>'<tr><td>'+esc(row.label)+'</td><td>'+row.curveDays+'/'+row.observed+'</td><td>'+row.baselineDays+'/'+row.observed+'</td><td>'+row.pairs+'</td><td>'+error(row.curve?.mae)+'</td><td>'+error(row.baseline?.mae)+'</td><td>'+error(row.curve?.p90)+' / '+error(row.baseline?.p90)+'</td></tr>').join('')+'</tbody></table></div>':'<p class="muted">暂无盘中刷新记录。</p>')+'</section>':'';
 return (f.bondCheckpointStats?checkpointPanel(f):'')+intraday+closeTrialPanel(f)+reliabilityPanel(f)+accuracyPanel(f.stats,feederTarget(f));
}

function render() {
  initializeReadState(items);
  cancelCardUpdates();
  const query=$('#fundSearch').value.trim().toLowerCase();
  const matches=items.filter(f=>fundMatches(f,query));
  $('#fundSearchResults').hidden=!query;
  $('#fundSearchResults').textContent=`找到 ${matches.length} 只基金：持有 ${matches.filter(f=>f.group==='held').length} 只，自选 ${matches.filter(f=>(f.group??'watch')==='watch').length} 只。切换分组查看对应卡片。`;
  $('#count').textContent=items.length;
  const published=items.filter(f=>hasPublishedReturn(f.record?.actual)),pubHeld=published.filter(f=>(f.group??'watch')==='held').length;
  $('#published').innerHTML=published.length+`<small class="metricSub">持有 ${pubHeld} · 自选 ${published.length-pubHeld}</small>`;
  $('#predicted').textContent=items.filter(f=>Number.isFinite(f.navEstimate?.return)).length;
  const groups=[['held','持有','持有基金'],['watch','自选','自选基金'],['bond','债基','债基']];
  const tabs='<div class="fundTabs" role="tablist" aria-label="基金分组">'+groups.map(([group,label])=>`<div class="fundTabItem" role="presentation"><button data-action="view" type="button" role="tab" id="tab-${group}" data-fund-group="${group}" aria-controls="panel-${group}" aria-selected="${activeFundGroup===group}" tabindex="${activeFundGroup===group?0:-1}">${label}<span>${items.filter(f=>inFundGroup(f,group)).length}</span></button><button class="fundGroupRefresh" data-action="update" type="button" data-refresh-group="${group}" title="刷新${label}" aria-label="单独刷新${label}基金" ${busy||holdingsBusy?'disabled':''}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M20 7v5h-5"/><path d="M20 12a8 8 0 1 0-2.3 5.7M20 7l-2.3-2.3"/></svg></button></div>`).join('')+'</div>';
  $('#fundGroupTabs').innerHTML=tabs;
  $('#funds').innerHTML=groups.map(([group,label,noun])=>{
   const list=orderedGroupFunds(items,group,query);
   const cards=list.map((f,index)=>fundCard(f,index,list,group,query)).join('');
   return `<section class="panel fundGroup" role="tabpanel" id="panel-${group}" aria-labelledby="tab-${group}" ${activeFundGroup===group?'':'hidden'}><div class="fundgrid">${cards||'<p class="empty">'+(query?'未找到符合筛选条件的'+noun:'暂无'+noun)+'</p>'}</div></section>`;
  }).join('');
  renderPicker();
  renderDetail(items.find(f=>f.code===selected));
  renderComparison();
  if($('#holdingsDialog').open)showHoldingsSync(holdingsReport);
}
function renderComparison(){
  const funds=items.filter(f=>comparing.has(f.code)),el=$('#comparison');
  if(funds.length<2){el.innerHTML='<h2>基金对比</h2><p>在上方勾选2–8只基金，对比涨跌、估算质量与共同持仓。已选 '+funds.length+' 只。</p>';return;}
  const metrics=[['预估涨跌',f=>pct(f.navEstimate?.return)],['净值日期',f=>f.date],['预估日期范围',f=>navPeriodLabel(f.navEstimate,f.date)],['基金公司公布涨跌',f=>pct(navReturnValue(f.record?.actual))],['公布比较区间',f=>navReturnDate(f.record?.actual,f.date)],['已用于估算的资产占比',f=>f.bond?'不适用（指数拟合）':(Number.isFinite(forecastInputs(f)?.model?.coverage)?num(forecastInputs(f).model.coverage,2)+'%':'—')],['估算所用持仓日期',f=>forecastInputs(f)?.holdingsDate??'—'],['已对比次数',f=>f.stats?.pairedCount??0],['最近30次平均相差（百分点）',f=>num(f.stats?.mae,2)]];
  const holdings=new Map();
  for(const f of funds)for(const h of f.latestHoldings?.rows??[]){const key=h.secid??h.code;const entry=holdings.get(key)??{name:h.name,code:h.code,weights:{}};entry.weights[f.code]=h.weight;holdings.set(key,entry);}
  const shared=[...holdings.values()].filter(h=>Object.keys(h.weights).length>=2);
  el.innerHTML=`<h2>基金对比 · ${esc('自动日期（各基金以卡片为准）')}</h2><p class="muted">先看日期：只有算的是同一段时间，涨跌才适合直接比较。对比记录少时不排名。</p><div class="tablewrap"><table><thead><tr><th>指标</th>${funds.map(f=>`<th>${esc(f.name)}<br>${f.code}</th>`).join('')}</tr></thead><tbody>${metrics.map(([label,fn])=>`<tr><td>${label}</td>${funds.map(f=>`<td>${esc(fn(f))}</td>`).join('')}</tr>`).join('')}</tbody></table></div><h3>共同重仓股 · ${shared.length} 只</h3><p class="muted">基于各基金最新披露的持仓，不代表全部资产重合程度。</p><div class="tablewrap"><table><thead><tr><th>股票</th>${funds.map(f=>`<th>${esc(f.code)}${feederTarget(f)?'（ETF '+esc(feederTarget(f))+'）':''} 净资产占比</th>`).join('')}</tr></thead><tbody>${shared.map(h=>`<tr><td>${esc(h.name)} (${esc(h.code)})</td>${funds.map(f=>`<td>${h.weights[f.code]===undefined?'未在披露列表中':num(h.weights[f.code],2)+'%'}</td>`).join('')}</tr>`).join('')||'<tr><td colspan="5">未发现共同披露持仓。</td></tr>'}</tbody></table></div>`;
}
$('#detail').addEventListener('click',e=>{
 const tab=e.target.closest('[data-dtab]');
 if(tab){detailTab=tab.dataset.dtab;if(detailTab==='accuracy'&&selected&&!detailHistories.get(selected)?.validationLoaded)void loadDetailHistory(selected,true);for(const b of $('#detail').querySelectorAll('[data-dtab]'))b.setAttribute('aria-selected',String(b===tab));for(const p of $('#detail').querySelectorAll('[data-dtabpanel]'))p.hidden=p.dataset.dtabpanel!==detailTab;return;}
 const filter=e.target.closest('[data-quote-filter]');if(filter){quoteFilter=filter.dataset.quoteFilter;contributionPage=1;renderDetail(items.find(f=>f.code===selected));return;}
 const historyMode=e.target.closest('[data-history-mode]');if(historyMode){detailChartMode=historyMode.dataset.historyMode;renderDetail(items.find(f=>f.code===selected));return;}
 const range=e.target.closest('[data-detail-days]');if(range){detailDays=Number(range.dataset.detailDays);renderDetail(items.find(f=>f.code===selected));return;}
 const button=e.target.closest('[data-contribution]');if(!button)return;contributionMode=button.dataset.contribution;contributionPage=1;renderDetail(items.find(f=>f.code===selected));$('#detail').querySelector(`[data-contribution="${contributionMode}"]`)?.focus();});
function calibrationInfo(f,shown){
 if(!Number.isFinite(shown))return null;
 const method=f.record?.forecast?.model?.method;
 const stats=detailHistories.get(f.code)?.stats??f.stats;
 const g=(stats?.groups??[]).find(x=>x.method===method);
 const w=g?.windows?.[0];
 if(!w||w.count<10||!Number.isFinite(w.bias)||!Number.isFinite(w.mae))return null;
 return {corrected:shown-w.bias/100,bias:w.bias,mae:w.mae,count:w.count,title:`历史校准参考：预估 ${pct(shown)} − 偏差 ${w.bias>0?'+':''}${w.bias.toFixed(2)}pp；历史平均绝对误差 ${w.mae.toFixed(2)}pp（近 ${w.count} 次）；不是置信区间，不保证本次误差范围`};
}
function calibrationBadge(f,shown){
 const cal=calibrationInfo(f,shown);if(!cal)return '';
 return `<sup class="calTag" title="${esc(cal.title)}">校准 ${pct(cal.corrected)}</sup>`;
}
let syncOneBusy=false;
async function runSyncOne(code){
 const wasHoldingsBusy=holdingsBusy;holdingsBusy=true;
 for(const control of document.querySelectorAll('[data-refresh-group],[data-move]'))control.disabled=true;
 const box=document.createElement('div');box.className='syncOneProgress';
 const label=document.createElement('span');label.setAttribute('role','status');label.setAttribute('aria-live','polite');label.textContent='正在开始同步…';
 const bar=document.createElement('progress');bar.max=1;bar.setAttribute('aria-label','单只基金持仓同步进度');box.append(label,bar);
 const button=$('#holdingsSyncResult').querySelector('[data-sync-one="'+code+'"]');button?.parentElement.append(box);
 const refreshButton=$('#refresh'),syncButton=$('#syncHoldings');const refreshDisabled=refreshButton.disabled,syncDisabled=syncButton.disabled;refreshButton.disabled=true;syncButton.disabled=true;
 try{
  let res;
  await readLines('/api/holdings/sync-one',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code,stream:true})},line=>{
   if(!line.trim())return;const event=JSON.parse(line);
   if(event.type==='error')throw new Error(event.error);
   if(event.type==='progress'){label.textContent=event.stage??'正在同步…';if(event.completed===1)bar.value=1;else bar.removeAttribute('value');}
   if(event.type==='result')res=event.data;
  });
  if(!res)throw new Error('同步连接中断，请重试');
  if(res.sync){
   holdingsReport??={items:[],serverTime:res.sync.syncedAt};
   for(const row of holdingsReport.items)row.syncedAt??=holdingsReport.serverTime;
   const i=holdingsReport.items.findIndex(r=>r.code===code);
   if(i>=0)holdingsReport.items[i]={...holdingsReport.items[i],...res.sync};else holdingsReport.items.unshift(res.sync);
   holdingsReport.serverTime=res.sync.syncedAt??holdingsReport.serverTime;
  }
  if(res.item){detailHistories.delete(code);detailRequests.delete(code);const i=items.findIndex(x=>x.code===code);if(i>=0)items[i]={...items[i],...res.item};else items.push(res.item);}
  render();
  notice(res.sync?.status==='failed'?'单独同步失败：'+(res.sync.message??'未知原因'):'');
  return res;
 }catch(e){notice(e.message);return null;}
 finally{holdingsBusy=wasHoldingsBusy;for(const control of document.querySelectorAll('[data-refresh-group]'))control.disabled=busy||holdingsBusy;for(const control of document.querySelectorAll('[data-move]'))control.disabled=busy||holdingsBusy||control.dataset.orderDisabled==='true';box.remove();if(button?.isConnected){button.disabled=false;button.textContent='同步';}refreshButton.disabled=refreshDisabled;syncButton.disabled=syncDisabled;}
}
function bondFitPanel(f){
 const fit=f.record?.forecast?.fit,r=f.bondReference,src=fit??r,c=src?.coeffs;
 const method=f.record?.forecast?.model?.method??r?.method;
 const medianValidation=method==='bond-nav-median-v1'?fit?.navMedian?.validation:null;
 const medianDetails=medianValidation?'<h3>历史净值预估</h3><p class="muted">取前 15 个交易日公布涨跌幅的中位数。此前 '+num(medianValidation.count,0)+' 个交易日的逐日验证平均绝对误差 '+num(medianValidation.mae*100,3)+' 个百分点，零涨跌基准 '+num(medianValidation.flatMae*100,3)+' 个百分点。模型只使用已公布的历史净值。</p>':'';
 const v2=['bond-fit-v2','bond-fit-v3','bond-fit-v4','bond-fit-v5'].includes(method);
 const bp=v=>Number.isFinite(v)?(v*100).toFixed(4)+'%':'—';
 const validation=src?.validation??src?.adaptive?.validation;
 const rows=src&&Array.isArray(c)?[
  ['拟合样本（交易日）',src.samples??'—'],['拟合优度 R²',num(src.r2,2)],['每日残差截距（非额外票息）',bp(c[0])],
  ...(v2?(src.factors??[]).map((fa,i)=>[esc(fa.name)+' 敏感度',num(c[i+1],2)]):[
   ['利率敏感度（国债指数）',num(c[1],2)],['信用敏感度（企债−国债）',num(c[2],2)],['转债敏感度（转债−国债）',num(c[3],2)]]),
  ...(src.factors??[]).map(fa=>[esc(fa.name)+' 单日涨跌',pct(fa.dayReturn)+(fa.carried?'（沿用 '+esc(fa.date)+'）':' · '+esc(fa.date))])
 ]:[];
 const bh=f.bondHoldings,d=src?.disclosure;
 const blend=f.bondBlend;
 const blendDetails=blend?.validation?'<p class="muted">盘中综合参考取指数拟合与银行间曲线等权平均。同一时段已核对 '+num(blend.validation.pairs,0)+' 日，平均绝对误差 '+num(blend.validation.mae*100,3)+' 个百分点。</p>':'';
 const curve=f.bondCurve;
 const tenorDetails=curve?.validation?'<p class="muted">盘中采用'+esc(curve.tenorLabel)+'曲线 · 已核对同一披露期、同一时段 '+num(curve.validation.pairs,0)+' 日 · 平均绝对误差 '+num(curve.validation.candidate.mae*100,4)+'，原曲线 '+num(curve.validation.legacy.mae*100,4)+' 个百分点。</p>':'';
 const curveDetails=curve?'<p class="muted">'+esc(curve.date)+' '+esc(curve.time)+' 银行间曲线参考 '+bp(curve.return)+' · 同类曲线覆盖 '+num(curve.directCoverage*100,1)+'% · '+(curve.preferred?'该时段已通过与指数参考的误差比较':'该时段指数参考可用时优先展示指数值')+'</p>'+tenorDetails:'';
 const reason=r?.proxyMismatch?r.unavailable:src?.adaptive?.reason??(!bh?.disclosures?.length?'尚未取得季度券种配置，请在基金持仓中同步；当前沿用原三指数模型':'');
 const explanation=v2?'结合目标日前已公布的季度券种配置，用分期限国债、政策金融债、金融信用债、中票和存单财富指数拟合。按净值占比约束暴露，保留超过100%的债券敞口，以非负岭回归稳定系数，并比较不同滚动窗口。财富指数已含利息，不重复添加票息。':'原模型用国债、企债、转债三指数拟合。纯债基金的主要券种缺少对应指数时，原模型需要通过近30日逐日误差验证才能继续使用。截距包含未被指数解释的平均收益，不能视作单独票息。';
 const modelDetails='<h3>拟合说明 · '+(method==='bond-fit-v5'?'近期加权模型':method==='bond-fit-v4'?'超长债配置模型':method==='bond-fit-v3'?'稳定组合模型':v2?'持仓约束模型':'原三指数模型')+'</h3>'+blendDetails+curveDetails+'<p class="muted">'+explanation+' 样本至少60个且R²不低于0.3；新候选还须通过最近30日逐日验证的总体、近期及较大误差门槛。盘中仅参考，收盘确认后才封存，正式公布后分模型统计。季度持仓有滞后，历史验证不保证未来效果。</p>'+
  (reason?'<p class="note">'+esc(reason)+'</p>':'')+
  (d?'<p class="muted">本次配置依据：'+esc(d.asOf)+' 季报，'+esc(d.publishedAt)+' 公布；债券占净值 '+num(d.categories?.total,2)+'%。</p>':'')+
  (validation?'<p class="muted">选择候选时使用此前 '+num(validation.count,0)+' 个净值日（'+esc(validation.from)+' 至 '+esc(validation.to)+'）：原模型平均误差 '+num(validation.baselineMae*100,4)+'、候选 '+num(validation.candidateMae*100,4)+' 个百分点。这是当前历史数据重建的模型选择结果，不是独立的未来成绩。</p>':'')+
  (method==='bond-fit-v5'?'<p class="muted">使用最近60个有效样本，每隔10个样本权重减半。替换正式模型须使此前30日平均绝对误差降低至少5%且至少降低0.0025个百分点，最大和近期误差均不增加。两个候选均超过最大误差上限时，可优先显示近期和最大误差较小的低可信参考，仍暂停封存。</p>':'')+
  (validation?.weakBaseline?'<p class="muted">三指数拟合较弱，仅用于历史对照。八因子候选还须比零涨跌基准的平均误差（'+num(validation.flatMae*100,4)+' 个百分点）低至少5%。</p>':'')+
  (method==='bond-fit-v4'?'<p class="muted">已披露超长特别国债占净值 '+num(d?.durationHint?.governmentWeight,2)+'%，对应部分以30年国债财富指数作软先验，其余国债保留短中期配置；不把前五大持仓放大为整个组合，也不假定每只债券恰为30年。候选须降低此前30日平均误差，且最大、近期误差均不增加才采用。</p>':'')+
  bondErrorPanel(src,f.record?.forecast?.model?.return??r?.return)+
  (rows.length?'<div class="tablewrap"><table><thead><tr><th>项目</th><th>数值</th></tr></thead><tbody>'+rows.map(([k,v])=>'<tr><td>'+k+'</td><td>'+v+'</td></tr>').join('')+'</tbody></table></div>':'<p class="muted">'+esc(r?.unavailable??f.modelError??'暂无拟合结果')+'</p>');
 return '<section>'+(medianDetails||modelDetails)+
  (bh?'<h3>披露债券持仓 · '+esc(bh.asOf)+'</h3><p class="muted">前五大债券用于查看组合特征；模型约束来自季度报告的券种配置，不将前五大持仓放大为整个组合。</p>'+(bh.disclosureError?'<p class="note">券种配置补充未完成：'+esc(bh.disclosureError)+'；已保留可用历史配置。</p>':'')+'<div class="tablewrap"><table><thead><tr><th>债券</th><th>占净值比</th></tr></thead><tbody>'+bh.rows.map(x=>'<tr><td>'+esc(x.name)+'<small>'+esc(x.code)+'</small></td><td>'+num(x.weight,2)+'%</td></tr>').join('')+'</tbody></table></div>':'<p class="muted">暂无披露债券持仓。</p>')+
  (f.record?.forecast?.calculatedAt?'<p class="muted">本次预估计算于 '+esc(time(f.record.forecast.calculatedAt))+(f.record?.sealedAt?' · 封存于 '+esc(time(f.record.sealedAt)):'')+'。</p>':'')+'</section>';
}
function detailHistoryPanel(f){
 const history=detailHistories.get(f.code);
 const published=[f.record?.actual,f.latestNav].filter(r=>r?.date&&r.date<=f.date);
 const saved=f.bondReferenceHistory??[];
 const savedReferences=saved.length?'<details open><summary>封存参考</summary><div class="tablewrap"><table><thead><tr><th>净值日期</th><th>封存参考</th><th>公布涨跌</th><th>参考来源</th></tr></thead><tbody>'
  +saved.map(row=>'<tr><td>'+esc(row.date)+'</td><td class="'+color(row.return)+'">'+pct(row.return)+'</td><td class="'+color(row.actual)+'">'+pct(row.actual)+'</td><td>'+esc(row.message)+'</td></tr>').join('')
  +'</tbody></table></div></details>':'';
 return detailHistoryChart(f.stats?.pairs??[],detailDays,detailChartMode,history?.rows??[],published,f.stages??[])+savedReferences+(history?.stale?'<p class="note">历史下载未完成，当前展示已有缓存：'+esc(history.error)+'</p>':'');
}
function renderDetail(f) {
  if(f&&detailHistories.has(f.code))f={...f,stats:detailHistories.get(f.code).stats};
  const el=$('#detail');if(!f){if($('#detailDialog').open)$('#detailDialog').close();return;}
  if(f.bond){
   const a=f.record?.actual,est=f.navEstimate;
   const reference=bondReferenceState(f);
   const usesReference=!Number.isFinite(est?.return)&&Number.isFinite(reference.return);
   const shownReturn=usesReference?reference.return:est?.return;
   const partial=usesReference&&reference.partial;
   const tag=usesReference?'<sup class="intradayTag">'+esc(reference.label)+'</sup>':'';
   const status=usesReference?reference.message:a?'已公布，可核对':Number.isFinite(est?.return)?(f.record?.sealedAt?'已封存 · 等公布':'收盘后预估'):reference.message;
  const dayTrial=f.record?.bondDayTrial;
  const dayNote=!a&&!Number.isFinite(est?.return)&&dayTrial?.date===f.date&&Number.isFinite(dayTrial?.trial)?
   '<p class="muted">最近盘中试算 · 行情截至 '+esc(dayTrial.time)+' · '+pct(dayTrial.trial)+' · 直接覆盖 '+Math.round(dayTrial.direct*100)+'% · 代理 '+Math.round(dayTrial.proxy*100)+'% · '+(reference.label==='分时校准参考'?'已采用':'仅供对照')+'，详见准确性</p>':'';
  const overview=`${dayNote}<div class="detailsummary">
    <div class="tile"><small>${esc(navPeriodLabel(est,f.date))}${partial?'':f.record?.forecast?.model?.method==='bond-nav-median-v1'?' · '+esc(estimateLabel(f)):est?.mode==='cumulative'?'合计预估':'预估'}${tag}</small><strong class="${color(shownReturn)}">${pct(shownReturn)}</strong>${partial?'':calibrationBadge(f,shownReturn)}<small>${esc(status)}</small></div>
    ${officialReturnTile(f)}
    <div class="tile"><small>最新公布 · ${esc(f.latestNav?.date??'—')}</small><strong class="${color(navReturnValue(f.latestNav))}">${pct(navReturnValue(f.latestNav))}</strong></div>
   </div>`;
  el.innerHTML=`<div class="dialoghead"><div><h2>${esc(f.name)}</h2><small>${f.code} · 净值日期 ${esc(f.date)}</small></div><button data-action="neutral" id="closeDetail">关闭</button></div>
   ${f.navWarning?'<p class="note">'+esc(f.navWarning)+'</p>':''}
   ${detailTabs([
    {id:'overview',label:'概览',html:overview+(f.bondClass?bondClassPanel(f):'')+observationPanel(f)},
    {id:'chart',label:'涨跌历史',html:detailHistoryPanel(f)},
    {id:'fit',label:'拟合与持仓',html:bondFitPanel(f)},
    {id:'accuracy',label:'准确性',html:accuracyContent(f)}
   ])}`;
   $('#closeDetail').onclick=()=>{selected=null;$('#detailDialog').close();};
   
   return;
  }
  if(feederTarget(f)){renderFeederDetail(f,el);return;}
  if(f.indexQuote||f.navEstimate?.status==='closed'){renderIndexDetail(f);return;}
  const calc=forecastInputs(f),m=calc?.model,rows=calc?.rows??f.latestHoldings?.rows??[];
  const fxTile=valuationFxTile(f);
  const overview=`<div class="detailsummary"><div class="tile"><small>${esc(navPeriodLabel(f.navEstimate,f.date))} · ${esc(estimateLabel(f))}</small><strong class="${color(f.navEstimate?.return)}">${pct(f.navEstimate?.return)}</strong>${calibrationBadge(f,f.navEstimate?.return)}</div>${fxTile}${officialReturnTile(f)}<div class="tile"><small>最新公布 · ${esc(f.latestNav?.date??'—')}</small><strong class="${color(navReturnValue(f.latestNav))}">${pct(navReturnValue(f.latestNav))}</strong></div><div class="tile"><small>已用于估算的资产占比</small><strong>${num(m?.coverage,2)}%</strong></div></div>`;
  el.innerHTML=`<div class="dialoghead"><div><h2>${esc(f.name)}</h2><small>${f.code} · 净值日期 ${f.date}</small></div><button data-action="neutral" id="closeDetail">关闭</button></div>${detailTabs([
    {id:'overview',label:'概览',html:overview+observationPanel(f)},
   {id:'chart',label:'涨跌历史',html:detailHistoryPanel(f)},
   {id:'contrib',label:'持仓贡献',html:contributionPanel(rows,contributionMode,calc?.holdingsDate??f.latestHoldings?.asOf,contributionPage,quoteFilter)},
   {id:'accuracy',label:'准确性',html:accuracyContent(f)}
  ])}
`;
  $('#closeDetail').onclick=()=>{selected=null;$('#detailDialog').close();};
 
  
}
function renderFeederDetail(f,el){
 const target=feederTarget(f);
 const p=forecastInputs(f),q=p?.etf,h=f.latestHoldings?.targetCode===target?f.latestHoldings:null;
 const isIndex=q?.source==='标的指数';
 const source=isIndex?'东方财富 · 标的指数':q?.source==='IOPV'?(q.provider??'腾讯')+' IOPV':q?.source==='场内价格'?'场内价格（旧版）':'ETF 正式净值';
 const samples=f.feederStats??[];
 const comparison='<h3>按行情来源对比误差</h3>'+
  (samples.length?'<div class="tablewrap"><table><thead><tr><th>来源</th><th>样本天数</th><th>平均绝对误差（百分点）</th></tr></thead><tbody>'+
   samples.map(s=>'<tr><td>'+esc(s.source)+'</td><td>'+num(s.count,0)+'</td><td>'+num(s.mae,3)+'</td></tr>').join('')+'</tbody></table></div>':
   '<p>暂无可对比样本。联接基金公布涨跌后，符合条件的行情会自动纳入统计。</p>')+
  '<p class="muted">每个来源取最近 30 个有效净值日，每天只比较公布前最后一次有效预估与联接基金正式涨跌。各来源的采样时间和日期可能不同。</p>';
 const ret=q?(q.current+q.cash)/q.previous-1:null;
 const overview=`<div class="detailsummary">
  <div class="tile"><small>${esc(estimateLabel(f))}</small><strong class="${color(f.navEstimate?.return)}">${pct(f.navEstimate?.return)}</strong>${calibrationBadge(f,f.navEstimate?.return)}</div>
  <div class="tile"><small>${isIndex?'标的指数 '+esc(q.indexCode):'目标 ETF '+esc(target)} · 涨跌</small><strong class="${color(ret)}">${pct(ret)}</strong><small>${q?esc(source+' '+(q.time??q.date)):'等待当日行情'}</small></div>
  ${officialReturnTile(f)}
  <div class="tile"><small>最新公布 · ${esc(f.latestNav?.date??'—')}</small><strong>${num(f.latestNav?.value)}</strong></div></div>
  <p>按${isIndex?'标的指数':'目标 ETF（'+esc(target)+'）'}的当日涨跌 × 95% 预估。盘中优先用腾讯 IOPV，其次用上交所 IOPV${target==='515480'?'，两者缺失时参考中证红利低波动 100 指数':''}。收盘后刷新时优先用 ETF 正式净值。</p>
  ${Number.isFinite(f.firstFeederReturn)?'<p class="muted">首次收盘预估 '+pct(f.firstFeederReturn)+'，已按 ETF 正式净值更新。原预估保留在来源对比中。</p>':''}
  ${p?.fundCash>0?'<p>本次除息每份 '+num(p.fundCash)+' 元，预估涨跌含分红，单位净值扣减分红。</p>':''}
  ${q&&p.fundCash==null?'<p class="note">联接基金分红信息未核实，仅展示预估涨跌。</p>':''}
  ${f.modelError&&!f.record?.actual?'<p class="note">'+esc(f.modelError)+'</p>':''}`;
 function table(snapshot,title){
  const rows=snapshot?.rows?.filter(r=>r.weight>0)??[];
  if(!rows.length)return '<p>'+title+(h?' · 暂无可用披露。':' · 暂无明细，请在“基金持仓”中同步。')+'</p>';
  return '<h3>'+title+'</h3><p class="muted">截至 '+esc(snapshot.asOf)+' · '+rows.length+' 项正权重持股，合计 '+num(rows.reduce((n,r)=>n+r.weight,0),2)+'% · 仅展示已获取披露</p>'+
   '<div class="tablewrap"><table><thead><tr><th>股票</th><th>代码</th><th>占各自净值</th></tr></thead><tbody>'+
   rows.map(r=>'<tr><td>'+esc(r.name)+'</td><td>'+esc(r.code)+'</td><td>'+num(r.weight,2)+'%</td></tr>').join('')+'</tbody></table></div>';
 }
 const holdings='<p>联接基金主要持有目标 ETF。目标 ETF 持股和联接基金直接持股按各自净值计算，占比不能相加。</p>'+
  table(h,esc(target)+' · 目标 ETF 持股')+table(h?.direct,esc(f.code)+' · 联接基金直接持股');
 el.innerHTML=`<div class="dialoghead"><div><h2>${esc(f.name)}</h2><small>${esc(f.code)} · 净值日期 ${esc(f.date)}</small></div><button data-action="neutral" id="closeDetail">关闭</button></div>${detailTabs([
  {id:'overview',label:'概览',html:overview+observationPanel(f)},
  {id:'chart',label:'涨跌历史',html:detailHistoryPanel(f)},
  {id:'contrib',label:'基金持仓',html:holdings},
  {id:'accuracy',label:'准确性',html:comparison+accuracyContent(f)}
 ])}`;
 $('#closeDetail').onclick=()=>{selected=null;$('#detailDialog').close();};
}
function bondClassPanel(f){
 const c=f.bondClass;
 const parts=Object.entries(c.shares??{}).filter(([key,v])=>v>0||c.previousShares?.[key]>0).sort((a,b)=>b[1]-a[1]);
 const ratio=v=>num(v,2)+'%';
 const distribution=parts.length?`<div class="bondMix">${parts.map(([key,value])=>
  `<div><small>${esc(key)}</small><strong>${ratio(value)}</strong>${c.previousShares?`<small>上期 ${ratio(c.previousShares[key])}</small>`:''}</div>`).join('')}</div>
  <p>占全部债券市值 · 债券仓位占净值 ${ratio(c.total)}${c.previousAsOf?' · 上期 '+esc(c.previousAsOf):''}</p>`:'';
 const profile=c.productDate?`<a href="https://fundf10.eastmoney.com/jbgk_${encodeURIComponent(f.code)}.html" target="_blank" rel="noopener noreferrer">基金概况</a>（${esc(c.productType??'天天基金')}，${esc(c.productDate)} 获取）`:'';
 return `<div class="bondClassPanel ${fundTypeClass(f)}">
  <div class="bondClassHead"><strong>${esc(c.label)}</strong>${c.strategy&&c.strategy!==c.label?'<span>'+esc(c.strategy)+'</span>':''}
   ${c.asOf?'<small>持仓截至 '+esc(c.asOf)+'</small>':''}</div>
  ${distribution}<p>${esc(c.notes.join('。'))}。</p>
  <details><summary>分类依据</summary>
   ${profile?'<p>'+profile+'</p>':''}
   ${c.asOf?'<p>季报公布于 '+esc(c.publishedAt)+'。国债和政策性金融债归入利率债，其他金融债、企业债、短融和中票归入信用债。同业存单和转债单列。</p>':''}
   <p>系统按债券市值判断风格。利率债或信用债占比达到 80% 时直接标注，达到 60% 时标为偏向该类。两类均不足 60% 且合计达到 80% 时标为综合债。近两期占比相差不超过 5 个百分点时参考均值。同业存单、转债或非政策性金融债达到 80% 时单独标注。</p>
   <p>期限参考产品说明、跟踪标的、名称或已披露的超长国债占比，不能代表实时组合久期。持有期仅约束赎回时间。</p>
  </details></div>`;
}
async function refresh(force=false,group=null) {
  force=force===true;
  if(holdingsBusy||busy)return;
  forceRefreshing=force;
  setHistorySyncStatus('syncing','正在刷新收盘数据，等待历史净值同步状态');
  const date='auto';if(!date)return;
  const seq=++sequence;busy=true;$('#refresh').disabled=true;$('#status').textContent=force?'正在重新取行情并计算预估，请稍候…':'获取净值、持仓与收盘行情…';notice('');
  try {
  $('#syncHoldings').disabled=true;for(const button of document.querySelectorAll('[data-refresh-group]'))button.disabled=true;loadingProgress({completed:0,total:null});
  if(activeDate!==date){items=[];selected=null;render();$('#funds').innerHTML='<p class="empty">正在获取所选净值日期的数据…</p>';}
  const data=await fundStream(date,force,seq,false,group);if(seq!==sequence)return;
  if(group){
   const updated=new Map(data.items.map(f=>[f.code,f]));
   items=items.map(f=>updated.get(f.code)??f);
   for(const f of data.items)if(!items.some(old=>old.code===f.code))items.push(f);
  }else items=data.items;
  activeDate=date;detailHistories.clear();detailRequests.clear();render();
  if(selected)void loadDetailHistory(selected,detailTab==='accuracy');
  renderFxBar(data.fx,data.fxUpdating);void watchHistorySync(seq,date);
  if(force){
   $('#status').textContent='重新计算完成 '+time(data.serverTime)+' · 有效预估 '+data.summary.estimated+' 只，实际已公布 '+data.summary.actual+' 只，暂不可估算 '+data.summary.unavailable+' 只';
   notice(data.items.filter(f=>f.error).map(f=>f.code+'：'+f.error).join('；'));
  }else showRefreshResult(data.refreshTask);
 }
  catch(e){if(seq===sequence){notice('更新失败：'+e.message);$('#status').textContent='刷新失败，稍后重试';setHistorySyncStatus('warning','刷新失败：'+e.message);}}
  finally{if(seq===sequence){$('#fundLoading').hidden=true;busy=false;$('#syncHoldings').disabled=holdingsBusy;$('#refresh').disabled=false;for(const button of document.querySelectorAll('[data-refresh-group]'))button.disabled=holdingsBusy;for(const button of document.querySelectorAll('[data-move]'))button.disabled=holdingsBusy||button.dataset.orderDisabled==='true';}}
}
function showRefreshResult(run){
 const groupLabel={held:'持有',watch:'自选',bond:'债基'}[run.group]??'';
 const label=run.source==='tray'?'托盘':run.source==='bond-checkpoint'?'债基分时采样':groupLabel;
 $('#status').textContent=label+refreshSummary(run)+(label&&run.finishedAt?' · '+time(run.finishedAt):'');
 notice(refreshFailureNotice(run));
}
function showHoldingsSync(report){
 if(report!==holdingsReport){holdingsPage=1;holdingsQuery='';holdingsUpdatedOnly=false;const sb=$('#holdingsSearch');if(sb)sb.value='';}holdingsReport=report;
 const rows=holdingsRows(items,report);
 if(!rows.length){$('#holdingsSearch').hidden=true;$('#holdingsSyncResult').textContent='暂无基金';return;}
 const q=holdingsQuery.trim().toLowerCase();
 if(!rows.some(r=>r.status==='updated'))holdingsUpdatedOnly=false;
 const visible=holdingsUpdatedOnly?rows.filter(r=>r.status==='updated'):rows;
 const filtered=visible.filter(r=>fundMatches(r,q));
 const page=pageRows(filtered,holdingsPage);holdingsPage=page.page;$('#holdingsSearch').hidden=false;
 const statuses=[['updated','更新'],['unchanged','无变化'],['failed','失败'],['unsupported','不适用'],['pending','尚未同步'],['index','无需同步']];
 const summary=statuses.map(([status,label])=>[label,rows.filter(r=>r.status===status).length]).filter(([,count])=>count).map(([label,count])=>label+' '+count).join(' · ');
 $('#holdingsSyncResult').innerHTML=`<p class="holdingsSyncSummary"><span>${esc(summary)}${q?` · 匹配 ${filtered.length} 只`:''}</span>${report?.serverTime?`<time>${esc(time(report.serverTime))}</time>`:''}</p>${holdingsUpdatedFunds(rows,holdingsUpdatedOnly)}<div class="tablewrap"><table class="holdingsSyncTable"><thead><tr><th>基金</th><th>持仓截至日</th><th>持仓数</th><th>最新持仓构成</th><th>同步状态</th></tr></thead><tbody>${page.rows.map(r=>holdingsResultRow(r,report,holdingsRead.unseen(r,report))).join('')||'<tr><td colspan="5">未找到基金</td></tr>'}</tbody></table></div>${pagination(page,'holdings')}<p class="holdingsFootnote">占比为基金净资产比例；“其他”为图中未列部分。</p>`;
}
function readHoldingsRow(e){
 const row=e.target.closest('[data-holdings-row]');if(!row||row.contains(e.relatedTarget))return;
 const item=holdingsReport?.items.find(r=>r.code===row.dataset.holdingsRow);if(!item||!holdingsRead.unseen(item,holdingsReport))return;
 holdingsRead.mark(item,holdingsReport);row.querySelector('.holdingsDot')?.remove();
}
$('#holdingsSyncResult').addEventListener('mouseover',readHoldingsRow);
$('#holdingsSyncResult').addEventListener('focusin',readHoldingsRow);
function turnPage(e,scope){
 const button=e.target.closest('[data-page-scope="'+scope+'"]');if(!button||button.disabled)return;
 if(scope==='holdings'){holdingsPage=Number(button.dataset.page);showHoldingsSync(holdingsReport);}
 else{contributionPage=Number(button.dataset.page);renderDetail(items.find(f=>f.code===selected));}
 const container=scope==='holdings'?$('#holdingsSyncResult'):$('#detail');
 const controls=container.querySelector('.holdingsPagination');
 controls?.querySelector('button:not(:disabled)')?.focus({preventScroll:true});
 // Jump to the top of the paged table so the new page starts at its first row.
 controls?.previousElementSibling?.scrollIntoView({block:'start'});
}
$('#holdingsSyncResult').addEventListener('click',async e=>{
 const updatedOnly=e.target.closest('[data-holdings-updated-only]');
 if(updatedOnly){holdingsUpdatedOnly=!holdingsUpdatedOnly;holdingsQuery='';holdingsPage=1;$('#holdingsSearch').value='';showHoldingsSync(holdingsReport);$('#holdingsSyncResult [data-holdings-updated-only]')?.focus({preventScroll:true});return;}
 const jump=e.target.closest('[data-holdings-jump]');
 if(jump){holdingsQuery=jump.dataset.holdingsJump;holdingsPage=1;holdingsUpdatedOnly=false;$('#holdingsSearch').value=holdingsQuery;showHoldingsSync(holdingsReport);const row=$('#holdingsSyncResult [data-holdings-row]');row?.scrollIntoView({block:'nearest'});row?.querySelector('button')?.focus({preventScroll:true});return;}
 const scroll=e.target.closest('[data-holdings-scroll]');
 if(scroll){const viewport=scroll.parentElement.querySelector('.holdingsNameViewport');viewport.scrollBy({left:Number(scroll.dataset.holdingsScroll)*viewport.clientWidth*.8,behavior:'smooth'});return;}
 const changes=e.target.closest('[data-holdings-changes]');
 if(changes){const row=holdingsReport?.items.find(r=>r.code===changes.dataset.holdingsChanges);if(row)openHoldingsChanges(row);return;}
 const one=e.target.closest('[data-sync-one]');
 if(one){if(syncOneBusy||holdingsBusy||busy)return;syncOneBusy=true;one.disabled=true;one.textContent='同步中…';try{await runSyncOne(one.dataset.syncOne);}finally{syncOneBusy=false;}return;}
 turnPage(e,'holdings');
});
let announcementRequest=0;
async function openHoldingsChanges(row){
 const dialog=$('#holdingsChangesDialog'),request=++announcementRequest;
 $('#holdingsChangesTitle').textContent='持仓变化 · '+row.name;
 const sourceCode=row.holdings?.targetCode??row.code;
 $('#holdingsChangesMeta').textContent=(sourceCode===row.code?row.code:row.code+' · 目标 ETF '+sourceCode)+' · '+holdingsDateSummary(row);
 $('#holdingsChangesBody').innerHTML=holdingsComparison(row,true);
 $('#holdingsAnnouncementList').href='https://fundf10.eastmoney.com/jjgg_'+encodeURIComponent(sourceCode)+'_3.html';
 const sources=$('#holdingsAnnouncementSources');sources.textContent='正在查找对应披露期的公告原文…';
 if(!dialog.open)dialog.showModal();
 try{
  const params=new URLSearchParams({code:sourceCode,date:row.date});if(row.previousDate)params.set('previousDate',row.previousDate);
  const data=await api('/api/holdings/announcements?'+params);
  if(request===announcementRequest&&dialog.open)sources.innerHTML=holdingsAnnouncementLinks(data,row);
 }catch(error){
  if(request!==announcementRequest||!dialog.open)return;
  sources.textContent='公告原文暂时获取失败：'+error.message+'。可重试或打开公告列表。';
  const retry=document.createElement('button');retry.type='button';retry.textContent='重试获取公告';retry.onclick=()=>openHoldingsChanges(row);sources.append(retry);
 }
}
$('#closeHoldingsChanges').onclick=()=>$('#holdingsChangesDialog').close();
$('#holdingsChangesDialog').addEventListener('close',()=>{announcementRequest++;});
$('#holdingsSearch').addEventListener('input',e=>{holdingsQuery=e.target.value;holdingsPage=1;showHoldingsSync(holdingsReport);});
$('#detail').addEventListener('click',e=>turnPage(e,'contribution'));
$('#openHoldings').onclick=()=>{showHoldingsSync(holdingsReport);$('#holdingsDialog').showModal();};
$('#closeHoldings').onclick=()=>$('#holdingsDialog').close();
$('#syncHoldings').onclick=async()=>{
 if(busy||holdingsBusy)return;holdingsBusy=true;$('#recalculateStatus').textContent='正在更新披露持仓，随后刷新所有基金估算…';$('#syncHoldings').disabled=true;$('#refresh').disabled=true;$('#holdingsLoading').hidden=false;
 try{const date='auto';const seq=++sequence;const report=await fundStream(date,false,seq,true);if(report.data){detailHistories.clear();detailRequests.clear();items=report.data.items.map(f=>({...f,fromSaved:false,refreshComplete:true}));activeDate=date;render();renderFxBar(report.data.fx);}showHoldingsSync(report);$('#holdingsProgressText').textContent='处理完成，首页已更新';$('#recalculateStatus').textContent='';}
 catch(e){$('#recalculateStatus').textContent='同步失败：'+e.message+'；已保存的持仓保留，可重试。';}
 finally{holdingsBusy=false;$('#syncHoldings').disabled=false;$('#refresh').disabled=busy;$('#holdingsLoading').hidden=true;for(const button of document.querySelectorAll('[data-refresh-group]'))button.disabled=busy;for(const button of document.querySelectorAll('[data-move]'))button.disabled=busy||button.dataset.orderDisabled==='true';}
};
api('/api/holdings/sync').then(report=>{if(!holdingsReport)showHoldingsSync(report);}).catch(()=>{});
$('#refresh').onclick=refresh;
$('#addForm').onsubmit=async e=>{
 e.preventDefault();
 const btn=e.currentTarget.querySelector('button[type=submit]'),group=$('#addGroup').value,code=$('#code').value.trim();
 if(btn.disabled)return;
 const existing=items.find(f=>f.code===code);
 if(existing&&(existing.group??'watch')!==group){
  const toHeld=group==='held';
  if(!await confirmFundAction({...existing,cardClass:fundTypeClass(existing)},{
   title:'更改基金分组？',accept:'确认移动',
   message:(toHeld?'从自选移至持有。':'从持有移至自选。')+'已登记的持仓和定投计划保持不变。'
  }))return;
 }
 btn.disabled=true;notice('');
 try{
  await api('/api/funds',{method:'POST',body:JSON.stringify({code,group})});
  activeFundGroup=group;$('#code').value='';$('#addGroup').value='';$('#fundNamePreview').textContent='';
  await refresh();document.dispatchEvent(new CustomEvent('fund-selection',{detail:[...comparing]}));
 }catch(e){notice(e.message);}finally{btn.disabled=false;}
};
function switchFundGroup(group){
 if(!['held','watch','bond'].includes(group))return;
 activeFundGroup=group;
 for(const tab of document.querySelectorAll('[data-fund-group]')){const active=tab.dataset.fundGroup===group;tab.setAttribute('aria-selected',String(active));tab.tabIndex=active?0:-1;$('#panel-'+tab.dataset.fundGroup).hidden=!active;}
}
$('#fundGroupTabs').onclick=e=>{const action=e.target.closest('[data-refresh-group]');if(action){void refresh(false,action.dataset.refreshGroup);return;}const tab=e.target.closest('[data-fund-group]');if(tab)switchFundGroup(tab.dataset.fundGroup);};
$('#fundGroupTabs').onkeydown=e=>{
 const tab=e.target.closest('[data-fund-group]');if(!tab||!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
 e.preventDefault();const order=['held','watch','bond'],idx=order.indexOf(activeFundGroup);
 const group=e.key==='Home'?'held':e.key==='End'?'bond':e.key==='ArrowRight'?order[(idx+1)%order.length]:order[(idx+order.length-1)%order.length];
 switchFundGroup(group);$('#tab-'+group).focus();
};
function expireNavDots(){
 for(const card of $('#funds').querySelectorAll('.fundcard')){
  const dot=card.querySelector('.dot');
  if(!dot)continue;
  const f=items.find(f=>f.code===card.dataset.fundCode);
  if(f&&!unseen(f,card.dataset.cardGroup))dot.remove();
 }
}
setInterval(expireNavDots,1000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)expireNavDots();});
$('#funds').addEventListener('mouseover',e=>{
 const card=e.target.closest('.fundcard');
 if(!card||card.contains(e.relatedTarget))return;
 const dot=card.querySelector('.dot');if(!dot)return;
 const code=card.querySelector('[data-select]')?.dataset.select;
 const fund=items.find(f=>f.code===code);if(!fund)return;
 markSeen(fund,card.dataset.cardGroup);
 for(const badge of $('#funds').querySelectorAll('[data-fund-code="'+code+'"] > .dot'))badge.remove();
});
$('#funds').onclick=async e=>{
  const groupTab=e.target.closest('[data-fund-group]');if(groupTab){switchFundGroup(groupTab.dataset.fundGroup);return;}
  const move=e.target.closest('[data-move]');if(move){if(sorting||busy||holdingsBusy||sortMode!=='manual'||$('#fundSearch').value.trim())return;sorting=true;const codes=items.map(f=>f.code),i=codes.indexOf(move.dataset.move),peers=orderedGroupFunds(items,move.dataset.moveGroup??activeFundGroup),at=peers.findIndex(f=>f.code===move.dataset.move),neighbor=peers[at+Number(move.dataset.step)],j=neighbor?codes.indexOf(neighbor.code):-1;try{if(j<0||j>=codes.length)return;if((move.dataset.moveGroup??activeFundGroup)==='watch'&&preferredWatchFund(items[i])!==preferredWatchFund(neighbor))return;[codes[i],codes[j]]=[codes[j],codes[i]];await api('/api/order',{method:'PUT',body:JSON.stringify({codes})});items=codes.map(c=>items.find(f=>f.code===c));render();}catch(e){notice(e.message);}finally{sorting=false;}return;}

  const compare=e.target.closest('[data-compare]');
  if(compare){if(compare.checked){if(comparing.size>=8){compare.checked=false;notice('最多同时对比8只基金');return;}comparing.add(compare.dataset.compare);}else comparing.delete(compare.dataset.compare);renderComparison();document.dispatchEvent(new CustomEvent("fund-selection",{detail:[...comparing]}));return;}
  const del=e.target.closest('[data-remove]'),sel=e.target.closest('[data-select]');
  if(del){
   const code=del.dataset.remove,fund=items.find(f=>f.code===code);
   if(!fund||del.disabled)return;
   if(!await confirmFundAction({...fund,cardClass:fundTypeClass(fund)},{
    title:'移除基金？',accept:'确认移除',danger:true,
    message:'将从我的基金及相关分组中移除。已登记的持仓会保留，重新添加前不计入持仓汇总。不会执行赎回。'
   }))return;
   del.disabled=true;
   try{
    await api('/api/funds/'+code,{method:'DELETE'});
    comparing.delete(code);if(selected===code)selected=null;
    await refresh();document.dispatchEvent(new CustomEvent('fund-selection',{detail:[...comparing]}));
   }catch(e){notice(e.message);del.disabled=false;}
  }
  else if(sel){selected=sel.dataset.select;contributionPage=1;quoteFilter='all';detailDays=90;detailChartMode='periodic';loadDetailHistory(selected);detailTab='overview';markSeen(items.find(x=>x.code===selected),sel.closest('.fundcard').dataset.cardGroup);render();$('#detailDialog').showModal();}
};

$('#detailDialog').addEventListener('close',()=>{selected=null;});
function renderPicker(){
 const query=$('#compareSearch').value.trim().toLowerCase(),visible=items.filter(f=>fundMatches(f,query));
 $('#compareSearchStatus').textContent='找到 '+visible.length+' 只 · 已选 '+comparing.size+' / 8 只';
 $('#comparePicker').innerHTML=visible.map(f=>`<label class="${fundTypeClass(f)}"><input type="checkbox" data-compare="${f.code}" ${comparing.has(f.code)?'checked':''}> ${esc(f.name)}<small>${f.code} · ${f.group==='held'?'持有':'自选'}</small></label>`).join('')||'<p class="empty">未找到匹配基金，请尝试名称或代码。</p>';
 $('#compareSelected').innerHTML=items.filter(f=>comparing.has(f.code)).map(f=>`<button class="${fundTypeClass(f)}" data-action="view" type="button" data-unselect="${f.code}">已选：${esc(f.name)} ×</button>`).join('');
}
$('#compareSearch').oninput=renderPicker;
$('#compareSelected').onclick=e=>{const button=e.target.closest('[data-unselect]');if(!button)return;comparing.delete(button.dataset.unselect);renderPicker();renderComparison();document.dispatchEvent(new CustomEvent('fund-selection',{detail:[...comparing]}));};
// Individual funds keep their home card type even when several types share one income group.
async function ledgerApi(url,options){
 const data=await api(url,options);
 if(data?.items){
  const types=new Map(items.map(f=>[f.code,fundTypeClass(f)]));
  for(const item of data.items)item.cardClass=types.get(item.code)??fundTypeClass({...item,bond:item.incomeGroup==='债基'});
 }
 return data;
}
$('#openInvestments').onclick=async()=>{
 try{
  const {openInvestments}=await import('./portfolio.js?v=20261217-confirm');
  await openInvestments(ledgerApi);
 }catch(e){notice('定投管理未能加载。'+e.message);}
};
$('#openPortfolio').onclick=async()=>{
 try{
  const {openPortfolio}=await import('./portfolio.js?v=20261217-confirm');
  await openPortfolio(ledgerApi);
 }catch(e){notice('持仓收益未能加载，请通过托盘重启后台并刷新页面。'+e.message);}
};
$('#openCompare').onclick=()=>{$('#compareSearch').value='';renderPicker();$('#compareDialog').showModal();};
$('#closeCompare').onclick=()=>$('#compareDialog').close();
$('#compareDialog').addEventListener('close',()=>{
 comparing.clear();
 renderPicker();
 renderComparison();
 document.dispatchEvent(new CustomEvent('fund-selection',{detail:[]}));
});
$('#comparePicker').onchange=e=>{const target=e.target;if(!target.dataset.compare)return;if(target.checked){if(comparing.size>=8){target.checked=false;$('#compareSearchStatus').textContent='最多同时对比8只基金，请先取消已选基金。';return;}comparing.add(target.dataset.compare);}else comparing.delete(target.dataset.compare);renderPicker();renderComparison();document.dispatchEvent(new CustomEvent('fund-selection',{detail:[...comparing]}));};
let nameTimer,nameSequence=0;
function showFundName(name,code){const existing=items.find(f=>f.code===code);$('#fundNamePreview').textContent=name+(existing?(existing.group==='held'?' · 已在持仓':' · 已在自选'):'');$('#fundNamePreview').title=$('#fundNamePreview').textContent;}
$('#code').addEventListener('input',()=>{clearTimeout(nameTimer);const seq=++nameSequence,code=$('#code').value.trim();$('#fundNamePreview').textContent='';if(!/^\d{6}$/.test(code))return;const existing=items.find(f=>f.code===code);if(existing){showFundName(existing.name,code);return;}$('#fundNamePreview').textContent='查询基金名称…';nameTimer=setTimeout(async()=>{try{const p=await api('/api/fund-profile?code='+code);if(seq===nameSequence)showFundName(p.name,code);}catch(e){if(seq===nameSequence)$('#fundNamePreview').textContent=e.message;}},300);});

try{
 const saved=await api('/api/funds?date=auto&cached=1');
 items=saved.items.map(f=>({...f,refreshComplete:true}));activeDate='auto';render();renderFxBar(saved.fx);
 $('#status').textContent=items.length?'已显示保存的数据，点击“刷新数据”更新':'点击“刷新数据”获取基金数据';
}catch(e){notice('无法读取保存的数据：'+e.message);}finally{$('#fundLoading').hidden=true;}
// Poll saved task state only; never request upstream quotes in the background.
mountOperations({api,onProgress:(batch,run)=>{
 if(busy||holdingsBusy||sorting||activeDate!==run.date)return false;
 for(const item of batch)applyCompletedFund(item);
},onResults:async run=>{
 if(busy||holdingsBusy||sorting)return false;
 if(activeDate&&activeDate!==run.date)return true;
 const saved=await api('/api/funds?cached=1&date='+encodeURIComponent(run.date));
 if(busy||holdingsBusy||sorting)return false;
 items=saved.items.map(f=>({...f,refreshComplete:true}));activeDate=run.date;detailHistories.clear();detailRequests.clear();render();if(selected)void loadDetailHistory(selected,detailTab==='accuracy');renderFxBar(saved.fx);
 showRefreshResult(run);
 void watchHistorySync(sequence,run.date);return true;
}});


function valuationFxTile(f){
 const impact=fundFxImpact(f),value=impact?.contribution;
 const label='汇率影响（百分点）';
 return '<div class="tile"><small>'+label+'</small><strong class="'+color(value)+'">'+(Number.isFinite(value)?(value>0?'+':'')+num(value*100,2):'—')+'</strong></div>';
}
function fxReferenceNote(f,p){
 if(!f.forecastFxDiffers)return '';
 const fx=p?.fx??p?.rows?.find(r=>r.currency==='USD')?.fx;
 return '<p class="note">已保存预估使用当时的'+esc(fx?.source??'汇率')+'（'+pct(fx?.return)+'）。上方贡献按已保存预估使用的持仓与汇率计算；原预估保留用于历史核对。汇率变动不等于基金实际汇率贡献。</p>';
}
function renderIndexDetail(f){
 const marketClosed=f.navEstimate?.status==='closed',p=marketClosed?null:forecastInputs(f),ix=p?.indexQuote??f.indexQuote;
 const overview=marketClosed?`<div class="detailsummary"><div class="tile"><small>预估涨跌</small><strong>${esc(estimateLabel(f))}</strong></div>${officialReturnTile(f)}</div>`:`<div class="detailsummary"><div class="tile"><small>${esc(navPeriodLabel(f.navEstimate,f.date))} · ${esc(estimateLabel(f))}（人民币）</small><strong class="${color(f.navEstimate?.return)}">${pct(f.navEstimate?.return)}</strong>${calibrationBadge(f,f.navEstimate?.return)}</div>${valuationFxTile(f)}<div class="tile"><small>${esc(ix.name)}收盘涨跌</small><strong class="${color(ix.dailyReturn)}">${pct(ix.dailyReturn)}</strong><small>${esc(ix.date??'暂无数据')} · 美元</small></div>${officialReturnTile(f)}</div><p>根据这段时间的指数涨跌和汇率变化，估算人民币收益，也包括假期。假设基金全部跟踪该指数。实际持仓、费用等会造成差别，以正式净值为准。${esc(f.modelError??'')}</p>${fxReferenceNote(f,p)}${f.navWarning?'<p class="note">'+esc(f.navWarning)+'</p>':''}<details><summary>查看指数数据和计算方法</summary><p class="muted">${esc(ix.source??'')} · ${quoteStatusBadge(ix)}${ix.date!==f.date?'；指数实际收盘日 '+esc(ix.date)+'，目标日股价沿用，汇率独立计算':''}<br>收盘涨跌 =（${num(ix.close,2)} ÷ ${num(ix.previousClose,2)} − 1）× 100%，前一交易日：${esc(ix.previousDate??'—')}。未收盘时展示最近已完成交易日，并保留原日期。</p></details>`;
  $('#detail').innerHTML=`<div class="dialoghead"><div><h2>${esc(f.name)}</h2><small>${f.code} · ${marketClosed?'对应美东日期':'基金净值日期'} ${esc(f.date)}</small></div><button data-action="neutral" id="closeDetail">关闭</button></div>${detailTabs([
    {id:'overview',label:'概览',html:marketClosed?overview:overview+observationPanel(f)},
   {id:'chart',label:'涨跌历史',html:detailHistoryPanel(f)},
   ...(marketClosed?[]:[{id:'contrib',label:'持仓贡献',html:contributionPanel(indexContributionRows(p),contributionMode,"假设全部跟踪该指数",contributionPage,quoteFilter)}]),
   {id:'accuracy',label:'准确性',html:accuracyContent(f)}
  ])}`;
 $('#closeDetail').onclick=()=>{selected=null;$('#detailDialog').close();};
}
