# Windows, JDK 21, Android SDK platform 36 and build-tools 36.0.0.
$ErrorActionPreference = 'Stop'
$env:Path="$env:JAVA_HOME\bin;$env:Path"
$tools=Join-Path $env:ANDROID_HOME 'build-tools/36.0.0'
$android=Join-Path $env:ANDROID_HOME 'platforms/android-36/android.jar'
$work=Join-Path ([IO.Path]::GetTempPath()) ('locallink-apk-'+[guid]::NewGuid())
$target=Join-Path $PSScriptRoot '../../artifacts/local-builds'
New-Item -ItemType Directory -Force "$work/assets","$work/generated","$work/dex","$work/classes",$target | Out-Null
function Assert-ToolSucceeded {if($LASTEXITCODE -ne 0){throw "Build step failed with code $LASTEXITCODE"}}
Push-Location $PSScriptRoot
try {
 Copy-Item web/* "$work/assets"
 Copy-Item ../../desktop/src/browser-share/phone.css,../src/lib/jsqr.min.js,../src/lib/lucide.min.js "$work/assets"
 Copy-Item -Recurse res "$work/res"
 Copy-Item ../../desktop/src/icons/app/locallink.png "$work/res/drawable/locallink.png"
 & "$tools/aapt2.exe" compile --dir "$work/res" -o "$work/res.zip"
 Assert-ToolSucceeded
 & "$tools/aapt2.exe" link -o "$work/app.apk" --manifest AndroidManifest.xml -I $android --java "$work/generated" -A "$work/assets" "$work/res.zip"
 Assert-ToolSucceeded
 $sources=(Get-ChildItem java,"$work/generated" -Recurse -Filter '*.java').FullName
 & javac -encoding UTF-8 -Xlint:-options --release 8 -cp $android -d "$work/classes" $sources
 Assert-ToolSucceeded
 & jar cf "$work/code.jar" -C "$work/classes" .
 Assert-ToolSucceeded
 & java -cp "$tools/lib/d8.jar" com.android.tools.r8.D8 --min-api 26 --lib $android --output "$work/dex" "$work/code.jar"
 Assert-ToolSucceeded
 & jar uf "$work/app.apk" -C "$work/dex" classes.dex
 Assert-ToolSucceeded
 & "$tools/zipalign.exe" -p 4 "$work/app.apk" "$work/aligned.apk"
 Assert-ToolSucceeded
 $ks=Join-Path $HOME '.android/locallink-debug.p12'
 if(!(Test-Path $ks)){
   New-Item -ItemType Directory -Force (Split-Path $ks) | Out-Null
   & keytool -genkeypair -alias locallink -keystore $ks -storetype PKCS12 -storepass android -keyalg RSA -keysize 2048 -validity 3650 -dname 'CN=LocalLink Debug' -noprompt
   Assert-ToolSucceeded
 }
 $apk=Join-Path $target 'LocalLink-1.3.0-debug.apk'
 & java -jar "$tools/lib/apksigner.jar" sign --ks $ks --ks-pass pass:android --out $apk "$work/aligned.apk"
 Assert-ToolSucceeded
 & java -jar "$tools/lib/apksigner.jar" verify --verbose $apk
 Assert-ToolSucceeded
 Get-Item $apk | Select-Object FullName,Length
} finally {Pop-Location}
