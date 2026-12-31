# 公网 frp 映射

默认：关（`features.frpAccess`）

启用后插件会内置并监管 `frpc 0.72.1`，通过 WSS 把本机 DSH 映射到 `frps` 的 HTTP vhost，再由 nginx 以 HTTPS 路径入口对外提供。浏览器先经过内置登录页，再按入口路径前缀转发到本机回环的 DSH；默认关闭，不占用任何端口或建立隧道。

## 入口与链路

```text
浏览器
  → https://<publicHost><publicPath>（nginx，TLS 终止）
  → nginx location ^~ /dsh/ → http://127.0.0.1:7080（frps vhost）
  → WSS 隧道（frpc 在本机）
  → 本机登录门户 127.0.0.1:<动态端口>
  → 剥离前缀、改写 Host/Origin/Referer、附带连接凭据
  → 本机 DSH webserver（默认 127.0.0.1:<端口>）
```

- 每个 DSH 实例在本地只配置实例名 `name`，例如 `office`、`home`；插件自动生成入口 `/dsh/<name>/`，frpc 注册 `customDomains = ["<publicHost>"]` 与 `locations = ["/dsh/<name>"]`，frps 按最长前缀路由，nginx 不需要为每个实例增加配置。
- 网站入口是 `https://<publicHost>/dsh/<name>/`，复用服务器现有的正式 TLS 证书；不依赖泛域名证书或泛解析。
- DSH 页面使用相对资源路径，门户剥离入口前缀后，`/assets/*`、`/api/*` 与 WebSocket 都回到 DSH 根路径；入口缺少结尾 `/` 时先 308 补全，避免相对资源解析到错误目录。

## 服务端配置

`frps` 的 HTTP vhost 只监听回环，供同机 nginx 反代；WSS 控制入口继续由 nginx 在 HTTPS 上转发到 `127.0.0.1:7000`：

```toml
# /etc/frp/frps.toml
bindAddr = "127.0.0.1"
bindPort = 7000
proxyBindAddr = "127.0.0.1"
vhostHTTPPort = 7080

auth.method = "token"
auth.token = "<与客户端一致>"
```

nginx 在 `server_name` 对应的 443 server 内保留 `/dsh/*` 并交给 frps vhost：

```nginx
location = /dsh {
    return 308 /dsh/;
}
location ^~ /dsh/ {
    proxy_pass http://127.0.0.1:7080;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
    proxy_buffering off;
    client_max_body_size 100m;
}
```

`proxy_pass` 末尾不加 `/`，保留 `/dsh/<name>/...` 供 frps 的 `locations` 匹配。nginx 的 `/~!frp` 继续把 WSS 升级请求转发到 `127.0.0.1:7000`；公网只暴露 HTTPS，不要暴露 `7080`。

## 插件配置

配置页「公网 frp 映射」卡片的齿轮内可编辑：

| 配置 | 默认 | 含义 |
|---|---|---|
| `features.frpAccess` | `false` | 总开关；关闭立即停止门户与 frpc，恢复 DSH 原生行为 |
| `frpAccess.serverAddr` | 空 | frps 服务域名或地址，例如 `frp.example.com` |
| `frpAccess.serverPort` | `443` | WSS 入口端口，`1–65535` |
| `frpAccess.publicHost` | 空 | 浏览器访问的域名，例如 `www.example.com` |
| `frpAccess.name` | 空 | 本地实例名；只允许小写字母、数字、连字符与下划线，长度 1–64；入口固定为 `/dsh/<name>/`，兼容填写 `/dsh/<name>/` 的旧写法 |
| `frpAccess.serverName` | 空 | TLS SNI/证书校验主机名；留空使用 `serverAddr` |
| `frpAccess.caFile` | 空 | 可选，自定义 CA 证书文件路径（PEM） |
| `frpAccess.certFile` / `frpAccess.keyFile` | 空 | 可选，客户端证书与私钥路径；必须成对配置 |
| `frpAccess.frpcPath` | 空 | 可选，已有 frpc 二进制路径；留空自动下载并校验内置版本 |

登录用户名、登录密码与 frps token 通过同一卡片的凭据区输入，点「保存并应用」写入 `$DSH_HOME/plugin-data/dsh-nevstop-lab-flavor/frp-credentials.json`（权限 0600）；密码只保存 `salt$hash`，token 与密码都不通过状态/配置接口返回。密码留空或 token 留空表示保持原值；首次配置密码至少 8 位。修改密码后旧会话立即失效。

## frpc 与证书

