@file:Suppress("DEPRECATION")
package cn.qdiihelp.mobile

import android.app.Activity
import android.content.Intent
import android.hardware.Camera
import android.os.Bundle
import android.view.*
import android.widget.*
import com.google.zxing.*
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader

class ScanActivity: Activity(),SurfaceHolder.Callback {
    private var camera:Camera?=null
    private lateinit var preview:SurfaceView
    private var last=0L
    override fun onCreate(state:Bundle?){
        super.onCreate(state)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        preview=SurfaceView(this)
        preview.holder.addCallback(this)
        val frame=FrameLayout(this)
        frame.addView(preview)
        val prompt=TextView(this).apply{
            text="将电脑上的配对二维码放在画面中央";textSize=16f
            setTextColor(-1);gravity=Gravity.CENTER;setBackgroundColor(0x99000000.toInt())
            setPadding(10,80,10,40)
        }
        frame.addView(prompt,FrameLayout.LayoutParams(-1,-2,Gravity.TOP))
        setContentView(frame)
    }
    override fun surfaceCreated(holder:SurfaceHolder){start(holder)}
    override fun surfaceChanged(holder:SurfaceHolder,format:Int,width:Int,height:Int){}
    override fun surfaceDestroyed(holder:SurfaceHolder){stop()}
    override fun onPause(){stop();super.onPause()}
    override fun onResume(){super.onResume();if(preview.holder.surface.isValid)start(preview.holder)}
    private fun stop(){camera?.apply{setPreviewCallback(null);stopPreview();release()};camera=null}
    private fun start(holder:SurfaceHolder){
        if(camera!=null||isFinishing)return
        try{
            val c=Camera.open();camera=c
            val p=c.parameters
            val size=p.supportedPreviewSizes.minByOrNull{kotlin.math.abs(it.width-1280)}!!
            p.setPreviewSize(size.width,size.height)
            if(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE in p.supportedFocusModes)p.focusMode=Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE
            c.parameters=p;c.setDisplayOrientation(90);c.setPreviewDisplay(holder)
            c.setPreviewCallback{bytes,_->
                val now=android.os.SystemClock.elapsedRealtime()
                if(bytes!=null&&now-last>220&&!isFinishing){
                    last=now
                    val result=runCatching{
                        val y=PlanarYUVLuminanceSource(bytes,size.width,size.height,0,0,size.width,size.height,false)
                        QRCodeReader().decode(BinaryBitmap(HybridBinarizer(y))).text
                    }.getOrNull()
                    if(result?.startsWith("QDS1.")==true){
                        setResult(RESULT_OK,Intent().putExtra("code",result));finish()
                    }
                }
            }
            c.startPreview()
        }catch(e:Exception){
            Toast.makeText(this,"相机不可用，请手动输入配对码",Toast.LENGTH_LONG).show();finish()
        }
    }
}
