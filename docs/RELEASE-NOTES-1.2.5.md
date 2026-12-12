# LocalLink 1.2.5

2026-12-13 · Electron 45.4.1 · 基线 v1.2.3 · 以下性能数据来自早期 Windows x64 测试构建，最终包大小以发布附件为准。macOS 使用 Node 传输路径。跳过 1.2.4。移动端版本独立，未修改。

## 安装与回退

安装包为 LocalLink-Setup-1.2.5.exe，便携包为 LocalLink-1.2.5-Portable.exe。两者均包含 transfer-win32-x64.node。对照 SHA256SUMS.txt 核对文件。Windows 包内附 resources/licenses/RUST-NOTICES.txt。便携版采用 7z 压缩，启动时需解包，未测量冷启动差异。

默认在包含绑定的 Windows x64 上启用 Rust。设置 LOCALLINK_NATIVE_TRANSFER=0 后重新启动可使用 Node 路径。LOCALLINK_NATIVE_UPLOAD=0 只停用 Rust 上传读取。LOCALLINK_NATIVE_STREAM=1 仅供测试逐块摘要，默认关闭。原生模块加载失败会退回 Node。传输过程中发生文件错误时按失败处理，防止重复发送。没有修改用户数据库结构。

## 实际集成边界

- 对端声明 streamDigest 时，Rust 在工作线程按需读取最多 256 KiB 并增量计算 SHA-256。JS 异步生成器交给限速流和原有 HTTPS 请求，EOF 后写入摘要尾部。初始长度不符、截断、末尾长度或修改时间变化会导致失败。取消或管道结束时关闭句柄。旧端走 Rust 预哈希和原有上传流程。
- 保留 HTTPS 证书指纹校验、接收授权、任务队列、进度、收件临时文件、校验后提交、历史和重试。不同设备可并发，同一设备维持单批次约束。接收端默认使用现有 Node 流。逐块跨语言调用未表现出稳定优势。
- 旧 TCP 协议复用文件句柄，分块发送前在 16 条待写消息处等待，限制旧路径进度回调。聊天附件优先使用原生 Base64，缺少 API 时按三字节对齐编码。聊天旧路径仍可能将整个附件读入内存。
- 保留 UDP 发现、移动端、文件夹打包与现有协议。未将实验 TCP 流用于生产流量。独立 Rust 分帧、磁盘接收、前缀摘要续传测试不代表已部署新协议。HTTPS 没有新增任意暂停或跨重启按字节续传，新旧端继续沿用原有取消、重试和收据机制。若增加长时间暂停需双方协商超时及恢复检查点，不能直接停止读取。
- Windows 之外继续使用 Node 回退。未验证 macOS、Linux、Android 实机及跨物理设备网络。

## 性能记录

Windows x64，本机 Node 24.19，两个 HTTPS 端点共用同一进程，128 MiB 文件，预热一次后取五次中位数。分别从 v1.2.3 的独立导出目录与当前工作区启动。下表是一次同机对照，受磁盘缓存、调度和后台负载影响。不能外推为真实 Wi-Fi 吞吐或整机节能比例。

| 指标 | 1.2.3 | 1.2.5 |
|---|---:|---:|
| 传输耗时 | 768 ms | 579 ms |
| 有效吞吐 | 167 MiB/s | 221 MiB/s |
| 吞吐范围 | 158–177 | 206–235 |
| 收发进程累计 CPU 时间 | 1281 ms | 812 ms |
| 各轮进程历史峰值 RSS 的中位数 | 116 MiB | 96 MiB |
| 整轮最高 RSS | 117 MiB | 96 MiB |
| 事件循环 P99 延时中位数 | 6.8 ms | 7.4 ms |
| 安装版字节 | 127326966 | 125971225 |
| 便携版字节 | 164186041 | 114884995 |
| 解包目录字节 | 370044896 | 368789111 |
| 主程序字节 | 249978880 | 249978880 |

另一轮先运行 Rust 再运行优化后的 Node 路径，吞吐为 218 对 166 MiB/s，CPU 为 828 对 1219 ms。与回归同时运行时 Rust 降到 130 MiB/s。单项预哈希 128 MiB 的 Node / Rust 中位耗时为 111 / 102 ms，CPU 时间 157 / 109 ms。

打包程序空闲抽样使用临时用户、禁用发现和测试启动参数，等待 5 秒后每秒采样一次共 10 次。四进程私有内存均值 289.8 → 288.1 MiB，工作集相加 539.7 → 537.6 MiB，CPU 占用合计均值约 0.62% → 0.56%。样本短，空闲资源没有明确改善。便携版减小主要来自压缩格式变化，桌面发行包也排除了三段未引用铃声。

## 验证与已知限制

- Rust 核心 7 项通过，两个 crate 的 Clippy 通过。读队列、空文件、文件截断、取消、四设备并发 3 项通过。Electron Node 模式已验证上传读取，Node 回退和可选流式摘要也通过。
- 1.2.5 与 1.2.3 在本机 HTTPS 双向传输 1 GiB + 13 和 10 GiB + 13 字节，接收后分别重算 SHA-256，四次一致。上传及下载限速各 1 MB/s，2 MB 用时约 2.01 秒。
- 根目录单元测试、桌面传输与发现回归通过。首次源码 E2E 的取消按钮位置在布局稳定前读数失败，改用轮询等待同一几何条件。打包版 test:release 通过，27/27 Playwright 用例含 SQLite、Rust 载入、取消重试及 120 文件场景。
- 便携版以 Electron Node 模式启动，解包后调用原生模块，摘要与 PowerShell 一致。安装包内 112 个文件通过 7-Zip 测试，工具对两版 NSIS 均提示归档末尾存在附加数据。未执行安装、升级或卸载。
- mobile 未改动。npm run test:mobile 在 chrome.test.js 的旧头像框断言有 6 项失败，store.js 会清空旧头像框偏好。后续七个脚本已单独运行并通过，含 receive-integrity。未修改移动端以规避失败。

## 复现

Windows x64 需要 Node、Rust MSVC、C++ 构建工具和项目依赖。以下命令在 desktop 下运行，先关闭使用同一开发目录原生模块的 Electron 进程。打包工具使用项目既有配置。

```powershell
npm run build:native
node tests/native-digest.cjs rust
node --test tests/upload-reader.test.cjs
node scripts/bench-digest.cjs
node scripts/bench-stream.cjs reader
$env:LOCALLINK_NATIVE_TRANSFER='0'
node scripts/bench-stream.cjs node
Remove-Item Env:LOCALLINK_NATIVE_TRANSFER
npm run test:transfers
npm run build:win:both
$env:LOCALLINK_TEST_EXECUTABLE=(Resolve-Path dist/windows/win-unpacked/LocalLink.exe).Path
npm run test:release
```

跨版本测试使用 node tests/transfer-interop.cjs <旧版desktop目录>，加 --large 会创建约 10 GiB 源文件和接收副本。旧版需安装依赖。空闲测试使用 node scripts/bench-idle.cjs <旧版解包EXE> <新版解包EXE>。Rust 使用 cargo test --locked --manifest-path ../native/transfer-core/Cargo.toml。
