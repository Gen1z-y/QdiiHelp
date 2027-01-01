package cn.qdiihelp.mobile

import android.Manifest
import android.app.*
import android.content.*
import android.content.pm.PackageManager
import android.graphics.*
import android.graphics.drawable.GradientDrawable
import android.os.*
import android.text.*
import android.view.*
import android.util.TypedValue
import android.webkit.*
import android.widget.*
import java.io.IOException
import java.time.*
import java.time.format.DateTimeFormatter
import java.util.*
import java.util.concurrent.Executors
import org.json.JSONObject

private const val ink="#173339"
private const val teal="#0C6867"
private const val mute="#567278"
private const val white="#FFFFFF"
private const val fill=-1
private const val wrap=-2

class MainActivity: Activity(){
    private lateinit var vault:Vault
    private lateinit var root:LinearLayout
    private lateinit var list:LinearLayout
    private lateinit var status:TextView
    private lateinit var times:TextView
    private lateinit var update:TextView
    private lateinit var settings:TextView
    private lateinit var appUpdates:AppUpdates
    private lateinit var navigation:LinearLayout
    private lateinit var counts:TextView
    private lateinit var scroll:ScrollView
    private var engine:WebView?=null
    private val worker=Watch.io
    private val requests=Executors.newFixedThreadPool(10)
    private var working=false
    private var paired=false
    private var pulled=false
    private var startY=-1f
    private var awayAt=0L
    @Volatile private var generation=0
    private val handler=Handler(Looper.getMainLooper())
    private fun dp(n:Int)=(resources.displayMetrics.density*n+0.5f).toInt()
    private fun color(s:String)=Color.parseColor(s)
    private fun lane()=LinearLayout(this).apply{gravity=Gravity.CENTER_VERTICAL}
    private fun column()=lane().apply{orientation=LinearLayout.VERTICAL}
    private fun label(s:String,size:Int=14,paint:String=ink,bold:Boolean=false)=TextView(this).apply{
        text=s;textSize=size.toFloat();setTextColor(color(paint))
        if(bold)setTypeface(null,Typeface.BOLD)
        includeFontPadding=false
    }
    private fun TextView.fit(maxSp:Int,minSp:Int=10):TextView=apply{
        maxLines=1
        setAutoSizeTextTypeUniformWithConfiguration(minSp,maxSp,1,TypedValue.COMPLEX_UNIT_SP)
    }
    private fun action(s:String,primary:Boolean=true,click:()->Unit)=label(s,14,if(primary)white else teal,true).apply{
        background=GradientDrawable().apply{cornerRadius=dp(9).toFloat();setColor(color(if(primary)teal else "#E6F3F2"))}
        gravity=Gravity.CENTER;minimumHeight=dp(44);setPadding(dp(15),0,dp(15),0)
        setOnClickListener{click()}
    }
    private fun LinearLayout.part(view:View,weight:Float=1f,height:Int=wrap){
        addView(view,LinearLayout.LayoutParams(0,height,weight))
    }
    private fun textDate(d:String)=runCatching{
        Instant.parse(d).atZone(ZoneId.of("Asia/Shanghai")).format(DateTimeFormatter.ofPattern("MM-dd HH:mm"))
    }.getOrDefault("—")
    private fun number(x:Double,percent:Boolean=false):String{
        if(!x.isFinite())return "—"
        val value=if(percent)x*100 else x
        return String.format(Locale.US,if(value>0)"+%.2f" else "%.2f",value)+(if(percent)"%" else "")
    }
    private fun JSONObject.displayText(key:String)=if(isNull(key))"" else optString(key)
    private fun tint(x:Double)=when{ x>0->"#BD243E";x<0->"#007A49";else->mute }

