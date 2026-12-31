package cn.qdiihelp.mobile

import android.app.*
import android.app.job.*
import android.content.*
import android.os.Build

// The in-process timer keeps short intervals while awake. The same check can
// also be triggered by a wakeup alarm, which survives CPU sleep.
class NavWake:BroadcastReceiver(){
    override fun onReceive(context:Context,intent:Intent){
        if(!Watch.enabled(context))return
        if(intent.action==Intent.ACTION_BOOT_COMPLETED||intent.action==Intent.ACTION_MY_PACKAGE_REPLACED){
            schedule(context)
            return
        }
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
        private fun alarm(c:Context)=PendingIntent.getBroadcast(c,ONCE,Intent(c,NavWake::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        fun cancel(c:Context){
            c.getSystemService(AlarmManager::class.java).cancel(alarm(c))
            c.getSystemService(JobScheduler::class.java).cancel(ONCE)
        }
        fun schedule(c:Context,quickAt:Long?=null){
            if(!Watch.enabled(c)||quickAt==null&&Watch.fast)return
            val manager=c.getSystemService(AlarmManager::class.java)
            val pending=alarm(c)
            if(!Watch.allowed(c)){manager.cancel(pending);return}
            val finished=Watch.settings(c).getString("finished",null)==Watch.slot()
            val next=quickAt?:nextSmartWake(Watch.now(),finished)
            runCatching{manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP,next,pending)}
                .onFailure{Watch.settings(c).edit().putString("last",Watch.clock()+"  系统未允许唤醒，改用定时任务").apply()}
        }
    }
}
