package cn.qdiihelp.mobile

import org.json.JSONArray
import java.io.*
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.CancellationException
import javax.net.ssl.HttpsURLConnection

private const val repo="Gen1z-y/QdiiHelp"
const val releasePage="https://github.com/$repo/releases"
private val versionPattern=Regex("""\d{1,6}\.\d{1,6}\.\d{1,6}""")
private fun rank(v:String):Long{
    require(versionPattern.matches(v))
    return v.split('.').fold(0L){n,s->n*1000000+s.toLong()}
}

data class ApkIdentity(val name:String,val version:String,val code:Long,val signers:Set<String>)

data class AppRelease(val version:String,val size:Long,val digest:String,val notes:String,val assetId:Long){
    val address get()="$releasePage/download/android-v$version/QdiiHelp.apk"
    fun newerThan(current:String)=rank(version)>rank(current)
    fun accepts(installed:ApkIdentity,apk:ApkIdentity)=
        apk.name==installed.name && apk.version==version && newerThan(installed.version) &&
        apk.code>installed.code && installed.signers.isNotEmpty() && apk.signers==installed.signers

    fun copyVerified(input:InputStream,out:OutputStream?,cancelled:()->Boolean,progress:(Int)->Unit){
        val hash=MessageDigest.getInstance("SHA-256")
        val buf=ByteArray(32768)
        var count=0L
        var percent=-1
        while(true){
            if(cancelled())throw CancellationException()
            val n=input.read(buf)
            if(n<0)break
            count+=n
            require(count<=size)
            hash.update(buf,0,n)
            out?.write(buf,0,n)
            val value=(count*100/size).toInt()
            if(value!=percent){percent=value;progress(value)}
        }
        require(count==size && hash.digest().joinToString(""){"%02x".format(it)}==digest)
    }
}

// Only accept stable Android tags and the exact asset path under this repository.
fun latestAndroid(json:String):AppRelease{
    val list=JSONArray(json)
    val item=(0 until list.length()).map{list.getJSONObject(it)}.filter{
        val tag=it.optString("tag_name")
        !it.optBoolean("draft",true) && !it.optBoolean("prerelease",true) &&
            tag.startsWith("android-v") && versionPattern.matches(tag.removePrefix("android-v"))
    }.maxByOrNull{rank(it.getString("tag_name").removePrefix("android-v"))} ?: error("未找到安卓正式版")
    val version=item.getString("tag_name").removePrefix("android-v")
    val assets=item.getJSONArray("assets")
    val asset=(0 until assets.length()).map{assets.getJSONObject(it)}.single{
        it.optString("name")=="QdiiHelp.apk" && it.optString("state")=="uploaded"
    }
    val size=asset.getLong("size")
    val hash=asset.getString("digest")
    require(size in 1..67108864L && Regex("sha256:[0-9a-f]{64}").matches(hash))
    val notes=if(item.isNull("body"))"" else item.getString("body").lineSequence()
        .filterNot{it.trimStart().startsWith("SHA-256",true)}
        .map{it.trim().trimStart('#').trim().replaceFirst(Regex("^[-*] "),"• ")}
        .joinToString("\n").trim().take(4000)
    val id=asset.getLong("id")
    require(id>0)
    val release=AppRelease(version,size,hash.substringAfter(':'),notes,id)
    require(asset.getString("browser_download_url")==release.address)
    return release
}

fun allowedAsset(url:URL)=url.protocol=="https" && url.userInfo==null &&
    url.port in listOf(-1,443) && url.host in setOf("github.com","release-assets.githubusercontent.com","objects.githubusercontent.com")

// Never forward credentials or share a connection with the portfolio sync client.
class UpdateRequest {
    @Volatile var cancelled=false
        private set
    @Volatile private var active:HttpsURLConnection?=null
    fun cancel(){
        cancelled=true
        val connection=active ?: return
        Thread{runCatching{connection.disconnect()}}.start()
    }
    private fun <T> read(address:String,asset:Boolean,block:(InputStream)->T):T{
        var url=URL(address)
        repeat(4){
            if(cancelled)throw CancellationException()
            if(asset && (it>0 || url.host!="api.github.com"))require(allowedAsset(url))
            val c=url.openConnection() as HttpsURLConnection
            active=c
            try{
                c.instanceFollowRedirects=false
                c.useCaches=false
                c.connectTimeout=8000
                c.readTimeout=15000
                c.setRequestProperty("User-Agent","QdiiHelp-Android")
                c.setRequestProperty("Accept",if(asset)"application/octet-stream" else "application/vnd.github+json")
                if(cancelled)throw CancellationException()
                val status=c.responseCode
                if(asset && status in listOf(301,302,303,307,308)){
                    url=URL(url,c.getHeaderField("Location") ?: throw IOException())
                }else{
                    if(status!=200)throw IOException("HTTP $status")
                    return c.inputStream.use(block)
                }
            }finally{active=null;c.disconnect()}
        }
        throw IOException("重定向次数过多")
    }
    fun latest()=read("https://api.github.com/repos/$repo/releases?per_page=20",false){input->
        val out=ByteArrayOutputStream()
        val buf=ByteArray(8192)
        while(true){
            if(cancelled)throw CancellationException()
            val n=input.read(buf)
            if(n<0)break
            require(out.size()+n<=1048576)
            out.write(buf,0,n)
        }
        latestAndroid(out.toString("UTF-8"))
    }
    fun download(release:AppRelease,file:File,progress:(Int)->Unit){
        fun fetch(url:String)=read(url,true){input->
            file.outputStream().use{release.copyVerified(input,it,{cancelled},progress)}
        }
        try{
            fetch("https://api.github.com/repos/$repo/releases/assets/"+release.assetId)
        }catch(e:IOException){
            if(cancelled)throw CancellationException()
            fetch(release.address)
        }
    }
}
