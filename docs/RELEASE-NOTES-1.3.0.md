# LocalLink 1.3.0 · 跨设备传输

**Windows x64** · 安装版用 Setup，免安装版用 Portable。Windows 文件未签名。
**macOS** · Apple 芯片选 arm64，Intel 选 x64。DMG 内应用使用临时签名，未经 Apple 公证。
**手机** · 用手机浏览器扫描电脑端二维码，输入配对码即可传送。Android 客户端仍为[源码预览](https://github.com/MostimaJK/LocalLink/tree/v1.3.0/mobile/locallink)，本次不含正式 APK。

建议两台电脑都升级到 1.3.0 以使用断点续传。请在更新前完成正在进行的传输。可用 SHA256SUMS.txt 核对下载文件。

## What's new

Drag favorites to reorder them, queue files for offline devices, resume interrupted transfers and manage batches in the transfer center. Right-click a file to forward it or share a temporary LAN link. Mobile browsers have a redesigned pairing and transfer interface. Windows x64 peers with the new Rust module can negotiate BLAKE3. Other desktop transfers retain the SHA-256 path.

Windows binaries are unsigned. Both macOS builds are ad-hoc signed and not notarized. Android remains a source preview.

## 电脑间剪贴板

在两台电脑的设备详情中完成配对并互选共享对象。每台电脑同时选择一个对象。支持 HTTPS、证书身份匹配、声明桌面剪贴板能力的台式机或笔记本。手机浏览器与 Android 不参与。

- 纯文本与 PNG 二选一，优先 PNG。单条最多 8 MiB，PNG 最多 3200 万像素。复制富文本时只使用可用的图片或纯文本格式。
- 文件、文件夹不走自动同步。Windows 原生模块检测资源管理器文件列表，网页 URI 列表也会跳过。通过“复制路径”得到的普通文字仍会同步。
- 默认每 750 毫秒检查一次。首次读取建立基线，重复内容和刚收到的内容不会反复发回。连续复制很快时可能只同步最后一条。离线时不补发，剪贴板不进入文件队列。
- 本地历史与共享独立。历史默认关闭，开启后的默认上限为 200 条、7 天、累计 100 MiB，先达到的限制生效。“记录图片”仅控制本地历史。普通文本中的密码、验证码、密钥可能同步，请在复制敏感信息前关闭共享。

## 文件和设备

- 收藏在各自设备列表内置顶，拖动一个收藏到另一个收藏即可排序。附近列表只显示在线设备。
- 从全部设备或收藏中打开离线设备，选取文件或文件夹后点发送。支持具有有效证书指纹的设备。文件清单保存在本机，未复制文件内容。请保留原文件。单次离线选择最多 10000 个文件，最多 100 个等待任务。上线时需保持发送端运行，接收端依照原有规则确认。
- 任务中心可暂停、继续或取消排队任务，调整同时派发的设备数（默认 2，可选 1–4）。已开始的可续传发送批次另有暂停按钮，恢复时可能需要接收方再次确认。手动发送不计入队列并发设置。发送中的应用异常退出后，检查任务状态再继续。
- 支持续传的 HTTPS 设备间，至少 1 MiB 的文件可从保留的部分继续。双方均声明 BLAKE3 时使用 Rust 增量校验，其他桌面发送使用原有 SHA-256 路径。校验失败不发布最终文件。右键带摘要的记录可复制传输当时的校验值。临时下载与网页传输不使用此协商。
- 右键已完成的本地文件，选择临时分享链接。有效期为 5、15、60 分钟或 24 小时，下载次数为 1、3 或 10 次，默认启用六位访问码。下载开始即计次，访问码连续输错五次或达到次数上限会关闭链接。关闭弹窗后链接继续有效，重新打开同一文件的分享菜单可撤销。退出程序会停止分享。HTTP 需单独确认，访问码不提供链路加密，仅在可信局域网使用。

## 本地验证

在 desktop 目录运行 npm run build:native、npm run test:native、npm run test:130。Rust 组件使用 Cargo.lock 锁定依赖。完整手机端测试另需 Playwright WebKit 和 Edge。
