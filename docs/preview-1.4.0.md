# LocalLink 1.4.0 本地公测

完全退出旧进程，从仓库根目录运行 Start-LocalLink.bat。两台电脑都需要新版才能使用远端只读工作区。当前预览不自动更新已安装的 1.3.0。

## Windows

设置 → 通用 → 窗口行为。开启系统启动时运行后可独立选择自动启动时隐藏到托盘。开发版启动项依赖当前目录，请勿移动。已有前台启动项的用户可以单独开启隐藏选项。

开启资源管理器右键菜单后，在文件或文件夹上选择发送到 LocalLink。Windows 11 可查看“显示更多选项”。先选择设备，再在会话里检查清单并点击发送。已有文件草稿可能合并，请核对全部附件。卸载开发版或移动目录前请在这里关闭右键菜单和启动项。

“在 Windows 发送到中显示收藏设备”是单独的开关。启用后会在当前用户的 SendTo 文件夹维护快捷方式，不写入设备注册表项。收藏快捷方式直接打开目标设备草稿，未收藏或无效目标会重新要求选设备。直接右键菜单仍需要启用当前用户的菜单注册。两个入口都不会自动发送。

本版桌面端停用旧版通话与 Orbit 传输协议，已有记录保留。Windows 原生模块提供剪贴板历史快捷键的 Ctrl 选择，默认左右均可。选定一侧后，另一侧的相同组合仍可能被系统全局快捷键占用。开发环境请先在 desktop 执行 npm run build:native 并重启程序。

## 跨设备取文件

1. 两端配对。A 端右键 B，点击「设置共享文件夹」，或在「传输任务 → 共享文件夹」中选择 B，再选择一个单独的共享目录，确认路径与设备身份。建议从不含机密的测试文件夹开始。
2. 授权后，对端可在该目录中搜索并请求下载，无需本端逐次确认。文件仍通过普通接收流程保存。撤销授权可阻止新请求，不会删除对方已经下载的内容。可随时在「设置共享文件夹」撤销授权。
3. 在 B 端的「设置 → AI 访问」中允许 MCP 和 CLI 访问并启用文件搜索，检查本机搜索范围，避免不必要的全盘授权。CLI 与 MCP 共用现有权限，使用带 node:sqlite 的 Node.js 24 在项目根目录运行。

```powershell
node llink.cjs devices
node llink.cjs find "<A 的设备 ID>" "report.pdf"
node llink.cjs pull "<A 的设备 ID>" "<上一步的 ticket>"
node llink.cjs search "report.pdf"
node llink.cjs send "<A 的设备 ID>" "D:\Shared\report.pdf"
node llink.cjs inbox
```

MCP 新工具为 search_workspace、pull_workspace_file。每个对端仅保留最新一次搜索的取件凭证，5 分钟有效，每个凭证仅使用一次。单次最多检查 20000 个条目，返回 100 个匹配项。只读工作区会跳过点开头的文件和目录、部分密钥扩展名、链接等，不保证识别所有密钥或敏感内容。不要直接共享主目录、生产项目或密钥目录。

当前不执行双向自动同步、远端写入、删除或运行命令。CLI 依赖已运行的桌面端。工作区服务与 CLI 为 Node.js 实现，传输复用现有 HTTPS 和校验能力。

## 赞助入口

在 desktop/sponsor.json 中填写公开信息。安装包未配置任何渠道时会隐藏赞助按钮，开发版显示不可点击的预览项。

- koFi 只填写公开主页的用户名，例如主页为 https://ko-fi.com/example 时填 example。
- 微信收款码放在 desktop/src/sponsor/wechat.jpg，然后将 wechat 改为 true。
- 支付宝收款码放在 desktop/src/sponsor/alipay.jpg，然后将 alipay 改为 true。

- AlipayHK 收款码放在 desktop/src/sponsor/alipayhk.jpg，然后将 alipayhk 改为 true。

按需要创建 sponsor 文件夹。只使用愿意在 GitHub 和安装包中公开的收款码，发布前检查图片中显示的姓名与头像。不需要填写银行卡号、私钥、API 密钥或密码。配置修改后完整退出并重启开发版，发布时重新打包。
