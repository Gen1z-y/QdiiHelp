package cn.qdiihelp.mobile

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.io.*
import java.net.URL
import java.security.KeyStore
import java.util.zip.*
import javax.crypto.*
import javax.crypto.spec.*
import javax.net.ssl.HttpsURLConnection
import org.json.JSONObject

private fun InputStream.limited(limit:Int):ByteArray = use {
    val out=ByteArrayOutputStream()
    val buf=ByteArray(16384)
    while(true){
        val n=read(buf)
        if(n<0)break
        require(out.size()+n<=limit)
        out.write(buf,0,n)
    }
    out.toByteArray()
}

class Vault(context:Context) {
    private val db=context.openOrCreateDatabase("mobile.db",Context.MODE_PRIVATE,null)
    init { db.execSQL("CREATE TABLE IF NOT EXISTS cache (name TEXT, seq INTEGER, data BLOB, PRIMARY KEY(name,seq))") }
    private val secret:SecretKey by lazy {
        val ks=KeyStore.getInstance("AndroidKeyStore").apply{load(null)}
        ks.getKey("qdii-local",null) as? SecretKey ?: KeyGenerator.getInstance("AES","AndroidKeyStore").run {
            init(KeyGenParameterSpec.Builder("qdii-local",KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes("GCM").setEncryptionPaddings("NoPadding").setKeySize(256).build())
            generateKey()
        }
    }
    @Synchronized fun store(vararg parts:Pair<String,String>){
        db.beginTransaction()
        try{
            for((name,text) in parts){
                val gzip=ByteArrayOutputStream()
                GZIPOutputStream(gzip).use{it.write(text.toByteArray())}
                val cipher=Cipher.getInstance("AES/GCM/NoPadding")
                cipher.init(Cipher.ENCRYPT_MODE,secret)
                cipher.updateAAD(name.toByteArray())
                val bytes=cipher.iv+cipher.doFinal(gzip.toByteArray())
                db.delete("cache","name=?",arrayOf(name))
                // Avoid overflowing the Android SQLite cursor window.
                for(i in bytes.indices step 262144)db.execSQL("INSERT INTO cache VALUES(?,?,?)",
                    arrayOf(name,i,bytes.copyOfRange(i,minOf(bytes.size,i+262144))))
            }
            db.setTransactionSuccessful()
        }finally{db.endTransaction()}
    }
    @Synchronized fun read(name:String):String?{
        val out=ByteArrayOutputStream()
        db.rawQuery("SELECT data FROM cache WHERE name=? ORDER BY seq",arrayOf(name)).use{
            while(it.moveToNext())out.write(it.getBlob(0))
        }
        if(out.size()==0)return null
        val bytes=out.toByteArray()
        val cipher=Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE,secret,GCMParameterSpec(128,bytes,0,12))
        cipher.updateAAD(name.toByteArray())
        return GZIPInputStream(cipher.doFinal(bytes,12,bytes.size-12).inputStream()).limited(32 shl 20).decodeToString()
    }
    @Synchronized fun clear(){db.delete("cache",null,null)}
    @Synchronized fun close(){db.close()}
}

private val hosts=setOf("api.fund.eastmoney.com","fundmobapi.eastmoney.com","fund.eastmoney.com",
    "fundf10.eastmoney.com","qt.gtimg.cn","searchapi.eastmoney.com","push2his.eastmoney.com",
    "web.ifzq.gtimg.cn","quotes.sina.cn","push2.eastmoney.com","fchart.stock.naver.com",
    "api.frankfurter.dev","www.chinamoney.com.cn","yield.chinabond.com.cn")

private fun open(url:URL)=(url.openConnection() as HttpsURLConnection).apply {
    connectTimeout=6000; readTimeout=11000
    instanceFollowRedirects=false; useCaches=false
    setRequestProperty("User-Agent","Mozilla/5.0 QdiiHelp/1.0")
}

fun quote(address:String,method:String):Pair<Int,String>{
    val url=URL(address)
    val sseSnapshot=url.host=="yunhq.sse.com.cn" && url.port==32042 &&
        url.path in setOf("/v1/sh1/snap/515450","/v1/sh1/snap/515480")
    require(url.protocol=="https" && url.userInfo==null && ((url.host in hosts && url.port==-1) || sseSnapshot))
    require(method=="GET" || (method=="POST" && url.host in setOf("www.chinamoney.com.cn","yield.chinabond.com.cn")))
    val c=open(url)
    try{
        c.requestMethod=method
        if(url.host.endsWith(".eastmoney.com"))c.setRequestProperty("Referer","https://fundf10.eastmoney.com/")
        val status=c.responseCode
        if(status!=200)return status to ""
        val encoding=if(url.host=="qt.gtimg.cn" && url.path.startsWith("/q=jj") &&
            c.contentType?.contains("charset=GBK",true)==true) charset("GBK") else Charsets.UTF_8
        return status to c.inputStream.limited(5 shl 20).toString(encoding)
    }finally{c.disconnect()}
}

class Pairing(val code:String){
    init {require(code.startsWith("QDS1.")&&code.length<=1800)}
    private val data=JSONObject(Base64.decode(code.substring(5),Base64.URL_SAFE).decodeToString())
    val account=data.getString("account")
    private val password=data.getString("password")
    private val key=Base64.decode(data.getString("key"),Base64.DEFAULT)
    private val id=data.getString("id")
    init {require(key.size==32 && id.matches(Regex("[a-f0-9]{32}")) && account.isNotBlank() && password.isNotBlank())}

    fun download():String{
        val c=open(URL("https://dav.jianguoyun.com/dav/QdiiHelp/QdiiHelp-"+id+".enc"))
        val bytes=try{
            c.setRequestProperty("Authorization","Basic "+Base64.encodeToString((account+":"+password).toByteArray(),Base64.NO_WRAP))
            when(val status=c.responseCode){
                200->c.inputStream.limited(25 shl 20)
                401,403->throw IOException("坚果云授权失效，请重新配对")
                404->throw IOException("未找到同步文件，请在新版电脑端立即上传")
                else->throw IOException("坚果云 HTTP "+status)
            }
        }finally{c.disconnect()}
        return unpack(bytes,key)
    }
}
