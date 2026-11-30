import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import net from 'node:net';
import fs from 'node:fs';

test('managed backend exposes desktop fund data, saves streamed refreshes, and closes on parent EOF', {timeout:30000}, async()=>{
 const probe=net.createServer();
 await new Promise(resolve=>probe.listen(0,'127.0.0.1',resolve));
 const port=probe.address().port;await new Promise(resolve=>probe.close(resolve));
 // A Saturday makes the fixture's last published bond NAV the active observation.
 const clock=`
  const RealDate=Date, offset=RealDate.parse('2026-11-28T12:00:00+08:00')-RealDate.now();
  globalThis.Date=class extends RealDate {
   constructor(...args){super(...(args.length?args:[RealDate.now()+offset]));}
   static now(){return RealDate.now()+offset;}
  };
 `;
 async function run(eof){
  const child=spawn(process.execPath,['--import','data:text/javascript,'+encodeURIComponent(clock),'tray/managed-entry.mjs'],{
   cwd:new URL('..',import.meta.url),env:{...process.env,QDII_TRAY_FIXTURE:'1',QDII_PREVIEW_PORT:String(port)},stdio:['pipe','pipe','pipe']
  });
  let output='',errors='';const events=[];
  child.stdout.on('data',chunk=>{output+=chunk;});child.stderr.on('data',chunk=>errors+=chunk);
  const exit=once(child,'exit');
  try{
   for(let i=0;i<100&&!output.includes('"type":"ready"');i++){
    if(child.exitCode!==null)throw Error(output+errors);await new Promise(resolve=>setTimeout(resolve,30));
   }
   assert.match(output,/"type":"ready"/);
   if(!eof){
    const desktopUrl='http://127.0.0.1:'+port+'/api/tray/funds';
    const initial=await fetch(desktopUrl);
    assert.equal(initial.status,200);
    const saved=(await initial.json()).items;
    assert.deepEqual(saved.map(item=>item.code),['123456','006337']);
    assert.ok(saved.some(item=>item.estimate===null&&item.actual===null));
    child.stdin.write(JSON.stringify({command:'refresh',id:'desktop-test'})+'\n');
    for(let i=0;i<300&&!output.includes('"type":"refresh-result"');i++)await new Promise(resolve=>setTimeout(resolve,30));
    const result=output.split('\n').find(line=>line.includes('"type":"refresh-result"'));
    assert.ok(result,output+errors);
    assert.equal(JSON.parse(result.slice('QDII_CONTROL '.length)).ok,true);
    const refreshed=(await (await fetch(desktopUrl)).json()).items;
    assert.deepEqual(refreshed.map(item=>item.code),saved.map(item=>item.code));
    assert.match(refreshed[1].name,/界面验证债券基金/);
    assert.equal(refreshed[1].actual,-.001);
    assert.ok(Math.abs(refreshed[1].estimate-(-.00085))<1e-12);
    const cached=(await (await fetch('http://127.0.0.1:'+port+'/api/funds?cached=1')).json()).items;
    for(const item of refreshed){
     const view=cached.find(row=>row.code===item.code);
     assert.equal(item.estimate,view?.navEstimate.return??null);
     assert.equal(item.actual,view?.officialPeriod.return??null);
    }
    const response=await fetch(`http://127.0.0.1:${port}/api/funds?stream=1&group=held`);
    const reader=response.body.getReader();let buffer='';
    const first=await reader.read();buffer+=new TextDecoder().decode(first.value);
    child.stdin.write('{"command":"stop"}\n');
    for(;;){const {done,value}=await reader.read();if(done)break;buffer+=new TextDecoder().decode(value);}
    events.push(...buffer.trim().split('\n').map(JSON.parse));
    assert.ok(events.some(e=>e.type==='result'&&e.data.items[0]?.code==='006337'),buffer);
   }else child.stdin.end();
   const [code]=await exit;assert.equal(code,0,output+errors);assert.match(output,/"type":"stopped"/);
   const statePath=output.match(/数据存储：(.*state\.json)/)?.[1]?.trim();assert.ok(statePath,output);
   const state=JSON.parse(fs.readFileSync(statePath,'utf8'));
   if(!eof)assert.ok(Object.values(state.lastView).some(v=>v.code==='006337'));
  }finally{if(child.exitCode===null){child.kill();await exit;}}
 }
 await run(false);await run(true);
});
