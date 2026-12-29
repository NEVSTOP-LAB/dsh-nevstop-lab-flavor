# dsh-nevstop-lab-flavor

[![DSH compatible: 0.2.2-rc.5 | 0.3.0-rc.5 | 0.4.0-rc.1](assets/dsh-compat.svg)](https://github.com/NEVSTOP-LAB/dsh-nevstop-lab-flavor/actions/workflows/dsh-compat.yml)

![dsh-nevstop-lab-flavor 头图：DSH 插件页里的 NEVSTOP-LAB 配置，十一项改动以带图标的 spotlight 标出](assets/hero.png)

让 DSH 更贴合 NEVSTOP-LAB 使用习惯的本地化定制插件。功能逐项开关，关掉即恢复 DSH 原生行为。

## 功能一览

十一项功能；除「备忘录」与「公网 frp 映射」默认关闭外均默认开启，可在插件配置页逐项开关。

| 功能 | 简述 |
|---|---|
| <img src="assets/icons/provider.svg" width="20" height="20" alt=""> **[模型供应商前缀](docs/features/provider-label.md)** | 在模型名旁标出供应商，同名模型不会选错；免费模型带 `(free)`，可在此同步 OpenCode Go 模型与多订阅。 |
| <img src="assets/icons/keys.svg" width="20" height="20" alt=""> **[编写器键位](docs/features/composer-keys.md)** | 自定义每个键是换行、排队还是插话，发送手感贴合个人习惯。 |
| <img src="assets/icons/sidebar.svg" width="20" height="20" alt=""> **[侧边栏面板图标](docs/features/sidebar-panels.md)** | 侧栏顶部只留一排图标，把纵向空间让给会话列表。 |
| <img src="assets/icons/sessions.svg" width="20" height="20" alt=""> **[活跃会话区](docs/features/active-sessions.md)** | 「工作区」上方列出最近活跃的会话；Dashboard 按钮打开多会话同屏预览。 |
| <img src="assets/icons/model.svg" width="20" height="20" alt=""> **[新会话默认模型](docs/features/default-model.md)** | 新会话固定使用指定模型，不沿用上个会话的选择。 |
| <img src="assets/icons/balance.svg" width="20" height="20" alt=""> **[余额圆环](docs/features/balance-ring.md)** | 在输入框右侧显示余额或用量，随时知道还能用多少；OpenCode Go 附带模型价格与月额度。 |
| <img src="assets/icons/machine.svg" width="20" height="20" alt=""> **[本机标识](docs/features/machine-badge.md)** | 侧栏底部显示本机名称、DSH 版本、profile 与 CPU/内存/磁盘占用；显示项、行数与报警阈值可配置，远程时一眼分辨机器。 |
| <img src="assets/icons/lan.svg" width="20" height="20" alt=""> **[内网访问](docs/features/lan-access.md)** | 安装后默认开启：同一局域网的手机、平板或电脑免密打开 DSH 页面，可用机器名（`http://<主机名>.local:<端口>`）或局域网 IP 访问；端口默认 8787，可在配置里修改（0 为随机可用端口）并点「应用」重启监听；仅监听局域网地址，桌面与本机访问不变。 |
| <img src="assets/icons/frp.svg" width="20" height="20" alt=""> **[公网 frp 映射](docs/features/frp-access.md)** | 默认关闭：本地配置实例名 `name`，内置 frpc 通过 WSS 与证书校验映射到 `https://www.supermanman.top/dsh/<name>/`；内置登录页、scrypt 校验与 1 天 HttpOnly Cookie 会话。 |
| <img src="assets/icons/queue.svg" width="20" height="20" alt=""> **[排队消息默认展开](docs/features/queue-dock.md)** | 排队发送的消息面板默认展开，之后手动展开或收起。 |
| <img src="assets/icons/memo.svg" width="20" height="20" alt=""> **[备忘录](docs/features/memo.md)** | 按轮次记录 Agent 的提醒与待办，只摘原文、可跳到聊天原句，可勾选完成；默认关闭，子代理不参与。 |

配置入口：**插件 → dsh-nevstop-lab-flavor → 配置**。发送按钮的外观与快捷键提示跟随「编写器键位」开关，不单独占开关。

界面文案跟随 DSH 的语言设置：提供简体中文与英文，其余语言自动回退英文。

## 插件配置页

配置整块放在插件详情页的描述与组件列表之间，DSH 设置页不再有 NEVSTOP-LAB 标签。每个功能一张卡片，右侧是开关；点卡片上的齿轮展开该项配置，同一时间只展开一张。详见 [插件配置页](docs/settings.md)。

## 安装

```powershell
dsh plugin --profile desktop add github:NEVSTOP-LAB/dsh-nevstop-lab-flavor
```

安装后刷新 Web 页面。

## 配置

设置保存在 `%USERPROFILE%\.dsh\plugin-data\dsh-nevstop-lab-flavor\config.json`，也可以在插件配置页里直接改。

## 维护

- `assets/hero.png` 是 README 顶图的渲染产物，源文件为 `assets/hero/source.html`：改完界面或功能文案后运行 `npm run hero` 重新生成，判定标准见 [docs/hero.md](docs/hero.md)。
- `assets/icons/` 是功能图标的唯一源文件，README、头图与插件配置页共用；改动时三处同步。
- 每个功能的细节写在 `docs/features/`，README 只保留一览表里的一句话。
- PR 模板里有对应的评估项，CI 会在界面改动而头图未更新时给出提醒。

## License

MIT
