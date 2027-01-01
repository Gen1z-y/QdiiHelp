package cn.qdiihelp.mobile

import android.app.*
import android.app.job.*
import android.content.*
import android.os.*
import android.media.AudioManager
import android.media.RingtoneManager
import android.provider.Settings
import android.webkit.*
import java.time.*
import java.time.format.DateTimeFormatter
import java.util.concurrent.Executors
import org.json.JSONObject

object Watch {
    const val JOB=17011
    const val QUICK=17012
    const val NEWS=17013
    private const val SOUND_TEST=17015
    const val OPEN="cn.qdiihelp.mobile.NAV"
    private const val channel="official"
    private const val live="watch"
    val main=Handler(Looper.getMainLooper())
    val io=Executors.newSingleThreadExecutor()
    val network=Executors.newFixedThreadPool(3)
    val zone=ZoneId.of("Asia/Shanghai")
    fun now()=ZonedDateTime.now(zone)
    fun minute()=now().let{it.hour*60+it.minute}
    fun clock()=now().format(DateTimeFormatter.ofPattern("MM-dd HH:mm"))
    fun settings(c:Context)=c.getSharedPreferences("nav",Context.MODE_PRIVATE)
    fun enabled(c:Context)=settings(c).getBoolean("enabled",false)
    fun manager(c:Context)=c.getSystemService(NotificationManager::class.java)
    fun allowed(c:Context)=manager(c).areNotificationsEnabled() && manager(c).getNotificationChannel(channel)?.importance!=NotificationManager.IMPORTANCE_NONE
    var listener:((JSONObject)->Unit)?=null
    var quickTick:(()->Unit)?=null
    @Volatile var fast=false
    @Volatile var foreground=false
    @Volatile var current:Poll?=null
    fun channels(c:Context){
        val manager=manager(c)
        // Keep both IDs stable so upgrades preserve the user's sound and silence choices.
        if(manager.getNotificationChannel(channel)==null){
            manager.createNotificationChannel(NotificationChannel(channel,"正式净值更新",NotificationManager.IMPORTANCE_DEFAULT).apply{
                setSound(Settings.System.DEFAULT_NOTIFICATION_URI,Notification.AUDIO_ATTRIBUTES_DEFAULT)
            })
        }
        if(manager.getNotificationChannel(live)==null){
            manager.createNotificationChannel(NotificationChannel(live,"快速监测状态",NotificationManager.IMPORTANCE_LOW).apply{
                setSound(null,null)
            })
        }
    }
    fun soundStatus(c:Context):String{
        val manager=manager(c)
        if(!manager.areNotificationsEnabled())return "未允许通知"
        val official=manager.getNotificationChannel(channel)?:return "尚未设置"
        if(official.importance==NotificationManager.IMPORTANCE_NONE)return "类别已关闭"
        if(official.importance<NotificationManager.IMPORTANCE_DEFAULT||official.sound==null)return "类别已静音"
        if(official.sound==Settings.System.DEFAULT_NOTIFICATION_URI&&
            runCatching{RingtoneManager.getActualDefaultRingtoneUri(c,RingtoneManager.TYPE_NOTIFICATION)==null}.getOrDefault(false))return "默认铃声为空"
        val audio=c.getSystemService(AudioManager::class.java)
        if(audio.ringerMode!=AudioManager.RINGER_MODE_NORMAL)return "静音或振动模式"
        if(audio.getStreamVolume(AudioManager.STREAM_NOTIFICATION)==0)return "通知音量为零"
        return "类别已设铃声"
    }
    fun notificationSettings(c:Context,official:Boolean):Intent{
        val intent=if(official)Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
            .putExtra(Settings.EXTRA_CHANNEL_ID,channel) else Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
        return intent.putExtra(Settings.EXTRA_APP_PACKAGE,c.packageName)
    }
    fun screen(c:Context)=if(c.getSystemService(PowerManager::class.java).isInteractive)"亮屏" else "熄屏"
    fun testSound(c:Context,delayed:Boolean=false){
        manager(c).notify(SOUND_TEST,Notification.Builder(c,channel)
            .setSmallIcon(android.R.drawable.stat_notify_more)
            .setContentTitle(if(delayed)"净值锁屏测试 · "+screen(c) else "净值通知声音测试")
            .setContentText("这是测试通知，不涉及实际净值或收益。")
            .setTimeoutAfter(if(delayed)600000L else 15000L).setAutoCancel(true).setContentIntent(open(c,false)).build())
    }
    fun configure(c:Context,on:Boolean){
        val scheduler=c.getSystemService(JobScheduler::class.java)
        if(!on){
            current?.cancel()
            scheduler.cancel(JOB)
            NavWake.cancel(c)
            c.stopService(Intent(c,FastWatch::class.java))
            manager(c).cancel(NEWS)
            settings(c).edit().clear().apply()
        }else{
            channels(c)
            if(scheduler.getPendingJob(JOB)==null){
                val job=JobInfo.Builder(JOB,ComponentName(c,NavJob::class.java))
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPersisted(true).setPeriodic(900000L).build()
                check(scheduler.schedule(job)==JobScheduler.RESULT_SUCCESS)
            }
            settings(c).edit().putBoolean("enabled",true).apply()
            NavWake.schedule(c)
        }
    }
    fun slot()=now().toLocalDate().toString()+if(minute()>=1020)"pm" else "am"
    fun pauseQuick(c:Context){
        settings(c).edit().putString("paused",slot()).apply()
        c.stopService(Intent(c,FastWatch::class.java))
    }
    fun requestQuick(c:Context,manual:Boolean=false):Boolean{
        val prefs=settings(c)
        val session=slot()
        if(minute()<1020||!enabled(c)||!allowed(c)||prefs.getString("finished",null)==session)return false
        if(!manual&&(!prefs.getBoolean("autoQuick",true)||prefs.getString("paused",null)==session))return false
        if(fast)return true
        if(prefs.getString("quickSlot",null)==session&&System.currentTimeMillis()>=prefs.getLong("quickUntil",0))return false
        if(manual)prefs.edit().remove("paused").apply()
        c.startForegroundService(Intent(c,FastWatch::class.java))
        return true
    }
    fun updateEvening(c:Context,watch:JSONObject?){
        val session=slot()
        if(watch==null||watch.optString("slot")!=session)return
        val prefs=settings(c)
        val scope=if(prefs.getBoolean("held",false))"held" else "all"
        if(watch.optBoolean(scope)){
            prefs.edit().putString("finished",session).apply()
            c.stopService(Intent(c,FastWatch::class.java))
            NavWake.schedule(c)
        }else if(prefs.getString("finished",null)==session){
            prefs.edit().remove("finished").apply()
            NavWake.schedule(c)
        }
    }
    fun shouldRun(c:Context):Boolean{
        val m=minute()
        return enabled(c)&&allowed(c)&&!foreground&&current==null&&(m in 480..539||m>=1020)&&
            settings(c).getString("finished",null)!=slot()
    }
    fun next(c:Context):String{
        if(!enabled(c))return "未开启自动检查"
        if(!allowed(c))return "未获通知权限"
        val m=minute()
        val done=settings(c).getString("finished",null)==slot()
        if(m<480)return "夜间暂停，08:00 后补查"
        if(m<1020&&(m>=540||done))return "17:00 后检查待公布基金"
        if(done)return "本轮已结束，次日 08:00 后补查"
        val delay=when{!fast->15;m<1140->10;m<1350->3;else->5}
        return "当前检查间隔约 "+delay+" 分钟，按基金公布时间调整"
    }
    fun open(c:Context,news:Boolean)=PendingIntent.getActivity(c,if(news)1 else 0,
        Intent(c,MainActivity::class.java).setAction(if(news)OPEN else Intent.ACTION_MAIN)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    fun running(c:Context,message:String):Notification{
        val stop=PendingIntent.getService(c,2,Intent(c,FastWatch::class.java).setAction("stop"),PendingIntent.FLAG_IMMUTABLE)
        return Notification.Builder(c,live).setSmallIcon(android.R.drawable.stat_notify_sync)
            .setContentTitle("QdiiHelp · 快速监测").setContentText(message).setOngoing(true).setOnlyAlertOnce(true)
            .setContentIntent(open(c,false)).addAction(Notification.Action.Builder(null,"停止监测",stop).build()).build()
    }
    fun report(c:Context,r:JSONObject){
        val left=r.getInt("remaining")
        val text=clock()+" "+screen(c)+" 检查 "+r.getInt("checked")+" 只，失败 "+r.getInt("failed")+" 只，待公布 "+left+" 只"
        val prefs=settings(c)
        val save=prefs.edit().putString("last",text)
        if(r.getBoolean("stopped"))save.putString("finished",slot())
        save.apply()
        NavWake.schedule(c)
    }
    // Once the NAV and bulletin are committed, a foreground refresh may cancel
    // the poll but must not discard its notification.
    fun notifyChanges(c:Context,r:JSONObject){
        runCatching{sendChanges(c,r)}.onFailure{
            settings(c).edit().putString("lastNotice",clock()+"  净值通知发送失败，请检查系统设置").apply()
        }
    }
    private fun sendChanges(c:Context,r:JSONObject){
        val count=r.getJSONArray("changes").length()
        if(count==0||!allowed(c)||!enabled(c))return
        val left=r.getInt("remaining")
        val prefs=settings(c)
        val amount=if(prefs.getBoolean("amount",false))r.optString("amountText","") else ""
        val title=if(left==0)"本轮已全部公布 · 新增 "+count+" 只" else count.toString()+" 只基金正式净值已更新"
        val body=amount.ifBlank{"点按查看更新明细"}+" · 待公布 "+left+" 只"
        val publicNotice=Notification.Builder(c,channel).setSmallIcon(android.R.drawable.stat_notify_more)
            .setContentTitle("正式净值已更新").setContentText("解锁后查看明细").build()
        manager(c).notify(NEWS,Notification.Builder(c,channel).setSmallIcon(android.R.drawable.stat_notify_more)
            .setPublicVersion(publicNotice)
            .setVisibility(Notification.VISIBILITY_PRIVATE).setContentTitle(title).setContentText(body)
            .setAutoCancel(true).setContentIntent(open(c,true)).build())
        val screen=screen(c)
        prefs.edit().putString("lastNotice",clock()+"  已向系统发送净值通知（"+screen+"）").apply()
    }
}

// The same engine as the dashboard, without pairing data or a WebDAV request.
// Only official NAV endpoints may be contacted from a scheduled job.
class Poll(val context:Context,private val quick:Boolean,
           private val alarmRetry:(()->Unit)?=null,val complete:(Boolean)->Unit){
    private var web:WebView?=null
    @Volatile private var done=false
    private var wakeLock:PowerManager.WakeLock?=null
    private val timeout=Runnable{
        Watch.settings(context).edit().putString("last",Watch.clock()+"  检查超时，稍后重试").apply()
        finish(false)
    }
    private val held=Watch.settings(context).getBoolean("held",false)
    private val slot=Watch.slot()
    fun start(){
        Watch.current=this
        val limit=if(alarmRetry!=null)8000L else 95000L
        if(quick||alarmRetry!=null)wakeLock=runCatching{
            context.getSystemService(PowerManager::class.java)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK,"QdiiHelp:NavCheck").apply{acquire(limit+1000L)}
        }.getOrNull()
        Watch.main.postDelayed(timeout,limit)
        Watch.io.execute{
            try{
                val vault=Vault(context)
                val local=try{vault.read("state")}finally{vault.close()}
                if(local==null){Watch.main.post{finish(true)};return@execute}
                val script=context.assets.open("engine.js").bufferedReader().use{it.readText()}
                Watch.main.post{
                    if(done)return@post
                    try{
                        web=WebView(context).apply{
                            webViewClient=object:WebViewClient(){
                                override fun onRenderProcessGone(view:WebView,detail:RenderProcessGoneDetail):Boolean{
                                    finish(false);return true
                                }
                            }
                            settings.javaScriptEnabled=true
                            settings.allowFileAccess=false;settings.allowContentAccess=false;settings.blockNetworkLoads=true
                            addJavascriptInterface(Bridge(local),"Native")
                            loadDataWithBaseURL("https://qdii.invalid/","<meta charset=utf-8><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none';script-src 'unsafe-inline'\"><script>"+script+"</script>","text/html","UTF-8",null)
                        }
                    }catch(e:Exception){finish(false)}
                }
            }catch(e:Exception){Watch.main.post{finish(false)}}
        }
    }
    fun cancel(){finish(false,false)}
    private fun finish(end:Boolean,retry:Boolean=!end){
        if(done)return
        done=true
        Watch.main.removeCallbacks(timeout)
        wakeLock?.let{if(it.isHeld)runCatching{it.release()}};wakeLock=null
        web?.destroy();web=null
        if(Watch.current===this)Watch.current=null
        if(retry)runCatching{alarmRetry?.invoke()}
        complete(end)
    }
    private inner class Bridge(val data:String){
        @JavascriptInterface fun mode()=JSONObject().put("quick",quick).put("heldOnly",held).toString()
        @JavascriptInterface fun local()=data
        @JavascriptInterface fun remote()="null"
        @JavascriptInterface fun refresh()=false
        @JavascriptInterface fun request(id:Int,address:String,method:String){
            Watch.network.execute{
                if(done)return@execute
                val (code,body)=runCatching{
                    val u=java.net.URL(address)
                    require(method=="GET"&&u.host in setOf("api.fund.eastmoney.com","fundmobapi.eastmoney.com","qt.gtimg.cn"))
                    quote(address,method)
                }.getOrDefault(0 to "")
                val js="reply("+id+","+code+","+JSONObject.quote(body)+")"
                Watch.main.post{if(!done)web?.evaluateJavascript(js,null)}
            }
        }
        @JavascriptInterface fun fail(msg:String){Watch.main.post{if(!done)Watch.settings(context).edit().putString("last",Watch.clock()+"  计算失败，请手动刷新").apply();finish(false)}}
        @JavascriptInterface fun finish(result:String,state:String){
            Watch.io.execute{
                try{
                    val panel=JSONObject(result)
                    val report=panel.getJSONObject("report")
                    val c=context
                    if(done||Watch.slot()!=slot||Watch.foreground||!Watch.enabled(c)){
                        Watch.main.post{finish(false)};return@execute
                    }
                    val vault=Vault(c)
                    try{
                        if(report.getInt("checked")>0){
                            val fields=mutableListOf("state" to state,"panel" to result)
                            if(report.getJSONArray("changes").length()>0)fields.add("bulletin" to report.toString())
                            if(done||Watch.foreground||vault.read("state")!=data){Watch.main.post{finish(false)};return@execute}
                            vault.store(*fields.toTypedArray())
                            Watch.notifyChanges(c,report)
                        }
                    }finally{vault.close()}
                    Watch.main.post{
                        if(!done){
                            runCatching{Watch.report(c,report)}
                            if(report.getInt("checked")>0)Watch.listener?.invoke(panel)
                            finish(report.getBoolean("stopped"),report.getInt("failed")>0)
                        }
                    }
                }catch(e:Exception){Watch.main.post{finish(false)}}
            }
        }
    }
}

