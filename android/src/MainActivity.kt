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
            val bg=when(title){"美股"->"#EEF4FF";"债基"->"#EEF8F2";else->if(main)"#E6F4F3" else "#F1FAF8"}
            val row=lane().apply{setBackgroundColor(color(bg));setPadding(dp(12),dp(7),dp(12),dp(7))}
            row.part(label(title,if(main)16 else 14,when(title){"美股"->"#285A9B";"债基"->"#117455";else->teal},main),1.9f)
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
                setBackgroundColor(color(when(type){"index"->"#ECF3FF";"bond"->"#EAF7F0";else->white}))
                addView(label(title,13,when(type){"index"->"#295994";"bond"->"#126545";else->"#734697"},true).apply{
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

    private fun reminders(){
        val prefs=Watch.settings(this)
        val on=Watch.enabled(this)
        val permission=if(Watch.allowed(this))"已允许" else "未允许"
        val mode=if(Watch.fast)"快速监测中" else if(on)"智能监测中" else "未开启"
        val body=column().apply{setPadding(dp(20),dp(8),dp(20),dp(10))}
        body.addView(label(mode+"  ·  通知"+permission,15,teal,true))
        body.addView(label("北京时间 17:00–24:00 仅查待公布基金，次日 08:00–09:00 补查。智能模式约 15 分钟一次，系统可能延后。",13,mute).apply{setPadding(0,dp(8),0,dp(10))})
        val enabled=CheckBox(this).apply{text="开启后台净值提醒";isChecked=on}
        val held=CheckBox(this).apply{text="仅监测已持仓基金";isChecked=prefs.getBoolean("held",false)}
        val amount=CheckBox(this).apply{text="通知中显示本次已确认收益金额";isChecked=prefs.getBoolean("amount",false)}
        val plans=CheckBox(this).apply{text="早间提醒今日定投计划";isChecked=prefs.getBoolean("plans",false)}
        for(box in listOf(enabled,held,amount,plans))body.addView(box,fill,wrap)
        body.addView(label(prefs.getString("last",null)?:"暂无检查记录",12,mute))
        body.addView(label(Watch.next(this),12,teal))
        body.addView(label("快速监测最多 5 小时，17:00 起约 10 分钟一次，19:00 起 3 分钟，22:30 起 5 分钟。结束后保留智能监测。",13,mute).apply{setPadding(0,dp(10),0,dp(8))})
        val dialog=AlertDialog.Builder(this).setTitle("正式净值提醒").setView(ScrollView(this).apply{addView(body)})
            .setNegativeButton("取消",null).setPositiveButton("保存",null).create()
        var asked=false
        fun applyConfig(fast:Boolean):Unit{
            val enable=enabled.isChecked||fast
            if(enable&&!Watch.allowed(this)){
                if(!asked&&Build.VERSION.SDK_INT>=33&&checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED){
                    asked=true
                    afterNotificationGrant={ if(dialog.isShowing)applyConfig(fast) }
                    requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS),3)
                    return
                }else startActivity(Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(android.provider.Settings.EXTRA_APP_PACKAGE,packageName))
                Toast.makeText(this,"允许通知后请再次点击保存或快速监测",Toast.LENGTH_LONG).show()
                return
            }
            if(fast&&Watch.minute()<1020){Toast.makeText(this,"请在北京时间 17:00 后开启快速监测",Toast.LENGTH_SHORT).show();return}
            try{
                Watch.current?.cancel()
                Watch.configure(this,enable)
                if(enable)prefs.edit().putBoolean("held",held.isChecked).putBoolean("amount",amount.isChecked).putBoolean("plans",plans.isChecked).remove("finished").apply()
                if(fast)startForegroundService(Intent(this,FastWatch::class.java))
                status.text=if(fast)"快速监测已请求启动" else if(enable)"已保存净值提醒设置" else "已关闭后台监测"
                dialog.dismiss()
            }catch(e:Exception){Toast.makeText(this,"系统未允许启动，请检查后台权限",Toast.LENGTH_LONG).show()}
        }
        body.addView(action(if(Watch.fast)"停止快速监测" else "开启今晚快速监测",false){
            if(Watch.fast){stopService(Intent(this,FastWatch::class.java));dialog.dismiss()}
            else applyConfig(true)
        },fill,wrap)
        dialog.show()
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener{applyConfig(false)}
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
    private fun preferences(){
        if(working)return
        val checkUpdate=appUpdates.menu
        val autoUpdate=appUpdates.autoMenu
        val options=if(paired)arrayOf("正式净值提醒","仅同步电脑数据",checkUpdate,autoUpdate,"重新扫码配对","手动输入配对码","解除配对并清空本机数据")
            else arrayOf("扫描配对码","手动输入配对码",checkUpdate,autoUpdate)
        AlertDialog.Builder(this).setTitle("设置").setItems(options){_,i->
            when(options[i]){
                checkUpdate->appUpdates.manual()
                autoUpdate->appUpdates.toggle()
                "正式净值提醒"->reminders()
                "仅同步电脑数据"->runTask(false)
                "手动输入配对码"->paste()
                "解除配对并清空本机数据"->AlertDialog.Builder(this).setMessage("清除本机配对和缓存？电脑及云端不受影响。")
                    .setNegativeButton("取消",null).setPositiveButton("清除"){_,_->Watch.configure(this,false);worker.execute{vault.clear()};welcome();status.text="已清除本机数据"}.show()
                else->scan()
            }
        }.show()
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
        @JavascriptInterface fun mode()="null"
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
                    if(previous=="null")parts.add("bulletin" to "{}")
                    vault.store(*parts.toTypedArray())
                    if(load||!panel.optBoolean("samePortfolio"))Watch.settings(this@MainActivity).edit().remove("finished").apply()
                    val info=when{
                        panel.optJSONArray("funds")?.length()==0->"暂无基金，请在电脑添加并上传"
                        count==0->"同步完成 · 点此设置净值提醒"
                        failed>0->"共 "+count+" 只，"+failed+" 只刷新失败，详情见基金对比"
                        else->"刷新完成 · 共 "+count+" 只"
                    }
                    ui(token){if(previous=="null")Watch.manager(this@MainActivity).cancel(Watch.NEWS);render(panel);done(if(warning.isEmpty())info else warning+"，使用本地持仓 · "+if(load)info else "保留缓存")}
                }catch(e:Exception){ui(token){done("未能保存本次数据，请检查手机存储空间")}}
            }
        }
    }
    private fun done(msg:String){
        navigation.alpha=1f
        Watch.foreground=false;working=false;handler.removeCallbacksAndMessages(null);engine?.destroy();engine=null
        settings.isEnabled=true;update.isEnabled=true;update.text=if(paired)"刷新数据" else "配对电脑";status.text=msg
    }
    override fun onStop(){Watch.listener=null;awayAt=SystemClock.elapsedRealtime();super.onStop()}
    override fun onStart(){
        super.onStart()
        appUpdates.onStart()
        Watch.listener={panel->if(!working&&paired&&!isDestroyed){render(panel);status.text=Watch.settings(this).getString("last","正式净值已检查")}}
        if(paired&&awayAt>0&&!working){
            if(SystemClock.elapsedRealtime()-awayAt>60000)runTask(false)
            else worker.execute{
                val cached=runCatching{vault.read("panel")?.let{JSONObject(it)}}.getOrNull()
                runOnUiThread{if(!working&&!isDestroyed&&paired&&cached!=null)render(cached)}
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
