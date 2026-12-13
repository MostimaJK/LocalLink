# LocalLink 手机端预览

## 1.3.0 手机网页

从仓库根目录运行 Start-LocalLink.bat。在同一可信局域网内用手机浏览器扫描桌面端的临时分享码，按提示输入 PIN。房间有效时可以断线重连。临时网页与 Android 的设备直连是两条独立路径。网页依赖浏览器的文件夹选择、剪贴板和系统分享能力，无法使用时可手动选择文件或下载。图片放大显示的是预览图。请勿将临时分享地址公开至互联网。

## 1.3.0 Android 调试版

独立包 com.locallink.mobile，Android 8 及以上。Java 服务负责设备发现、HTTPS 收发及断点续传，系统 WebView 加载随包资源，与网页共用 desktop/src/browser-share/phone.css。原 mobile/android 和 Capacitor 项目保留，mobile:build:legacy 用于旧版。

在 Windows 的 PowerShell 7 下设置 JAVA_HOME 指向 JDK 21、ANDROID_HOME 指向含 platform 36 和 build-tools 36.0.0 的 SDK。在仓库根目录执行 npm.cmd run mobile:build。输出 artifacts/local-builds/LocalLink-1.3.0-debug.apk。调试密钥保存在用户目录的 .android/locallink-debug.p12，勿提交。正式分发需另行配置发布签名。

打开设备页，允许在同一局域网发现设备，或手动输入电脑地址。确认设备身份后再接收。扫码打开临时分享链接时会要求确认。传输期间保留前台服务通知。发送文件会在应用内暂存，请留足空间。接收文件保存在应用私有目录，需要长期保留时先导出再卸载。系统分享可从其他应用发起。相机用于扫码。

## 回归验证

在 desktop 目录安装依赖后执行

```powershell
node tests/browser-share.test.cjs
./node_modules/.bin/playwright.cmd test phone-web.spec.js transfer-workflow.spec.js -g "mobile web|home QR" --workers=1
```

在根目录使用 JDK 21 和 org.json 的 json.jar 测试 Android 传输层。下列命令使用临时测试证书，需先将 json.jar 放入当前目录或调整路径。

```powershell
$dir = New-Item -ItemType Directory -Path (Join-Path $env:TEMP ([guid]::NewGuid().ToString()))
keytool -genkeypair -storetype PKCS12 -keystore "$dir/probe.p12" -alias test -keyalg RSA -keysize 2048 -dname CN=LocalLink -validity 30 -storepass test-store -noprompt
javac -encoding UTF-8 -cp json.jar -d "$dir" mobile/locallink/java/Transport.java mobile/locallink/tests/Peer.java
node mobile/locallink/tests/interop.cjs "json.jar;$dir" "$dir/probe.p12"
```

发布前仍需真机检查 Wi-Fi 组播、相机扫码、不同厂商的锁屏及省电策略、iOS Safari 键盘与下载。模拟器端口映射只验证直连传输。
