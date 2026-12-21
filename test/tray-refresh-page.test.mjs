import test from 'node:test';
import assert from 'node:assert/strict';
import {mountOperations} from '../public/request.js';

test('首页按托盘刷新进度接收新完成的基金，暂停时不跳过，结束后应用整批结果',async t=>{
 let dispose;
 globalThis.document={hidden:true,createElement:()=>({}),querySelector:()=>({after(){}}),addEventListener(){}};
 globalThis.window={addEventListener(event,handler){if(event==='pagehide')dispose=handler;}};
 t.after(()=>{dispose?.();delete globalThis.document;delete globalThis.window;});
 const run={id:'tray1',source:'tray',date:'auto',status:'running',progress:{total:3,completed:1},items:[]};
 const items=[{code:'111111'},{code:'222222'}],seen=[],paths=[];
 let busy=true;
 const {poll}=mountOperations({
  async api(path){
   if(path==='/api/refresh?brief=1')return {runs:[run]};
   paths.push(path);
   return {id:run.id,status:'running',completedItems:items.slice(Number(path.split('after=')[1]),run.progress.completed)};
  },
  onProgress(batch){if(busy)return false;seen.push(...batch.map(f=>f.code));},
  onResults(result){seen.push(result.status);}
 });
 document.hidden=false;
 await poll();busy=false;await poll();await poll();
 assert.deepEqual(seen,['111111']);
 run.progress.completed=2;await poll();
 assert.deepEqual(seen,['111111','222222']);
 assert.deepEqual(paths,['/api/refresh/tray1?after=0','/api/refresh/tray1?after=0','/api/refresh/tray1?after=1']);
 run.status='complete';run.finishedAt='2026-12-21T03:24:40Z';
 await poll();await poll();
 assert.deepEqual(seen,['111111','222222','complete']);
});
