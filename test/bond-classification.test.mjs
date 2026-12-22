import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyBond,parseBondProfile} from '../lib/bond-classification.mjs';
import {mergeBondHolding} from '../lib/bond-disclosure.mjs';
import {syncHoldings,stockHoldingsReport} from '../lib/holdings-sync.mjs';
import {holdingsRows} from '../public/holdings-ui.js';

const today='2026-12-22';
const report=(data={},asOf='2026-09-30',publishedAt='2026-10-20')=>({
 schema:1,asOf,publishedAt,stockWeight:0,categories:{government:0,financial:0,policy:0,corporate:0,commercialPaper:0,mtn:0,cd:0,convertible:0,other:0,total:100,...data}
});
const classify=(name,disclosures=[],extra={})=>classifyBond(name,{disclosures,...extra},today);
test('杠杆按债券合计归一化，只把非政策金融债计入信用债',()=>{
 const d=report({government:10,financial:60,policy:8,mtn:40,cd:10,total:120});
 const result=classify('某某短债30天持有债券C',[d]);
 assert.equal(result.label,'短期偏信用债');
 assert.equal(result.shares.利率债,15);
 assert.equal(result.shares.信用债,100*92/120);
 assert.equal(result.total,120);
 assert.equal(classify('稳健短债',[report({financial:65,policy:5,government:15,mtn:20})]).label,'短期信用债');
 assert.equal(classify('稳健债券',[report({financial:90,policy:85,government:10})]).label,'利率债');
});
test('期限需要产品证据，不从持有期、前五大、业绩基准或长债分类推断',()=>{
 const d=report({government:90,mtn:10});
 const h={asOf:d.asOf,rows:[{name:'26超长特别国债01',weight:15}]};
 for(const name of ['某某90天持有债券','稳利三年定开债券','某某中长期纯债','某某3年持有债券','某某债券']){
  assert.equal(classify(name,[d],h).label,'利率债');
 }
 assert.equal(classify('中债7-10年政策性金融债指数A').label,'中长政金债');
 assert.equal(classify('中债1至3年国开行债券指数').label,'中短国开债');
 assert.equal(classify('中债30年国债ETF').label,'超长国债');
 assert.equal(classify('中债1-5年政策性金融债指数').label,'1–5年政金债');
 assert.equal(classify('某某中短债',[report({government:50,mtn:50})]).label,'中短综合债');
 assert.equal(classify('某某超短债').label,'超短债');
 assert.equal(classify('某某中长期利率债').label,'中长利率债');
});
test('仅比较不同季度，近阈值小幅变动参考上期，显著调仓、生效更正和失效报告分别处理',()=>{
 const prior=report({government:81,mtn:19},'2026-06-30','2026-07-20');
 const d=report({government:79,mtn:21});
 const next=report({government:10,mtn:90},d.asOf,'2026-10-21');
 assert.equal(classify('某某债券',[d,prior]).label,'利率债');
 assert.equal(classify('某某债券',[d,next,prior]).label,'信用债');
 assert.equal(classify('某某债券',[d,next,prior]).previousAsOf,prior.asOf);
 for(const r of [{...next,publishedAt:'2026-12-23'},{...next,asOf:'2026-03-31'},report({government:150}),report({financial:20,policy:40,government:80})]){
  assert.equal(classify('某某债券',[r]).label,'债券基金');
 }
 assert.equal(classify('某某债券',[report({government:20,other:80})]).label,'债券基金');
});
test('策略与特色品种保留，持有股票、转债不能证明基金合同类型',()=>{
 assert.equal(classify('双债债券',[{...report({corporate:90,convertible:10}),stockWeight:3}]).strategy,'持有权益资产及转债');
 assert.equal(classify('某某债券',[report({convertible:85,mtn:15})]).label,'可转债');
 assert.equal(classify('某某债券',[report({cd:82,mtn:18})]).label,'同业存单');
 assert.equal(classify('某某二级债基',[report({government:100})]).label,'二级债基');
 assert.equal(classify('银行二永债指数').label,'银行二永债');
 assert.equal(classify('某某美元债人民币A').label,'美元债');
 assert.equal(classify('某某短债',[report({financial:95,policy:0,mtn:5})]).label,'短期金融信用债');
});
test('基金概况核对代码，跟踪标的优先；保留最近一次有效资料，回看时不引入未来资料',()=>{
 const html='<th>基金代码</th><td>123456（前端）</td><th>基金类型</th><td>债券型-长债</td><th>业绩比较基准</th><td>中债7-10年国债指数</td><th>跟踪标的</th><td>该基金无跟踪标的</td><h4>投资范围</h4><p>本基金不参与股票、权证等权益类资产投资,也不投资于可转换债券。</p><h4>投资策略</h4>';
 assert.equal(parseBondProfile(html,'654321',today),null);
 const product=parseBondProfile(html,'123456',today);
 const h=mergeBondHolding({product},{asOf:'2026-09-30',rows:[]});
 assert.equal(classify('某债券',[],h).label,'纯债基金');
 assert.equal(classifyBond('某债券',h,'2026-12-21').label,'债券基金');
 const index=parseBondProfile(html.replace('该基金无跟踪标的','中债-7-10年政策性金融债指数'),'123456',today);
 assert.equal(classify('某债券指数',[],{product:index}).label,'中长政金债');
});
test('直投债券指数可以同步，股票指数及联接仍跳过',async()=>{
 const funds=['某某国债指数','某某国债ETF联接','某某股票指数'].map((name,i)=>({code:String(100000+i),index:true,name,bond:i!==2}));
 const data={lastView:{},watchlist:funds.map(f=>f.code),profiles:Object.fromEntries(funds.map(f=>[f.code,{profile:f}]))};
 const report=await syncHoldings({data,save(){}},()=>{},{fetchBondHoldings:async()=>({asOf:'2026-09-30',rows:[{code:'A',weight:90}]})});
 assert.deepEqual(stockHoldingsReport(report,data).items.map(x=>x.code),['100000']);
 assert.deepEqual(holdingsRows(funds,report).map(r=>r.status),['updated','index','index']);
});
test('仅同季披露的超长特别国债实际权重达到八成才单独标注',()=>{
 const d=report({government:100});
 const rows=[{code:'T1',name:'26超长特别国债01',weight:80}];
 assert.equal(classify('配置债券',[d],{asOf:d.asOf,rows}).label,'超长国债');
 assert.equal(classify('配置债券',[d],{asOf:'2026-06-30',rows}).label,'利率债');
 assert.equal(classify('配置债券',[d],{asOf:d.asOf,rows:[{...rows[0],weight:15}]}).label,'利率债');
});
test('基金概况只读取明确字段，不把无跟踪标的的业绩基准用作期限',()=>{
 const product=parseBondProfile('基金代码123456(前端)基金类型债券型-中短债发行日期业绩比较基准中债7-10年国债指数跟踪标的该基金无跟踪标的◆投资目标投资范围本基金不投资股票、权证、可转债。本基金所指短期债券为剩余期限不超过397天的债券。投资策略','123456',today);
 const c=classify('某某债券',[report({mtn:80,government:20})],{product});
 assert.equal(c.label,'短期信用债');
 assert.equal(c.strategy,'纯债基金');
 assert.equal(classify('某某债券',[],{product:{asOf:today,type:'债券型-混合二级'}}).label,'二级债基');
});