    override fun onCreate(state:Bundle?){
        super.onCreate(state)
        window.decorView.systemUiVisibility=View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
        window.statusBarColor=color(white)
        vault=Vault(this)
        val prefs=Watch.settings(this)
        if(prefs.contains("plans")||prefs.contains("planDay")){
            Watch.manager(this).cancel(17014)
            prefs.edit().remove("plans").remove("planDay").apply()
        }
        root=column().apply{setBackgroundColor(color(white))}
        root.setOnApplyWindowInsetsListener{v,i->
            if(Build.VERSION.SDK_INT>=30){
                val safe=i.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
                v.setPadding(safe.left,safe.top,safe.right,safe.bottom)
            }else v.setPadding(i.systemWindowInsetLeft,i.systemWindowInsetTop,i.systemWindowInsetRight,i.systemWindowInsetBottom)
            i
        }
        val bar=lane().apply{setPadding(dp(16),dp(9),dp(14),dp(8))}
        bar.part(label("基金收益",22,ink,true).fit(22,15))
        settings=action("设置",false){preferences()}
        update=action("刷新数据"){if(paired)runTask(true) else preferences()}
        val dot=View(this).apply{
            background=GradientDrawable().apply{shape=GradientDrawable.OVAL;setColor(color("#D63643"))}
            visibility=View.GONE
        }
        bar.addView(FrameLayout(this).apply{
            addView(settings)
            addView(dot,FrameLayout.LayoutParams(dp(8),dp(8),Gravity.TOP or Gravity.END).apply{
                topMargin=dp(4);marginEnd=dp(4)
            })
        })
        appUpdates=AppUpdates(this){available->
            dot.visibility=if(available)View.VISIBLE else View.GONE
            settings.contentDescription=if(available)"设置，有新版本" else "设置"
        }
        bar.addView(Space(this),dp(8),1);bar.addView(update)
        root.addView(bar,fill,wrap)
        times=label("正在读取本机数据…",12,mute).apply{setPadding(dp(16),0,dp(12),dp(10))}
        root.addView(times,fill,wrap)
        counts=label("",12,teal).fit(12,9).apply{setPadding(dp(15),0,dp(12),dp(7));visibility=View.GONE}
        root.addView(counts,fill,wrap)
        navigation=lane().apply{
            visibility=View.GONE
            setPadding(dp(12),0,dp(12),dp(9))
            for(title in listOf("持仓收益","定投管理","基金对比")){
                if(childCount>0)addView(Space(this@MainActivity),dp(7),1)
                part(action(title,false){
                    if(!working)startActivity(Intent(this@MainActivity,DetailsActivity::class.java)
                        .putExtra("plans",title=="定投管理").putExtra("portfolio",title=="持仓收益"))
                }.apply{setPadding(dp(3),0,dp(3),0);fit(14,11)})
            }
        }
        root.addView(navigation,fill,wrap)
        val head=lane().apply{setBackgroundColor(color("#F1F6F7"));setPadding(dp(12),dp(7),dp(12),dp(7))}
        head.part(label("基金  /  净值日",12,mute),1.9f)
        for(s in listOf("预估收益 (元)","正式收益 (元)"))head.part(label(s,12,mute).fit(12).apply{gravity=Gravity.END})
        root.addView(head,fill,wrap)
        list=column()
        scroll=ScrollView(this).apply{
            addView(list,fill,wrap)
            setOnTouchListener{v,event->
                when(event.actionMasked){
                    MotionEvent.ACTION_DOWN->{startY=if(v.scrollY==0)event.rawY else -1f;pulled=false}
                    MotionEvent.ACTION_MOVE->if(paired&&!working&&startY>=0&&event.rawY-startY>dp(82)){pulled=true;status.text="松开刷新"}
                    MotionEvent.ACTION_UP->if(pulled&&!working){pulled=false;runTask(true)}
                    MotionEvent.ACTION_CANCEL->pulled=false
                }
                false
            }
        }
        root.addView(scroll,LinearLayout.LayoutParams(fill,0,1f))
        status=label("",13,teal).apply{setBackgroundColor(color("#EEF7F5"));setPadding(dp(16),dp(11),dp(16),dp(11))}
        root.addView(status,fill,wrap)
        setContentView(root)
        status.setOnClickListener{if(paired&&!working)reminders()}
        runTask(false)
        showNews()
    }
    private fun welcome(){
        counts.visibility=View.GONE;navigation.visibility=View.GONE;paired=false;list.removeAllViews();times.text="手机同步未启用";update.text="配对电脑"
        list.addView(label("从电脑导入持仓",20,ink,true).apply{setPadding(dp(22),dp(40),0,dp(12))})
        list.addView(label("打开电脑端的「手机同步」，配置坚果云应用密码。上传成功后，点击「显示配对码」。",15,mute).apply{
            setLineSpacing(dp(5).toFloat(),1f);setPadding(dp(22),0,dp(22),dp(24))
        })
        val actions=lane().apply{setPadding(dp(22),0,dp(22),0)}
        actions.addView(action("扫描配对码"){scan()});actions.addView(Space(this),dp(10),1)
        actions.addView(action("手动输入",false){paste()});list.addView(actions)
    }
    private fun render(panel:JSONObject){
        paired=true;list.removeAllViews()
        times.text="电脑上传 "+textDate(panel.optString("exportedAt"))+"   ·   手机刷新 "+textDate(panel.optString("pricedAt"))
        fun total(title:String,obj:JSONObject,main:Boolean){
            val bg=when(title){"美股"->"#EEF4FF";"债基"->"#EEF8F2";"其他"->"#FFF6E5";else->if(main)"#E6F4F3" else "#F1FAF8"}
            val row=lane().apply{setBackgroundColor(color(bg));setPadding(dp(12),dp(7),dp(12),dp(7))}
            row.part(label(title,if(main)16 else 14,when(title){"美股"->"#285A9B";"债基"->"#117455";"其他"->"#865509";else->teal},main),1.9f)
            for(key in listOf("estimate","actual")){
                val x=obj.getJSONObject(key).optDouble("value")
                val amount=if(key=="actual"&&!x.isFinite()&&obj.optInt("pending")>0)"待公布" else number(x)
                row.part(label(amount,if(main)16 else 14,tint(x),main).fit(if(main)16 else 14).apply{gravity=Gravity.END})
            }
            list.addView(row,fill,wrap)
        }
        if(panel.getJSONArray("items").length()>0)total("最新合计",panel.getJSONObject("total"),true)
        val groups=panel.getJSONArray("breakdown")
        for(i in 0 until groups.length())groups.getJSONObject(i).let{total(it.getString("name"),it,false)}
        val items=panel.getJSONArray("items")
        val funds=panel.optJSONArray("funds")
        navigation.visibility=if(funds==null||panel.optInt("layout")!=2)View.GONE else View.VISIBLE
        counts.visibility=navigation.visibility
        val unheld=mutableListOf<JSONObject>()
        var pending=0
        if(funds!=null)for(i in 0 until funds.length()){
            val f=funds.getJSONObject(i)
            if(!f.optBoolean("income"))unheld.add(f)
            if(f.optBoolean("waiting"))pending++
        }
        counts.text=(if(panel.optBoolean("hasCatalog"))"全部 " else "已同步 ")+(funds?.length()?:0)+" 只   ·   持仓 "+items.length()+" 只   ·   未持仓 "+unheld.size+" 只   ·   待公布 "+pending+" 只"
        if(items.length()==0&&unheld.isEmpty())list.addView(label("暂无基金，请在电脑端录入并上传。",14,mute))
        for(i in 0 until items.length()+unheld.size){
            val watch=i>=items.length()
            if(i==items.length())list.addView(lane().apply{
                setPadding(dp(12),dp(8),dp(12),dp(8));setBackgroundColor(color("#EEF4F8"))
                part(label("未持仓 · "+unheld.size+" 只",12,teal,true),1.9f)
                for(text in listOf("预估涨跌幅","正式涨跌幅"))part(label(text,12,mute).fit(12).apply{gravity=Gravity.END})
            },fill,wrap)
            val r=if(watch)unheld[i-items.length()] else items.getJSONObject(i)
            val row=lane()
            val type=r.optString(if(watch)"type" else "fundType")
            val title=r.optString("name")
            val first=column().apply{
                setPadding(dp(11),dp(7),dp(4),dp(7))
                setBackgroundColor(color(when(type){"index"->"#ECF3FF";"bond"->"#EAF7F0";"other"->"#FFF6E5";else->white}))
                addView(label(title,13,when(type){"index"->"#295994";"bond"->"#126545";"other"->"#865509";else->"#734697"},true).apply{
                    maxLines=1;ellipsize=TextUtils.TruncateAt.END},fill,wrap)
                addView(label(r.optString("code")+"  ·  "+r.optString("date"),11,mute).fit(11,9).apply{setPadding(0,dp(4),0,0)},fill,wrap)
            }
            row.part(first,1.9f,height=fill)
            for(key in listOf("estimate","actual")){
                val amount=if(watch)Double.NaN else r.optDouble(key+"Income")
                val p=r.optDouble(key)
                val x=if(amount.isFinite())amount else p
                val main=when{
                    x.isFinite()->number(x,!amount.isFinite())
                    key=="estimate"&&r.optBoolean("estimateClosed")->"休市"
                    key=="actual"&&r.optBoolean("waiting")->"待公布"
                    else->"—"
                }
                val detail=when{
                    amount.isFinite()&&p.isFinite()->number(p,true)
                    !p.isFinite()->""
                    watch&&key=="estimate"->r.displayText("estimateLabel")
                    watch->""
                    else->r.optString("incomeNote","仅供参考")
                }
                val cell=column().apply{
                    setPadding(dp(2),dp(6),dp(11),dp(6))
                    setBackgroundColor(color(when{x>0->"#FFE8EB";x<0->"#DEF6E9";else->"#F7FAFA"}))
                    addView(label(main,15,tint(x),true).fit(15).apply{gravity=Gravity.END},fill,wrap)
                    if(detail.isNotEmpty())addView(label(detail,11,mute).fit(11,9).apply{gravity=Gravity.END;setPadding(0,dp(4),0,0)},fill,wrap)
                }
                row.part(cell,height=fill)
            }
            row.setOnClickListener{
                AlertDialog.Builder(this).setTitle(title).setMessage(r.optString("code")+"  ·  "+r.optString("date")+"\n"+(if(watch)r.displayText("error").ifBlank{r.displayText("estimateNote")}.ifBlank{if(r.has("position"))"定投尚未确认份额" else "尚未录入持仓"} else r.optString("note").ifBlank{"已按区间起始份额计算"})).setPositiveButton("关闭",null).show()
            }
            list.addView(row,fill,wrap);list.addView(Space(this),fill,dp(1))
        }
    }

