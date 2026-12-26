// Android supplies data only. Never evaluate scripts or markup from quote providers.
const waiting=new Map();
let id=0;
globalThis.reply=(key,status,text)=>{
 const done=waiting.get(key);
 if(done)done(status,text);
};
globalThis.fetch=(url,options={})=>new Promise((resolve,reject)=>{
 const key=++id,signal=options.signal;
 const abort=()=>{waiting.delete(key);reject(signal.reason??Error('请求超时'));};
 if(signal?.aborted)return abort();
 signal?.addEventListener('abort',abort,{once:true});
 waiting.set(key,(status,text)=>{
  signal?.removeEventListener('abort',abort);
  waiting.delete(key);
  if(!status)return reject(Error('行情网络不可用'));
  resolve({status,ok:status===200,text:async()=>text,json:async()=>JSON.parse(text)});
 });
 Native.request(key,String(url),options.method??'GET');
});

if(!AbortSignal.any)AbortSignal.any=signals=>{
 const control=new AbortController();
 for(const signal of signals){
  if(signal.aborted)control.abort(signal.reason);
  else signal.addEventListener('abort',()=>control.abort(signal.reason),{once:true});
 }
 return control.signal;
};
if(!AbortSignal.timeout)AbortSignal.timeout=ms=>{
 const control=new AbortController();setTimeout(()=>control.abort(),ms);return control.signal;
};
if(!AbortSignal.prototype.throwIfAborted)AbortSignal.prototype.throwIfAborted=function(){if(this.aborted)throw Error('请求超时');};
