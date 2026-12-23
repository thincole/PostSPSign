param(
  [string]$MasterIp = '192.168.1.81',
  [switch]$BuildOnly
)
$ErrorActionPreference = 'Continue'

$root = $PSScriptRoot
$spDir = Split-Path -Parent (Split-Path -Parent $root)
$sdk = "$env:LOCALAPPDATA\Android\Sdk"
$bt = "$sdk\build-tools\34.0.0"
$androidJar = "$sdk\platforms\android-34\android.jar"
$jbr = "C:\Program Files\Android\Android Studio\jbr\bin"

$aapt2 = "$bt\aapt2.exe"
$d8 = if (Test-Path "$sdk\build-tools\36.0.0\d8.bat") { "$sdk\build-tools\36.0.0\d8.bat" } else { "$bt\d8.bat" }
$zipalign = "$bt\zipalign.exe"
$apksigner = "$bt\apksigner.bat"
$javac = "$jbr\javac.exe"
$jarExe = "$jbr\jar.exe"
$keytool = "$jbr\keytool.exe"
$env:JAVA_HOME = "C:\Program Files\Android\Android Studio\jbr"

$build = "$root\build"
if (Test-Path $build) { Remove-Item -Recurse -Force $build }
New-Item -ItemType Directory -Force -Path "$build\gen","$build\classes","$build\dex" | Out-Null

Write-Host "[1/6] aapt2 compile resources..."
& $aapt2 compile --dir "$root\res" -o "$build\res.zip"
if ($LASTEXITCODE -ne 0) { throw "aapt2 compile failed" }

Write-Host "[2/6] aapt2 link manifest & R.java..."
& $aapt2 link -o "$build\unsigned.apk" -I $androidJar --manifest "$root\AndroidManifest.xml" --java "$build\gen" --min-sdk-version 28 --target-sdk-version 34 "$build\res.zip"
if ($LASTEXITCODE -ne 0) { throw "aapt2 link failed" }

Write-Host "[3/6] javac compile sources..."
$javaFiles = @(Get-ChildItem "$build\gen" -Recurse -Filter "*.java" | ForEach-Object { $_.FullName }) + @(Get-ChildItem "$root\src" -Recurse -Filter "*.java" | ForEach-Object { $_.FullName })
& $javac -source 8 -target 8 -Xlint:-options -encoding UTF-8 -classpath $androidJar -d "$build\classes" @javaFiles
if ($LASTEXITCODE -ne 0) { throw "javac failed" }

Write-Host "[4/6] d8 convert classes -> classes.dex..."
& $jarExe cf "$build\classes.jar" -C "$build\classes" .
if ($LASTEXITCODE -ne 0) { throw "jar cf classes.jar failed" }
& $d8 --release --lib $androidJar --min-api 28 --output "$build\dex" "$build\classes.jar"
if ($LASTEXITCODE -ne 0) { throw "d8 failed" }

Write-Host "[5/6] Pack classes.dex + zipalign..."
& $jarExe uf "$build\unsigned.apk" -C "$build\dex" classes.dex
if ($LASTEXITCODE -ne 0) { throw "jar uf failed" }
& $zipalign -f -p 4 "$build\unsigned.apk" "$build\aligned.apk"
if ($LASTEXITCODE -ne 0) { throw "zipalign failed" }

Write-Host "[6/6] Sign & verify APK..."
$ks = "$root\phonesign-widget.keystore"
if (-not (Test-Path $ks)) {
  & $keytool -genkeypair -v -keystore $ks -storepass phonesign2026 -keypass phonesign2026 -alias psign -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=PhoneSign, OU=Master, O=APTM, L=VN, C=VN" 2>&1 | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "keytool failed" }
}
$outApk = "$build\PhoneSignWidget.apk"
& $apksigner sign --ks $ks --ks-pass pass:phonesign2026 --key-pass pass:phonesign2026 --out $outApk "$build\aligned.apk"
if ($LASTEXITCODE -ne 0) { throw "apksigner sign failed" }
& $apksigner verify $outApk
if ($LASTEXITCODE -ne 0) { throw "apksigner verify failed" }

$sz = [math]::Round((Get-Item $outApk).Length / 1KB, 1)
Write-Host "BUILD OK: $outApk ($sz KB)"

if ($BuildOnly) { exit 0 }

$adb = "$spDir\bin\platform-tools\adb.exe"
$env:ADB_VENDOR_KEYS = "$spDir\bin\phonesign-adb\home\.android\adbkey;$env:USERPROFILE\.android\adbkey"
$target = "${MasterIp}:5555"

Write-Host "Installing onto Master ($target)..."
try {
  & $adb -P 5042 start-server | Out-Null
  & $adb -P 5042 connect $target
  & $adb -P 5042 -s $target install -r -g $outApk
  if ($LASTEXITCODE -ne 0) { throw "adb install failed" }
  & $adb -P 5042 -s $target shell "su -c 'dumpsys deviceidle whitelist +com.aptm.phonesignwidget'"
  & $adb -P 5042 -s $target shell "am broadcast -n com.aptm.phonesignwidget/.PhoneSignWidgetProvider -a com.aptm.phonesignwidget.ACTION_REFRESH"
  Write-Host "INSTALL_OK"
} finally {
  & $adb -P 5042 kill-server 2>&1 | Out-Null
}
