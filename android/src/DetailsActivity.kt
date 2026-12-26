package cn.qdiihelp.mobile

import android.app.Activity
import android.os.*
import android.view.*
import android.webkit.*
import java.util.concurrent.Executors
import org.json.JSONObject

// A local, read-only view of the last completed refresh. The bridge exposes
// no pairing credentials and can write only the public NAV history cache.
class DetailsActivity: Activity(){
    private lateinit var vault:Vault
    private lateinit var web:WebView
    private val requests=Executors.newFixedThreadPool(4)
    private val codePattern=Regex("[0-9]{6}")
    private inner class Details {
        @JavascriptInterface fun plans()=intent.getBooleanExtra("plans",false)
        @JavascriptInterface fun portfolio()=intent.getBooleanExtra("portfolio",false)
        @JavascriptInterface fun panel()=vault.read("panel")
        @JavascriptInterface fun state()=vault.read("state")
        @JavascriptInterface fun read(code:String)=if(codePattern.matches(code))vault.read("nav-"+code) else null
        @JavascriptInterface fun save(code:String,data:String){
            if(codePattern.matches(code)&&data.length<8000000)vault.store("nav-"+code to data)
        }
        @JavascriptInterface fun close()=runOnUiThread{finish()}
        @JavascriptInterface fun request(id:Int,address:String,method:String){
            if(isDestroyed)return
            requests.execute{
                val (status,body)=runCatching{
                    require(method=="GET")
                    quote(address,method)
                }.getOrDefault(0 to "")
                runOnUiThread{
                    if(!isDestroyed&&!isFinishing)web.evaluateJavascript("reply("+id+","+status+","+JSONObject.quote(body)+")",null)
                }
            }
        }
    }
    override fun onCreate(state:Bundle?){
        super.onCreate(state)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        window.decorView.systemUiVisibility=View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
        vault=Vault(this)
        val html=assets.open("details.html").bufferedReader().use{it.readText()}
        web=WebView(this).apply{
            webViewClient=object:WebViewClient(){
                override fun shouldOverrideUrlLoading(view:WebView,request:WebResourceRequest)=true
                override fun onRenderProcessGone(view:WebView,detail:RenderProcessGoneDetail):Boolean{
                    finish()
                    return true
                }
            }
            settings.javaScriptEnabled=true
            settings.allowFileAccess=false
            settings.allowContentAccess=false
            settings.blockNetworkLoads=true
            addJavascriptInterface(Details(),"Native")
            loadDataWithBaseURL("https://qdii.invalid/",html,"text/html","UTF-8",null)
        }
        val frame=android.widget.FrameLayout(this)
        frame.setOnApplyWindowInsetsListener{v,i->
            if(Build.VERSION.SDK_INT>=30){
                val safe=i.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime())
                v.setPadding(safe.left,safe.top,safe.right,safe.bottom)
            }else v.setPadding(i.systemWindowInsetLeft,i.systemWindowInsetTop,i.systemWindowInsetRight,i.systemWindowInsetBottom)
            i
        }
        frame.addView(web)
        setContentView(frame)
    }
    override fun onDestroy(){
        (web.parent as? ViewGroup)?.removeView(web)
        web.destroy()
        requests.shutdownNow()
        vault.close()
        super.onDestroy()
    }
}
