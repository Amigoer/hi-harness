# 运行时支持

hi harness 随包提供以下驱动，使用前分别核对它们的运行条件。

## 桌面端选择

Codex 可以复用本机已就绪的环境。Pi 驱动连接服务主机上兼容的 Pi CLI，同时需要可访问的模型。OpenClaw 需要连接 Gateway。使用 OpenCode 时，点击**设为 Runtime** 即可连接服务主机上默认的 OpenCode CLI。在单用户本地桌面环境中，还会复用该系统用户已有的 OpenCode 登录和配置。

## 可用操作

被构建选中意味着驱动可配置。某个会话支持哪些操作，要查询当前运行时返回的能力。集成依赖某个操作之前，请先核对。

## 随包提供的驱动

| 驱动        | 使用方需要提供                                         | 参考模块                              |
| ----------- | ------------------------------------------------------ | ------------------------------------- |
| Codex       | 能正常运行的 Codex 环境和目标账户的认证。              | `packages/harness-driver-codex`       |
| Pi          | 服务主机上的兼容 Pi CLI，以及可访问的模型。            | `packages/harness-driver-pi`          |
| OpenClaw    | 可访问的 Gateway，以及集成需要的智能体或配置档绑定。   | `packages/harness-driver-openclaw`    |
| OpenCode    | 服务主机上的兼容 OpenCode CLI，或已配置的服务地址。    | `packages/harness-driver-opencode`    |
| Antigravity | 本机已安装的 Antigravity CLI（`agy`）及已登录账号。    | `packages/harness-driver-antigravity` |
| Claude Code | 本机已安装的 Claude Code CLI（`claude`）及已登录账号。 | `packages/harness-driver-claude-code` |

构建选择见 `distributions/public/harness.build.json`。针对实际使用的会话和运行时版本，检查当前驱动的能力响应。
