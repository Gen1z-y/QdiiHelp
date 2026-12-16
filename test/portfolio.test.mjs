import test from 'node:test';
import assert from 'node:assert/strict';
import {investmentLedger,updateInvestment,makePosition,positionResult,portfolioSummary,navSeries} from '../lib/portfolio.mjs';

const first={date:'2026-12-10',value:1.2,cumulativeNav:1.5},last={date:'2026-12-11',value:1.212,cumulativeNav:1.512};
const entry={amount:12000,profit:-500,date:first.date,value:first.value};
const view={code:'111111',date:'2026-12-14',base:last,latestNav:last};

test('金额含已有收益，正式净值变化按固定份额计算，预估不入账',()=>{
 const position=makePosition(entry,first);
 const pending={from:last.date,return:-.002,label:'预估'};
 const r=positionResult(position,[last,first],view,pending);
 assert.equal(r.amount,12120);assert.equal(r.cost,12500);assert.equal(r.profit,-380);
 assert.equal(r.rate,-380/12500);assert.equal(r.change,120);assert.equal(r.pending.amount,-24.24);
 assert.equal(positionResult(position,[first],view,pending).pending,null);
 assert.equal(positionResult(position,[last,first],{...view,date:last.date},pending).pending,null);
 assert.equal(positionResult(position,[last,first],view,{...pending,partial:true}).pending,null);
});
test('组合按总成本算收益率，同日收益才能合计，混合日期不冒充当日',()=>{
 const a=positionResult(makePosition(entry,first),[last,first],view);
 const b=positionResult(makePosition({...entry,amount:24000,profit:400},first),[last,first],view);
 const s=portfolioSummary([a,b]);
 assert.equal(s.amount,36360);assert.equal(s.profit,260);assert.equal(s.rate,260/36100);assert.equal(s.change,360);
 assert.equal(portfolioSummary([a,{...b,date:first.date}]).change,null);
 assert.equal(portfolioSummary([]).rate,null);
});
test('仅合计同区间的最近收益和待公布参考，保留零值并排除异常记录',()=>{
 const a={date:'2026-12-14',amount:900,cost:1000,change:-12,changeFrom:'2026-12-11',pending:{date:'2026-12-15',amount:-3}};
 const b={...a,amount:2100,cost:2000,change:7,pending:{date:'2026-12-15',amount:3}};
 const s=portfolioSummary([a,b,{warning:'需核对'},{cost:0}]);
 assert.equal(s.count,2);
 assert.equal(s.excluded,1);
 assert.equal(s.profit,0);
 assert.equal(s.change,-5);
 assert.deepEqual(s.pending,{date:'2026-12-15',amount:0});
 assert.equal(portfolioSummary([a,{...b,changeFrom:'2026-12-10'}]).change,null);
 assert.equal(portfolioSummary([a,{...b,date:'2026-12-13'}]).pending,null);
 assert.equal(portfolioSummary([a,{...b,pending:null}]).pending,null);
 assert.equal(portfolioSummary([a,{...b,pending:{date:'2026-12-16',amount:3}}]).pending,null);
});

test('净值去重，过滤未来和无效值，分红、拆分及基准修订需核对',()=>{
 assert.deepEqual(navSeries([last,first],{...view,latestNav:{...last,value:0}},[{actual:first},{actual:{date:'2026-12-20',value:5}}],last.date),[last,first]);
 const p=makePosition(entry,first);
 for(const rows of [[{...last,adjustment:true},first],[{...last,cumulativeNav:1.55},first],[last,{...first,value:1.3}],[]]){
  assert.ok(positionResult(p,rows,view).warning);
 }
});
test('拒绝错日、无效金额、无效成本和非数字，接受零收益',()=>{
 for(const patch of [{amount:0},{amount:-1},{profit:12000},{amount:1.001},{amount:Infinity},{profit:null},{profit:'0'},{date:last.date},{value:2}])
  assert.throws(()=>makePosition({...entry,...patch},first));
 assert.equal(makePosition({...entry,profit:0},first).cost,12000);
});

