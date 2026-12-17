import test from 'node:test';
import assert from 'node:assert/strict';
import {assignIncomeDates,incomeThrough,dailyIncome,investmentLedger,positionResult} from '../lib/portfolio.mjs';
import {calendarPeriods,periodIncome} from '../public/income-calendar.js';

const code='111111';
function days(position,navs){
 const investment=investmentLedger(position,code,navs,navs[0].date);
 const result=positionResult(position,navs,{},null,investment);
 return dailyIncome({position,code,investment,result},navs);
}

test('保留已知的账户日收益，校准前的累计盈亏和申购本金不算日收益',()=>{
 const position={date:'2026-12-10',amount:1000,cost:1200,value:1,openingChange:-10,openingFrom:'2026-12-09',
  plans:[{start:'2026-12-11',end:'2026-12-11',amount:110,frequency:'daily'}]};
 const navs=[{date:'2026-12-14',value:1.08},{date:'2026-12-11',value:1.1},{date:position.date,value:1},{date:position.openingFrom,value:1.01}];
 const expected=[{date:position.date,amount:-10},{date:'2026-12-11',amount:100},{date:'2026-12-14',amount:-22}];
 assert.deepEqual(days(position,navs),expected);
 assert.deepEqual(days({...position,openingChange:null},navs),expected.slice(1));
 assert.deepEqual(days({...position,amount:0,cost:0},navs),[{date:'2026-12-14',amount:-2}]);
 assert.equal(days({...position,skipped:['2026-12-11']},navs).at(-1).amount,-20);
 assert.equal(days({...position,confirmedShares:1000.004},navs).at(-1).amount,-22);
});

test('缺净值不跨日补算，分红需核对时仅展示以前封存的收益',()=>{
 const incomeHistory=[{date:'2026-12-09',amount:2}];
 const p={date:'2026-12-10',amount:100,cost:90,value:1,incomeHistory};
 const navs=[{date:'2026-12-14',value:1.08},{date:p.date,value:1}];
 assert.deepEqual(days(p,navs),incomeHistory);
 navs[0].previousDate='2026-12-11';
 assert.deepEqual(days(p,navs),incomeHistory);
 navs[0].previousDate=p.date;
 assert.deepEqual(days(p,navs),[...incomeHistory,{date:'2026-12-14',amount:8}]);
 navs[0].distribution=true;
 assert.deepEqual(days(p,navs),incomeHistory);
});

test('日历按入账日归属，跨年周为整周，月年各自结算，零收益与缺值分开',()=>{
 const items=[{days:[{date:'2025-12-31',amount:100.01},{date:'2026-01-02',amount:-2.01}]},
  {days:[{date:'2026-01-02',amount:2.01},{date:'2026-02-01',amount:10}]}];
 const periods=unit=>calendarPeriods(unit,'2026-01-01','2025-12-31','2026-02-03');
 const value=period=>periodIncome(items,period).amount;
 assert.equal(value(periods('日')[0]),null);
 assert.equal(value(periods('日')[1]),0);
 assert.deepEqual(periods('周')[0],{from:'2025-12-29',to:'2026-01-04',label:'12.29 – 01.04'});
 assert.equal(value(periods('周')[0]),100.01);
 assert.equal(value(periods('月')[0]),0);
 assert.deepEqual(periods('年').map(value),[100.01,10]);
 assert.equal(calendarPeriods('日','2024-02-01','2024-02-01','2024-03-01').length,29);
});

test('美股归到北京时间首次公布日，同一净值只记一次，债基和其他基金仍按净值日',()=>{
 const raw=[{date:'2026-12-11',amount:12.35},{date:'2026-12-14',amount:-8.64}];
 const records={
  [code+':2026-12-11']:{actual:{date:'2026-12-11',value:1},firstActualSeenAt:'2026-12-14T11:00:00Z'},
  [code+':2026-12-14']:{actual:{date:'2026-12-14',value:1.2},firstActualSeenAt:'2026-12-15T12:15:00Z',updatedAt:'2026-12-16T12:00:00Z'}
 };
 const us={code,incomeGroup:'美股',days:raw};
 assignIncomeDates(us,records,[],[],'2026-12-16');
 assert.deepEqual(us.days,[
  {navDate:'2026-12-11',date:'2026-12-14',amount:12.35},
  {navDate:'2026-12-14',date:'2026-12-15',amount:-8.64}
 ]);
 for(const incomeGroup of ['债基','其他']){
  const fund={code,incomeGroup,days:raw};
  assignIncomeDates(fund,records,[],[],'2026-12-16');
  assert.deepEqual(fund.days,raw);
 }
 const saved=incomeThrough(us,'2026-12-14');
 assert.equal(saved.length,2);
 const reread={code,incomeGroup:'美股',days:saved};
 assignIncomeDates(reread,{},[],[],'2026-12-20');
 assert.deepEqual(reread.days,us.days);
});