    private inner class SettingsPanel(title:String,closeLabel:String){
        val dialog=Dialog(this@MainActivity,android.R.style.Theme_Material_Light_Dialog_NoActionBar)
        private val layout=column().apply{setPadding(dp(16),dp(12),dp(16),dp(16))}
        private val body=column()
        private lateinit var card:LinearLayout
        init{
            dialog.setTitle(title)
            dialog.setCanceledOnTouchOutside(true)
            dialog.window?.setBackgroundDrawable(GradientDrawable().apply{
                cornerRadius=dp(22).toFloat();setColor(color("#F2F6F6"))
            })
            layout.addView(lane().apply{
                part(label(title,21,ink,true))
                addView(action(closeLabel,false){dialog.dismiss()}.apply{background=null})
            },fill,wrap)
            layout.addView(ScrollView(this@MainActivity).apply{addView(body,fill,wrap)},
                LinearLayout.LayoutParams(fill,wrap,1f))
            dialog.setContentView(layout)
        }
        fun group(title:String){
            body.addView(label(title,13,teal,true).apply{setPadding(dp(4),dp(12),0,dp(7))},fill,wrap)
            card=column().apply{
                background=GradientDrawable().apply{cornerRadius=dp(14).toFloat();setColor(color(white))}
            }
            body.addView(card,fill,wrap)
        }
        fun hint(text:String):TextView{
            return label(text,13,mute).apply{
                setPadding(dp(4),dp(8),dp(4),dp(4));setLineSpacing(dp(3).toFloat(),1f)
            }.also{body.addView(it,fill,wrap)}
        }
        private fun row(){
            if(card.childCount>0)card.addView(View(this@MainActivity).apply{setBackgroundColor(color("#E6EEEE"))},
                LinearLayout.LayoutParams(fill,dp(1)).apply{marginStart=dp(14);marginEnd=dp(14)})
        }
        fun item(title:String,detail:String="",danger:Boolean=false,click:()->Unit){
            row()
            card.addView(lane().apply{
                minimumHeight=dp(52);setPadding(dp(14),dp(11),dp(14),dp(11))
                part(label(title,15,if(danger)"#B32F44" else ink))
                if(detail.isNotEmpty())addView(label(detail,13,teal).apply{setPadding(dp(6),0,dp(10),0)})
                addView(label("›",21,mute))
                setOnClickListener{dialog.dismiss();click()}
            },fill,wrap)
        }
        fun toggle(title:String,checked:Boolean):Switch{
            row()
            return Switch(this@MainActivity).apply{
                text=title;textSize=15f;setTextColor(color(ink));includeFontPadding=false
                minimumHeight=dp(52);switchPadding=dp(10);setPadding(dp(14),dp(9),dp(12),dp(9))
                val states=arrayOf(intArrayOf(android.R.attr.state_checked),intArrayOf())
                thumbTintList=android.content.res.ColorStateList(states,intArrayOf(color(teal),color("#819499")))
                trackTintList=android.content.res.ColorStateList(states,intArrayOf(color("#99D4CB"),color("#DFE7E8")))
                isChecked=checked
                card.addView(this,fill,wrap)
            }
        }
        fun button(view:View,footer:Boolean=false){
            (if(footer)layout else body).addView(view,LinearLayout.LayoutParams(fill,wrap).apply{topMargin=dp(12)})
        }
        fun show(){
            dialog.show()
            dialog.window?.setLayout(minOf(dp(440),resources.displayMetrics.widthPixels-dp(24)),wrap)
        }
    }