class NavJob:JobService(){
    private var poll:Poll?=null
    private var activeJob:Int?=null
    override fun onStartJob(params:JobParameters):Boolean{
        if(Watch.fast||!Watch.shouldRun(this))return false
        activeJob=params.jobId
        poll=Poll(applicationContext,false){
            if(poll!=null){
                poll=null;activeJob=null
                jobFinished(params,false)
            }
        }
        poll!!.start()
        return true
    }
    override fun onStopJob(params:JobParameters):Boolean{
        if(params.jobId!=activeJob)return false
        activeJob=null
        val old=poll;poll=null;old?.cancel()
        return false
    }
}

class FastWatch:Service(){
    private var poll:Poll?=null
    private var until=0L
    private var due=0L
    private val expire=Runnable{stopSelf()}
    private val tick=Runnable{runCheck()}
    override fun onBind(intent:Intent?)=null
    override fun onStartCommand(intent:Intent?,flags:Int,startId:Int):Int{
        if(intent?.action=="stop"){Watch.pauseQuick(this);return START_NOT_STICKY}
        if(!Watch.fast){
            try{startForeground(Watch.QUICK,Watch.running(this,"正在核对待公布基金"))}
            catch(e:Exception){stopSelf();return START_NOT_STICKY}
            Watch.fast=true
            val prefs=Watch.settings(this)
            val session=Watch.slot()
            val now=System.currentTimeMillis()
            until=if(prefs.getString("quickSlot",null)==session)prefs.getLong("quickUntil",now)
                else minOf(now+5*3600000L,Watch.now().toLocalDate().plusDays(1).atStartOfDay(Watch.zone).toInstant().toEpochMilli())
            if(until<=now){stopSelf();return START_NOT_STICKY}
            prefs.edit().putString("quickSlot",session).putLong("quickUntil",until).apply()
            Watch.quickTick={runCheck()}
            Watch.main.postDelayed(expire,until-now)
            runCheck()
        }
        return START_NOT_STICKY
    }
    private fun waitForCheck(delay:Long){
        val now=System.currentTimeMillis()
        due=minOf(until,now+delay)
        Watch.main.removeCallbacks(tick)
        Watch.main.postDelayed(tick,maxOf(0L,due-now))
        NavWake.schedule(this,due)
    }
    private fun runCheck(){
        val now=System.currentTimeMillis()
        val m=Watch.minute()
        if(now>=until||m<1020||!Watch.enabled(this)||!Watch.allowed(this)||
           Watch.settings(this).getString("finished",null)==Watch.slot()){stopSelf();return}
        if(poll!=null)return
        if(now<due){waitForCheck(due-now);return}
        Watch.main.removeCallbacks(tick)
        if(!Watch.shouldRun(this)){waitForCheck(30000L);return}
        // Keep a recovery alarm in case the process dies during this check.
        NavWake.schedule(this,minOf(until,now+120000L))
        poll=Poll(applicationContext,true){end->
            poll=null
            if(Watch.fast){
                if(end||Watch.minute()<1020)stopSelf() else{
                    val minutes=when{m<1140->10;m<1350->3;else->5}
                    Watch.manager(this).notify(Watch.QUICK,Watch.running(this,"约 "+minutes+" 分钟后复查未公布基金"))
                    waitForCheck(minutes*60000L)
                }
            }
        }
        poll!!.start()
    }
    override fun onTimeout(startId:Int,fgsType:Int){Watch.pauseQuick(this)}
    override fun onDestroy(){
        Watch.fast=false
        Watch.quickTick=null
        NavWake.schedule(this)
        Watch.main.removeCallbacks(tick)
        Watch.main.removeCallbacks(expire)
        poll?.cancel();poll=null
        stopForeground(STOP_FOREGROUND_REMOVE)
        super.onDestroy()
    }
}