test('同一公布日多笔美股收益跨年合计，保留净值日，缺少时间不猜测',()=>{
 const item={code,incomeGroup:'美股',days:[
  {date:'2026-12-29',amount:-12},{date:'2026-12-30',amount:10},{date:'2026-12-31',amount:-4}
 ]};
 const views=[{code,latestNav:{date:'2026-12-30',value:1,firstReturnSeenAt:'2026-12-31T16:05:00Z'}},
  {code:'222222',latestNav:{date:'2026-12-29',value:1,firstReturnSeenAt:'2026-12-30T18:00:00Z'}}];
 const series=[{date:'2026-12-31',firstReturnSeenAt:'2027-01-01T17:00:00+08:00',value:2}];
 assignIncomeDates(item,{},series,views,'2027-01-01');
 assert.deepEqual(item.undatedDays,[{date:'2026-12-29',amount:-12}]);
 assert.equal(incomeThrough(item,'2026-12-31').length,3);
 for(const unit of ['日','周','月','年']){
  const p=calendarPeriods(unit,'2027-01-01','2027-01-01','2027-01-01')[0];
  const {amount,rows}=periodIncome([item],p);
  assert.equal(amount,6);assert.equal(rows[0].count,1);
 }
 assert.equal(periodIncome([item],{from:'2026-12-01',to:'2026-12-31'}).amount,null);
});

test('成员明细不全才使用组合补录，单只补录保留净值日，跨期统计不重复',async()=>{
 const {statementItems,incomeCalendar}=await import('../public/income-calendar.js');
 const first='2026-10-09',end='2026-10-10',next='2026-10-12';
 const fund=(code,days,calendarStatement)=>({code,name:code,incomeGroup:'美股',cardClass:'indexcard',position:{calendarStatement},result:{},days});
 const source=[
  fund('111111',[{date:first,amount:3},{date:next,amount:4}],{codes:['111111','222222'],name:'组合合计',amounts:{[first]:-1.23,[end]:0}}),
  fund('222222',[{date:first,amount:1}]),
  fund('333333',[{date:first,amount:2,navDate:'2026-10-08'}],{codes:['333333'],amounts:{[first]:2.01}}),
  fund('444444',[{date:first,amount:1}])
 ];
 source[1].undatedDays=[{date:'2026-10-08',amount:5}];
 const copy=structuredClone(source),rows=statementItems(source);
 const by=(from,to=from)=>periodIncome(rows,{from,to});
 assert.equal(by(first).amount,7.01);
 assert.equal(by(end).amount,0);
 assert.equal(by(next).amount,4);
 assert.equal(by(first,next).amount,11.01);
 assert.equal(by(first).rows.find(r=>r.item.code==='333333').navDates[0],'2026-10-08');
 assert.equal(periodIncome(statementItems(source.slice(0,1)),{from:first,to:first}).amount,3);
 const html=incomeCalendar(source,next,{unit:'日',date:first,anchor:first},{escapeText:String,signed:String,incomeDateBasis:'us-first-seen'});
 assert.doesNotMatch(html,/组合合计/);assert.match(html,/4 \/ 4 只基金/);
 assert.doesNotMatch(html,/美股公布日未知|未计入日历|净值日 2026-10-08/);
 assert.deepEqual(source,copy);
});

test('同日分组判断明细完整性，零收益和同日多笔有效，补齐后自动逐只展示',async()=>{
 const {statementItems,incomeCalendar}=await import('../public/income-calendar.js');
 const earlier='2026-12-15',date='2026-12-16',next='2026-12-17';
 const fund=(code,incomeGroup,days,calendarStatement)=>({code,name:'基金'+code,incomeGroup,days,
  cardClass:incomeGroup==='美股'?'indexcard':'bondcard',position:{calendarStatement},result:{}});
 const source=[
  fund('111111','美股',[{date:earlier,amount:5},{date,navDate:earlier,amount:-1},{date:next,amount:2}],
   {codes:['111111','222222'],name:'摩根合计',amounts:{[earlier]:10,[date]:-1.01}}),
  fund('222222','美股',[{date,navDate:earlier,amount:0}]),
  fund('333333','债基',[{date,amount:3}],{codes:['333333','444444'],name:'债基合计',amounts:{[date]:7}}),
  fund('444444','债基',[])
 ];
 const render=()=>incomeCalendar(source,next,{unit:'日',date,anchor:date},{escapeText:String,signed:String,incomeDateBasis:'us-first-seen'});
 const html=render();
 assert.match(html,/基金111111/);assert.match(html,/基金222222/);assert.match(html,/净值日 12-15/);
 assert.doesNotMatch(html,/摩根合计|基金333333/);assert.match(html,/债基合计.*补录/);
 const items=statementItems(source);
 assert.equal(periodIncome(items,{from:date,to:date}).amount,6);
 for(const unit of ['周','月','年']){
  const period=calendarPeriods(unit,date,earlier,next).find(p=>p.from<=date&&p.to>=date);
  const total=periodIncome(items,period);
  assert.equal(total.amount,18);
  assert.deepEqual(total.rows.map(r=>[r.item.name,r.amount]),[['摩根合计',10],['债基合计',7],['基金111111',1],['基金222222',0]]);
 }
 source[3].days.push({date,amount:4});
 source[0].days.push({date,navDate:'2026-12-14',amount:-0.25});
 const complete=render();
 assert.doesNotMatch(complete,/债基合计|摩根合计/);
 assert.match(complete,/基金333333/);assert.match(complete,/基金444444/);
 assert.equal(periodIncome(statementItems(source),{from:date,to:date}).amount,5.75);
});
