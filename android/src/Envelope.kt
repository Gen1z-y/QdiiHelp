package cn.qdiihelp.mobile

import java.util.zip.GZIPInputStream
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

fun unpack(bytes:ByteArray,key:ByteArray):String{
    require(bytes.size>32 && bytes.copyOfRange(0,4).decodeToString()=="QDS1")
    val cipher=Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE,SecretKeySpec(key,"AES"),GCMParameterSpec(128,bytes,4,12))
    cipher.updateAAD(bytes,0,4)
    val compressed=cipher.doFinal(bytes,16,bytes.size-16)
    return GZIPInputStream(compressed.inputStream()).use { stream->
        val out=java.io.ByteArrayOutputStream()
        val buf=ByteArray(16384)
        while(true){
            val n=stream.read(buf)
            if(n<0)break
            require(out.size()+n<=24 shl 20)
            out.write(buf,0,n)
        }
        out.toByteArray().decodeToString()
    }
}
