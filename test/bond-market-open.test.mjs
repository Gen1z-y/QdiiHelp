import {bondReferenceState} from '../public/bond-reference-display.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {estimateLabel,intervalNote} from '../public/forecast-details.js';
import {bondReference,usableBondReference,BOND_FACTORS} from '../lib/bond-reference.mjs';
const target='2026-10-22';
const at=t=>new Date(target+'T'+t+':00+08:00');
const ref=(date=target)=>({return:-.0003,indexDate:date,carried:false,factors:BOND_FACTORS.map(f=>({...f,date,carried:false,dayReturn:0}))});

test('开盘前、未来、休市及未知日历不使用参考，也不请求指数',async()=>{
 for(const [date,now,reason] of [[target,at('09:29'),/未开盘/],['2026-10-23',at('10:00'),/尚未到/],['2026-10-01',at('10:00'),/国内休市/],['2025-10-22',at('10:00'),/日历待确认/]]){
  const result=await bondReference(date,{now,quote:()=>{throw Error('不应请求指数');}});
  assert.equal(result.return,null);assert.match(result.unavailable,reason);
  assert.equal(usableBondReference(date,ref(date),now).return,null);
 }
 assert.equal(usableBondReference(target,ref(),at('09:30')).return,-.0003);
});
test('缓存参考必须三个因子均为目标日有效行情，零涨跌有效',()=>{
 for(const value of [ref('2026-10-21'),{...ref(),carried:true},{...ref(),factors:ref().factors.slice(1)},{...ref(),factors:ref().factors.map((f,i)=>i?f:{...f,carried:true})}]){
  assert.equal(usableBondReference(target,value,at('10:00')).return,null);
 }
 assert.equal(usableBondReference(target,{...ref(),return:0},at('10:00')).return,0);
});

const source=fs.readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
function screen(reference,clock,overrides={}){
 const RealDate=Date,Clock=class extends RealDate {constructor(...args){super(...(args.length?args:[clock]));}static now(){return RealDate.parse(clock);}};
 const nodes=new Map(),get=s=>{if(!nodes.has(s))nodes.set(s,{innerHTML:'',open:false});return nodes.get(s);};
 const f={bond:true,code:'007542',name:'测试债券基金A',date:target,record:{},navEstimate:{return:null},bondReference:reference,latestNav:{date:'2026-10-21',value:1.1,dailyReturn:0},...overrides};
 const ctx=vm.createContext({bondReferenceState:f=>bondReferenceState(f,new Clock()),estimateLabel,intervalNote,Date:Clock,$:get,Intl,f,sortMode:'manual',busy:false,holdingsBusy:false,reliability:()=>({}),unseen:()=>false,
  esc:s=>String(s??''),num:v=>Number.isFinite(v)?v.toFixed(4):'—',pct:v=>Number.isFinite(v)?(v*100).toFixed(2)+'%':'—',color:v=>v>0?'up':v<0?'down':'',fundTypeClass:()=>'',
  observationPanel:()=>'',forecastInputs:()=>null,detailHistories:new Map(),calibrationBadge:()=>'',calibrationTile:()=>'',detailTabs:sections=>sections.map(s=>s.html).join(''),detailHistoryPanel:()=>'',accuracyContent:()=>'',bondFitPanel:()=>'',navPeriodLabel:()=>''});
 vm.runInContext(source.slice(source.indexOf('function hasPublishedReturn('),source.indexOf("let detailTab='overview';")),ctx);
 ctx.unseen=()=>false;
 vm.runInContext(source.slice(source.indexOf('function cardState('),source.indexOf('let cardTimer=')),ctx);
 vm.runInContext(source.slice(source.indexOf('function renderDetail('),source.indexOf('async function refresh(')),ctx);
 const card=vm.runInContext("fundCard(f,0,[f],'bond')",ctx);vm.runInContext('renderDetail(f)',ctx);
 return {card,detail:get('#detail').innerHTML};
}
test('卡片和详情在开盘前挡住旧后台缓存数字，开盘后才展示当天参考',()=>{
 const before=screen(ref(),target+'T09:29:00+08:00');
 for(const html of Object.values(before)){assert.match(html,/国内市场未开盘/);assert.doesNotMatch(html,/-0\.03%|盘中参考|1\.0997/);}
 const stale=screen(ref('2026-10-21'),target+'T10:00:00+08:00');
 for(const html of Object.values(stale)){assert.doesNotMatch(html,/-0\.03%|盘中参考/);assert.match(html,/等待.*指数行情/);}
 for(const html of Object.values(screen(ref(),target+'T10:00:00+08:00'))){assert.match(html,/-0\.03%/);assert.match(html,/盘中参考/);}
 for(const html of Object.values(screen(ref(),target+'T15:01:00+08:00'))){assert.match(html,/指数拟合参考/);assert.doesNotMatch(html,/盘中参考/);}
});

 test('新版八因子参考正常展示，低可信参考不伪装为正式预估',()=>{
  const symbols=['cb:short','cb:long','cb:ultra','cb:policy','cb:credit','cb:bank','cb:mtn','cb:cd'];
  for(const method of ['bond-fit-v2','bond-fit-v3','bond-fit-v4','bond-fit-v5']){
   const value={return:-.0003,indexDate:target,carried:false,method,factors:symbols.map(symbol=>({symbol,date:target,dayReturn:0,carried:false}))};
   for(const html of Object.values(screen(value,target+'T19:00:00+08:00'))){assert.match(html,/-0\.03%/);assert.match(html,/指数拟合参考/);}
   const low={...value,adaptive:{status:'unreliable'}};
   for(const html of Object.values(screen(low,target+'T19:00:00+08:00'))){assert.match(html,/低可信参考/);assert.match(html,/暂停封存/);}
   for(const html of Object.values(screen({...value,factors:value.factors.slice(1)},target+'T19:00:00+08:00'))){assert.doesNotMatch(html,/-0\.03%/);}
  }
 });

