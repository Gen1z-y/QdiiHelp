import {AsyncLocalStorage} from 'node:async_hooks';
import {subscribe} from 'node:diagnostics_channel';
import {performance} from 'node:perf_hooks';

// Node's fetch pools sockets. Associate send events with the originating
// request, since a reused socket can run callbacks in an older async context.
const current=new AsyncLocalStorage();
const requests=new WeakMap();
subscribe('undici:request:create',({request})=>{
 const trace=current.getStore();
 if(trace&&!trace.dnsFailure)requests.set(request,trace);
});
subscribe('net.client.socket',({socket})=>{
 const trace=current.getStore();
 if(!trace||trace.dnsFailure)return;
 const conn={start:performance.now()};
 trace.connection=conn;
 trace.socket=socket;
 socket.once('lookup',error=>{
  conn.lookup=performance.now();
  // Do not attribute the fallback HTTPS resolver's socket to the NAV host.
  if(error)trace.dnsFailure=error.code;
 });
 socket.once('connect',()=>{conn.connect=performance.now();});
 socket.once('secureConnect',()=>{conn.secure=performance.now();});
});
subscribe('undici:client:sendHeaders',({request,socket})=>{
 const trace=requests.get(request);
 if(!trace)return;
 trace.sent=performance.now();
 trace.reused=trace.socket!==socket;
});

const ms=(from,to)=>Math.max(0,Math.round(to-from))+'ms';
function report(trace,host,outcome){
 const end=performance.now();
 if(end-trace.start<1000&&(outcome==='成功'||outcome==='取消'))return;
 const parts=['净值网络',host,outcome,'总耗时='+ms(trace.start,end)];
 const c=trace.connection;
 if(trace.dnsFailure){
  parts.push('DNS='+ms(c.start,c.lookup),trace.dnsFailure,'解析失败后耗时='+ms(c.lookup,end));
 }else if(trace.reused)parts.push('复用连接');
 else if(c){
  if(c.lookup)parts.push('DNS='+ms(c.start,c.lookup));
  if(c.connect)parts.push('TCP='+ms(c.lookup??c.start,c.connect));
  if(c.secure)parts.push('TLS='+ms(c.connect,c.secure));
  if(!trace.sent&&!trace.headers){
   const phase=c.secure?'等待发送':c.connect?'TLS':c.lookup?'TCP':'DNS或连接';
   parts.push('停在='+phase);
  }
 }
 if(trace.sent)parts.push('响应头='+ms(trace.sent,trace.headers??end)+(trace.headers?'':'(未到达)'));
 if(trace.headers)parts.push('读取解析='+ms(trace.headers,end));
 console.log(parts.join(' '));
}

export async function traceNavRequest(host,signal,load){
 const trace={start:performance.now()};
 let outcome='成功';
 try{
  return await current.run(trace,()=>load(()=>{trace.headers=performance.now();}));
 }catch(error){
  const reason=signal.reason??error;
  outcome=reason.name==='TimeoutError'?'超时':reason.name==='AbortError'?'取消':
   error.status?'HTTP '+error.status:error.cause?.code??error.code??'失败';
  throw error;
 }finally{
  report(trace,host,outcome);
  trace.socket=null;
 }
}