- 固定内置版本 `0.72.1`，优先从镜像站下载并校验官方 SHA-256；镜像不可用或校验不符时回退 GitHub 官方地址；校验通过后解压缓存到 `$DSH_HOME/plugin-data/dsh-nevstop-lab-flavor/bin/`。
- `transport.protocol = "wss"`，`transport.tls.enable = true`，`transport.tls.useSystemCa = true`，默认用系统 CA 校验证书；`caFile` 可追加信任私有 CA，`certFile`/`keyFile` 可提供客户端证书。
- `loginFailExit = false` 由 frpc 自行重试登录；子进程退出后控制器 5 秒后重新拉起，下载/启动失败 60 秒后自动重试；状态区显示 `准备/连接/注册/已连接/重连/失败`。
- 自身 token 与登录端口只保存在本机：frpc 配置 `frpc.toml` 写入插件数据目录（0600）；登录门户只监听 `127.0.0.1` 的临时可用端口。

## 登录门户与 Cookie

登录页、校验与反向代理只使用 Node 内置模块，不依赖第三方包，也不使用 Basic Auth（不会触发 iOS Safari 的弹框循环）。

- 页面：`GET <publicPath>__frp_auth__/login`，内联样式、同源表单 POST，带 CSP 与 no-store；使用 HTTPS 入口。
- 密码：`scrypt`（`N=16384, r=8, p=1`，16 字节随机盐，64 字节输出），`timingSafeEqual` 比较；每次登录校验失败按来源 IP 限速（15 分钟 10 次）。
- 会话：登录成功后签发随机 token，浏览器保存 `dsh_frp_session` Cookie；`Max-Age=86400`（1 天）、`HttpOnly`、`Secure`、`SameSite=Lax`、`Path=<publicPath>`；服务端保存 token 的 SHA-256 与绝对过期时间，1 天后必须重新输入密码登录。会话保存在 `frp-sessions.json`，凭据指纹变化时旧会话失效。
- 未登录页面请求跳转登录页；接口与 WebSocket 返回 `401`，不发送 `WWW-Authenticate`。
- 转发时剥离门户会话 Cookie，把上游 Host/Origin/Referer 改写为回环地址并附带进程内连接凭据；上游 `Set-Cookie` 的 Path 收敛到入口路径，上游重定向补全入口前缀；支持 HTTP 与 WebSocket 升级转发。
- 退出登录：`POST <publicPath>__frp_auth__/logout`（要求同源），清除 Cookie 并删除会话。

> [!WARNING]
> 公网入口等于对本机 DSH 的远程操作权限。请使用仅在本机配置的强密码，保持 nginx HTTPS 与 `frps` token 安全，不要把 `7080` 或门户端口直接暴露到公网。登录会话到期后需要重新登录。

## 状态与排障

- 状态区每 4 秒读取一次 `GET /__dsh-nevstop-lab-flavor/frp`，显示入口地址、当前状态、缺失配置项和最近错误；「重新连接」调用同源 `POST /__dsh-nevstop-lab-flavor/frp/restart`。
- 侧栏底部在本机标识下方显示一行 frp 状态（本机标识关闭时仍独立显示，frp 功能关闭时不占位）：状态点与短文案区分已连接、连接中、注册中、准备中、待配置、重连中、连接失败与状态未知；悬停显示完整状态、公网地址、缺失项和最近错误；点击打开本插件详情页并展开「公网 frp 映射」卡片。状态行与配置页共用同一个状态接口，页面隐藏时暂停轮询，侧栏收起成轨道时只留状态点。
- 状态一直「等待配置」：检查服务地址、公网域名、实例名、token、登录用户名与密码是否齐全，以及证书文件是否存在。
- 状态「启动失败」：查看页面错误与 `frpc` 下载日志；网络受限时可预设 `frpcPath` 指向已安装的 `frpc`，或设置环境变量 `DSH_FRP_MIRROR` 指定镜像站（多个用逗号分隔）。
- 页面 404：确认 nginx 的 `/dsh/*` 已反代到 `127.0.0.1:7080`，且 DSH 实例配置的 `name` 非空；入口固定为 `/dsh/<name>/`；nginx 修改后执行 `nginx -t && systemctl reload nginx`。
- 页面返回 502：本机 DSH 或门户未就绪；设置页检查状态、端口与 `frpc` 日志。
- 无法登录或反复回登录页：确认入口是 HTTPS、浏览器允许该站点 Cookie、用户名密码与插件凭据区一致；密码修改后旧 Cookie 会失效，这是预期行为。