test('债基公布后继续显示同日缓存参考，正式涨跌与封存预估各自独立',()=>{
 const clock=target+'T20:00:00+08:00';
 const published={record:{actual:{date:target,value:1.11,dailyReturn:.0012}}};
 for(const html of Object.values(screen(ref(),clock,published))){
  assert.match(html,/-0\.03%/);
  assert.match(html,/0\.12%/);
  assert.match(html,/指数拟合参考/);
 }
 for(const html of Object.values(screen({...ref(),return:0},'2026-10-24T10:00:00+08:00',{...published,domesticClosure:{today:'2026-10-24'}}))){
  assert.match(html,/0\.00%/);
  assert.match(html,/指数拟合参考/);
  assert.match(html,/0\.12%/);
 }
 for(const html of Object.values(screen({...ref(),adaptive:{status:'unreliable'}},clock,published))){
  assert.match(html,/-0\.03%/);
  assert.match(html,/低可信参考/);
 }
 for(const value of [null,ref('2026-10-21')]){
  for(const html of Object.values(screen(value,clock,published))){
   assert.doesNotMatch(html,/-0\.03%|指数拟合参考/);
   assert.match(html,/0\.12%/);
  }
 }
 for(const html of Object.values(screen(ref(),clock,{...published,navEstimate:{return:.0008}}))){
  assert.match(html,/0\.08%/);
  assert.doesNotMatch(html,/-0\.03%|指数拟合参考/);
 }
});

test('盘中银行间曲线按数据时点展示，过期或不优时沿用指数参考',()=>{
 const bondCurve={date:target,time:'10:10',return:.0007,preferred:true};
 const at=time=>target+'T'+time+':00+08:00';
 for(const html of Object.values(screen(ref(),at('10:11'),{bondCurve}))){
  assert.match(html,/0\.07%/);assert.match(html,/银行间曲线参考/);assert.match(html,/银行间行情截至 10:10/);
 }
 for(const html of Object.values(screen(ref(),at('10:31'),{bondCurve})))assert.match(html,/-0\.03%/);
 for(const html of Object.values(screen(ref(),at('10:11'),{bondCurve:{...bondCurve,preferred:false}})))assert.match(html,/-0\.03%/);
 for(const html of Object.values(screen(null,at('10:11'),{bondCurve:{...bondCurve,preferred:false}})))assert.match(html,/0\.07%/);
});

