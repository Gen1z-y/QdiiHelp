import {feederTarget} from '../public/holdings-ui.js';
import {bondReferenceState} from '../public/bond-reference-display.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import * as details from '../public/forecast-details.js';
const source=fs.readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
const fixture=()=>({code:'111111',name:'模拟基金',date:'2026-10-21',navEstimate:{from:'2026-10-20',to:'2026-10-21',return:.0133,value:1.0133},latestNav:{date:'2026-10-20',value:1,dailyReturn:-.0108},
 record:{forecast:{date:'2026-10-21',base:{date:'2026-10-20',value:1},model:{return:.0133,coverage:87.09,method:'market-close-v4'},rows:[]}},
 stats:{groups:[{method:'market-close-v4',windows:[{count:10,bias:-.27,mae:.30}]}]}});
function screen(){
 const nodes=new Map(),get=s=>{if(!nodes.has(s))nodes.set(s,{innerHTML:'',open:false,addEventListener:(type,fn)=>{get(s).handler=fn;},querySelectorAll:()=>[]});return nodes.get(s);};
 const ctx=vm.createContext({...details,feederTarget,bondReferenceState,$:get,detailHistories:new Map(),detailDays:90,detailChartMode:'periodic',contributionMode:'cumulative',contributionPage:1,quoteFilter:'all',
  sortMode:'manual',busy:false,holdingsBusy:false,selected:null,reliability:()=>({}),unseen:()=>false,fundTypeClass:()=>'',
  esc:s=>String(s??''),num:(v,d=4)=>Number.isFinite(v)?v.toFixed(d):'—',pct:v=>Number.isFinite(v)?(v>0?'+':'')+(v*100).toFixed(2)+'%':'—',color:()=>'',
  detailHistoryPanel:()=>'<p>图表内容</p>',bondFitPanel:()=>'<p>拟合内容</p>',accuracyContent:()=>'<p>准确性内容</p>'});
 for(const [start,end] of [
  ['function hasPublishedReturn(',"let detailTab='overview';"],
  ["let detailTab='overview';",'function cardState('],
  ['function cardState(','let cardTimer='],
  ['function calibrationInfo(','let syncOneBusy='],
  ['function valuationFxTile(',null],
  ['function renderDetail(','async function refresh('],
  ["$('#detail').addEventListener('click',e=>{",'function calibrationInfo(']
 ])vm.runInContext(source.slice(source.indexOf(start),end?source.indexOf(end,source.indexOf(start)):source.length),ctx);
 ctx.unseen=()=>false;
 return {ctx,node:get('#detail'),show:f=>{ctx.f=f;vm.runInContext('renderDetail(f)',ctx);return get('#detail').innerHTML;},card:f=>{ctx.f=f;return vm.runInContext("fundCard(f,0,[f],'watch')",ctx);}};
}
test('股票、指数和债基详情默认概览，指标仅在概览内，保留校准角标并移除独立校准卡片',()=>{
 for(const type of ['stock','index','bond']){
  const f=fixture(),s=screen();f.pendingPublications=[{date:f.date,from:'2026-10-20',asOf:f.date,return:.0133}];f.marketProgress=[{name:'美国',weight:70,state:'complete'}];if(type==='index')f.indexQuote={name:'模拟指数',date:f.date,dailyReturn:.02};if(type==='bond')f.bond=true;
  const html=s.show(f),overview=html.match(/<section class="detailTabPanel" data-dtabpanel="overview" >([\s\S]*?)<\/section>/)?.[1];
  const overviewTab=html.slice(html.indexOf('data-dtabpanel="overview"'),html.indexOf('data-dtabpanel="chart"'));assert.match(overviewTab,/估值区间与公布进度/);assert.match(overviewTab,/待公布净值/);assert.match(overviewTab,/美国/);assert.ok(overview);assert.match(overview,/detailsummary/);assert.match(overview,/校准 \+1\.60%/);assert.match(html,/data-dtab="overview" aria-selected="true"/);
  assert.match(html,/data-dtabpanel="chart" hidden/);assert.doesNotMatch(html,/<small>校准参考<\/small>|预估净值/);
  assert.equal((html.match(/class="detailsummary"/g)||[]).length,1);assert.doesNotMatch(html.replace(overview,''),/class="detailsummary"/);
 }
});
test('详情标签切换隐藏概览，重新渲染保留所选标签',()=>{
 const s=screen(),f=fixture();s.show(f);
 const tabs=['overview','chart','contrib','accuracy'].map(id=>({dataset:{dtab:id},setAttribute(name,value){this[name]=value;}}));
 const panels=tabs.map(t=>({dataset:{dtabpanel:t.dataset.dtab},hidden:t.dataset.dtab!=='overview'}));
 s.node.querySelectorAll=selector=>selector==='[data-dtab]'?tabs:panels;
 for(const id of ['chart','contrib','accuracy','overview']){
  const tab=tabs.find(t=>t.dataset.dtab===id);s.node.handler({target:{closest:selector=>selector==='[data-dtab]'?tab:null}});
  assert.equal(panels.find(p=>p.dataset.dtabpanel===id).hidden,false);assert.ok(panels.filter(p=>p.dataset.dtabpanel!==id).every(p=>p.hidden));
  assert.match(s.show(f),new RegExp('data-dtab="'+id+'" aria-selected="true"'));
 }
});
test('首页和详情采用相同校准值，历史统计更新后共同调整，原预估保留',()=>{
 const s=screen(),f=fixture(),original=structuredClone(f);
 assert.match(s.card(f),/校准 \+1\.60%/);assert.match(s.show(f),/校准 \+1\.60%/);
 s.ctx.detailHistories.set(f.code,{stats:{groups:[{method:'market-close-v4',windows:[{count:11,bias:.20,mae:.25}]}]}});
 assert.match(s.card(f),/校准 \+1\.13%/);assert.match(s.show(f),/校准 \+1\.13%/);assert.match(s.card(f),/\+1\.33%/);assert.deepEqual(f,original);
});
test('无有效预估、少于10次或模型不符时不展示校准，零值有效',()=>{
 const s=screen();
 for(const change of [f=>{f.navEstimate.return=null;},f=>{f.stats.groups[0].windows[0].count=9;},f=>{f.stats.groups[0].method='other';}]){
  const f=fixture();change(f);assert.doesNotMatch(s.card(f),/class="calTag"/);assert.doesNotMatch(s.show(f),/class="calTag"/);
 }
 const f=fixture();f.navEstimate.return=0;f.stats.groups[0].windows[0].bias=0;assert.match(s.card(f),/校准 0\.00%/);
});
test('各类基金卡片精简为日期和涨跌，说明和估值区间仍可查看',()=>{
 const s=screen();
 for(const type of ['stock','index','bond']){
  const f=fixture();
  f.index=type==='index';
  f.bond=type==='bond';
  f.pendingPublications=[{date:f.date,from:f.navEstimate.from,asOf:f.date,return:.0133}];
  const html=s.card(f);
  assert.doesNotMatch(html,/class="(?:cardBrief|estimateBasis|pendingCount)|<p class="muted">最近公布/);
  assert.match(html,/<p class="dateStatus"[^>]*>目标净值日 · 2026-10-21/);
  assert.ok(html.includes('<small>正式涨跌</small>'));
  assert.match(html,/title="正式涨跌 · 2026-10-21/);
  assert.match(html,/基准 2026-10-20/);
  assert.ok(html.includes('校准 +1.60%'));
 }
});
test('债基卡片与概览共用分类，区分债券市值占比和占净值仓位，旧服务返回仍可显示',()=>{
 const s=screen(),f={...fixture(),bond:true,bondClass:{label:'短期信用债',strategy:'纯债基金',notes:['期限取自基金名称'],shares:{信用债:85,利率债:15},total:110,asOf:'2026-09-30',publishedAt:'2026-10-22'}};
 assert.match(s.card(f),/111111 · 短期信用债/);
 const html=s.show(f);
 for(const part of ['短期信用债','纯债基金','85.00%','债券仓位占净值 110.00%','持仓截至 2026-09-30','分类依据','期限取自基金名称'])assert.ok(html.includes(part),part);
 delete f.bondClass;
 assert.match(s.card(f),/111111 · 债券基金/);
 assert.doesNotMatch(s.show(f),/bondClassPanel/);
});

test('029712 详情分清目标 ETF 和联接基金，按 515480 的涨跌估算',()=>{
 const f={...fixture(),name:'南方中证红利低波动100ETF发起联接A',code:'029712',index:true,record:{},holdingsTargetCode:'515480',
  latestHoldings:{targetCode:'515480',asOf:'2026-09-30',rows:[{name:'披露股票',code:'123456',weight:2.1}]}};
 const html=screen().show(f);
 assert.match(html,/515480 · 目标 ETF 持股/);
 assert.match(html,/披露股票/);
 assert.match(html,/029712 · 联接基金直接持股 · 暂无可用披露/);
 assert.doesNotMatch(html,/515450|008163/);
 assert.match(html,/515480.*95%/);
});

test('联接详情显示来源、指数备用口径、更新时间、原收盘预估及分来源误差',()=>{
 const f={...fixture(),code:'029712',name:'红利低波动100ETF联接',holdingsTargetCode:'515480',record:{},
  analysis:{retained:true,etf:{provider:'上交所',source:'IOPV',time:'11:11:12',current:1.01,previous:1,cash:0}},
  feederStats:[{source:'上交所 IOPV',mae:.0342,count:6}]};
 const s=screen();
 assert.match(s.card(f),/沿用 11:11:12/);
 assert.match(s.show(f),/上交所 IOPV 11:11:12/);
 assert.match(s.show(f),/上交所 IOPV<\/td><td>6<\/td><td>0.034/);
 f.analysis.etf={...f.analysis.etf,source:'标的指数',indexCode:'930955'};
 assert.match(s.show(f),/标的指数 930955 · 涨跌/);
 f.firstFeederReturn=.0012;
 f.record.forecast={etf:{source:'正式净值',date:f.date}};
 assert.match(s.show(f),/首次收盘预估 \+0.12%/);
});