const baseItem={code:'123456',name:'测试基金',position:makePosition(entry,first),nav:first};
const plan={action:'plan',start:last.date,frequency:'daily',amount:606};
test('定投只使用当期正式净值，每期本金不计入收益，未公布时等待，重读不叠加',()=>{
 const p=updateInvestment(plan,baseItem,view.date);
 const ledger=investmentLedger(p,baseItem.code,[last,first],view.date);
 assert.deepEqual(ledger.entries.map(e=>[e.date,e.status]),[[last.date,'booked'],[view.date,'waiting']]);
 assert.equal(ledger.next,'2026-12-15');
 const r=positionResult(p,[last,first],view,null,ledger);
 assert.equal(r.amount,12726);assert.equal(r.profit,-380);assert.equal(r.cost,13106);assert.equal(r.change,120);
 const rows=[{date:view.date,value:1.22},last,first];
 const full=investmentLedger(p,baseItem.code,rows,view.date);
 const next=positionResult(p,rows,view,null,full);
 assert.equal(next.amount,13416);assert.equal(next.profit,-296);assert.equal(next.change,84);
 assert.equal(next.rate,-296/13712);
 assert.deepEqual(investmentLedger(p,baseItem.code,rows,view.date),full);
 const missing=investmentLedger(p,baseItem.code,[rows[0],first],view.date);
 assert.equal(missing.waiting,1);assert.equal(missing.total,606);
});
test('休市顺延、月末短月、隔周锚点和假期重叠去重',()=>{
 const dates=(start,frequency,today,code='123456')=>investmentLedger({date:'2025-12-01',amount:1,plans:[{start,frequency,amount:50}]},code,[],today).entries.map(e=>e.date);
 assert.deepEqual(dates('2026-01-31','monthly','2026-04-01'),['2026-02-02','2026-03-02','2026-03-31']);
 assert.deepEqual(dates('2026-10-01','weekly','2026-10-16'),['2026-10-08','2026-10-15']);
 assert.deepEqual(dates('2026-12-12','biweekly','2026-12-30'),['2026-12-14','2026-12-28']);
 assert.deepEqual(dates('2026-12-25','daily','2026-12-29','018147'),['2026-12-28','2026-12-29']);
});
test('从零定投、跳过和恢复、修改和暂停不改历史份额，拒绝重叠和无效金额',()=>{
 const item={...baseItem,position:null};
 const change=cmd=>{
  item.position=updateInvestment(cmd,item,view.date);
  item.investment=investmentLedger(item.position,item.code,[last,first],view.date);
 };
 for(const patch of [{amount:0},{amount:-20},{amount:1.234},{amount:'1'},{frequency:'bad'},{start:'2026-02-31'},{start:first.date}])
  assert.throws(()=>updateInvestment({...plan,...patch},baseItem,view.date));
 change({...plan,start:first.date,amount:120});
 assert.equal(item.investment.count,2);
 change({action:'skip',date:last.date});
 assert.equal(item.investment.total,120);
 assert.throws(()=>change({action:'skip',date:last.date}));
 change({action:'restore',date:last.date});
 assert.equal(item.investment.total,240);
 assert.throws(()=>change(plan));
 change({...plan,start:'2026-12-15'});
 assert.equal(item.investment.total,240);
 assert.equal(item.investment.next,'2026-12-15');
 change({action:'pause'});
 assert.equal(item.investment.next,null);
 const ledger=investmentLedger(item.position,item.code,[{date:view.date,value:1.23},last,first],'2026-12-18');
 assert.equal(ledger.total,360);
});

test('尚未买入的计划不影响组合，首笔前分红不影响后续记账',()=>{
 const p=updateInvestment(plan,{...baseItem,position:null},view.date);
 const before=investmentLedger(p,baseItem.code,[first],view.date);
 const zero=positionResult(p,[first],view,null,before);
 assert.equal(portfolioSummary([zero]).count,0);
 assert.equal(portfolioSummary([zero]).excluded,0);
 const rows=[{...last,cumulativeNav:1.7,distribution:'派息'},first];
 const r=positionResult(p,rows,view,null,investmentLedger(p,baseItem.code,rows,view.date));
 assert.equal(r.amount,606);assert.equal(r.profit,0);
});

test('账户中在途定投只计一次，等待时不参与收益，确认后变为份额，跳过可撤销',()=>{
 const p={date:first.date,value:first.value,amount:1200,cost:1250,confirmedShares:1000,
  plans:[{start:last.date,amount:121.2,frequency:'daily'}],prepaidDates:[last.date,view.date]};
 function compute(rows,position=p){
  const inv=investmentLedger(position,'123456',rows,view.date);
  return positionResult(position,rows,{date:'2026-12-15'},{from:rows[0].date,return:.01},inv);
 }
 const before=compute([first]);
 assert.equal(before.amount,1442.4);assert.equal(before.cost,1492.4);assert.equal(before.profit,-50);
 assert.equal(before.pending.amount,12);assert.equal(before.inTransit,242.4);
 const after=compute([last,first]);
 assert.equal(after.inTransit,121.2);assert.equal(after.amount,1454.4);assert.equal(after.change,12);
 assert.equal(after.shares,1100);assert.equal(after.pending.amount,13.33);
 assert.equal(compute([last,first],{...p,skipped:[view.date]}).inTransit,0);
 const settled=compute([{date:view.date,value:1.22},last,first]);
 assert.equal(settled.inTransit,0);assert.equal(settled.change,8.8);assert.equal(settled.profit,-29.2);
});
test('录入日沿用账户的实际收益，下一净值日起按新份额计算',()=>{
 const p={...makePosition(entry,first),openingFrom:'2026-12-09',openingChange:28.5,openingRate:.002};
 const initial=positionResult(p,[first,{date:p.openingFrom,value:1.1}],view);
 assert.equal(initial.change,28.5);assert.equal(initial.reportedRate,.002);
 const next=positionResult(p,[last,first],view);
 assert.equal(next.change,120);assert.equal(next.reportedRate,null);
});

test('相同的每期金额分别除以对应净值，后续净值变化不重算旧份额',()=>{
 const p={date:'2026-12-09',amount:0,cost:0,value:1,plans:[{start:'2026-12-10',amount:200,frequency:'daily'}]};
 const rows=[{date:'2026-12-11',value:2.5},{date:'2026-12-10',value:2}];
 const first=investmentLedger(p,'123456',rows,'2026-12-14');
 assert.deepEqual(first.entries.map(e=>[e.status,e.shares]),[['booked',100],['booked',80],['waiting',0]]);
 const next=[{date:'2026-12-14',value:1.6},...rows];
 const ledger=investmentLedger(p,'123456',next,'2026-12-14');
 assert.deepEqual(ledger.entries.map(e=>e.shares),[100,80,125]);
 const result=positionResult(p,next,{},null,ledger);
 assert.equal(result.shares,305);assert.equal(result.cost,600);assert.equal(result.amount,488);
 assert.equal(result.change,-162);
});