test('卡片和详情优先展示新鲜的盘中综合参考，收盘后显示净值中位数预估',()=>{
 const bondBlend={date:target,time:'13:45',return:.0004};
 for(const html of Object.values(screen(ref(),at('13:50'),{bondBlend}))){
  assert.match(html,/盘中综合参考/);assert.match(html,/0\.04%/);
 }
 for(const html of Object.values(screen(ref(),at('14:10'),{bondBlend})))assert.doesNotMatch(html,/盘中综合参考/);
 const model={method:'bond-nav-median-v1'};
 for(const html of Object.values(screen(ref(),at('16:10'),{bondBlend,record:{forecast:{model}},navEstimate:{return:0}}))){
  assert.match(html,/历史净值预估/);assert.match(html,/0\.00%/);
 }
});


test('公布后保留此前同一净值区间的曲线参考，并继续阻止跨日沿用',()=>{
 const bondCurve={date:target,baseDate:'2026-10-21',time:'10:10',return:.0007};
 for(const html of Object.values(screen(null,at('10:31').toISOString(),{bondCurve}))){
  assert.match(html,/0\.07%/);
  assert.match(html,/银行间曲线参考/);
  assert.doesNotMatch(html,/过期/);
  assert.match(html,/银行间行情截至 10:10/);
 }
 const savedIndex={date:target,capturedAt:target+'T10:05:00+08:00',return:.0002};
 assert.equal(bondReferenceState({date:target,bondCurve,bondIndexReference:savedIndex},at('10:31')).return,savedIndex.return);
 for(const clock of [at('10:09').toISOString(),'2026-10-23T10:31:00+08:00']){
  for(const html of Object.values(screen(null,clock,{bondCurve})))assert.doesNotMatch(html,/0\.07%/);
 }
 const published={actual:{date:target,previousDate:'2026-10-21',value:1.11,dailyReturn:.0012}};
 for(const html of Object.values(screen(null,at('21:00').toISOString(),{record:{...published,bondCurve}}))){
  assert.match(html,/0\.07%/);
  assert.match(html,/封存参考/);
  assert.match(html,/0\.12%/);
 }
 for(const invalid of [{...bondCurve,date:'2026-10-21'},{...bondCurve,baseDate:'2026-10-20'}]){
  for(const html of Object.values(screen(null,at('21:00').toISOString(),{record:{...published,bondCurve:invalid}}))){
   assert.doesNotMatch(html,/0\.07%|封存参考/);
  }
 }
});

test('正式涨跌与已保存的零值指数参考并排显示，收盘预估优先',()=>{
 const record={actual:{date:target,previousDate:'2026-10-21',value:1.11,dailyReturn:.0012},
  bondIndexReference:{date:target,baseDate:'2026-10-21',capturedAt:target+'T18:36:00+08:00',return:0}};
 const clock=at('21:00').toISOString();
 for(const html of Object.values(screen(null,clock,{record}))){
  assert.match(html,/0\.00%/);
  assert.match(html,/封存参考/);
  assert.match(html,/0\.12%/);
 }
 for(const html of Object.values(screen(null,clock,{record,navEstimate:{return:.0008}}))){
  assert.match(html,/0\.08%/);
  assert.doesNotMatch(html,/封存参考/);
 }
});

