package cn.qdiihelp.mobile

import android.app.Activity
import android.app.AlertDialog
import android.content.*
import android.graphics.Color
import android.net.Uri
import android.provider.Settings
import android.widget.*
import java.io.File
import java.time.LocalDate
import java.time.ZoneId
import java.util.Locale
import java.util.concurrent.Executors

class AppUpdates(private val host:Activity,private val badge:(Boolean)->Unit){
    private val prefs=host.getSharedPreferences("app-updates",Context.MODE_PRIVATE)
    private val installed=host.packageManager.getPackageInfo(host.packageName,0).versionName.orEmpty()
    private val worker=Executors.newSingleThreadExecutor()
    private var running:UpdateRequest?=null
    private var dialog:AlertDialog?=null
    private var pending:AppRelease?=null
    private var latest=runCatching{
        AppRelease(prefs.getString("version","")!!,prefs.getLong("size",0),
            prefs.getString("digest","")!!,prefs.getString("notes","")!!,prefs.getLong("asset",0)).takeIf{
            it.newerThan(installed) && it.digest.matches(Regex("[0-9a-f]{64}"))
        }
    }.getOrNull()
    val daily get()=prefs.getBoolean("daily",true)
    private fun today()=LocalDate.now(ZoneId.of("Asia/Shanghai")).toString()
    private fun available()=latest?.takeIf{it.newerThan(installed)}
    private fun ready()=available()?.takeIf{it.file(host).isFile}
    val versionStatus get()=when{
        ready()!=null->"待安装 "+ready()?.version
        available()!=null->"新版 "+available()?.version
        else->"当前 $installed"
    }
    fun setDailyCheck(enable:Boolean){
        prefs.edit().putBoolean("daily",enable).apply()
        toast(if(enable)"每日首次打开时检查新版，仅显示红点" else "已关闭自动检查，可随时手动检查")
        if(enable)onStart()
    }
    fun onStart(){
        badge(available()!=null)
        if(running!=null || pending!=null)return
        val keep=available()?.file(host)
        worker.execute{
            host.updateFolder().listFiles()?.filter{it!=keep}?.forEach{it.delete()}
        }
        if(daily && prefs.getString("checked","")!=today())checkRelease(false)
    }
    fun close(){
        cancel()
        dialog?.dismiss()
        worker.shutdownNow()
    }
    private fun toast(s:String)=Toast.makeText(host,s,Toast.LENGTH_SHORT).show()
    private fun show(b:AlertDialog.Builder){
        if(host.isFinishing || host.isDestroyed)return
        dialog?.dismiss()
        dialog=b.show()
        for(id in listOf(-1,-2,-3))dialog?.getButton(id)?.setTextColor(Color.parseColor("#0C6867"))
    }
    private fun browse(url:String){
        runCatching{host.startActivity(Intent(Intent.ACTION_VIEW,Uri.parse(url)))}
            .onFailure{toast("未找到浏览器，请检查系统设置")}
    }
    private fun failure(release:AppRelease?,invalid:Boolean){
        val checking=release==null
        val reason=when{
            invalid->"安装包或发布信息未通过校验，已停止更新。请稍后重试。"
            checking->"暂时无法连接 GitHub，请检查网络。基金刷新不受影响。"
            else->"下载中断，请检查网络和可用空间，或用浏览器下载。"
        }
        val b=AlertDialog.Builder(host).setTitle(if(checking)"检查更新失败" else "更新失败")
            .setMessage(reason).setNegativeButton("取消",null)
            .setPositiveButton("重试"){_,_->if(checking || invalid)checkRelease(true) else transfer(requireNotNull(release))}
        if(!invalid)b.setNeutralButton("浏览器打开"){_,_->browse(release?.address ?: releasePage)}
        show(b)
    }
    private fun cancel(){
        running?.cancel()
        running=null
    }
    private fun post(task:UpdateRequest,block:()->Unit){
        host.runOnUiThread{
            if(running===task&&!host.isDestroyed&&!host.isFinishing)block()
        }
    }
    fun manual(){
        ready()?.let{offer(it);return}
        checkRelease(true)
    }
    private fun checkRelease(manual:Boolean){
        cancel()
        val task=UpdateRequest()
        running=task
        if(manual)show(AlertDialog.Builder(host).setTitle("检查更新").setMessage("当前版本 $installed　·　正在查询 GitHub…")
            .setNegativeButton("取消"){_,_->cancel()}.setOnCancelListener{cancel()})
        worker.execute{
            val result=runCatching{task.latest()}
            post(task){
                running=null
                result.onSuccess{release->
                    latest=release
                    prefs.edit().putString("checked",today()).putString("version",release.version)
                        .putString("digest",release.digest).putLong("size",release.size)
                        .putString("notes",release.notes).putLong("asset",release.assetId).apply()
                    badge(available()!=null)
                    if(manual)offer(release)
                }.onFailure{
                    if(!manual)prefs.edit().putString("checked",today()).apply()
                    else failure(null,it !is java.io.IOException)
                }
            }
        }
    }
    private fun offer(r:AppRelease){
        val newer=r.newerThan(installed)
        val cached=newer && r.file(host).isFile
        val title=when{
            cached->"更新已准备好 "+r.version
            newer->"发现新版本 "+r.version
            else->"已是最新版本"
        }
        val data=org.json.JSONObject().put("installed",installed)
            .put("size",if(newer)String.format(Locale.US,"安装包 %.1f MB",r.size/1048576.0) else "")
            .put("notes",if(newer||r.version==installed)r.notes else "")
            .put("hint",when{
                cached->"安装包已校验，安装时由系统确认。"
                newer->"覆盖安装，保留配对和提醒设置。"
                else->""
            })
        val encoded=android.util.Base64.encodeToString(data.toString().toByteArray(),android.util.Base64.NO_WRAP)
        val html=host.assets.open("release-notes.html").bufferedReader().use{it.readText()}
            .replace("RELEASE_DATA_BASE64",encoded)
        val notes=android.webkit.WebView(host).apply{
            settings.allowFileAccess=false
            settings.allowContentAccess=false
            settings.blockNetworkLoads=true
            settings.javaScriptEnabled=true
            webViewClient=object:android.webkit.WebViewClient(){
                override fun shouldOverrideUrlLoading(view:android.webkit.WebView,request:android.webkit.WebResourceRequest)=true
            }
            loadDataWithBaseURL("https://qdii.invalid/",html,"text/html","UTF-8",null)
        }
        val metrics=host.resources.displayMetrics
        val height=minOf((430*metrics.density).toInt(),(metrics.heightPixels*.55f).toInt())
        val frame=FrameLayout(host).apply{addView(notes,-1,height)}
        val b=AlertDialog.Builder(host).setTitle(title).setView(frame)
            .setOnDismissListener{frame.removeView(notes);notes.destroy()}
        if(newer){
            b.setNegativeButton(if(cached)"稍后安装" else "稍后再说",null)
            b.setPositiveButton(if(cached)"去安装" else "立即下载"){_,_->transfer(r,cached)}
            if(cached)b.setNeutralButton("检查新版"){_,_->checkRelease(true)}
        }else b.setPositiveButton("完成",null)
        show(b)
    }
    private fun transfer(r:AppRelease,install:Boolean=false){
        cancel()
        val task=UpdateRequest()
        running=task
        val bar=ProgressBar(host,null,android.R.attr.progressBarStyleHorizontal).apply{max=100}
        val pad=(24*host.resources.displayMetrics.density).toInt()
        show(AlertDialog.Builder(host).setTitle(if(install)"正在核对安装包" else "正在下载 "+r.version)
            .setView(FrameLayout(host).apply{setPadding(pad,pad,pad,pad);addView(bar,-1,-2)})
            .setNegativeButton("取消"){_,_->cancel()}.setOnCancelListener{cancel()})
        worker.execute{
            val file=r.file(host)
            val result=runCatching{
                if(install){
                    require(file.isFile)
                    file.inputStream().use{r.copyVerified(it,null,{task.cancelled}){}}
                    host.verifyPackage(r,file)
                }else{
                    host.updateFolder().mkdirs()
                    val temp=File.createTempFile("fetch-",".apk",host.updateFolder())
                    try{
                        task.download(r,temp){percent->post(task){
                            bar.progress=percent
                            dialog?.setTitle(if(percent==100)"正在校验安装包" else "正在下载 "+r.version+"　"+percent+"%")
                        }}
                        host.verifyPackage(r,temp)
                        if(!task.cancelled)check(temp.renameTo(file))
                    }finally{temp.delete()}
                }
            }
            post(task){
                running=null
                dialog?.dismiss()
                result.onSuccess{
                    if(install)requestInstall(r) else offer(r)
                }.onFailure{
                    if(install)file.delete()
                    failure(r,install||it is IllegalArgumentException)
                }
            }
        }
    }
    private fun requestInstall(r:AppRelease){
        runCatching{
            if(host.packageManager.canRequestPackageInstalls()){
                host.startActivity(host.installIntent(r.file(host)))
            }else{
                show(AlertDialog.Builder(host).setTitle("允许安装应用")
                    .setMessage("请在系统设置中允许 QdiiHelp 安装应用，返回后由系统确认本次更新。")
                    .setNegativeButton("稍后",null).setPositiveButton("去设置"){_,_->
                        pending=r
                        runCatching{
                            host.startActivityForResult(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                Uri.parse("package:"+host.packageName)),INSTALL_ACCESS)
                        }.onFailure{pending=null;toast("请在系统设置中允许 QdiiHelp 安装应用")}
                    })
            }
        }.onFailure{toast("未能打开系统安装界面，请检查系统设置")}
    }
    fun permissionResult(){
        val r=pending ?: return
        pending=null
        if(host.packageManager.canRequestPackageInstalls())transfer(r,true)
        else toast("安装包已保留，可稍后从检查更新继续安装")
    }
    companion object{const val INSTALL_ACCESS=117}
}
