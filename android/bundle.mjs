import {build} from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import {FORECAST_POLICY_VERSION} from '../lib/forecast-policy.mjs';
import {fileURLToPath} from 'node:url';

process.chdir(fileURLToPath(new URL('.',import.meta.url)));
const shim={
 // History uses the encrypted Android cache through configureHistoryStorage.
 'node:fs':'export default {};',
 'node:path':'export default {join:(...parts)=>parts.join("/")};',
 'node:async_hooks':'export class AsyncLocalStorage {run(v,f){this.value=v;return f()} getStore(){return this.value}}',
 'node:timers/promises':'export const setTimeout=(ms,v)=>new Promise(r=>globalThis.setTimeout(()=>r(v),ms));',
 'node:crypto':'export const randomUUID=()=>crypto.randomUUID();export function createHash(){throw Error("不支持本机诊断归档")}',
 'nav-timing.mjs':'export const traceNavRequest=(host,signal,work)=>work();',
 'eastmoney-dns.mjs':'export const fetchWithEastmoneyDns=(f,url,opt)=>f(url,opt),dnsErrorCode=()=>null,networkErrorCodes=()=>[];',
};
const plugin={name:'mobile',setup(b){
 b.onResolve({filter:/^(node:|\.\/(eastmoney-dns|nav-timing)\.mjs)/},({path})=>{
  const key=path.replace(/^\.\//,'');
  if(shim[key])return {path:key,namespace:'mobile'};
 });
 b.onResolve({filter:/^[^:]+$/},args=>({path:path.resolve(args.resolveDir,args.path)}));
 b.onLoad({filter:/.*/,namespace:'mobile'},args=>({contents:shim[args.path]}));
 b.onLoad({filter:/forecast-policy\.mjs$/},({path})=>{
  const src=fs.readFileSync(path,'utf8');
  const start=src.indexOf("import fs from 'node:fs'"),end=src.indexOf('// Conservative close-only');
  if(start<0||end<start)throw Error('预估策略版本模块已变更');
  return {contents:src.slice(0,start)+'export const FORECAST_POLICY_VERSION='+JSON.stringify(FORECAST_POLICY_VERSION)+';\n'+src.slice(end)};
 });
 b.onLoad({filter:/quote-cache\.mjs$/},({path})=>{
  const src=fs.readFileSync(path,'utf8');
  if(!src.includes('export async function hedged'))throw Error('行情缓存模块已变更');
  return {contents:'export function readQuoteCache(){} export function writeQuoteCache(){} export function clearQuoteCache(){}\n'+src.slice(src.indexOf('export async function hedged'))};
 });
}};
await build({absWorkingDir:process.cwd(),entryPoints:['bridge.mjs'],bundle:true,target:'chrome100',platform:'browser',plugins:[plugin],
 outfile:'out/assets/engine.js',legalComments:'inline',logLevel:'info'});

const details=await build({absWorkingDir:process.cwd(),entryPoints:['details.mjs'],bundle:true,target:'chrome100',platform:'browser',plugins:[plugin],write:false});
const html=fs.readFileSync('details.html','utf8').replace('/* STYLE */',()=>fs.readFileSync('details.css','utf8'))
 .replace('/* SCRIPT */',()=>details.outputFiles[0].text);
fs.writeFileSync('out/assets/details.html',html);

const notes=await build({absWorkingDir:process.cwd(),entryPoints:['release-view.mjs'],bundle:true,platform:'browser',target:'chrome100',
 minify:true,write:false,legalComments:'inline'});
const template=fs.readFileSync('release-notes.html','utf8').replace('/* BUNDLE */',()=>notes.outputFiles[0].text);
fs.writeFileSync('out/assets/release-notes.html',template);
const licenses=['markdown-it','argparse','entities','linkify-it','mdurl','punycode.js','uc.micro'].map(name=>{
 const dir=path.join('node_modules',name);
 const file=fs.readdirSync(dir).find(f=>/^LICENSE/i.test(f));
 return name+'\n'+fs.readFileSync(path.join(dir,file),'utf8');
});
fs.writeFileSync('out/assets/markdown-licenses.txt',licenses.join('\n\n'));