    private fun reminders(){
        val prefs=Watch.settings(this)
        val panel=SettingsPanel("正式净值提醒","取消")
        val dialog=panel.dialog
        panel.group("监测选项")
        val enabled=panel.toggle("开启后台净值提醒",prefs.getBoolean("enabled",true))
        val autoQuick=panel.toggle("晚间自动快速监测",prefs.getBoolean("autoQuick",true))
        val held=panel.toggle("仅监测已持仓基金",prefs.getBoolean("held",false))
        val amount=panel.toggle("通知中显示本次已确认收益金额",prefs.getBoolean("amount",true))
        panel.hint("北京时间 17:00–24:00 约每 15 分钟检查一次待公布基金，次日 08:00–09:00 补查。系统可能延后。")
        val permission=if(Watch.allowed(this))"已允许通知" else "未允许通知"
        val activity=if(!prefs.contains("enabled"))"允许通知后启用" else Watch.next(this)
        panel.hint(permission+" · "+activity+"\n"+(prefs.getString("last",null)?:"暂无检查记录"))
        prefs.getString("lastNotice",null)?.let{panel.hint(it)}
        panel.hint("开启自动快速监测后，17:00 起在首页启动，切到后台仍可运行。收齐即停，最长 5 小时，最迟午夜结束。")
        panel.button(action("锁屏提醒与自测",false){wakeSettings()})
        var asked=false
        fun applyConfig(fast:Boolean):Unit{
            val enable=enabled.isChecked||fast
            if(enable&&!Watch.allowed(this)){
                if(!asked&&Build.VERSION.SDK_INT>=33&&checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED){
                    asked=true
                    askNotifications{if(dialog.isShowing)applyConfig(fast)}
                    return
                }else startActivity(Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(android.provider.Settings.EXTRA_APP_PACKAGE,packageName))
                Toast.makeText(this,"允许通知后请再次点击保存或快速监测",Toast.LENGTH_LONG).show()
                return
            }
            if(fast&&Watch.minute()<1020){Toast.makeText(this,"请在北京时间 17:00 后开启快速监测",Toast.LENGTH_SHORT).show();return}
            try{
                Watch.current?.cancel()
                val wasEnabled=Watch.enabled(this)
                val wasAuto=prefs.getBoolean("autoQuick",true)
                val changedScope=prefs.getBoolean("held",false)!=held.isChecked
                Watch.configure(this,enable)
                val edit=prefs.edit().putBoolean("enabled",enable).putBoolean("held",held.isChecked)
                    .putBoolean("amount",amount.isChecked)
                    .putBoolean("autoQuick",autoQuick.isChecked)
                if(changedScope)edit.remove("finished")
                if(!wasAuto&&autoQuick.isChecked)edit.remove("paused")
                edit.apply()
                if(enable){
                    if(changedScope||!wasEnabled)Watch.updateEvening(this,evening)
                    if(!autoQuick.isChecked&&!fast)stopService(Intent(this,FastWatch::class.java))
                }
                status.text=when{
                    !enable->"已关闭后台监测"
                    fast&&Watch.requestQuick(this,true)->"快速监测已请求启动"
                    fast->"本轮监测已结束，保留智能提醒"
                    else->"已保存净值提醒设置"
                }
                dialog.dismiss()
                if(!fast)applyDefaults()
            }catch(e:Exception){Toast.makeText(this,"系统未允许启动，请检查后台权限",Toast.LENGTH_LONG).show()}
        }
        panel.button(action(if(Watch.fast)"今晚停止快速监测" else "开启今晚快速监测",false){
            if(Watch.fast){Watch.pauseQuick(this);dialog.dismiss();status.text="今晚已停止快速监测，保留智能提醒"}
            else applyConfig(true)
        })
        panel.button(action("保存"){applyConfig(false)},footer=true)
        panel.show()
    }
    private fun showNews(){
        if(intent.action!=Watch.OPEN)return
        intent.action=Intent.ACTION_MAIN
        worker.execute{
            val changes=runCatching{JSONObject(vault.read("bulletin")?:"{}").optJSONArray("changes")}.getOrNull()?:return@execute
            if(changes.length()==0)return@execute
            val message=(0 until changes.length()).joinToString("\n\n"){
                val r=changes.getJSONObject(it)
                r.optString("name")+"  "+r.optString("code")+"\n净值日 "+r.optString("date")+"    "+String.format(Locale.US,"%.4f",r.optDouble("value"))+" 元/份"
            }
            runOnUiThread{
                if(!isDestroyed&&!isFinishing){
                    val d=AlertDialog.Builder(this).setTitle("本次正式净值更新").setMessage(message).setPositiveButton("关闭",null).create()
                    d.show()
                }
            }
        }
    }
    override fun onNewIntent(next:Intent){
        super.onNewIntent(next);setIntent(next);showNews()
    }
    private var refreshWake:(()->Unit)?=null
    private fun wakeSettings(){
        val panel=SettingsPanel("锁屏提醒与自测","完成")
        val prefs=Watch.settings(this)
        val state=panel.hint("")
        val details=panel.hint("")
        val settings=action("允许精确唤醒",false){
            runCatching{
                startActivity(Intent(android.provider.Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
                    android.net.Uri.parse("package:"+packageName)))
            }.onFailure{Toast.makeText(this,"请在系统设置中查找「闹钟和提醒」",Toast.LENGTH_LONG).show()}
        }
        panel.button(settings)
        panel.hint("允许「闹钟和提醒」可减少锁屏后检查延迟，会增加唤醒次数。未授权仍可普通唤醒。深度休眠时系统仍可能限制频率和联网。")
        panel.button(action("1 分钟后发测试通知"){
            if(!Watch.allowed(this)){
                soundSettings()
            }else runCatching{
                Watch.channels(this)
                NavWake.test(this)
                refreshWake?.invoke()
                Toast.makeText(this,"请立即锁屏，稍后回来查看记录",Toast.LENGTH_LONG).show()
            }.onFailure{Toast.makeText(this,"系统未允许安排测试",Toast.LENGTH_LONG).show()}
        })
        val result=panel.hint("")
        panel.hint("测试用同一唤醒方式和通知类别，不联网、不含金额。若记录显示熄屏已发送，请核对锁屏通知和声音。若亮屏后才唤醒，请检查后台权限。")
        panel.button(action("打开应用系统设置",false){
            runCatching{startActivity(Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                android.net.Uri.parse("package:"+packageName)))}
                .onFailure{Toast.makeText(this,"请在系统设置中查找 QdiiHelp",Toast.LENGTH_LONG).show()}
        })
        panel.hint("小米手机请检查「后台自启动」，并将应用省电策略设为「无限制」。")
        fun refresh(){
            val exact=NavWake.exact(this)
            settings.visibility=if(exact)View.GONE else View.VISIBLE
            state.text=if(exact)"系统允许精确唤醒" else "普通唤醒 · 系统可能合并或推迟检查"
            val due=prefs.getLong("wakeDue",0)
            details.text=listOfNotNull(
                if(due>0)"计划唤醒 "+NavWake.time(due)+if(prefs.getBoolean("wakeExact",false))"（精确）" else "（普通）" else null,
                prefs.getString("lastWake",null)?.let{"上次唤醒 "+it},
                prefs.getString("last",null),prefs.getString("lastNotice",null)
            ).joinToString("\n")
            details.visibility=if(details.text.isEmpty())View.GONE else View.VISIBLE
            result.text=prefs.getString("testResult","暂无锁屏测试记录")
        }
        refreshWake={refresh()}
        refresh()
        panel.dialog.setOnDismissListener{refreshWake=null}
        panel.show()
    }
    private var refreshSound:(()->Unit)?=null
    private fun soundSettings(){
        Watch.channels(this)
        val panel=SettingsPanel("净值通知声音","完成")
        val state=panel.hint("")
        fun refresh(){state.text="当前状态 · "+Watch.soundStatus(this)}
        refresh()
        refreshSound={refresh()}
        panel.dialog.setOnDismissListener{refreshSound=null}
        panel.hint("测试使用「正式净值更新」的铃声。若听不到，请检查应用通知中的「声音」和该类别的铃声，以及手机音量和勿扰模式。")
        fun openSettings(official:Boolean){
            runCatching{startActivity(Watch.notificationSettings(this,official))}.recoverCatching{
                startActivity(Watch.notificationSettings(this,false))
            }.onFailure{Toast.makeText(this,"请在手机设置中打开 QdiiHelp 的通知管理",Toast.LENGTH_LONG).show()}
        }
        fun sendTest(){
            if(!Watch.allowed(this)){
                openSettings(Watch.manager(this).areNotificationsEnabled())
                return
            }
            runCatching{Watch.testSound(this)}.onFailure{
                Toast.makeText(this,"未能发送测试通知，请检查通知权限",Toast.LENGTH_LONG).show()
            }
        }
        panel.button(action("发送测试通知"){
            if(Build.VERSION.SDK_INT>=33&&checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED&&
                !Watch.settings(this).getBoolean("asked",false)){
                Watch.settings(this).edit().putBoolean("asked",true).apply()
                askNotifications{if(panel.dialog.isShowing){refresh();sendTest()}}
            }else sendTest()
        })
        panel.button(action("应用通知设置",false){openSettings(false)})
        panel.button(action("正式净值更新铃声",false){openSettings(true)})
        panel.show()
    }
    private fun preferences(){
        if(working)return
        val panel=SettingsPanel("设置","完成")
        panel.group(if(paired)"提醒与同步" else "通知")
        if(paired){
            val mode=when{
                !Watch.enabled(this)->"未开启"
                !Watch.allowed(this)->"未允许通知"
                Watch.fast->"快速监测中"
                else->"智能监测中"
            }
            panel.item("正式净值提醒",mode){reminders()}
        }
        panel.item("锁屏提醒与自测",if(NavWake.exact(this))"精确唤醒" else "普通唤醒"){wakeSettings()}
        panel.item("净值通知声音",Watch.soundStatus(this)){soundSettings()}
        if(paired)panel.item("仅同步电脑数据"){runTask(false)}
        panel.group("电脑配对")
        panel.item(if(paired)"重新扫码配对" else "扫描配对码"){scan()}
        panel.item("手动输入配对码"){paste()}
        panel.group("应用更新")
        panel.item("检查更新",appUpdates.versionStatus){appUpdates.manual()}
        panel.toggle("每日自动检查更新",appUpdates.daily).setOnCheckedChangeListener{_,on->appUpdates.setDailyCheck(on)}
        if(paired){
            panel.group("本机数据")
            panel.item("解除配对并清空本机数据",danger=true){
                AlertDialog.Builder(this).setMessage("清除本机配对和缓存？电脑及云端不受影响。")
                    .setNegativeButton("取消",null).setPositiveButton("清除"){_,_->
                        Watch.configure(this,false)
                        evening=null
                        worker.execute{vault.clear()};welcome();status.text="已清除本机数据"
                    }.show()
            }
        }
        panel.show()
    }
    private fun paste(){
        val input=EditText(this).apply{hint="粘贴电脑端配对码";inputType=InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD}
        val d=AlertDialog.Builder(this).setTitle("手动配对").setView(input).setNegativeButton("取消",null)
            .setPositiveButton("配对"){_,_->pair(input.text.toString().trim())}.create()
        d.window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE);d.show()
    }
    private fun scan(){
        if(working)return
        if(checkSelfPermission(Manifest.permission.CAMERA)!=PackageManager.PERMISSION_GRANTED)requestPermissions(arrayOf(Manifest.permission.CAMERA),1)
        else startActivityForResult(Intent(this,ScanActivity::class.java),2)
    }
    private var visible=false
    private var evening:JSONObject?=null
    private val eveningStart=Runnable{applyDefaults()}
    private fun applyDefaults(){
        Watch.main.removeCallbacks(eveningStart)
        if(!visible||!paired||working||isDestroyed||afterNotificationGrant!=null)return
        val prefs=Watch.settings(this)
        if(!prefs.getBoolean("enabled",true))return
        if(!Watch.allowed(this)){
            if(!prefs.contains("enabled")&&!prefs.getBoolean("asked",false)&&Build.VERSION.SDK_INT>=33&&
                checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED){
                prefs.edit().putBoolean("asked",true).apply()
                askNotifications{applyDefaults()}
            }
            return
        }
        try{
            if(!prefs.contains("enabled")){
                Watch.configure(this,true)
                prefs.edit().putBoolean("amount",prefs.getBoolean("amount",true)).apply()
                status.text="已开启净值提醒 · 通知中显示已确认收益"
            }
            if(!Watch.fast&&(prefs.getLong("wakeDue",0)==0L||prefs.getBoolean("wakeExact",false)!=NavWake.exact(this))){
                NavWake.restore(this)
            }
            if(!prefs.getBoolean("autoQuick",true))return
            val now=Watch.now()
            val start=now.toLocalDate().atTime(17,0).atZone(Watch.zone)
            if(now.isBefore(start))Watch.main.postDelayed(eveningStart,Duration.between(now,start).toMillis()+500)
            else Watch.requestQuick(this)
        }catch(e:Exception){
            status.text=if(Watch.enabled(this))"快速监测未启动，保留智能提醒" else "请在设置中重新开启净值提醒"
        }
    }
    override fun onResume(){super.onResume();visible=true;applyDefaults();refreshSound?.invoke();refreshWake?.invoke()}
    override fun onPause(){visible=false;Watch.main.removeCallbacks(eveningStart);super.onPause()}
    private fun askNotifications(granted:()->Unit){
        fun request(){
            afterNotificationGrant=granted
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS),3)
        }
        // Android localizes the system sheet independently of the application.
        if(android.content.res.Resources.getSystem().configuration.locales[0].language=="zh"){
            request()
            return
        }
        AlertDialog.Builder(this).setTitle("开启净值通知")
            .setMessage("正式净值公布后，通知默认显示本次已确认收益。请在接下来的系统授权窗口点“允许”。可在设置中关闭金额显示。")
            .setNegativeButton("暂不开启",null).setPositiveButton("继续授权"){_,_->request()}.show()
    }
    private var afterNotificationGrant:(()->Unit)?=null
    override fun onRequestPermissionsResult(requestCode:Int,permissions:Array<out String>,results:IntArray){
        super.onRequestPermissionsResult(requestCode,permissions,results)
        if(requestCode==3){
            val retry=afterNotificationGrant
            afterNotificationGrant=null
            if(results.firstOrNull()==PackageManager.PERMISSION_GRANTED)retry?.invoke()
            else Toast.makeText(this,"通知未授权，提醒设置未更改",Toast.LENGTH_LONG).show()
            return
        }
        if(requestCode!=1)return
        if(results.firstOrNull()==PackageManager.PERMISSION_GRANTED)scan() else paste()
    }
    override fun onActivityResult(requestCode:Int,resultCode:Int,data:Intent?){
        super.onActivityResult(requestCode,resultCode,data)
        if(requestCode==AppUpdates.INSTALL_ACCESS){appUpdates.permissionResult();return}
        if(requestCode==2&&resultCode==RESULT_OK)data?.getStringExtra("code")?.let{pair(it)}
    }
    private fun pair(text:String){
        val p=runCatching{Pairing(text)}.getOrNull()?:run{status.text="配对码无效，请重新扫描";return}
        val confirm=AlertDialog.Builder(this).setTitle("连接电脑").setMessage("使用坚果云账号 "+p.account+" 同步？成功后将替换当前手机数据。")
            .setNegativeButton("取消",null).setPositiveButton("配对"){_,_->runTask(true,p)}.create()
        confirm.window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        confirm.show()
    }

    private fun runTask(refresh:Boolean,next:Pairing?=null){
        if(working)return
        val token=++generation
        Watch.foreground=true;Watch.current?.cancel()
        working=true
        navigation.alpha=0.55f
        update.isEnabled=false;settings.isEnabled=false;update.text="同步中…";status.text="正在检查电脑上传的持仓…"
        worker.execute{
            try{
                val p=next?:vault.read("pair")?.let{Pairing(it)}
                if(p==null){ui(token){welcome();done("配对后可独立刷新行情")};return@execute}
                if(next==null)vault.read("panel")?.let{ val cached=JSONObject(it);ui(token){render(cached)} }
                val local=if(next==null)vault.read("state") else null
                var warning=""
                val remote=try{p.download()}catch(e:Exception){
                    warning=when{e is IOException&&e.message?.startsWith("坚果云")==true->e.message!!
                        e is IOException->"同步失败，请检查网络或先从电脑上传"
                        else->"云端数据校验失败"}
                    if(local==null){ui(token){if(!paired)welcome();done(warning)};return@execute}
                    "null"
                }

                val script=assets.open("engine.js").bufferedReader().use{it.readText()}
                ui(token){
                    update.text=if(refresh)"刷新中…" else "同步中…"
                    val bridge=Bridge(token,p,local?:"null",remote,refresh,warning)
                    engine=WebView(this).apply{
                        webViewClient=object:WebViewClient(){
                            override fun onRenderProcessGone(view:WebView,detail:RenderProcessGoneDetail):Boolean{
                                if(view===engine&&working)done("计算引擎已退出，请再试一次")
                                return true
                            }
                        }
                        settings.javaScriptEnabled=true
                        settings.allowFileAccess=false;settings.allowContentAccess=false
                        settings.blockNetworkLoads=true;settings.domStorageEnabled=false
                        addJavascriptInterface(bridge,"Native")
                        loadDataWithBaseURL("https://qdii.invalid/","<meta charset=utf-8><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none';script-src 'unsafe-inline'\"><script>"+script+"</script>","text/html","UTF-8",null)
                    }
                    handler.postDelayed({if(token==generation&&working)done("刷新超时，请检查网络和系统 WebView 版本")},180000)
                }
            }catch(e:Exception){ui(token){if(!paired)welcome();done("无法读取缓存，请重新配对")}}
        }
    }
    private fun ui(token:Int,f:()->Unit)=runOnUiThread{if(token==generation&&working&&!isDestroyed)f()}
    private inner class Bridge(val token:Int,val pair:Pairing,val previous:String,val cloud:String,val load:Boolean,val warning:String){
        @JavascriptInterface fun mode():String{
            val c=this@MainActivity
            val minute=Watch.minute()
            if(previous=="null"||!Watch.enabled(c)||!Watch.allowed(c)||minute !in 480..539&&minute<1020)return "null"
            return JSONObject().put("foreground",true).put("heldOnly",Watch.settings(c).getBoolean("held",false)).toString()
        }
        @JavascriptInterface fun local()=previous
        @JavascriptInterface fun remote()=cloud
        @JavascriptInterface fun refresh()=load
        @JavascriptInterface fun progress(n:Int,total:Int)=ui(token){status.text="正在刷新行情  "+n+" / "+total}
        @JavascriptInterface fun request(id:Int,address:String,method:String){
            requests.execute{
                val (code,text)=runCatching{quote(address,method)}.getOrDefault(0 to "")
                val reply="reply("+id+","+code+","+JSONObject.quote(text)+")"
                ui(token){engine?.evaluateJavascript(reply,null)}
            }
        }
        @JavascriptInterface fun fail(msg:String)=ui(token){done("刷新失败 · "+msg)}
        @JavascriptInterface fun finish(result:String,state:String){
            worker.execute{
                try{
                    val panel=JSONObject(result)
                    if(token!=generation)return@execute
                    val count=panel.optInt("count")
                    val failed=panel.optInt("failed")
                    if(count>0 && failed==count && panel.optBoolean("samePortfolio") && vault.read("panel")!=null){
                        ui(token){done("行情刷新失败，显示上次缓存 · 请检查网络")}
                        return@execute
                    }
                    val parts=mutableListOf("pair" to pair.code,"state" to state,"panel" to result)
                    val report=panel.optJSONObject("report")?.takeIf{it.getJSONArray("changes").length()>0}
                    if(previous=="null")parts.add("bulletin" to "{}")
                    else if(report!=null)parts.add("bulletin" to report.toString())
                    vault.store(*parts.toTypedArray())
                    if(report!=null)Watch.notifyChanges(this@MainActivity,report)
                    if(Watch.minute()<1020&&(load||!panel.optBoolean("samePortfolio")))Watch.settings(this@MainActivity).edit().remove("finished").apply()
                    val info=when{
                        panel.optJSONArray("funds")?.length()==0->"暂无基金，请在电脑添加并上传"
                        count==0->"同步完成 · 点此查看净值提醒"
                        failed>0->"共 "+count+" 只，"+failed+" 只刷新失败，详情见基金对比"
                        else->"刷新完成 · 共 "+count+" 只"
                    }
                    ui(token){
                        if(previous=="null")Watch.manager(this@MainActivity).cancel(Watch.NEWS)
                        evening=panel.optJSONObject("watch")
                        Watch.updateEvening(this@MainActivity,evening)
                        render(panel)
                        done(if(warning.isEmpty())info else warning+"，使用本地持仓 · "+if(load)info else "保留缓存")
                    }
                }catch(e:Exception){ui(token){done("未能保存本次数据，请检查手机存储空间")}}
            }
        }
    }
    private fun done(msg:String){
        navigation.alpha=1f
        Watch.foreground=false;working=false;handler.removeCallbacksAndMessages(null);engine?.destroy();engine=null
        settings.isEnabled=true;update.isEnabled=true;update.text=if(paired)"刷新数据" else "配对电脑";status.text=msg
        applyDefaults()
    }
    override fun onStop(){Watch.listener=null;awayAt=SystemClock.elapsedRealtime();super.onStop()}
    override fun onStart(){
        super.onStart()
        appUpdates.onStart()
        Watch.listener={panel->if(!working&&paired&&!isDestroyed){evening=panel.optJSONObject("watch");render(panel);status.text=Watch.settings(this).getString("last","正式净值已检查")}}
        if(paired&&awayAt>0&&!working){
            if(SystemClock.elapsedRealtime()-awayAt>60000)runTask(false)
            else worker.execute{
                val cached=runCatching{vault.read("panel")?.let{JSONObject(it)}}.getOrNull()
                runOnUiThread{if(!working&&!isDestroyed&&paired&&cached!=null){evening=cached.optJSONObject("watch");render(cached)}}
            }
        }
    }
    override fun onDestroy(){
        appUpdates.close()
        generation++;handler.removeCallbacksAndMessages(null)
        engine?.destroy();requests.shutdownNow();worker.execute{vault.close()};if(working)Watch.foreground=false
        super.onDestroy()
    }
}
