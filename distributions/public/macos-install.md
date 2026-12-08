# hi harness 开源版 macOS 安装与更新

开源版应用文件名为 `hi harness.app`。它使用 `~/Library/Application Support/hiharness` 保存配置、账号和会话。从使用 `~/Library/Application Support/HH` 数据目录的旧版本升级时，请重新完成设置。原有数据仍保存在旧目录中。

支持 Apple Silicon Mac 和 macOS 14 或更新版本。打开 DMG，将应用拖入「应用程序」，推出磁盘映像后从「应用程序」启动。

带 `-sit.` 版本号的测试包使用 `hi harness-sit.app`，账号和会话保存在 `~/Library/Application Support/hiharness-sit`，可与开源版正式包并排安装。

## 首次使用

使用桌面登录页注册或登录自己的邮箱账号，按引导完成助手设置。在设置中选择可用的执行器和模型。如需使用本机工具，请先安装相应的 CLI 并完成其授权。可在连接页按需开启消息来源。启用 macOS 通知采集时，按系统提示授予所需权限。

## 更新

开源版默认通过安装包更新。从分发者取得新版 DMG 和对应的 SHA-256 校验文件，核对后退出运行中的应用并替换应用程序。升级时保留用户数据目录。维护者为发行版配置了在线更新服务时，可在「设置 → 通用 → 版本」查看更新状态。
