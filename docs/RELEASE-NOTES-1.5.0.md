# LocalLink 1.5.0

**请在两台电脑上都安装 1.5.0。** Windows 长期使用请选择 Setup，临时使用可直接运行 Portable。Apple 芯片 Mac 选择 arm64，Intel Mac 选择 x64。

## 共享文件夹与同步

1. 配对后，右键设备选择「设置共享文件夹」。输入或选择本机目录，检查共享名称，保存并发送邀请。对方接受时自行选择目录。
2. 双方可按目录允许读写，或分别点击盾牌开启设备互信。设备互信涵盖现有及以后确认关联的目录，请只为可信设备开启。独立只读共享仍单独管理。
3. 首次同步前用列表或树形视图检查双方修改时间、文件大小和方向。后续可手动同步一个或多个项目。传输可转入后台，在「传输任务」中查看进度。

## 通知与语言

- 通知中心提供未读和待处理筛选，记录同步、冲突、邀请和传输结果。
- 补齐简体中文、繁体中文和英文的共享、通知、剪贴板及错误提示。

## 使用限制

- 定时检查只比较差异，不会定时写入文件。冲突项跳过，不会同步删除。点开头的文件、部分密钥及构建目录等会被排除。
- 覆盖前保留旧版本，备份暂不自动清理。请留意磁盘空间并为重要项目另做备份。
- 已安装较早的 1.5.0 测试包时，请手动下载并覆盖安装。

## English

Install 1.5.0 on both computers. Pair them, link folders and review the first transfer. Approve each folder individually or use the shield on each computer to trust existing and future linked folders. Review changes in list or tree view, run manual two-way sync in the background and track results in Notifications.

Scheduled checks only compare files. Conflicts and deletions are skipped. Backups made before replacements are not automatically pruned. Keep independent backups of important files. Users of earlier 1.5.0 test builds should reinstall manually.

Windows x64 Setup and Portable are unsigned. Both macOS images are ad-hoc signed and not notarized. Verify downloads against SHA256SUMS.txt.
