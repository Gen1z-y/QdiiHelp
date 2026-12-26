param(
    [string]$Tools="$PSScriptRoot\..\tools",
    [string]$KotlinLib=(Get-Item "$env:USERPROFILE\.gradle\wrapper\dists\gradle-9.2.1-bin\*\gradle-9.2.1\lib" | Select-Object -First 1).FullName,
    [string]$SigningDir="$PSScriptRoot\..\config\android-signing"
)
$ErrorActionPreference='Stop'
function Assert-BuildResult { if ($LASTEXITCODE -ne 0) { throw "Android 构建失败 $LASTEXITCODE" } }
Push-Location $PSScriptRoot
try {
    $bt="$Tools\android-15"
    $sdk="$Tools\android-35\android.jar"
    $std="$KotlinLib\kotlin-stdlib-2.2.20.jar"
    $zxing="$Tools\zxing.jar"
    if ((Get-FileHash $zxing).Hash -ne '8D8064C1636FDAEF7189DD9055C7D59950A8940A12F2293956446EC3C109FD82') { throw 'ZXing 文件校验失败' }
    node bundle.mjs
    Assert-BuildResult
    $kt=(Get-ChildItem src\*.kt).FullName
    java -cp "$KotlinLib\*" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -no-stdlib -no-reflect -jvm-target 1.8 -cp "$sdk;$std;$zxing" -d out\app.jar $kt
    Assert-BuildResult
    & "$bt\aapt2.exe" compile --dir res -o out\res.zip
    Assert-BuildResult
    & "$bt\aapt2.exe" link -I $sdk --manifest AndroidManifest.xml -A out\assets -o out\unsigned.apk out\res.zip
    Assert-BuildResult
    if ((Get-FileHash "$Tools\r8.jar").Hash -ne '7712EDBAE6A71F35937FFC1BD5F4C202919EF2A5E58D3C3544015A868A3CF457') {throw 'D8 校验失败'}
    java -cp "$Tools\r8.jar" com.android.tools.r8.D8 --min-api 26 --lib $sdk --output out out\app.jar $std $zxing
    Assert-BuildResult
    jar uf out\unsigned.apk -C out classes.dex
    Assert-BuildResult
    & "$bt\zipalign.exe" -p -f 4 out\unsigned.apk out\aligned.apk
    Assert-BuildResult
    $file=Join-Path $SigningDir qdii.p12
    $pass=Join-Path $SigningDir sign.local
    if (!(Test-Path $file)) {
        if (Test-Path $pass) { throw '缺少原签名文件，请检查签名目录' }
        $null=New-Item -ItemType Directory -Force $SigningDir
        $bytes=New-Object byte[] 32
        [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
        [IO.File]::WriteAllText($pass,[Convert]::ToBase64String($bytes))
        keytool -genkeypair -keystore $file -alias mobile -storetype PKCS12 -storepass:file $pass -dname 'CN=QdiiHelp Personal' -keyalg RSA -keysize 3072 -validity 10000
        Assert-BuildResult
    }
    java -jar "$bt\lib\apksigner.jar" sign --ks $file --ks-pass "file:$pass" --out out\QdiiHelp.apk out\aligned.apk
    Assert-BuildResult
    java -jar "$bt\lib\apksigner.jar" verify --verbose out\QdiiHelp.apk
    Assert-BuildResult
    Get-FileHash out\QdiiHelp.apk
} finally {
    Pop-Location
}
