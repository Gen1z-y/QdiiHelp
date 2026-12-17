import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import * as ui from '../public/request.js';

const read=file=>fs.readFileSync(new URL('../public/'+file,import.meta.url),'utf8');
const home=read('app.js'),ledger=read('portfolio.js');
const item={code:'123456',name:'测试基金',group:'held',bond:true,position:{id:'p1'},investment:{active:{amount:10},next:'2026-12-21'}};

test('首页移除和跨组添加都等待用户确认，取消不提交',async()=>{
 const panel={},form={},btn={},requests=[],asked=[];
 const fields={'#funds':panel,'#addForm':form,'#addGroup':{value:'watch'},'#code':{value:item.code},'#fundNamePreview':{}};
 const ctx=vm.createContext({$:s=>fields[s],items:[item],comparing:new Set(),selected:null,notice:()=>{},
  confirmFundAction:async fund=>{asked.push(fund.code);return ctx.accept;},fundTypeClass:()=> 'bondcard',
  api:async(url,opts)=>requests.push([url,opts.method]),refresh:async()=>{},document:{dispatchEvent(){}},CustomEvent:class {}});
 vm.runInContext(home.slice(home.indexOf("$('#funds').onclick="),home.indexOf("$('#detailDialog').addEventListener")),ctx);
 vm.runInContext(home.slice(home.indexOf("$('#addForm').onsubmit="),home.indexOf('function switchFundGroup')),ctx);
 const remove={dataset:{remove:item.code}};
 const click=()=>panel.onclick({target:{closest:s=>s==='[data-remove]'?remove:null}});
 const move=()=>form.onsubmit({preventDefault(){},currentTarget:{querySelector:()=>btn}});
 await click();await move();
 assert.deepEqual(requests,[]);
 assert.deepEqual(asked,[item.code,item.code]);
 assert.ok(!btn.disabled&&!remove.disabled);
 ctx.accept=true;
 await click();await move();
 assert.deepEqual(requests,[['/api/funds/123456','DELETE'],['/api/funds','POST']]);
});

test('清除持仓、校准、定投更新和明细变更均需明确确认',async()=>{
 const writes=[],asked=[];
 const ctx=vm.createContext({confirmFundAction:async fund=>{asked.push(fund.code);return ctx.accept;}});
 vm.runInContext(ledger.slice(ledger.indexOf('const escapeText='),ledger.indexOf('function investmentDetails(')),ctx);
 vm.runInContext(ledger.slice(ledger.indexOf('function bindHoldings(')),ctx);
 const data={items:[{...item,nav:{date:'2026-12-16',value:1}}],today:'2026-12-17',summary:{}};
 const write=(method,fund,fields)=>writes.push(fields?.action??method);
 const fields={code:{value:item.code},amount:{valueAsNumber:200},profit:{valueAsNumber:1},start:{},frequency:{}};
 const node={elements:fields,querySelector:()=>node,querySelectorAll:()=>[]};
 const body={querySelector:()=>node,querySelectorAll:()=>[]};
 const submit=()=>node.onsubmit({preventDefault(){}});
 const press=dataset=>body.onclick({target:{dataset,closest:()=>({dataset})}});
 ctx.overviewMarkup=()=>'';
 ctx.bindHoldings(body,data,write,{view:'持仓总览',group:'全部'},null);
 for(const accept of [false,true]){
  ctx.accept=accept;
  await press({clear:item.code});await submit();
  if(!accept)assert.deepEqual(writes,[]);
 }
 assert.deepEqual(writes,['DELETE','PUT']);
 ctx.bindInvestments(body,data,write);
 for(const accept of [false,true]){
  ctx.accept=accept;
  await submit();await press({pause:item.code});
  for(const op of ['skip','restore'])await press({installment:item.code,date:'2026-12-16',op});
  if(!accept)assert.equal(writes.length,2);
 }
 assert.deepEqual(writes,['DELETE','PUT','plan','pause','skip','restore']);
 assert.equal(asked.length,12);
});

test('复用确认框时，上次确认不影响下一次 Esc 关闭，等待时拒绝重复请求',async t=>{
 const dialog={querySelector:()=>({dataset:{}}),showModal(){this.open=true;},
  close(value){if(value!==undefined)this.returnValue=value;this.open=false;this.onclose();}};
 globalThis.document={querySelector:()=>dialog};
 t.after(()=>{delete globalThis.document;});
 const ask=()=>ui.confirmFundAction(item,{title:'清除持仓',message:'清除记录',accept:'确认清除',danger:true});
 const first=ask();
 assert.equal(await ask(),false);
 dialog.close('accept');assert.equal(await first,true);
 const second=ask();dialog.close();assert.equal(await second,false);
 const third=ask();dialog.close('cancel');assert.equal(await third,false);
});
