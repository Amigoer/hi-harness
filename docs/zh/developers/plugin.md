# 编写第一个插件

从内置的 Debug tools 扩展入手。它的状态接口可以验证从注册到运行的完整路径，验证时无需调用模型或连接外部账户。

## 三项核心契约

| 契约   | 插件提供什么                                                              | 宿主控制什么                                                   |
| ------ | ------------------------------------------------------------------------- | -------------------------------------------------------------- |
| 清单   | 稳定的 `id`、`kind`、`version`、`contractVersion`、实现等级和请求的能力。 | 发行版包含哪些插件定义。                                       |
| 注册   | 插件定义及工厂 `create(context)`。                                        | 实际授权、初始启用状态和可写集合。声明能力后仍需宿主授予权限。 |
| 运行时 | 已注册的处理函数或工具。有后台工作的插件还需提供带 `stop()` 的生命周期。  | 有作用域的上下文、取消信号和实例的存活时间。                   |

## 验证示例

运行本地开发服务，在插件设置中为测试助手启用 **Debug tools**。使用已认证的客户端请求 `GET /v1/plugins/debug-tools/http/status`，对应的 SDK 调用为 `pluginRequest('debug-tools', 'GET', '/status')`。

刚启动并使用默认提示前缀时，返回值示例如下：

```json
{ "fixture": true, "promptPrefix": "[DEBUG PLUGIN]", "reads": 0, "writes": 0 }
```

读写计数属于当前插件实例，使用后可能变化。第一次修改可以给返回体增加一个字段，重新构建并启动服务，再读取同一接口。看到新字段就能确认宿主已加载修改。

## 为宠物添加正前方姿势

可选字段 `pet.lookForward` 接受主图中从 0 开始的帧号，也接受包内独立 PNG 或 GIF 的路径，例如 `assets/forward.gif`。独立素材与宠物画布同尺寸。指针移到中央时，桌面端显示正视姿势。V1 和 V2 都可以省略该字段，省略时继续播放当前动作。

## 接入消息来源

渠道插件把上游条目转成 `Event`，用渠道上下文发布事件并保存采集位置。同一来源条目应使用稳定的 `request_id`。回执包含 `eventId`，以及 `persisted` 或 `duplicate` 状态。确认事件已持久化后再推进采集位置；结果未知时保留原位置。

Composio 渠道在首次连接时安装 CLI，支持 Windows x64，以及 macOS 和 Linux 的 arm64/x64。

公版通过 Composio 连接 Gmail。例如，调用 `GET /v1/channel-applications?search=gmail` 搜索 Gmail 时，返回的 Gmail 应用中，`pluginId` 为 `composio`，`applicationId` 为 `gmail`。

Windows 安装版与本机 Runtime 配对后，会在首次设置中提供 **Windows 通知**。原生选择器按应用用户模型 ID（AUMID）合并 `shell:AppsFolder` 中的应用、已选应用和已获授权时通知中心可见的来源。用户可以在已注册的应用首次发送通知前选中它。保存非空选择时，若尚未授权，宿主会申请通知访问权限。应用列表保留在本机，只有所选应用的新通知预览会发送到该渠道。

| 参考模块                                    | 适合查看的内容                         |
| ------------------------------------------- | -------------------------------------- |
| `packages/contracts/src/plugin.ts`          | 清单类型与能力名称。                   |
| `packages/plugin-sdk/src/api.ts`            | 工厂、生命周期、渠道上下文与注册契约。 |
| `plugins/extensions/devtools/src/index.ts`  | 简单 HTTP 扩展及其状态返回体。         |
| `plugins/channels/feishu/`                  | 消息、文档与邮件工具及各自的采集任务。 |
| `distributions/public/plugin-packages.json` | 默认插件和宿主授权。                   |

## 从脚本接收事件

在**设置 → 连接器 → 添加连接**中选择 **Webhook**，填写渠道名称，按需更换图标，点击**创建**，然后在详情页点击**复制地址**。每个来源可以独立创建渠道。修改名称和图标不会改变接收地址。持有地址的人都能向该渠道发送事件，请妥善保管。远程发送时请使用发送方能访问的 HTTPS Gateway。

将复制的地址存入 `WEBHOOK_URL`，即可发送任意 JSON 值。**活动记录**按渠道显示名称和图标，优先展示 `title` 和 `text`，缺少这些字段时展示 JSON 预览。打开事件详情即可查看和复制完整 JSON。

```sh
curl --json '{"event_id":"build-184","project":"Atlas","status":"failed"}' "$WEBHOOK_URL"
```

每次 POST 生成一个事件，原始 JSON 会成为事件正文。可选的非空字符串 `event_id` 用于在同一连接内对重试去重。响应包含一条回执，给出 `eventId` 和入库状态 `persisted` 或 `duplicate`。助手按当前事件路由设置异步处理。断开连接即可停止接收。Gateway 地址或端口变化后，需要重新复制地址。

## 连接浏览器扩展

hi harness 提供可选的 Chrome 连接。首次使用时，在 Mac 的「设置 → 连接器 → 浏览器侧聊」点「连接」，再在扩展里选中对应实例。配对成功后，该 Agent 可以使用一个工具 `get_browser_state`。用 `read` 查看当前标签页，用 `read_viewport` 读取屏幕上的文字。保存全文快照时，对 `read` 指定 `includeContent: true`。Chrome 启动 Native Messaging 助手连接目标实例。侧栏通过 Client SDK 和 Gateway 发送消息和读取历史。发送只返回已保存的消息回执，历史随会话更新刷新。插件处理浏览器授权和页面采集，任务反馈由主聊处理。已配对实例在后台恢复连接。

已配对扩展提交的浏览回顾经由通用 Channel 采集入口写入。扩展发来回顾时才连接这个来源，浏览器授权仍在「连接器 → 浏览器侧聊」管理。

原生 Runtime 从已安装插件清单读取工具声明。桌面服务启动、退出和打开主聊都能在浏览器连接尚未就绪时完成。
