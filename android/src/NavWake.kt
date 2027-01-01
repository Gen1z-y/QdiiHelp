package cn.qdiihelp.mobile

import android.app.*
import android.app.job.*
import android.content.*
import android.os.Build

// The in-process timer keeps short intervals while awake. The same check can
// also be triggered by a wakeup alarm, which survives CPU sleep.
class NavWake:BroadcastReceiver(){
    override fun onReceive(context:Context,intent:Intent){
        if(intent.action==TEST){
            val prefs=Watch.settings(context)
            val due=prefs.getLong("testDue",0)
            if(due==0L)return
            val result=runCatching{
                check(Watch.allowed(context))
                Watch.testSound(context,true)
                "已发送测试通知"
            }.getOrDefault("发送失败，请检查通知权限")
            prefs.edit().remove("testDue").putString("testResult",timing(context,due)+" · "+result).apply()
            return
        }
        if(!Watch.enabled(context))return
        if(intent.action==AlarmManager.ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED){
            if(exact(context))restore(context)
            return
        }
        if(intent.action==Intent.ACTION_BOOT_COMPLETED||intent.action==Intent.ACTION_MY_PACKAGE_REPLACED){
            schedule(context)
            return
        }
        val prefs=Watch.settings(context)
        prefs.edit().putString("lastWake",timing(context,prefs.getLong("wakeDue",0))).remove("wakeDue").apply()
        Watch.quickTick?.let{it();return}
        schedule(context)
        if(!Watch.shouldRun(context))return
        // Start inside the idle alarm's short wake window. Network-constrained
        // jobs may still be waiting while the screen is off.
        val pending=goAsync()
        val app=context.applicationContext
        Poll(app,false,alarmRetry={enqueue(app)}){pending.finish()}.start()
    }

    private fun enqueue(context:Context){
        if(Watch.fast||!Watch.shouldRun(context))return
        val scheduler=context.getSystemService(JobScheduler::class.java)
        if(scheduler.getPendingJob(ONCE)!=null)return
        val builder=JobInfo.Builder(ONCE,ComponentName(context,NavJob::class.java))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
        runCatching{
            if(Build.VERSION.SDK_INT>=31){
                if(scheduler.schedule(builder.setExpedited(true).build())==JobScheduler.RESULT_SUCCESS)return
                builder.setExpedited(false)
            }
            scheduler.schedule(builder.build())
        }
    }

    companion object{
        const val ONCE=17016
        private const val TEST="cn.qdiihelp.mobile.TEST_WAKE"
        fun exact(c:Context)=Build.VERSION.SDK_INT<31||c.getSystemService(AlarmManager::class.java).canScheduleExactAlarms()
        fun time(at:Long)=java.time.Instant.ofEpochMilli(at).atZone(Watch.zone)
            .format(java.time.format.DateTimeFormatter.ofPattern("MM-dd HH:mm:ss"))
        private fun timing(c:Context,due:Long):String{
            val now=System.currentTimeMillis()
            val late=if(due>0)"，延后 "+maxOf(0L,(now-due)/1000)+" 秒" else ""
            return time(now)+" "+Watch.screen(c)+late
        }
        // A permission grant may arrive while a fast timer is running. Preserve its deadline.
        fun restore(c:Context){
            if(!Watch.enabled(c))return
            val due=Watch.settings(c).getLong("wakeDue",0)
            if(due>0)schedule(c,maxOf(due,System.currentTimeMillis()+1000)) else schedule(c)
        }
        private fun arm(c:Context,at:Long,pending:PendingIntent):Boolean{
            val manager=c.getSystemService(AlarmManager::class.java)
            if(exact(c))try{
                manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP,at,pending)
                return true
            }catch(_:SecurityException){ /* Permission revoked between check and scheduling. */ }
            manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP,at,pending)
            return false
        }
        private fun testAlarm(c:Context)=PendingIntent.getBroadcast(c,17017,Intent(c,NavWake::class.java).setAction(TEST),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        fun test(c:Context){
            val due=System.currentTimeMillis()+60000
            val precise=arm(c,due,testAlarm(c))
            Watch.settings(c).edit().putLong("testDue",due)
                .putString("testResult","预计 "+time(due)+if(precise)"，请锁屏等待" else "，普通唤醒可能延后").apply()
        }
        private fun alarm(c:Context)=PendingIntent.getBroadcast(c,ONCE,Intent(c,NavWake::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        fun cancel(c:Context){
            c.getSystemService(AlarmManager::class.java).cancel(alarm(c))
            c.getSystemService(AlarmManager::class.java).cancel(testAlarm(c))
            c.getSystemService(JobScheduler::class.java).cancel(ONCE)
        }
        fun schedule(c:Context,quickAt:Long?=null){
            if(!Watch.enabled(c)||quickAt==null&&Watch.fast)return
            val manager=c.getSystemService(AlarmManager::class.java)
            val pending=alarm(c)
            val prefs=Watch.settings(c)
            if(!Watch.allowed(c)){manager.cancel(pending);prefs.edit().remove("wakeDue").apply();return}
            val finished=Watch.settings(c).getString("finished",null)==Watch.slot()
            val next=quickAt?:nextSmartWake(Watch.now(),finished)
            runCatching{arm(c,next,pending)}
                .onSuccess{prefs.edit().putLong("wakeDue",next).putBoolean("wakeExact",it).apply()}
                .onFailure{prefs.edit().remove("wakeDue").putString("last",Watch.clock()+"  系统未允许唤醒，改用定时任务").apply()}
        }
    }
}
