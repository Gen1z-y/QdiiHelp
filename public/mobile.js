const byId=id=>document.getElementById('mobile'+id);
const dialog=byId('Dialog'),status=byId('Status'),form=byId('Form');
let hideTimer,poll,busy=false;
function hide(){
 clearTimeout(hideTimer);
 byId('QR').removeAttribute('src');byId('Text').value='';
 byId('Code').hidden=true;byId('Pair').textContent='显示配对码';
}
async function call(action,options={}){
 const r=await fetch('/api/mobile',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...options})});
 const data=await r.json();
 if(!r.ok)throw Error(data.error||'请求失败');
 return data;
}
function render(s){
 form.hidden=s.enabled;byId('Actions').hidden=!s.enabled;
 status.textContent=s.error||(s.uploading?'正在上传…':!s.enabled?'尚未启用':s.uploaded?'上次上传 '+new Date(s.uploaded).toLocaleString('zh-CN'):'等待首次上传');
}
async function run(action){
 if(busy)return;
 busy=true;clearTimeout(poll);
 try{
  if(action==='pair'){
   if(!byId('Code').hidden){hide();return;}
   const code=await call(action);
   if(!dialog.open)return;
   byId('QR').src=code.image;byId('Text').value=code.text;byId('Code').hidden=false;
   byId('Pair').textContent='隐藏配对码';hideTimer=setTimeout(hide,120000);return;
  }
  if(action==='configure'){
   const options={account:byId('Account').value.trim(),password:byId('Password').value.trim()};
   status.textContent='正在保存配置…';form.reset();
   render(await call(action,options));action='upload';
  }
  if(action==='disable')hide();
  if(action==='upload')status.textContent='正在上传…';
  render(await call(action));
 }catch(e){status.textContent=e.message;}
 finally{busy=false;if(dialog.open)poll=setTimeout(()=>run('status'),5000);}
}
document.getElementById('openMobile').onclick=()=>{dialog.showModal();run('status');};
byId('Close').onclick=()=>dialog.close();
dialog.onclose=()=>{clearTimeout(poll);form.reset();hide();};
form.onsubmit=e=>{e.preventDefault();run('configure');};
byId('Upload').onclick=()=>run('upload');
byId('Pair').onclick=()=>run('pair');
byId('Disable').onclick=()=>{
 if(confirm('删除本机同步配置？云端旧文件和手机缓存会保留。请到坚果云撤销应用密码，重新启用需再次配对。'))run('disable');
};
