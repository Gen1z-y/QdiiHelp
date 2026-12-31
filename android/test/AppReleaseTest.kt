package cn.qdiihelp.mobile

import java.io.ByteArrayOutputStream
import java.net.URL
import java.util.concurrent.CancellationException

// Run on JDK 17 with org.json on the class path. No device, network or signing key needed.
fun main(){
    val hash="ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    fun release(v:String)="""
        {"tag_name":"android-v$v","draft":false,"prerelease":false,"body":"### 更新日志\n\n- 优化显示\n\nSHA-256  $hash",
         "assets":[{"id":100,"name":"QdiiHelp.apk","size":3,"state":"uploaded","digest":"sha256:$hash",
         "browser_download_url":"https://github.com/Gen1z-y/QdiiHelp/releases/download/android-v$v/QdiiHelp.apk"}]}
    """
    val current=release("1.1.10")
    val ignored=listOf(release("8.0.0").replace("draft\":false","draft\":true"),
        release("9.0.0").replace("prerelease\":false","prerelease\":true"),
        release("2.0.0-beta"),release("4.0.0").replace("android-v","pc-v"))
    val result=latestAndroid((ignored+listOf(current,release("1.1.9"))).joinToString(",","[","]"))
    check(result.version=="1.1.10" && result.newerThan("1.1.9"))
    check(!result.newerThan("1.2.0") && !result.newerThan("1.1.10"))
    check(result.notes=="### 更新日志\n\n- 优化显示" && !result.notes.contains(hash))
    for(bad in listOf(current.replace("Gen1z-y","other"),current.replace(hash,"0"),
        current.replace("uploaded","new"),current.replace("QdiiHelp.apk","other.apk"),
        current.replace("size\":3","size\":0"),current.replace("size\":3","size\":999999999"))){
        check(runCatching{latestAndroid("[$bad]")}.isFailure)
    }
    check(allowedAsset(URL("https://release-assets.githubusercontent.com/x?sig=example")))
    for(url in listOf("http://github.com/x","https://github.com.invalid/x","https://github.com@evil.invalid/x",
        "https://github.com:8443/x","https://127.0.0.1/x"))check(!allowedAsset(URL(url)))
    val out=ByteArrayOutputStream()
    var percent=0
    result.copyVerified("abc".byteInputStream(),out,{false}){percent=it}
    check(out.toString()=="abc" && percent==100)
    for(text in listOf("ab","abd","abcd")){
        check(runCatching{result.copyVerified(text.byteInputStream(),out,{false}){}}.isFailure)
    }
    check(runCatching{result.copyVerified("abc".byteInputStream(),out,{true}){}}.exceptionOrNull() is CancellationException)
    val previous=ApkIdentity("cn.qdiihelp.mobile","1.1.9",10,setOf("A"))
    val next=previous.copy(version="1.1.10",code=11)
    check(result.accepts(previous,next))
    for(invalid in listOf(next.copy(name="com.other"),next.copy(version="1.2.0"),next.copy(code=10),
        next.copy(code=8),next.copy(signers=setOf("B")),next.copy(signers=emptySet()))){
        check(!result.accepts(previous,invalid))
    }
    println("更新规则、来源、版本、校验、取消及安装条件全部通过")
}
