import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {randomBytes,createCipheriv,createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import qrcode from './mobile-qr.mjs';

const header=Buffer.from('QDS1');
export function seal(data,key){
 const raw=Buffer.from(JSON.stringify(data));
 if(raw.length>24*1024*1024)throw Error('同步内容超过 24 MB，请减少持仓后重试');
 const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',Buffer.from(key,'base64'),nonce);
 cipher.setAAD(header);
 return Buffer.concat([header,nonce,cipher.update(gzipSync(raw)),cipher.final(),cipher.getAuthTag()]);
}

// Windows DPAPI, current user. Secrets are never passed as process arguments.
function protect(bytes,unseal=false){
 const cmd='Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd()); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::'+(unseal?'Unprotect':'Protect')+'($b,$null,"CurrentUser"))';
 const p=spawnSync(path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
  ['-NoProfile','-NonInteractive','-Command',cmd],{input:bytes.toString('base64'),encoding:'utf8',windowsHide:true,timeout:10000});
 if(p.status!==0||!p.stdout.trim())throw Error('无法使用当前 Windows 用户保护同步配置');
 return Buffer.from(p.stdout.trim(),'base64');
}
export function pairing(config){
 const text='QDS1.'+Buffer.from(JSON.stringify(config)).toString('base64url');
 const qr=qrcode(0,'M');qr.addData(text);qr.make();
 return {text,image:qr.createDataURL(5,20)};
}
const directory='https://dav.jianguoyun.com/dav/QdiiHelp/';
export async function upload(config,body){
 const auth='Basic '+Buffer.from(config.account+':'+config.password).toString('base64');
 const file=directory+'QdiiHelp-'+config.id+'.enc';
 const request=async(method,url,payload)=>{
  const headers={Authorization:auth};
  if(payload)headers['Content-Type']='application/octet-stream';
  const res=await fetch(url,{method,headers,redirect:'error',signal:AbortSignal.timeout(20000),body:payload})
    .catch(()=>{throw Error('坚果云连接失败，请检查网络');});
  await res.body?.cancel();
  return res.status;
 };
 // Top-level entries are sync folders. Avoid a collection request on each update.
 let status=await request('PUT',file,body);
 if(status===404||status===409){
  const created=await request('MKCOL',directory);
  // 405 may mean that the folder already exists. Verify with the actual write.
  status=created===405||created>=200&&created<300?await request('PUT',file,body):created;
 }
 if([200,201,204].includes(status))return;
 const reason=status===401?'请核对账号和应用密码':
  status===403?'请检查应用授权、目录写权限与上传额度':
  [404,405,409].includes(status)?'请在坚果云根目录创建可写的 QdiiHelp 同步文件夹，再点「立即上传」':
  status===429?'请求频繁，请稍后重试':'请稍后重试';
 throw Error('坚果云上传失败（HTTP '+status+'），'+reason);
}

export function mobileSync({file,snapshot,busy,write=upload,crypt=protect}){
 let config=null,error=null,uploaded=null,digest='',revision=0,active=null,retryAt=0,failures=0,closed=false;
 if(fs.existsSync(file)){
  try{config=JSON.parse(crypt(fs.readFileSync(file),true));}catch{error='无法读取同步配置，请重新设置';}
 }
 const status=()=>({enabled:!!config,uploading:!!active,uploaded,error});
 function configure({account,password}){
  if(active)throw Error('正在上传，请稍后再试');
  if(typeof account!=='string'||!/^[^:\s]{1,180}$/.test(account)||typeof password!=='string'||!password.trim()||password.length>128)throw Error('请填写坚果云账号和专用应用密码');
  const next={account,password,id:randomBytes(16).toString('hex'),key:randomBytes(32).toString('base64')};
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file+'.tmp',crypt(Buffer.from(JSON.stringify(next))));
  fs.renameSync(file+'.tmp',file);
  config=next;digest='';uploaded=error=null;retryAt=failures=0;
 }
 function disable(){
  if(active)throw Error('正在上传，请稍后再试');
  fs.rmSync(file,{force:true});config=null;uploaded=error=null;
 }
 function sync(force=false){
  if(closed||!config||active||(!force&&Date.now()<retryAt))return active;
  if(busy()){if(force)throw Error('请等待当前刷新或保存结束');return;}
  active=(async()=>{
   try{
    const data=await Promise.resolve().then(snapshot);
    if(busy()||closed)return false;
    const hash=createHash('sha256').update(JSON.stringify(data)).digest('hex');
    if(!force&&digest===hash){error=null;return true;}
    revision=Math.max(Date.now(),revision+1);
    const exportedAt=new Date(revision).toISOString();
    await write(config,seal({...data,revision,exportedAt},config.key));
    digest=hash;uploaded=exportedAt;error=null;failures=retryAt=0;return true;
   }catch(e){
    error=/^(坚果云|同步内容)/.test(e.message)?e.message:'同步失败，请检查本机数据与连接';
    retryAt=Date.now()+Math.min(900000,15000*2**failures++);
   }finally{active=null;}
  })();
  return active;
 }
 return {status,configure,disable,sync,pair(){if(!config)throw Error('请先配置同步');return pairing(config);},
  pending:()=>active,close(){closed=true;}};
}
