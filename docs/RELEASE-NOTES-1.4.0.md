# LocalLink 1.4.0

- Windows x64 用户可选择 Setup 安装版，或下载 Portable 单文件便携版直接运行。Windows 文件未签名。
- 新增 Windows 资源管理器发送入口、后台启动和左右 Ctrl 快捷键录制。
- 优化通知、设备详情、文件操作和设置。自动检查更新默认开启，可在「关于」关闭。检测到新版本才显示更新入口。
- 已配对设备支持只读文件夹授权。CLI 和 MCP 共用访问权限。
- 此次重新打包移除了共享目录演示。传输任务中的「只读共享」仅列出已配对电脑，每台可授权一个目录，不支持自动同步。已安装早期 1.4.0 的用户请手动下载替换。

Windows x64 Setup and Portable builds are unsigned. This rebuild removes the folder sync demo. Earlier 1.4.0 installations require a manual download. Use read-only sharing or manual transfers for real files.

macOS · Apple silicon (arm64) / Intel (x64). Ad-hoc signed, not notarized. Verify downloaded files against SHA256SUMS.txt.
