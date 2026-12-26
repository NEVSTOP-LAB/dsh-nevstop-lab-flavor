# 本机标识

默认：开

左侧栏底部常驻显示当前机器，浏览器标签页标题同时带 `[显示名] ` 前缀，用于远程连接多台机器时分辨目标。侧栏收起成轨道时只留图标、不显示文字。

## 显示项

`machine.items` 控制左下角显示哪些内容，默认：

| 键 | 默认 | 内容 |
|---|---|---|
| `hostname` | 开 | 本机显示名；`machine.label` 留空时用 Host 的主机名 |
| `ip` | 关 | Host 选出的首选非回环 IP 地址 |
| `version` | 开 | DSH 版本；Host 优先读取安装包版本，缺失时回退 `window.__DSH_BOOT__.release.version` |
| `profile` | 开 | Host 的 `profileContext.name`，桌面版为 `desktop` |
| `cpu` | 开 | CPU 使用率百分比 |
| `memory` | 开 | 内存使用率百分比 |
| `disk` | 关 | `DSH_HOME` 所在卷的磁盘使用率百分比 |

显示名优先用 `machine.label`，留空回退主机名；名称过长时省略名称部分。默认两行是：

```text
<本机名称> | DSH:<版本>
profile: <名称> · CPU: 12% · 内存: 63%
```

`machine.maxLines` 为 1–6，默认 2：

- 1 行：全部显示项合并到同一行，超出宽度省略；
- 2 行及以上：主机名与 DSH 版本占第一行，其余显示项按 `hostname`、`ip`、`version`、`profile`、`cpu`、`memory`、`disk` 的固定顺序在详情区自动换行，超过 `maxLines` 的部分隐藏；
- 没有主机名/版本项时，详情区使用全部行数；没有可显示项或本机信息尚未到达且没有自定义显示名时，左下角不显示空行。

## 阈值

`machine.thresholds` 按指标独立配置 `{ warn, danger }`，默认 CPU、内存为 `{ warn: 60, danger: 85 }`，磁盘为 `{ warn: 80, danger: 90 }`。按显示整数百分比判断：

- 小于 `warn`：普通文字色；
- 大于等于 `warn` 且小于 `danger`：黄色；
- 大于等于 `danger`：红色。

`warn` 取 1–99，`danger` 取 2–100；`warn` 必须小于 `danger`，非法或越界值由 Host 与 Client 两侧归一化，必要时把 `warn` 压到 `danger - 1`。三个指标互不影响。

## 插件配置页

「本机标识」卡片的齿轮展开后可以：

- 编辑本机显示名（最多 32 字符）；
- 勾选七个显示项；
- 设置最多显示行数（1–6）；
- 分别设置 CPU、内存、磁盘的黄色与红色阈值；
- 查看与左下角同一份 `machineView` 渲染的实时预览，以及检测到的主机名、IP、profile、登录用户、平台与 DSH 版本。

改动即时保存到插件配置并刷新预览；Host 侧配置归一化后落盘。配置路由与存储位置见 [插件配置页](../settings.md)。

## Host 采样

`GET /__dsh-nevstop-lab-flavor/machine` 返回主机名、登录用户、平台、架构、DSH 版本、profile、首选 IP、显示名与用量。浏览器侧 `location.host` 可能是隧道地址或 `127.0.0.1`，这些值由 Host 提供。

- CPU：`os.cpus()` 累计时间做差；第一次没有基线返回 `null`，之后按两次采样增量计算。
- 内存：Linux 优先读 `/proc/meminfo` 的 `MemAvailable`，读不到或非 Linux 时用 `os.freemem()`。
- 磁盘：Node 内置 `fs.statfs` 读取 `DSH_HOME`（默认用户目录下的 `.dsh`）所在卷；目录尚未创建或 `statfs` 失败时回退用户目录，仍失败则为 `null`，不影响 CPU 与内存。Windows 与 Linux 使用同一组块计数换算总量、已用、可用和比例。
- IP：`os.networkInterfaces()` 跳过 loopback、链路本地 IPv6、APIPA 与 `0.0.0.0`；优先物理网卡 IPv4，其次物理网卡 IPv6，没有物理网卡地址时回退虚拟网卡。接口名不按固定语言或名称白名单判断，Windows 本地化名称与 Linux 接口名同样适用。

Host 只在收到请求时采样，默认最短 1 秒复用一次结果；Client 每 4 秒请求一次，页面不可见时跳过，重新可见时立即刷新。同一页面重复加载本插件时左下角只保留一份标识行。

浏览器标签页标题前缀仍取本机显示名（别名或主机名），与左下角显示项开关无关；关闭整个「本机标识」功能后，左下角标识与标题前缀一起消失。

## 校验

```bash
node scripts/machine/verify.mjs
node scripts/machine/client-smoke.mjs
```

Host 校验覆盖配置归一化、旧配置兼容、IP 候选排序、Linux/Windows 内存与磁盘回退、采样缓存和 `machineInfo` 返回形状；Client 校验覆盖显示项顺序、单行/多行、阈值边界、DOM 渲染、插件配置页控件与预览联动。

> [!NOTE]
> 走公网隧道访问时，开启的主机名、IP 等机器信息会显示给能打开这个页面的人。主标识建议只填别名，IP、登录用户与磁盘等详情按需开启。
