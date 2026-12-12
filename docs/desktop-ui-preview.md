# LocalLink 桌面界面预览

运行根目录 Start-LocalLink.bat，使用原开发配置和本机设备记录。预览没有更改发行版本号，不需要安装程序。运行中的开发窗口会复用原进程，修改源码后需退出再启动。

## 核心交互

- 会话右上角的搜索按钮或 Ctrl/Cmd + F 展开搜索。Enter / Shift + Enter 在本页结果中前后移动，Esc 关闭并恢复原来的阅读位置。超过一页时使用原有记录翻页按钮。
- 拖入在线设备行或打开的会话会暂存文件，用户确认后才发送。收藏不代表信任。
- 进度条使用实际字节数。百分比向下取整，剩余时间按当前上报速率估算。完成上传后仍需等待对端确认。图片的复制和删除按钮保持可见。
- 保留 8 个文件以上的批次折叠和失败项入口。分组设置、分段筛选、中性气泡、克莱因蓝强调色和深浅主题集中于 desktop/src/styles/desktop-ui.css。圆角使用 CSS corner-shape: squircle，未实现 Apple 私有曲线的逐点复刻。

## 字体来源

Google Sans 18pt 可变字体，wght 400–700，拉丁子集。字体来自 https://cdn.jsdelivr.net/fontsource/fonts/google-sans:vf@latest/latin-wght-normal.woff2 ，本地文件 desktop/src/fonts/google-sans/latin.woff2 固定 SHA-256 为 df4ccb79a78e07ce44367a5ebcc7487bc58dd33b88a0c2a7e7db2735f4d6803e。更新时重新核对版本与许可。

许可证来自 https://raw.githubusercontent.com/google/fonts/main/ofl/googlesans/OFL.txt ，保存在字体同目录，后续分发时一起保留。字体与授权原始文件合计 40528 字节。中文依赖系统字体，等宽内容使用系统等宽字体。不要求联网加载 Google Fonts。

## 验证

desktop/tests/e2e/desktop-preview.spec.js 使用独立配置、模拟设备和传输记录验证字体、进度、文件搜索与拖放。截图保存在 artifacts/ui-preview。常规回归另有真实 HTTPS 传输、批量任务、设备信任与设置等场景。截图中的设备及进度仅供检查界面布局。
- 简繁中文按语言匹配本机字体。同一天同方向、相邻间隔不超过 5 分钟的已完成消息连续显示，搜索结果和批次摘要独立显示。
