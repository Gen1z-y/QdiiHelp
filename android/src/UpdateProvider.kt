package cn.qdiihelp.mobile

import android.content.*
import android.content.pm.*
import android.database.MatrixCursor
import android.net.Uri
import android.os.*
import android.provider.OpenableColumns
import java.io.File
import java.io.FileNotFoundException

internal fun Context.updateFolder()=File(cacheDir,"updates")
internal fun AppRelease.file(context:Context)=File(context.updateFolder(),"$digest.apk")
private fun fileUri(context:Context,file:File)=Uri.Builder().scheme("content")
    .authority(context.packageName+".updates").appendPath(file.name).build()

@Suppress("DEPRECATION")
internal fun Context.verifyPackage(release:AppRelease,file:File){
    val modern=Build.VERSION.SDK_INT>=28
    val flags=if(modern)PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES
    fun identity(info:PackageInfo):ApkIdentity{
        val certs=if(modern)info.signingInfo?.apkContentsSigners else info.signatures
        val code=if(modern)info.longVersionCode else info.versionCode.toLong()
        return ApkIdentity(info.packageName,info.versionName.orEmpty(),code,
            certs.orEmpty().map{it.toCharsString()}.toSet())
    }
    val current=packageManager.getPackageInfo(packageName,flags)
    val candidate=requireNotNull(packageManager.getPackageArchiveInfo(file.path,flags))
    require(release.accepts(identity(current),identity(candidate)))
}

internal fun Context.installIntent(file:File)=Intent(Intent.ACTION_VIEW)
    .setDataAndType(fileUri(this,file),"application/vnd.android.package-archive")
    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)

// Only the installer granted this exact URI can read a completed cache file.
class UpdateProvider:ContentProvider(){
    override fun onCreate()=true
    private fun resolve(uri:Uri):File{
        val app=requireNotNull(context)
        val name=uri.lastPathSegment.orEmpty()
        if(!Regex("[0-9a-f]{64}[.]apk").matches(name))throw FileNotFoundException()
        val file=File(app.updateFolder(),name)
        if(uri!=fileUri(app,file)||!file.isFile)throw FileNotFoundException()
        return file
    }
    override fun getType(uri:Uri)="application/vnd.android.package-archive"
    override fun openFile(uri:Uri,mode:String):ParcelFileDescriptor{
        if(mode!="r")throw FileNotFoundException()
        return ParcelFileDescriptor.open(resolve(uri),ParcelFileDescriptor.MODE_READ_ONLY)
    }
    override fun query(uri:Uri,projection:Array<out String>?,selection:String?,args:Array<out String>?,order:String?):MatrixCursor{
        val file=resolve(uri)
        val names=listOf(OpenableColumns.DISPLAY_NAME,OpenableColumns.SIZE)
        val columns=projection?.filter{it in names} ?: names
        return MatrixCursor(columns.toTypedArray()).apply{
            addRow(columns.map{if(it==OpenableColumns.SIZE)file.length() else "QdiiHelp.apk"})
        }
    }
    override fun insert(uri:Uri,values:ContentValues?):Uri=throw UnsupportedOperationException()
    override fun delete(uri:Uri,selection:String?,args:Array<out String>?):Int=throw UnsupportedOperationException()
    override fun update(uri:Uri,values:ContentValues?,selection:String?,args:Array<out String>?):Int=throw UnsupportedOperationException()
}