test('同区间曲线预估在正式净值公布后保留，完整参考优先',()=>{
 const partial={date:target,baseDate:'2026-10-21',time:'10:10',return:.00025,coverage:.356,partial:true};
 const record={bondPartialCurve:partial};
 const f={bond:true,date:target,record};
 const shown=bondReferenceState(f,at('10:11'));
 assert.equal(shown.return,.00025);
 assert.match(shown.label,/曲线预估.*36%/);
 assert.match(shown.message,/贡献/);
 const later=bondReferenceState(f,at('10:45'));
 assert.equal(later.label,shown.label);
 assert.equal(later.message,shown.message);
 assert.equal(bondReferenceState({...f,bondReference:ref()},at('10:11')).return,-.0003);
 const actual={date:target,previousDate:partial.baseDate,dailyReturn:0};
 const published={...record,actual};
 const sealed=bondReferenceState({...f,record:published},at('19:00'));
 assert.equal(sealed.return,partial.return);
 assert.equal(sealed.partial,true);
 assert.match(sealed.label,/封存曲线预估.*36%/);
 assert.match(sealed.message,/10:10.*正式净值获取前保存/);
 assert.equal(bondReferenceState({...f,record:published,bondReference:ref()},at('19:00')).return,-.0003);
 const olderCurve={...partial,partial:false,time:'10:05',return:.0006};
 assert.equal(bondReferenceState({...f,record:{...published,bondCurve:olderCurve}},at('19:00')).return,.0006);
 for(const invalid of [{...partial,baseDate:'2026-10-20'},{...partial,date:'2026-10-21'},{...partial,coverage:0}]){
  assert.equal(bondReferenceState({...f,record:{actual,bondPartialCurve:invalid}},at('19:00')).return,null);
 }
 assert.equal(bondReferenceState(f,new Date('2026-10-23T10:11:00+08:00')).return,null);
 assert.equal(bondReferenceState({...f,record:{bondPartialCurve:{...partial,baseDate:'2026-10-20'}},base:{date:'2026-10-21',value:1}},at('10:11')).return,null);
});

test('曲线预估在卡片和详情按涨跌着色，并标明覆盖率',()=>{
 for(const [value,cssClass] of [[.0001,'up'],[-.0001,'down'],[0,'']]){
  const bondPartialCurve={date:target,baseDate:'2026-10-21',time:'10:10',return:value,coverage:.36,partial:true};
  const rendered=screen(null,at('10:11').toISOString(),{record:{bondPartialCurve}});
  for(const html of Object.values(rendered)){
   assert.match(html,/曲线预估 · 36%/);
   assert.ok(html.includes('<strong class="'+cssClass+'">'+(value*100).toFixed(2)+'%'));
  }
 }
});

test('托盘保留当日最近的有效曲线或综合参考，收盘后不中断，正式公布后使用封存值',()=>{
 const baseDate='2026-10-21',base={date:baseDate};
 const bondCurve={date:target,baseDate,time:'17:00',return:.0007,preferred:true};
 const bondBlend={...bondCurve,time:'16:45',return:.0004};
 const f={date:target,base,bondCurve,bondBlend,bondReference:ref()};
 const tray=(patch={},time='21:00')=>bondReferenceState({...f,...patch},at(time),{retainSameDay:true});
 assert.equal(tray({},'17:16').return,.0007);
 assert.equal(tray().return,.0007);
 assert.equal(tray({bondBlend:{...bondBlend,time:'17:00'}}).return,.0004);
 assert.equal(tray({bondCurve:null}).return,.0004);
 assert.equal(tray({bondBlend:null},'16:59').return,-.0003);
 assert.equal(tray({bondCurve:null,base:{date:'2026-10-20'}}).return,-.0003);
 const savedIndex={date:target,baseDate,capturedAt:target+'T17:10:00+08:00',return:.0006};
 assert.equal(tray({bondReference:null,bondIndexReference:savedIndex}).return,.0006);
 assert.equal(tray({bondReference:null,bondIndexReference:{...savedIndex,capturedAt:target+'T16:50:00+08:00'}}).return,.0007);
 assert.equal(tray().from,baseDate);
 const partial={...bondCurve,time:'17:01',partial:true,coverage:.5,return:0};
 assert.equal(tray({bondReference:null,record:{bondPartialCurve:partial}}).return,0);
 const actual={date:target,previousDate:baseDate,value:1.01};
 assert.equal(tray({record:{actual,bondCurve: {...bondCurve,return:.0009}}}).return,.0009);
});
