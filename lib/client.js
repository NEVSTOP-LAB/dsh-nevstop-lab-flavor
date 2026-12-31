/**
 * Client 半边：NEVSTOP-LAB 的 DSH 定制口味。
 *
 * 功能列表（在插件配置页逐项开关，关闭时收起该功能的配置）：
 *   1. 模型供应商前缀 —— 注册官方 `conversation.input.model.label` 槽位，
 *      在 trigger / menu 显示「供应商 · 模型」，option 保持模型名；
 *   2. 编写器键位 —— window 捕获阶段改写 keydown 的修饰键，
 *      让内置键盘映射走换行或发送分支，纯 Enter 默认换行。
 *
 * 配置走宿主路由 `GET/POST /__dsh-nevstop-lab-flavor/config`，持久化到插件自己的 JSON。
 * 所有 DOM 标记缺失、标记不匹配或改写出错时一律放行内置行为；最坏是「不生效」，不会误发送。
 */
window.__ModuleLoader__.load({
  id: 'dsh-nevstop-lab-flavor',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const PLUGIN_BASE_PATH = (() => {
      try {
        if (typeof window === 'undefined' || !window.location || typeof window.location.href !== 'string') return '/'
        const path = new URL('.', window.location.href).pathname
        return path.endsWith('/') ? path : path + '/'
      } catch {
        return '/'
      }
    })()
    const pluginRoute = (path) => PLUGIN_BASE_PATH + String(path).replace(/^\/+/, '')

    const CONFIG_URL = pluginRoute('__dsh-nevstop-lab-flavor/config')
    const MACHINE_URL = pluginRoute('__dsh-nevstop-lab-flavor/machine')
    const LAN_STATUS_URL = pluginRoute('__dsh-nevstop-lab-flavor/lan')
    const LAN_RESTART_URL = LAN_STATUS_URL + '/restart'
    const FRP_STATUS_URL = pluginRoute('__dsh-nevstop-lab-flavor/frp')
    const FRP_CREDENTIALS_URL = FRP_STATUS_URL + '/credentials'
    const FRP_RESTART_URL = FRP_STATUS_URL + '/restart'
    const OPENCODE_GO_URL = pluginRoute('__dsh-nevstop-lab-flavor/opencode-go')
    const OPENCODE_GO_REFRESH_URL = OPENCODE_GO_URL + '/refresh'
    const OPENCODE_GO_KEYS_URL = OPENCODE_GO_URL + '/keys'
    const KEY_BEHAVIORS = ['newline', 'queue', 'steer']
    const MACHINE_ITEM_KEYS = ['hostname', 'ip', 'version', 'profile', 'cpu', 'memory', 'disk']
    const MACHINE_METRIC_KEYS = ['cpu', 'memory', 'disk']

    const DEFAULTS = {
      features: { providerLabel: true, composerKeys: true, sidebarPanels: true, balanceChip: true, defaultModel: true, activeSessions: true, busyWorkspaceCompat: true, machineBadge: true, queueDock: true, lanAccess: true, frpAccess: false, memo: false },
      composerKeys: { enter: 'newline', ctrlEnter: 'queue', shiftEnter: 'newline', altEnter: 'steer' },
      defaultModel: { provider: '', model: '', reasoningEffort: '' },
      activeSessions: { windowHours: 12, fallbackCount: 5 },
      dashboard: { rows: 2, columns: 2, scale: 90 },
      lanAccess: { port: 8787 },
      frpAccess: { serverAddr: '', serverPort: 443, publicHost: '', name: '', serverName: '', caFile: '', certFile: '', keyFile: '', frpcPath: '' },
      memo: { injectPrompt: true, reviewPrompt: '', autoCallouts: true, autoExtract: true, semanticDedupe: true, extractProvider: '', extractModel: '', extractPrompt: '', autoCloseDone: true, doubleClick: 'menu' },
      machine: { label: '', items: { hostname: true, ip: false, version: true, profile: true, cpu: true, memory: true, disk: false }, thresholds: { cpu: { warn: 60, danger: 85 }, memory: { warn: 60, danger: 85 }, disk: { warn: 80, danger: 90 } }, maxLines: 2 },
      update: { latest: '' },
    }

    // ---------- 界面文案（跟随 DSH 语言设置） ----------

    const LOCALE_NS = 'dsh-nevstop-lab-flavor'
    /**
     * 插件自绘界面的文案。DSH 的 locale 服务按「当前语言 → 其回退链 → en」查找，
     * 所以这里只需要给出 zh 与 en，其余语言自动回退英文；切换语言时 slot 会重渲染。
     */
    const DICT = {
      zh: {
        intro: 'NEVSTOP-LAB 对 DSH 的本地化微调。每项可单独开关，齿轮展开该项配置，关闭即恢复 DSH 原生行为。',
        note: '改动即时生效并持久化到插件配置文件。',
        reset: '恢复默认',
        'pluginConfig.title': '配置',
        example: '示例',
        'config.expand': '展开配置',
        'config.collapse': '收起配置',
        'key.newline': '换行',
        'key.queue': '排队发送',
        'key.steer': '插话发送',
        'key.short.newline': '换行',
        'key.short.queue': '排队',
        'key.short.steer': '插话',
        'key.hint.enter': '草稿里换行',
        'key.hint.ctrlEnter': '运行中按所选方式投递',
        'key.hint.shiftEnter': '默认换行',
        'key.hint.altEnter': '默认插话发送（内置原本忽略此组合）',
        'providerLabel.title': '模型供应商前缀',
        'providerLabel.desc': '输入区模型按钮与菜单当前值显示「供应商 · 模型」，用于区分同名模型的不同提供方。',
        'opencodeGo.title': 'OpenCode Go 模型列表',
        'opencodeGo.hint': '配置 OpenCode Go Key 后自动拉取最新模型与价格；打开全新会话时也会刷新。',
        'opencodeGo.refresh': '刷新模型',
        'opencodeGo.refreshing': '刷新中…',
        'opencodeGo.unconfigured': '未配置 OpenCode Go',
        'opencodeGo.idle': '尚未刷新',
        'opencodeGo.ready': '已同步 {count} 个模型',
        'opencodeGo.partial': '刷新失败，沿用上次缓存（{count} 个）',
        'opencodeGo.error': '刷新失败',
        'opencodeGo.applyFailed': '模型已获取，但写入 DSH 配置失败',
        'opencodeGo.updated': '更新于 {time}',
        'opencodeGo.error.permission': 'Key 无权访问 OpenCode Go',
        'opencodeGo.error.malformed': '模型接口返回格式异常',
        'opencodeGo.error.unsupported': '模型接口不可用',
        'opencodeGo.error.timeout': '模型接口超时',
        'opencodeGo.error.failed': '模型接口请求失败',
        'opencodeGo.error.apply-failed': '写入 DSH 模型配置失败',
        'opencodeGo.error.conflict': '配置已被其他操作修改，请重试',
        'opencodeGo.error.settings-unavailable': 'DSH 设置服务不可用',
        'opencodeGo.keysTitle': 'API Key 与余额',
        'opencodeGo.addKey': '添加 Key',
        'opencodeGo.saveKey': '保存',
        'opencodeGo.removeKey': '删除',
        'opencodeGo.keyPlaceholder': '粘贴 OpenCode Go API Key',
        'opencodeGo.newKeyPlaceholder': '新 Key · 粘贴 OpenCode Go API Key',
        'opencodeGo.keyConfigured': '已配置 {masked}（留空保持）',
        'opencodeGo.keyName': 'Key 名称',
        'opencodeGo.keyNamePlaceholder': 'Key 名称',
        'opencodeGo.keySaved': '已保存',
        'opencodeGo.keyRemoved': '已删除',
        'opencodeGo.keySaving': '保存中…',
        'opencodeGo.keyError.invalid-key': 'API Key 不能为空，且不能包含空白或控制字符',
        'opencodeGo.keyError.invalid-name': 'Key 名称不能为空，且不能包含控制字符，最多 80 个字符',
        'opencodeGo.keyError.invalid-weight': '权重系数必须是 0–10 之间的数字',
        'opencodeGo.keyError.invalid-tier': '不支持的套餐档位',
        'opencodeGo.keyError.invalid-policy': '选路策略数值无效，请检查门槛、占比与最低剩余金额',
        'opencodeGo.keyError.credentials-unavailable': '凭据服务不可用',
        'opencodeGo.keyError.locked': '默认 Key 不能删除',
        'opencodeGo.keyError.not-found': '该 Key 不存在',
        'opencodeGo.keyError.failed': '操作失败',
        'opencodeGo.ringTitle': '真实剩余：5 小时 {rolling}% · 周 {weekly}% · 月 {monthly}%',
        'opencodeGo.ringUnavailable': '等待查询用量',
        'opencodeGo.selected': '本次会话选用：{route}',
        'opencodeGo.fallback': '未达短窗口或金额门槛，已按流速兜底：{route}',
        'opencodeGo.fallbackUsage': '用量暂不可用，按配置顺序使用：{route}',
        'opencodeGo.usageError': '用量查询失败：{error}',
        'opencodeGo.noKey': '保存一个 OpenCode Go API Key 后，会查询每个 Key 的用量并按流速与剩余金额选择订阅。',
        'opencodeGo.keyPickerTitle': '切换 OpenCode Go Key',
        'opencodeGo.keyPickerLabel': '切换 OpenCode Go Key，当前：{name}',
        'opencodeGo.keyPickerHint': '仅切换当前会话使用的 Key',
        'opencodeGo.autoSelect': '自动选择',
        'opencodeGo.autoSelecting': '自动选择中…',
        'opencodeGo.autoSelectLabel': '自动选择推荐的 OpenCode Go Key',
        'opencodeGo.autoSelectUnavailable': '暂无可自动选择的 Key',
        'opencodeGo.autoSelectFailed': '自动选择 Key 失败',
        'opencodeGo.keyPeriod': '订阅周期至 {time}',
        'opencodeGo.keyPeriodTitle': '月度额度重置日期（该 Key 的订阅周期）',
        'opencodeGo.keyWeightShort': '系数',
        'opencodeGo.keyWeight': '权重系数',
        'opencodeGo.keyWeightHint': '权重系数（0–10，默认 1）：越大应承担越多流量、越优先被使用；手动选择不受影响',
        'opencodeGo.weightHint': '权重系数默认 1（0–10）：越大应承担越多流量、越优先被使用；0 仅在无正权重可用 Key 时兜底；手动选择不受影响。',
        'opencodeGo.keyTier': '套餐档位',
        'opencodeGo.keyTierShort': '档位',
        'opencodeGo.keyTierHint': '套餐档位用于按模型目录月额度换算剩余金额',
        'opencodeGo.tier.go': 'Go',
        'opencodeGo.tier.go-plus': 'Go Plus',
        'opencodeGo.tier.go-teams': 'Go Teams',
        'opencodeGo.keyPace': '系数{weight} · 月 {monthlyUsed}%/{monthlyTarget}% · 周 {weeklyUsed}%/{weeklyTarget}% · 综合分 {score}',
        'opencodeGo.keyPaceTitle': '真实剩余先按占月额度的比例统一折算：周被月剩余封顶，5 小时同时被周与月封顶；应耗 = 周期相对进度 × 100 × 该 Key 权重 ÷ 正权重 Key 的平均权重；月/周数值斜杠前为真实已用%，后为应耗%；有效落后度 = 应耗 − 真实已用 + 耗尽惩罚，耗尽惩罚 = 10 × ln(真实剩余比例)（剩余 100% 时为 0，越接近耗尽下降越快，耗尽为 -∞）；综合分 = 月占比 × 月有效落后度 + 周占比 × 周有效落后度，分数越高越优先被自动使用；月/周占比为 {monthlyPace}/{weeklyPace}%',
        'opencodeGo.keyAmountBlocked': '低于门槛 {threshold} · 不参与自动选择',
        'opencodeGo.keySwitching': '切换中…',
        'opencodeGo.keySwitchFailed': '切换 Key 失败',
        'opencodeGo.policyTitle': '选路策略',
        'opencodeGo.thresholds': '短窗口门槛（5 小时 / 周，%）',
        'opencodeGo.paceLabel': '月 / 周流速占比（%）',
        'opencodeGo.minRemainingLabel': '最低剩余金额（USD）',
        'opencodeGo.policyHint': '门槛按真实剩余判定：周被月剩余封顶，5 小时同时被周与月封顶；月/周占比自动归一化；剩余金额门槛 0 表示关闭；任一窗口不足即不参与自动选择。',
        'opencodeGo.savePolicy': '保存策略',
        'opencodeGo.noSelection': '暂无满足门槛的 Key',
        'composerKeys.title': '编写器键位',
        'composerKeys.desc': '每个键单独选择「换行 / 排队发送 / 插话发送」；空输入框的占位提示与发送按钮的方形外观、快捷键提示都跟随这里，关闭后恢复 DSH 原生按钮；菜单、输入法组词与 Alt 组合保持原生行为。',
        'sidebarPanels.title': '侧边栏面板图标',
        'sidebarPanels.desc': '左侧栏顶部只显示一排图标：「新会话」与面板列表并排，鼠标悬停显示名称。列表末尾的按钮可在图标排与官方列表之间切换。',
        'sidebarPanels.toOfficial': '切换为官方列表',
        'sidebarPanels.toIcons': '切换为一排图标',
        'balanceChip.title': '余额圆环',
        'balanceChip.desc': '输入框右侧显示余额或用量圆环：悬停看详情，点击可刷新并在面板里配置满格参考金额。',
        'machineBadge.title': '本机标识',
        'machineBadge.desc': '左侧栏底部常驻显示本机名称、DSH 版本、profile 与 CPU/内存/磁盘占用；显示项、行数与报警阈值可配置，浏览器标签页标题也带同一前缀，远程连接多台机器时一眼看出当前是哪台。',
        'machineBadge.label': '本机显示名',
        'machineBadge.labelHint': '留空则使用主机名。远程访问时建议填一个一眼认得出的名字，例如「办公室主机」。',
        'machineBadge.profile': 'profile',
        'machineBadge.hostname': '主机名',
        'machineBadge.user': '登录用户',
        'machineBadge.platform': '平台',
        'machineBadge.version': 'DSH 版本',
        'machineBadge.unavailable': '读取本机信息失败，将只显示填写的名称。',
        'machineBadge.cpu': 'CPU',
        'machineBadge.memory': '内存',
        'machineBadge.disk': '磁盘',
        'machineBadge.ip': 'IP',
        'machineBadge.items': '显示内容',
        'machineBadge.item.hostname': '主机名',
        'machineBadge.item.ip': 'IP 地址',
        'machineBadge.item.version': 'DSH 版本',
        'machineBadge.item.profile': 'DSH profile',
        'machineBadge.item.cpu': 'CPU',
        'machineBadge.item.memory': '内存',
        'machineBadge.item.disk': '磁盘',
        'machineBadge.maxLines': '最多显示行数',
        'machineBadge.maxLinesHint': '1 行时截断；2 行及以上按内容自动换行，超出部分隐藏（1–6 行）。',
        'machineBadge.thresholds': '报警阈值',
        'machineBadge.warnLevel': '黄色阈值',
        'machineBadge.dangerLevel': '红色阈值',
        'machineBadge.thresholdHint': '按显示百分比判断：达到黄色阈值变黄，达到红色阈值变红；黄色阈值需小于红色阈值。',
        'machineBadge.preview': '实时预览',
        'machineBadge.previewHint': '与左下角实际显示的内容、换行和阈值着色一致。',
        'machineBadge.previewEmpty': '至少选择一项后显示预览。',
        'lanAccess.title': '内网访问',
        'lanAccess.desc': '安装后默认开启：同一局域网里的手机、平板或电脑免密打开 DSH 页面，默认端口 8787（可配置，0 为随机可用端口）。可用机器名（http://<主机名>.local:端口）或局域网 IP 访问；仅监听局域网地址，桌面与本机访问方式不变。',
        'lanAccess.port': '内网访问端口',
        'lanAccess.portHint': '默认 8787；填 0 随机挑选可用端口。修改后点「应用」保存并重启内网监听（端口不变也会重启，0 会重新随机）。',
        'lanAccess.portInvalid': '端口需为 0–65535 的整数，0 表示随机。',
        'lanAccess.apply': '应用',
        'lanAccess.applying': '应用中…',
        'lanAccess.applyFailed': '应用失败，端口未更新；请刷新页面后重试。',
        'lanAccess.errors': '监听异常：',
        'lanAccess.urls': '访问地址',
        'lanAccess.loading': '正在读取内网访问状态…',
        'lanAccess.failed': '读取内网访问状态失败，刷新页面重试。',
        'lanAccess.disabled': '内网访问已关闭',
        'lanAccess.noAddress': '未检测到可用的局域网地址；连上局域网后会自动刷新。',
        'lanAccess.hostnameHint': '机器名访问依赖局域网能解析该名称（mDNS .local 或 LLMNR 裸主机名）。',
        'lanAccess.warn': '局域网内任何设备都可以像本机一样操作 DSH 与查看设置；只在可信网络中使用。',
        'frpAccess.title': '公网 frp 映射',
        'frpAccess.desc': '默认关闭：通过内置 frpc 将本机 DSH 映射到 frps 的 HTTPS 路径入口，带 TLS 证书校验与登录页。',
        'frpAccess.serverAddr': 'frps 服务地址',
        'frpAccess.serverAddrHint': '例如 frp.example.com；frpc 通过 WSS（默认 443）连接。',
        'frpAccess.serverPort': '服务端口',
        'frpAccess.portInvalid': '服务端口需为 1–65535 的整数。',
        'frpAccess.publicHost': '公网域名',
        'frpAccess.publicHostHint': 'nginx 反代使用的域名，例如 www.example.com。',
        'frpAccess.name': '实例名',
        'frpAccess.nameHint': '只填名称，例如 office；入口固定为 /dsh/<name>/，nginx 的 /dsh/* 会自动路由，无需逐实例改 nginx。',
        'frpAccess.nameInvalid': '实例名只支持小写字母、数字、连字符与下划线，长度 1–64。',
        'frpAccess.credentialsTitle': '登录与认证',
        'frpAccess.username': '登录用户名',
        'frpAccess.password': '登录密码',
        'frpAccess.keepSecret': '留空保持不变',
        'frpAccess.passwordConfigured': '已设置密码；留空保持不变',
        'frpAccess.passwordMissing': '尚未设置密码（至少 8 位）',
        'frpAccess.passwordInvalid': '登录密码至少 8 位。',
        'frpAccess.token': 'frps token',
        'frpAccess.tokenConfigured': '已配置 token；留空保持不变',
        'frpAccess.tokenMissing': '尚未配置 token',
        'frpAccess.certTitle': 'TLS 证书（可选）',
        'frpAccess.certHint': '默认使用系统 CA 校验 frps 证书并强制 WSS；可填自定义 CA、客户端证书/私钥文件路径。',
        'frpAccess.caFile': 'CA 证书路径',
        'frpAccess.serverName': '证书主机名',
        'frpAccess.serverNameHint': '留空则使用 frps 服务地址。',
        'frpAccess.certFile': '客户端证书路径',
        'frpAccess.keyFile': '客户端私钥路径',
        'frpAccess.frpcPath': 'frpc 路径（可选）',
        'frpAccess.frpcPathHint': '留空自动下载并校验 frpc 0.72.1；填写后使用已有二进制。',
        'frpAccess.save': '保存并应用',
        'frpAccess.saving': '保存中…',
        'frpAccess.saveFailed': '保存失败，请检查输入后重试。',
        'frpAccess.saved': '已保存并应用。',
        'frpAccess.restart': '重新连接',
        'frpAccess.restarting': '重连中…',
        'frpAccess.restartFailed': '重新连接失败。',
        'frpAccess.statusTitle': '映射状态',
        'frpAccess.state.disabled': '已关闭',
        'frpAccess.state.waiting': '等待配置',
        'frpAccess.state.provisioning': '准备 frpc…',
        'frpAccess.state.connecting': '正在连接 frps…',
        'frpAccess.state.registering': '已连接，注册入口…',
        'frpAccess.state.connected': '已连接',
        'frpAccess.state.reconnecting': '连接断开，自动重连中…',
        'frpAccess.state.error': '启动失败，自动重试中…',
        'frpAccess.loading': '正在读取公网映射状态…',
        'frpAccess.failed': '读取公网映射状态失败，刷新页面重试。',
        'frpAccess.disabled': '公网 frp 映射已关闭',
        'frpAccess.urlLabel': '公网访问地址',
        'frpAccess.open': '打开入口',
        'frpAccess.missing': '还需配置：{items}',
        'frpAccess.missing.serverAddr': 'frps 服务地址',
        'frpAccess.missing.publicHost': '公网域名',
        'frpAccess.missing.name': '实例名',
        'frpAccess.missing.serverName': '证书主机名',
        'frpAccess.missing.token': 'frps token',
        'frpAccess.missing.login': '登录用户名和密码',
        'frpAccess.missing.clientCert': '客户端证书与私钥成对填写',
        'frpAccess.missing.caFile': 'CA 证书文件不存在',
        'frpAccess.missing.clientKey': '客户端私钥文件不存在',
        'frpAccess.missing.webServer': 'DSH webserver',
        'frpAccess.lastError': '最近错误：{error}',
        'frpAccess.securityNote': '只有 HTTPS 入口；登录状态保留 1 天，到期后需重新登录。',
        'frpAccess.frpcVersion': 'frpc {version}',
        'frpAccess.localPort': '本机门户端口 {port}',
        'frpAccess.footer.connected': 'frp 已连接',
        'frpAccess.footer.connecting': 'frp 连接中',
        'frpAccess.footer.registering': 'frp 注册中',
        'frpAccess.footer.provisioning': 'frp 准备中',
        'frpAccess.footer.waiting': 'frp 待配置',
        'frpAccess.footer.reconnecting': 'frp 重连中',
        'frpAccess.footer.error': 'frp 连接失败',
        'frpAccess.footer.checking': 'frp 检测中',
        'frpAccess.footer.unknown': 'frp 状态未知',
        'frpAccess.footer.title': '公网 frp 映射状态',
        'frpAccess.footer.openConfig': '点击打开配置',
        'queueDock.title': '排队消息默认展开',
        'queueDock.desc': '运行中排队发送的消息默认展开列出；关闭后回到 DSH 原生的折叠计数条，之后仍可随时手动展开或收起。',
        'memo.title': '备忘录',
        'memo.desc': '右侧栏按会话记录 Agent 产生的提醒与待办：按你的每一轮提示词分组，可勾选完成，双击条目把文字带到输入框。默认关闭，需要时在这里开启。',
        'memo.tabTitle': '备忘录',
        'memo.tabDesc': '本会话的提醒与待办，按轮次分组',
        'memo.empty': '本会话还没有备忘事项。Agent 产生提醒或待办时会出现在这里。',
        'memo.loading': '正在读取备忘录…',
        'memo.error': '备忘录读取失败，会话与其它功能不受影响。',
        'memo.renderError': '备忘录面板渲染出错，重新打开面板即可恢复，会话与其它功能不受影响。',
        'memo.storeUnreadable': '备忘录文件读取失败，原文件已保留；请检查 memo 目录或恢复 `.bak` 备份后再刷新。',
        'memo.storeRecovered': '主文件不可用，当前显示最近一次备份内容；下次写入会补齐主文件。',
        'memo.retry': '重试',
        'memo.turn': '第 {turn} 轮',
        'memo.newTurn': '(新一轮)',
        'memo.untitledTurn': '未识别轮次',
        'memo.badge': '备忘 {unfinished}/{total}',
        'memo.badgeDone': '备忘 ✓',
        'memo.badgeTitle': '{unfinished} 项未完成，共 {total} 项',
        'memo.badgeEmpty': '备忘',
        'memo.badgeEmptyTitle': '本会话还没有备忘事项，点开查看',
        'memo.menu.append': '追加到输入框',
        'memo.menu.copy': '复制文本',
        'memo.menu.complete': '标记完成',
        'memo.menu.uncomplete': '取消完成',
        'memo.menu.more': '条目操作',
        'memo.menu.jump': '跳到原文',
        'memo.jumpQuoteMiss': '已跳到第 {turn} 轮，但没定位到这条的原文',
        'memo.autoCloseLabel': '最后一条完成后关闭面板',
        'memo.autoCloseDesc': '勾完最后一条时自动收起备忘录面板；关掉后面板保持打开。',
        'memo.directHead': '双击动作',
        'memo.direct.append': '追加到输入框',
        'memo.direct.menu': '打开条目菜单',
        'memo.direct.copy': '复制文本',
        'memo.direct.none': '无操作',
        'memo.injectLabel': '向 Agent 注入提示词',
        'memo.injectDesc': '让 Agent 在收尾前复核备忘录、勾掉已经不需要跟的条目。关闭后工具与提示词都不再出现在模型侧。',
        'memo.calloutsLabel': '自动收录 callout 与清单',
        'memo.calloutsDesc': '回合结束时把回复里的 callout 块与结尾清单自动记入备忘录，不依赖 Agent 主动调用工具。',
        'memo.extractLabel': '自动提取提醒（轻量模型）',
        'memo.extractDesc': '每轮结束后用一次小请求，只读「本轮提示 + 最终回复」，摘出需要用户处理的原文；关闭后只保留 callout 与清单规则。',
        'memo.closed.user': '你',
        'memo.closed.agent': 'Agent',
        'memo.closed.rule': '规则',
        'memo.closed.userTip': '你勾选完成',
        'memo.closed.agentDone': 'Agent 判定本轮已完成',
        'memo.closed.agentObsolete': 'Agent 判定已失效',
        'memo.closed.agentDuplicate': 'Agent 判定与另一条重复',
        'memo.closed.ruleSuperseded': '被新写法取代（规则）',
        'memo.closed.ruleDeduped': '近似重复（规则）',
        'memo.closed.ruleConfirmed': '回复里同一行写明已修复或已通过（规则）',
        'memo.closed.ruleSemantic': '语义判断为重复或已被取代（模型）',
        'memo.semanticLabel': '语义判重（模型）',
        'memo.semanticDesc': '回合结束时用一次小请求判断未完成条目里哪些是同一件事，保留最新的一条、把更早的标为完成；比按文本相似度的机械去重更准，失败时才退回机械去重。',
        'memo.extractProvider': '提取供应商',
        'memo.extractModel': '提取模型',
        'memo.extractModelHint': '留空跟随默认模型：{provider} · {model}',
        'memo.extractUsing': '提取使用：{provider} · {model}',
        'memo.followDefault': '跟随默认模型',
        'memo.extractPromptHint': '直接改这段内部指令即可；清空后回到内置提示词。',
        'memo.extractPromptLabel': '提取用的内部指令',
        'memo.reviewPromptLabel': '注入给 Agent 的复核提示词',
        'memo.reviewPromptHint': '直接改这段注入指令即可；清空后回到内置提示词。关掉上面的注入开关后不再注入。',
        'memo.resetPrompt': '恢复内置提示词',
        'memo.masterHint': '功能总开关在插件配置页的备忘录卡片里。',
        'memo.expandAll': '展开全部',
        'memo.collapseAll': '收起全部',
        'memo.collapseDone': '收起已完成',
        'memo.review': '复核',
        'memo.reviewTip': '把复核指令加入输入框：让 Agent 先 read 未完成条目，再勾掉已完成或已失效的',
        'memo.reviewAdded': '已把复核指令加入输入框',
        'memo.reviewText': '请复核本会话的备忘录：先调 memo_operation（op: read）查看未完成条目，再用 op: update 勾掉本轮已完成、已验证、已失效或与另一条重复的条目；证据不明确就不勾，不要用 add 新增条目。',
        'memo.reviewMissing': '上一轮收尾没有复核（第 {turn} 轮），仍有 {count} 条未完成',
        'memo.doneSummaryPill': '共 {turns} 轮 · 共 {items} 条备忘',
        'memo.doneSummaryExpand': '展开这些已完成的轮次',
        'memo.doneSummaryCollapse': '收起这些已完成的轮次',
        'memo.refresh': '刷新',
        'memo.refreshing': '已刷新',
        'memo.settings': '设置',
        'memo.shortcut': '打开备忘录',
        'memo.noSession': '当前没有会话',
        'memo.added': '已加入输入框',
        'memo.noInputApi': '宿主没有提供输入框接口，无法写入草稿',
        'memo.copied': '已复制文本',
        'memo.copyFailed': '复制失败',
        'memo.writeFailed': '写入失败（HTTP {status}）',
        'memo.callout.note': '注意',
        'memo.callout.tip': '提示',
        'memo.callout.important': '重要',
        'memo.callout.warning': '警告',
        'memo.callout.caution': '危险',
        'memo.expand': '展开这一轮',
        'memo.collapse': '收起这一轮',
        'memo.foldOpen': '展开子任务',
        'memo.foldClose': '收起子任务',
        'memo.foldedOpen': '未完成 {count} 项',
        'memo.jump': '跳到第 {turn} 轮',
        'memo.jumpMissing': '没找到第 {turn} 轮的聊天记录，可能还没加载出来',
        'defaultModel.title': '新会话默认模型',
        'defaultModel.desc': '打开新会话时固定使用这里选择的模型，而不是沿用上一个会话的模型，避免选错模型造成额外花费。已有会话不受影响。',
        'defaultModel.provider': '供应商',
        'defaultModel.model': '模型',
        'defaultModel.none': '未选择',
        'defaultModel.loading': '正在读取可用模型…',
        'defaultModel.unavailable': '无法读取模型目录，请确认已登录或已配置 API Key。',
        'defaultModel.missing': '已保存的模型不在当前目录中，请重新选择。',
        'defaultModel.openOnly': '已保存的供应商 {provider} 不在 OpenCode Go 选择范围内，请重新选择 opencode-go。',
        'defaultModel.pickFirst': '请选择供应商与模型后生效。',
        'defaultModel.applied': '新会话将使用 {provider} · {model}',
        'settingsFailed': 'NEVSTOP-LAB 设置加载失败，请刷新页面重试；若持续出现请反馈。',
        'update.unknown': '版本未知',
        'update.check': '检查更新',
        'update.checking': '检查中…',
        'update.upToDate': '已是最新',
        'update.available': '有新版 {tag}',
        'update.applyRelease': '更新到 release {tag}',
        'update.applyTag': '更新到 tag {tag}',
        'update.applyVersion': '更新到 {tag}',
        'update.partRelease': 'release {tag}',
        'update.partTag': 'tag {tag}',
        'update.updating': '更新中…',
        'update.installed': '已装 {tag}，刷新生效',
        'update.failed': '检查失败',
        'update.manual': '宿主未提供安装接口',
        'update.noTag': '没有可用 tag',
        'update.noCommit': '无法解析 tag 对应的 commit',
        'update.repin': '当前安装不是完整 commit 固定的 git 来源，宿主拒绝升级。请在终端执行一次：dsh plugin --profile <profile> add {spec}',
        'activeSessions.title': '活跃会话区',
        'activeSessions.desc': '在「工作区」上方列出最近活跃的会话，按最后活动时间倒序；「工作区」列表折成一行标题、默认折叠。标题旁的 Dashboard 按钮打开多会话同屏预览，底部仍是当前会话的输入区。',
        'activeSessions.window': '活跃窗口（小时）',
        'activeSessions.fallback': '无活跃会话时显示数量',
        'activeSessions.heading': '活跃会话',
        'activeSessions.empty': '最近 {hours} 小时暂无活跃会话',
        'activeSessions.fallbackHint': '最近 {hours} 小时无活跃会话，显示最近 {count} 个会话',
        'activeSessions.untitled': '未命名',
        'activeSessions.ungrouped': '未分组',
        'activeSessions.defaultWorkspace': '默认工作区',
        'activeSessions.toggle': '折叠或展开活跃会话区',
        'activeSessions.actions': '会话操作',
        'activeSessions.running': '运行中',
        'activeSessions.idle': '空闲',
        'dashboard.title': '活跃会话 Dashboard',
        'dashboard.open': '打开活跃会话 Dashboard',
        'dashboard.close': '关闭 Dashboard',
        'dashboard.grid': '{rows} × {columns}',
        'dashboard.hint': '单击格子切换下方输入，双击标题退出并进入该会话',
        'dashboard.pickHint': '先点击上方一个格子选择要输入的会话',
        'dashboard.readOnly': '只读',
        'dashboard.current': '当前',
        'dashboard.rows': 'Dashboard 行数',
        'dashboard.columns': 'Dashboard 列数',
        'dashboard.scale': '显示比例（%）',
        'dashboard.note': 'Dashboard 与活跃会话区共用同一份活跃列表；行列范围为 1–4，默认 2 × 2；显示比例控制格子内容缩放，范围 50–100，默认 90。',
        'dashboard.loadFailed': '会话加载失败，点击重试',
        'dashboard.teamChip': 'Agent {total} · 活跃 {running}',
        'dashboard.teamHint': '该会话 {total} 个直接子智能体，{running} 个正在运行',
        'dashboard.quickGrid': '行列布局',
        'dashboard.newTask.title': '新建任务',
        'dashboard.newTask.hint': '点击后在这里新建任务，输入在下方',
        'dashboard.newTask.preparing': '正在准备新任务…',
        'dashboard.newTask.failed': '新任务准备失败：{message}',
        'dashboard.newTask.retry': '重试',
        'dashboard.newTask.unknownError': '未知错误',
        'busyCompat.title': '兼容 busy-workspace',
        'busyCompat.desc': '活跃会话行沿用 dsh-plugin-busy-workspace 的注意力着色、状态徽标与子智能体胶囊；未安装该插件时此项无影响。',
        'busy.pending.approval': '待审批',
        'busy.pending.planReview': '计划待审',
        'busy.pending.question': '待回答',
        'busy.pending.default': '待处理',
        'busy.subagentsRunning': '{n} 个子智能体运行中',
        'busy.age.now': '刚刚',
        'busy.age.minutes': '{n}分钟',
        'busy.age.hours': '{n}小时',
        'busy.age.days': '{n}天',
        'busy.age.months': '{n}个月',
        'busy.age.years': '{n}年',
        'time.now': '刚刚',
        'time.minutes': '{n} 分钟前',
        'time.hours': '{n} 小时前',
        'time.days': '{n} 天前',
        'time.date': '{date}',
        'ring.creditUnit': ' 额度单位',
        'ring.status.connecting': '正在连接余额服务…',
        'ring.status.loading': '正在查询余额…',
        'ring.status.unsupported': '该供应商不支持余额查询',
        'ring.status.unconfigured': '未找到可用的 API 凭证',
        'ring.status.permission': '余额接口权限不足',
        'ring.status.malformed': '余额接口返回格式异常',
        'ring.status.failed': '余额查询失败',
        'ring.status.timeout': '余额查询超时',
        'ring.status.unavailable': '账号服务不可用',
        'ring.status.signedOut': '未登录 DeepSeek 账号',
        'ring.status.default': '余额暂不可用',
        'ring.title.go': 'Go 套餐剩余',
        'ring.title.keyLimit': 'API Key 剩余额度',
        'ring.title.quotaUnits': '剩余额度',
        'ring.title.balance': '账户余额',
        'ring.provider.current': '当前供应商',
        'ring.stale': '（上次查询值）',
        'ring.window': '窗口',
        'ring.windowLeft': '{label} 剩余',
        'ring.resetAt': ' · 重置 {time}',
        'ring.paid': '充值余额',
        'ring.bonus': '赠金余额',
        'ring.reference': '参考金额配置',
        'ring.refreshing': '查询中…',
        'ring.refresh': '刷新',
        'ring.provider.reading': '正在读取当前模型',
        'ring.showingLast': '{status}，显示上次查询值',
        'ring.updated': '更新于 {time}',
        'ring.autoRefresh': '随模型切换刷新 · 每 60 秒更新',
        'ring.referenceCny': '满格参考（CNY）',
        'ring.referenceUsd': '满格参考（USD）',
        'ring.saving': '保存中…',
        'ring.saved': '已保存',
        'ring.saveFailed': '保存失败',
        'ring.save': '保存',
        'ring.usageSource': '来源：opencode Go 用量接口 · 圆环为真实可用剩余百分比（外圈滚动 / 中圈周 / 内圈月；周被月剩余封顶，5 小时同时被周与月封顶），不代表金额',
        'ring.goPrice': '当前模型价格',
        'ring.goPriceUnit': '官方基准单价：USD / 1M tokens',
        'ring.goPriceMultiplier': '部分时段按官方倍率计价',
        'ring.priceInput': '输入',
        'ring.priceOutput': '输出',
        'ring.priceCacheRead': '缓存读',
        'ring.priceCacheWrite': '缓存写',
        'ring.goFree': '免费模型 (free)',
        'ring.goPriceUnavailable': '尚未获取该模型的价格信息',
        'ring.goAllowance': '该模型月额度：{plans}',
        'ring.goFreeAllowance': '免费模型不占用 Go 付费额度',
        'ring.referenceFoot': '圆环显示参考：{unit}{per} / 圈 × {rings} 圈（最多 {unit}{total}），不代表账户额度上限',
      },
      en: {
        intro: 'NEVSTOP-LAB tweaks for DSH. Each item switches independently; the gear shows its settings, and turning one off restores native behavior.',
        note: 'Changes apply immediately and are saved to the plugin config file.',
        reset: 'Reset to defaults',
        'pluginConfig.title': 'Settings',
        example: 'Example',
        'config.expand': 'Show settings',
        'config.collapse': 'Hide settings',
        'key.newline': 'New line',
        'key.queue': 'Queue send',
        'key.steer': 'Steer send',
        'key.short.newline': 'new line',
        'key.short.queue': 'queue',
        'key.short.steer': 'steer',
        'key.hint.enter': 'New line in the draft',
        'key.hint.ctrlEnter': 'Deliver the selected way while running',
        'key.hint.shiftEnter': 'New line by default',
        'key.hint.altEnter': 'Steer by default (DSH ignores this combination natively)',
        'providerLabel.title': 'Model provider prefix',
        'providerLabel.desc': 'The composer model button and menu show "Provider · model" for the active model, so same-named models from different providers stay distinguishable.',
        'opencodeGo.title': 'OpenCode Go model list',
        'opencodeGo.hint': 'Fetches the latest models and prices with your OpenCode Go key, and refreshes when a new session opens.',
        'opencodeGo.refresh': 'Refresh models',
        'opencodeGo.refreshing': 'Refreshing…',
        'opencodeGo.unconfigured': 'OpenCode Go is not configured',
        'opencodeGo.idle': 'Not refreshed yet',
        'opencodeGo.ready': '{count} models in sync',
        'opencodeGo.partial': 'Refresh failed; using cached models ({count})',
        'opencodeGo.error': 'Refresh failed',
        'opencodeGo.applyFailed': 'Models were fetched, but updating the DSH config failed',
        'opencodeGo.updated': 'Updated {time}',
        'opencodeGo.error.permission': 'The key cannot access OpenCode Go',
        'opencodeGo.error.malformed': 'The model endpoint returned an unexpected shape',
        'opencodeGo.error.unsupported': 'The model endpoint is unavailable',
        'opencodeGo.error.timeout': 'The model endpoint timed out',
        'opencodeGo.error.failed': 'The model request failed',
        'opencodeGo.error.apply-failed': 'Writing the DSH model config failed',
        'opencodeGo.error.conflict': 'The config changed elsewhere; try again',
        'opencodeGo.error.settings-unavailable': 'The DSH settings service is unavailable',
        'opencodeGo.keysTitle': 'API keys and balances',
        'opencodeGo.addKey': 'Add key',
        'opencodeGo.saveKey': 'Save',
        'opencodeGo.removeKey': 'Remove',
        'opencodeGo.keyPlaceholder': 'Paste an OpenCode Go API key',
        'opencodeGo.newKeyPlaceholder': 'New key · paste an OpenCode Go API key',
        'opencodeGo.keyConfigured': 'Configured {masked} (leave blank to keep)',
        'opencodeGo.keyName': 'Key name',
        'opencodeGo.keyNamePlaceholder': 'Key name',
        'opencodeGo.keySaved': 'Saved',
        'opencodeGo.keyRemoved': 'Removed',
        'opencodeGo.keySaving': 'Saving…',
        'opencodeGo.keyError.invalid-key': 'The API key must be non-empty and contain no whitespace or control characters',
        'opencodeGo.keyError.invalid-name': 'The key name must be non-empty, have at most 80 characters, and contain no control characters',
        'opencodeGo.keyError.invalid-weight': 'The key weight must be a number between 0 and 10',
        'opencodeGo.keyError.invalid-tier': 'Unsupported plan tier',
        'opencodeGo.keyError.invalid-policy': 'Invalid routing policy values; check floors, pace shares and the minimum remaining amount',
        'opencodeGo.keyError.credentials-unavailable': 'The credentials service is unavailable',
        'opencodeGo.keyError.locked': 'The default key cannot be removed',
        'opencodeGo.keyError.not-found': 'That key no longer exists',
        'opencodeGo.keyError.failed': 'Action failed',
        'opencodeGo.ringTitle': 'Effective remaining: 5h {rolling}% · week {weekly}% · month {monthly}%',
        'opencodeGo.ringUnavailable': 'Waiting for usage data',
        'opencodeGo.selected': 'Selected for this session: {route}',
        'opencodeGo.fallback': 'No eligible key under short-window or amount floors; using pace fallback: {route}',
        'opencodeGo.fallbackUsage': 'Usage is unavailable; using the first configured subscription: {route}',
        'opencodeGo.usageError': 'Usage lookup failed: {error}',
        'opencodeGo.noKey': 'Save an OpenCode Go API key to query each key\'s usage and pick subscriptions by pace and remaining amount.',
        'opencodeGo.keyPickerTitle': 'Switch OpenCode Go Key',
        'opencodeGo.keyPickerLabel': 'Switch OpenCode Go Key, current: {name}',
        'opencodeGo.keyPickerHint': 'Applies to the current session only',
        'opencodeGo.autoSelect': 'Auto select',
        'opencodeGo.autoSelecting': 'Auto-selecting…',
        'opencodeGo.autoSelectLabel': 'Auto-select the recommended OpenCode Go key',
        'opencodeGo.autoSelectUnavailable': 'No key available for auto-selection',
        'opencodeGo.autoSelectFailed': 'Auto-selection failed',
        'opencodeGo.keyPeriod': 'Period ends {time}',
        'opencodeGo.keyPeriodTitle': 'Monthly quota reset (subscription period for this key)',
        'opencodeGo.keyWeightShort': 'Weight',
        'opencodeGo.keyWeight': 'Key weight',
        'opencodeGo.keyWeightHint': 'Key weight (0–10, default 1): higher weights carry more traffic and are preferred by auto-selection; manual selection is unaffected',
        'opencodeGo.weightHint': 'Key weight defaults to 1 (range 0–10): higher weights carry more traffic and are preferred by auto-selection; 0 only acts as a fallback when no positive-weight key is usable; manual selection is unaffected.',
        'opencodeGo.keyTier': 'Plan tier',
        'opencodeGo.keyTierShort': 'Tier',
        'opencodeGo.keyTierHint': 'The plan tier selects the model catalog monthly allowance used to convert remaining amounts',
        'opencodeGo.tier.go': 'Go',
        'opencodeGo.tier.go-plus': 'Go Plus',
        'opencodeGo.tier.go-teams': 'Go Teams',
        'opencodeGo.keyPace': 'Weight {weight} · M {monthlyUsed}%/{monthlyTarget}% · W {weeklyUsed}%/{weeklyTarget}% · score {score}',
        'opencodeGo.keyPaceTitle': 'Effective remaining is converted to monthly-quota points: the week is capped by monthly remaining, and 5h by both weekly and monthly remaining; Target = cycle progress × 100 × key weight ÷ average positive weight; before/after the slash is effective used%/target%; effective deficit = target − effective used + exhaustion penalty, exhaustion penalty = 10 × ln(real remaining fraction) (0 at 100% remaining, falls faster as remaining approaches zero, -∞ when exhausted); score = month share × month effective deficit + week share × week effective deficit; higher is preferred; month/week shares are {monthlyPace}/{weeklyPace}%',
        'opencodeGo.keyAmountBlocked': 'below the {threshold} floor · excluded from auto-selection',
        'opencodeGo.keySwitching': 'Switching…',
        'opencodeGo.keySwitchFailed': 'Key switch failed',
        'opencodeGo.policyTitle': 'Routing policy',
        'opencodeGo.thresholds': 'Short-window floors (5h / week, %)',
        'opencodeGo.paceLabel': 'Month / week pace shares (%)',
        'opencodeGo.minRemainingLabel': 'Minimum remaining amount (USD)',
        'opencodeGo.policyHint': 'Floors use effective remaining: the week is capped by monthly remaining, and 5h by both weekly and monthly remaining; month/week shares are normalized; 0 disables the amount floor; any window below the floor excludes the key from auto-selection.',
        'opencodeGo.savePolicy': 'Save policy',
        'opencodeGo.noSelection': 'No key meets the floors',
        'composerKeys.title': 'Composer keys',
        'composerKeys.desc': 'Pick new line / queue send / steer send for each key. The empty composer hint and the send button (square shape plus shortcut) follow this mapping; turn it off to restore the native button. Menus, IME composition and Alt combinations keep native behavior.',
        'sidebarPanels.title': 'Sidebar panel icons',
        'sidebarPanels.desc': 'The sidebar top becomes one row of icons: "New session" sits beside the panels, with names on hover. The button at the end of the list switches between the icon row and the official list.',
        'sidebarPanels.toOfficial': 'Switch to the official list',
        'sidebarPanels.toIcons': 'Switch to the icon row',
        'balanceChip.title': 'Balance ring',
        'balanceChip.desc': 'A balance or usage ring on the right of the composer: hover for details, click to refresh, and set the reference amounts of a full ring in the panel.',
        'machineBadge.title': 'This machine',
        'machineBadge.desc': 'Keeps this machine\'s name, DSH version, profile and CPU/memory/disk usage at the bottom of the sidebar; visible items, line count and alert thresholds are configurable, and the browser tab title carries the same prefix.',
        'machineBadge.label': 'Display name',
        'machineBadge.labelHint': 'Leave empty to use the host name. Over a remote connection, a recognizable name such as "Office PC" is easier to tell apart.',
        'machineBadge.profile': 'profile',
        'machineBadge.hostname': 'Host name',
        'machineBadge.user': 'Signed-in user',
        'machineBadge.platform': 'Platform',
        'machineBadge.version': 'DSH version',
        'machineBadge.unavailable': 'Reading this machine\'s details failed; only the display name will be shown.',
        'machineBadge.cpu': 'CPU',
        'machineBadge.memory': 'MEM',
        'machineBadge.disk': 'Disk',
        'machineBadge.ip': 'IP',
        'machineBadge.items': 'Visible items',
        'machineBadge.item.hostname': 'Host name',
        'machineBadge.item.ip': 'IP address',
        'machineBadge.item.version': 'DSH version',
        'machineBadge.item.profile': 'DSH profile',
        'machineBadge.item.cpu': 'CPU',
        'machineBadge.item.memory': 'Memory',
        'machineBadge.item.disk': 'Disk',
        'machineBadge.maxLines': 'Max lines',
        'machineBadge.maxLinesHint': 'One line truncates; two or more wrap and hide overflow (1–6 lines).',
        'machineBadge.thresholds': 'Alert thresholds',
        'machineBadge.warnLevel': 'Warn',
        'machineBadge.dangerLevel': 'Danger',
        'machineBadge.thresholdHint': 'Compared with the rounded percentage: yellow at the warn threshold, red at the danger threshold; warn must stay below danger.',
        'machineBadge.preview': 'Live preview',
        'machineBadge.previewHint': 'Matches the bottom-left badge, including wrapping and threshold colours.',
        'machineBadge.previewEmpty': 'Select at least one item to see the preview.',
        'lanAccess.title': 'LAN access',
        'lanAccess.desc': 'On by default: phones, tablets and computers on the same LAN open the DSH page without a password. The port defaults to 8787 (configurable; 0 picks a random free port), using the machine name (http://<hostname>.local:<port>) or the LAN IP. Only LAN addresses are exposed; desktop and local access stay unchanged.',
        'lanAccess.port': 'LAN access port',
        'lanAccess.portHint': 'Default 8787; 0 picks a random free port. Click Apply to save and restart LAN listening (an unchanged port still restarts; 0 picks a new random port).',
        'lanAccess.portInvalid': 'Port must be an integer from 0 to 65535; 0 picks a random port.',
        'lanAccess.apply': 'Apply',
        'lanAccess.applying': 'Applying…',
        'lanAccess.applyFailed': 'Apply failed; the port was not updated. Refresh the page and try again.',
        'lanAccess.errors': 'Listen error: ',
        'lanAccess.urls': 'Access URLs',
        'lanAccess.loading': 'Reading LAN access status…',
        'lanAccess.failed': 'Could not read LAN access status. Refresh the page to retry.',
        'lanAccess.disabled': 'LAN access is off',
        'lanAccess.noAddress': 'No LAN address is available right now; it refreshes automatically once the network is up.',
        'lanAccess.hostnameHint': 'Machine-name access depends on the LAN resolving the name (mDNS .local or LLMNR bare host name).',
        'lanAccess.warn': 'Anyone on this LAN can operate DSH and view settings like the local user. Use it only on trusted networks.',
        'frpAccess.title': 'Public frp mapping',
        'frpAccess.desc': 'Off by default: maps this DSH instance to an HTTPS path on frps through the managed frpc, with TLS verification and a login portal.',
        'frpAccess.serverAddr': 'frps address',
        'frpAccess.serverAddrHint': 'For example frp.example.com; frpc connects over WSS (default port 443).',
        'frpAccess.serverPort': 'Server port',
        'frpAccess.portInvalid': 'Port must be an integer from 1 to 65535.',
        'frpAccess.publicHost': 'Public domain',
        'frpAccess.publicHostHint': 'The domain nginx serves, for example www.example.com.',
        'frpAccess.name': 'Instance name',
        'frpAccess.nameHint': 'Enter only the name, for example office; the entry is always /dsh/<name>/. nginx /dsh/* routes it without per-instance nginx changes.',
        'frpAccess.nameInvalid': 'Instance name may contain lowercase letters, digits, hyphens and underscores (1–64 characters).',
        'frpAccess.credentialsTitle': 'Login and auth',
        'frpAccess.username': 'Login username',
        'frpAccess.password': 'Login password',
        'frpAccess.keepSecret': 'Leave blank to keep',
        'frpAccess.passwordConfigured': 'Password is set; leave blank to keep it',
        'frpAccess.passwordMissing': 'No password set yet (at least 8 characters)',
        'frpAccess.passwordInvalid': 'Password must be at least 8 characters.',
        'frpAccess.token': 'frps token',
        'frpAccess.tokenConfigured': 'Token is configured; leave blank to keep it',
        'frpAccess.tokenMissing': 'No token configured yet',
        'frpAccess.certTitle': 'TLS certificates (optional)',
        'frpAccess.certHint': 'WSS verifies the frps certificate with system CAs by default; optionally supply a custom CA and client certificate/key paths.',
        'frpAccess.caFile': 'CA certificate path',
        'frpAccess.serverName': 'Certificate hostname',
        'frpAccess.serverNameHint': 'Defaults to the frps address.',
        'frpAccess.certFile': 'Client certificate path',
        'frpAccess.keyFile': 'Client key path',
        'frpAccess.frpcPath': 'frpc path (optional)',
        'frpAccess.frpcPathHint': 'Leave blank to download and verify frpc 0.72.1 automatically; set a path to use an existing binary.',
        'frpAccess.save': 'Save and apply',
        'frpAccess.saving': 'Saving…',
        'frpAccess.saveFailed': 'Save failed; check the inputs and try again.',
        'frpAccess.saved': 'Saved and applied.',
        'frpAccess.restart': 'Reconnect',
        'frpAccess.restarting': 'Reconnecting…',
        'frpAccess.restartFailed': 'Reconnect failed.',
        'frpAccess.statusTitle': 'Mapping status',
        'frpAccess.state.disabled': 'Off',
        'frpAccess.state.waiting': 'Waiting for configuration',
        'frpAccess.state.provisioning': 'Preparing frpc…',
        'frpAccess.state.connecting': 'Connecting to frps…',
        'frpAccess.state.registering': 'Connected, registering entry…',
        'frpAccess.state.connected': 'Connected',
        'frpAccess.state.reconnecting': 'Disconnected, reconnecting…',
        'frpAccess.state.error': 'Start failed, retrying…',
        'frpAccess.loading': 'Reading public mapping status…',
        'frpAccess.failed': 'Could not read public mapping status. Refresh the page to retry.',
        'frpAccess.disabled': 'Public frp mapping is off',
        'frpAccess.urlLabel': 'Public URL',
        'frpAccess.open': 'Open entry',
        'frpAccess.missing': 'Still missing: {items}',
        'frpAccess.missing.serverAddr': 'frps address',
        'frpAccess.missing.publicHost': 'public domain',
        'frpAccess.missing.name': 'instance name',
        'frpAccess.missing.serverName': 'certificate hostname',
        'frpAccess.missing.token': 'frps token',
        'frpAccess.missing.login': 'login username and password',
        'frpAccess.missing.clientCert': 'client certificate and key must be paired',
        'frpAccess.missing.caFile': 'CA certificate file not found',
        'frpAccess.missing.clientKey': 'client key file not found',
        'frpAccess.missing.webServer': 'DSH webserver',
        'frpAccess.lastError': 'Last error: {error}',
        'frpAccess.securityNote': 'Only the HTTPS entry is provided; the login session lasts 1 day and then requires the password again.',
        'frpAccess.frpcVersion': 'frpc {version}',
        'frpAccess.localPort': 'Local portal port {port}',
        'frpAccess.footer.connected': 'frp connected',
        'frpAccess.footer.connecting': 'frp connecting',
        'frpAccess.footer.registering': 'frp registering',
        'frpAccess.footer.provisioning': 'frp preparing',
        'frpAccess.footer.waiting': 'frp needs config',
        'frpAccess.footer.reconnecting': 'frp reconnecting',
        'frpAccess.footer.error': 'frp connection failed',
        'frpAccess.footer.checking': 'frp checking',
        'frpAccess.footer.unknown': 'frp status unknown',
        'frpAccess.footer.title': 'Public frp mapping status',
        'frpAccess.footer.openConfig': 'Click to open settings',
        'queueDock.title': 'Queue messages expanded',
        'queueDock.desc': 'Queued messages stay expanded by default while a turn is running. Turn it off to return to the native collapsed counter; manual expand and collapse keep working either way.',
        'memo.title': 'Memo',
        'memo.desc': 'Reminders and follow-ups an Agent records for this session in the right sidebar, grouped by your prompt, checkable, and one double-click away from the input box. Off by default; enable it here when needed.',
        'memo.tabTitle': 'Memo',
        'memo.tabDesc': 'This session\'s reminders and follow-ups, grouped by turn',
        'memo.empty': 'Nothing recorded for this session yet. Reminders and follow-ups an Agent raises will appear here.',
        'memo.loading': 'Reading memo…',
        'memo.error': 'Reading the memo failed. The session and other features are unaffected.',
        'memo.renderError': 'Rendering the memo panel failed. Reopen the panel to recover; the session and other features are unaffected.',
        'memo.storeUnreadable': 'Reading the memo file failed; the original file is kept. Check the memo folder or restore a `.bak` backup, then refresh.',
        'memo.storeRecovered': 'The main memo file is unavailable; showing the latest backup. The next write restores the main file.',
        'memo.retry': 'Retry',
        'memo.turn': 'Turn {turn}',
        'memo.newTurn': '(new turn)',
        'memo.untitledTurn': 'Unidentified turn',
        'memo.badge': 'Memo {unfinished}/{total}',
        'memo.badgeDone': 'Memo ✓',
        'memo.badgeTitle': '{unfinished} of {total} unfinished',
        'memo.badgeEmpty': 'Memo',
        'memo.badgeEmptyTitle': 'No memo items in this session yet',
        'memo.menu.append': 'Append to input',
        'memo.menu.copy': 'Copy text',
        'memo.menu.complete': 'Mark done',
        'memo.menu.uncomplete': 'Mark not done',
        'memo.menu.more': 'Item actions',
        'memo.menu.jump': 'Jump to the original text',
        'memo.jumpQuoteMiss': 'Jumped to turn {turn}, but could not locate the original text',
        'memo.autoCloseLabel': 'Close the panel when the last item is done',
        'memo.autoCloseDesc': 'Collapses the Memo panel once the last item is checked off; turn it off to keep the panel open.',
        'memo.directHead': 'Double-click action',
        'memo.direct.append': 'Append to input',
        'memo.direct.menu': 'Open item menu',
        'memo.direct.copy': 'Copy text',
        'memo.direct.none': 'Do nothing',
        'memo.injectLabel': 'Inject the Agent prompt',
        'memo.injectDesc': 'Tells an Agent to review the Memo before ending a turn and tick off what it no longer needs. Turning it off removes both the tool and the prompt text from the model side.',
        'memo.calloutsLabel': 'Capture callouts and checklists',
        'memo.calloutsDesc': 'Records the callout blocks and closing checklists of a reply at turn end, without waiting for the Agent to call the tool.',
        'memo.extractLabel': 'Extract reminders (lightweight model)',
        'memo.extractDesc': 'One small request per turn reads only this turn\'s prompt and final reply and quotes what the user must act on; turning it off keeps only the callout and checklist rules.',
        'memo.closed.user': 'You',
        'memo.closed.agent': 'Agent',
        'memo.closed.rule': 'Rule',
        'memo.closed.userTip': 'You ticked it off',
        'memo.closed.agentDone': 'The Agent judged it done this turn',
        'memo.closed.agentObsolete': 'The Agent judged it obsolete',
        'memo.closed.agentDuplicate': 'The Agent judged it a duplicate',
        'memo.closed.ruleSuperseded': 'Superseded by a newer wording (rule)',
        'memo.closed.ruleDeduped': 'Near-duplicate (rule)',
        'memo.closed.ruleConfirmed': 'The reply marked it fixed or verified on the same line (rule)',
        'memo.closed.ruleSemantic': 'The model judged it a duplicate or superseded',
        'memo.semanticLabel': 'Semantic dedupe (model)',
        'memo.semanticDesc': 'One small request per turn checks which open items are the same thing, keeps the newest and ticks the older ones. Falls back to text-similarity dedupe only when the model is unavailable.',
        'memo.extractProvider': 'Extractor provider',
        'memo.extractModel': 'Extractor model',
        'memo.extractModelHint': 'Leave both empty to follow the default model: {provider} · {model}',
        'memo.extractUsing': 'Extractor uses: {provider} · {model}',
        'memo.followDefault': 'Follow the default model',
        'memo.extractPromptHint': 'Edit this instruction in place; clearing it restores the built-in text.',
        'memo.extractPromptLabel': 'Internal instruction for extraction',
        'memo.reviewPromptLabel': 'Review instruction injected into the agent',
        'memo.reviewPromptHint': 'Edit this injected instruction in place; clearing it restores the built-in text. Turning the switch above off stops injecting it.',
        'memo.resetPrompt': 'Restore the built-in instruction',
        'memo.masterHint': 'The master switch lives in the Memo card on the plugin settings page (Plugins → dsh-nevstop-lab-flavor → Settings).',
        'memo.expandAll': 'Expand all',
        'memo.collapseAll': 'Collapse all',
        'memo.collapseDone': 'Collapse finished turns',
        'memo.review': 'Review',
        'memo.reviewTip': 'Put the review instruction into the composer: read open items, then tick the finished ones',
        'memo.reviewAdded': 'Review instruction added to the composer',
        'memo.reviewText': 'Review this session\'s memo: call memo_operation (op: read) for the open items, then use op: update to tick off what this turn finished, verified, made obsolete, or duplicated. Skip anything the evidence does not clearly support, and do not add new items.',
        'memo.reviewMissing': 'The last turn ended without a memo review (turn {turn}); {count} items are still open',
        'memo.doneSummaryPill': '{turns} turns · {items} memos',
        'memo.doneSummaryExpand': 'Expand these finished turns',
        'memo.doneSummaryCollapse': 'Collapse these finished turns',
        'memo.refresh': 'Refresh',
        'memo.refreshing': 'Refreshed',
        'memo.settings': 'Settings',
        'memo.shortcut': 'Open the memo panel',
        'memo.noSession': 'No session is open',
        'memo.added': 'Added to the input box',
        'memo.noInputApi': 'The Host exposes no input interface, so the draft was left unchanged',
        'memo.copied': 'Text copied',
        'memo.copyFailed': 'Copy failed',
        'memo.writeFailed': 'Saving failed (HTTP {status})',
        'memo.callout.note': 'Note',
        'memo.callout.tip': 'Tip',
        'memo.callout.important': 'Important',
        'memo.callout.warning': 'Warning',
        'memo.callout.caution': 'Caution',
        'memo.expand': 'Expand this turn',
        'memo.collapse': 'Collapse this turn',
        'memo.foldOpen': 'Expand subtasks',
        'memo.foldClose': 'Collapse subtasks',
        'memo.foldedOpen': '{count} open',
        'memo.jump': 'Jump to turn {turn}',
        'memo.jumpMissing': 'Turn {turn} is not loaded in Chat yet',
        'defaultModel.title': 'New session default model',
        'defaultModel.desc': 'Every new session starts with the model chosen here instead of the model of the previous session, so a wrong pick cannot cost extra. Existing sessions are untouched.',
        'defaultModel.provider': 'Provider',
        'defaultModel.model': 'Model',
        'defaultModel.none': 'Not selected',
        'defaultModel.loading': 'Reading the available models…',
        'defaultModel.unavailable': 'The model catalog could not be read. Check that you are signed in or that an API key is configured.',
        'defaultModel.missing': 'The saved model is not in the current catalog; pick it again.',
        'defaultModel.openOnly': 'The saved provider {provider} is outside the OpenCode Go selection; pick opencode-go again.',
        'defaultModel.pickFirst': 'Pick a provider and a model to enable this.',
        'defaultModel.applied': 'New sessions will use {provider} · {model}',
        'settingsFailed': 'Loading the NEVSTOP-LAB settings failed. Refresh the page; report it if it keeps happening.',
        'update.unknown': 'version unknown',
        'update.check': 'Check',
        'update.checking': 'checking…',
        'update.upToDate': 'up to date',
        'update.available': '{tag} available',
        'update.applyRelease': 'Update to release {tag}',
        'update.applyTag': 'Update to tag {tag}',
        'update.applyVersion': 'Update to {tag}',
        'update.partRelease': 'release {tag}',
        'update.partTag': 'tag {tag}',
        'update.updating': 'updating…',
        'update.installed': '{tag} installed; reload to apply',
        'update.failed': 'check failed',
        'update.manual': 'the Host exposes no install interface',
        'update.noTag': 'no usable tag',
        'update.noCommit': 'could not resolve the commit for the tag',
        'update.repin': 'This install is not a git copy pinned to a full commit, so the Host refuses to update it. Run once: dsh plugin --profile <profile> add {spec}',
        'activeSessions.title': 'Active sessions region',
        'activeSessions.desc': 'Lists recently active sessions above Workspaces, newest activity first; the Workspaces list folds into one title row and starts collapsed. The Dashboard button beside the title opens a multi-session preview while the current session keeps the input area below.',
        'activeSessions.window': 'Active window (hours)',
        'activeSessions.fallback': 'Rows when nothing is active',
        'activeSessions.heading': 'Active sessions',
        'activeSessions.empty': 'No active sessions in the last {hours} hours',
        'activeSessions.fallbackHint': 'No active sessions in the last {hours} hours; showing the {count} most recent',
        'activeSessions.untitled': 'Untitled',
        'activeSessions.ungrouped': 'Ungrouped',
        'activeSessions.defaultWorkspace': 'Default workspace',
        'activeSessions.toggle': 'Collapse or expand the active sessions region',
        'activeSessions.actions': 'Session actions',
        'activeSessions.running': 'Running',
        'activeSessions.idle': 'Idle',
        'dashboard.title': 'Active sessions dashboard',
        'dashboard.open': 'Open the active sessions dashboard',
        'dashboard.close': 'Close dashboard',
        'dashboard.grid': '{rows} × {columns}',
        'dashboard.hint': 'Click a cell to switch the input below; double-click its title to exit and open that session',
        'dashboard.pickHint': 'Pick a cell above to choose the session to type into',
        'dashboard.readOnly': 'Read-only',
        'dashboard.current': 'Current',
        'dashboard.rows': 'Dashboard rows',
        'dashboard.columns': 'Dashboard columns',
        'dashboard.scale': 'Display scale (%)',
        'dashboard.note': 'The dashboard shares the active sessions list; rows and columns range from 1–4 and default to 2 × 2. Display scale controls cell content zoom, ranges from 50–100, and defaults to 90.',
        'dashboard.loadFailed': 'Failed to load this session; click to retry',
        'dashboard.teamChip': 'Agent {total} · {running} active',
        'dashboard.teamHint': '{total} direct subagents in this session, {running} running',
        'dashboard.quickGrid': 'Grid layout',
        'dashboard.newTask.title': 'New task',
        'dashboard.newTask.hint': 'Click to start a task; type in the input below',
        'dashboard.newTask.preparing': 'Preparing a new task…',
        'dashboard.newTask.failed': 'Could not prepare the new task: {message}',
        'dashboard.newTask.retry': 'Retry',
        'dashboard.newTask.unknownError': 'unknown error',
        'busyCompat.title': 'busy-workspace compatibility',
        'busyCompat.desc': 'Active session rows follow dsh-plugin-busy-workspace attention colours, status badges and the subagent chip. Has no effect when that plugin is not installed.',
        'busy.pending.approval': 'Approval',
        'busy.pending.planReview': 'Plan review',
        'busy.pending.question': 'Answer',
        'busy.pending.default': 'Pending',
        'busy.subagentsRunning': '{n} subagents running',
        'busy.age.now': 'now',
        'busy.age.minutes': '{n}min',
        'busy.age.hours': '{n}h',
        'busy.age.days': '{n}d',
        'busy.age.months': '{n}mo',
        'busy.age.years': '{n}y',
        'time.now': 'now',
        'time.minutes': '{n} min ago',
        'time.hours': '{n} h ago',
        'time.days': '{n} d ago',
        'time.date': '{date}',
        'ring.creditUnit': ' credit',
        'ring.status.connecting': 'Connecting to the balance service…',
        'ring.status.loading': 'Reading the balance…',
        'ring.status.unsupported': 'This provider has no balance API',
        'ring.status.unconfigured': 'No usable API credential found',
        'ring.status.permission': 'The balance API denied access',
        'ring.status.malformed': 'The balance API returned an unexpected shape',
        'ring.status.failed': 'Balance read failed',
        'ring.status.timeout': 'Balance read timed out',
        'ring.status.unavailable': 'The account service is unavailable',
        'ring.status.signedOut': 'Not signed in to DeepSeek',
        'ring.status.default': 'Balance unavailable',
        'ring.title.go': 'Go plan remaining',
        'ring.title.keyLimit': 'API key remaining quota',
        'ring.title.quotaUnits': 'Remaining quota',
        'ring.title.balance': 'Account balance',
        'ring.provider.current': 'Current provider',
        'ring.stale': ' (last known value)',
        'ring.window': 'Window',
        'ring.windowLeft': '{label} remaining',
        'ring.resetAt': ' · resets {time}',
        'ring.paid': 'Paid balance',
        'ring.bonus': 'Bonus balance',
        'ring.reference': 'Reference amounts',
        'ring.refreshing': 'Reading…',
        'ring.refresh': 'Refresh',
        'ring.provider.reading': 'Reading the current model',
        'ring.showingLast': '{status} — showing the last known value',
        'ring.updated': 'Updated {time}',
        'ring.autoRefresh': 'Refreshes on model switch · every 60 seconds',
        'ring.referenceCny': 'Full ring (CNY)',
        'ring.referenceUsd': 'Full ring (USD)',
        'ring.saving': 'Saving…',
        'ring.saved': 'Saved',
        'ring.saveFailed': 'Save failed',
        'ring.save': 'Save',
        'ring.usageSource': 'Source: opencode Go usage API · rings show effective remaining percentage (outer: rolling, middle: weekly, inner: monthly; weekly capped by monthly remaining and 5h by both weekly and monthly remaining), not an amount',
        'ring.goPrice': 'Current model price',
        'ring.goPriceUnit': 'Official base rates: USD / 1M tokens',
        'ring.goPriceMultiplier': 'Official time-based multipliers apply in some windows',
        'ring.priceInput': 'Input',
        'ring.priceOutput': 'Output',
        'ring.priceCacheRead': 'Cache read',
        'ring.priceCacheWrite': 'Cache write',
        'ring.goFree': 'Free model (free)',
        'ring.goPriceUnavailable': 'Pricing for this model has not been fetched yet',
        'ring.goAllowance': 'Model monthly allowance: {plans}',
        'ring.goFreeAllowance': 'Free models do not use paid Go allowance',
        'ring.referenceFoot': 'Ring reference: {unit}{per} per ring × {rings} rings (up to {unit}{total}); not an account limit',
      },
    }

    /** 当前语言的翻译函数；apply 时绑定到 locale 服务，未绑定时原样返回键。 */
    let t = (key) => key

    /**
     * 内置发送按钮的本地化标签，用来判断「普通回车当前会走哪种投递」。
     * 运行中且草稿可发送时，主按钮 aria-label 就是排队发送 / 插话发送之一。
     * 任一都匹配不上按「空闲 / 未知」处理，回退普通回车。
     */
    const QUEUE_LABELS = ['排队发送', 'Mensagem de fila', 'mensaje de cola', "Message de file d'attente", 'Queue message', 'Warteschlangennachricht', 'Сообщение в очереди', 'メッセージをキューに追加']
    const STEER_LABELS = ['插话发送', '実行中の指示にメッセージを追加', 'Guider avec ce message', 'Mit Nachricht lenken', 'Orientar com mensagem', 'Redirigir mensaje', 'Steer message', 'Направить сообщение']

    function clampInt(value, fallback, min, max) {
      if (value === null || value === undefined || value === '') return fallback
      const number = typeof value === 'number' ? value : Number(value)
      if (!Number.isFinite(number)) return fallback
      return Math.min(max, Math.max(min, Math.round(number)))
    }

    function text(value, fallback) {
      return typeof value === 'string' ? value.trim() : fallback
    }

    function normalizeMachineThreshold(value, fallback) {
      const raw = value !== null && typeof value === 'object' ? value : {}
      const danger = clampInt(raw.danger, fallback.danger, 2, 100)
      return { warn: Math.min(clampInt(raw.warn, fallback.warn, 1, 99), danger - 1), danger }
    }

    function normalize(raw) {
      const src = raw !== null && typeof raw === 'object' ? raw : {}
      const features = src.features !== null && typeof src.features === 'object' ? src.features : {}
      const keys = src.composerKeys !== null && typeof src.composerKeys === 'object' ? src.composerKeys : {}
      const active = src.activeSessions !== null && typeof src.activeSessions === 'object' ? src.activeSessions : {}
      const dashboard = src.dashboard !== null && typeof src.dashboard === 'object' ? src.dashboard : {}
      const lanAccess = src.lanAccess !== null && typeof src.lanAccess === 'object' ? src.lanAccess : {}
      const frpAccess = src.frpAccess !== null && typeof src.frpAccess === 'object' ? src.frpAccess : {}
      const fixModel = src.defaultModel !== null && typeof src.defaultModel === 'object' ? src.defaultModel : {}
      const machine = src.machine !== null && typeof src.machine === 'object' ? src.machine : {}
      const machineItems = machine.items !== null && typeof machine.items === 'object' ? machine.items : {}
      const machineThresholds = machine.thresholds !== null && typeof machine.thresholds === 'object' ? machine.thresholds : {}
      const update = src.update !== null && typeof src.update === 'object' ? src.update : {}
      const memo = src.memo !== null && typeof src.memo === 'object' ? src.memo : {}
      const pick = (value, fallback) => (KEY_BEHAVIORS.includes(value) ? value : fallback)
      const pickDoubleClick = (value, fallback) => (['append', 'menu', 'copy', 'none'].includes(value) ? value : fallback)
      const pickPort = (value, fallback) => {
        if (value === null || value === undefined || value === '') return fallback
        const number = typeof value === 'number' ? value : Number(value)
        return Number.isFinite(number) && Number.isInteger(number) && number >= 0 && number <= 65535 ? number : fallback
      }
      const pickServicePort = (value, fallback) => {
        if (value === null || value === undefined || value === '') return fallback
        const number = typeof value === 'number' ? value : Number(value)
        return Number.isFinite(number) && Number.isInteger(number) && number >= 1 && number <= 65535 ? number : fallback
      }
      const pickName = (value, fallback) => {
        if (typeof value !== 'string') return fallback
        let name = value.trim().toLowerCase()
        if (name === '') return fallback
        name = name.replace(/^\/+|\/+$/g, '')
        if (name.startsWith('dsh/')) name = name.slice(4)
        if (name === '' || name.length > 64 || name.includes('/') || name.includes('..') || !/^[a-z0-9][a-z0-9_-]*$/.test(name)) return fallback
        return name
      }
      return {
        features: {
          providerLabel: typeof features.providerLabel === 'boolean' ? features.providerLabel : DEFAULTS.features.providerLabel,
          composerKeys: typeof features.composerKeys === 'boolean' ? features.composerKeys : DEFAULTS.features.composerKeys,
          sidebarPanels: typeof features.sidebarPanels === 'boolean' ? features.sidebarPanels : DEFAULTS.features.sidebarPanels,
          balanceChip: typeof features.balanceChip === 'boolean' ? features.balanceChip : DEFAULTS.features.balanceChip,
          activeSessions: typeof features.activeSessions === 'boolean' ? features.activeSessions : DEFAULTS.features.activeSessions,
          defaultModel: typeof features.defaultModel === 'boolean' ? features.defaultModel : DEFAULTS.features.defaultModel,
          busyWorkspaceCompat: typeof features.busyWorkspaceCompat === 'boolean' ? features.busyWorkspaceCompat : DEFAULTS.features.busyWorkspaceCompat,
          machineBadge: typeof features.machineBadge === 'boolean' ? features.machineBadge : DEFAULTS.features.machineBadge,
          queueDock: typeof features.queueDock === 'boolean' ? features.queueDock : DEFAULTS.features.queueDock,
          lanAccess: typeof features.lanAccess === 'boolean' ? features.lanAccess : DEFAULTS.features.lanAccess,
          frpAccess: typeof features.frpAccess === 'boolean' ? features.frpAccess : DEFAULTS.features.frpAccess,
          memo: typeof features.memo === 'boolean' ? features.memo : DEFAULTS.features.memo,
        },
        composerKeys: {
          enter: pick(keys.enter, DEFAULTS.composerKeys.enter),
          ctrlEnter: pick(keys.ctrlEnter, DEFAULTS.composerKeys.ctrlEnter),
          shiftEnter: pick(keys.shiftEnter, DEFAULTS.composerKeys.shiftEnter),
          altEnter: pick(keys.altEnter, DEFAULTS.composerKeys.altEnter),
        },
        activeSessions: {
          windowHours: clampInt(active.windowHours, DEFAULTS.activeSessions.windowHours, 1, 168),
          fallbackCount: clampInt(active.fallbackCount, DEFAULTS.activeSessions.fallbackCount, 1, 50),
        },
        dashboard: {
          rows: clampInt(dashboard.rows, DEFAULTS.dashboard.rows, 1, 4),
          columns: clampInt(dashboard.columns, DEFAULTS.dashboard.columns, 1, 4),
          scale: clampInt(dashboard.scale, DEFAULTS.dashboard.scale, 50, 100),
        },
        lanAccess: {
          port: pickPort(lanAccess.port, DEFAULTS.lanAccess.port),
        },
        frpAccess: {
          serverAddr: text(frpAccess.serverAddr, DEFAULTS.frpAccess.serverAddr).toLowerCase(),
          serverPort: pickServicePort(frpAccess.serverPort, DEFAULTS.frpAccess.serverPort),
          publicHost: text(frpAccess.publicHost, DEFAULTS.frpAccess.publicHost).toLowerCase().replace(/\.+$/, ''),
          name: pickName(
            typeof frpAccess.name === 'string'
              ? frpAccess.name
              : (typeof frpAccess.publicPath === 'string' && frpAccess.publicPath.startsWith('/dsh/') ? frpAccess.publicPath : ''),
            DEFAULTS.frpAccess.name,
          ),
          serverName: text(frpAccess.serverName, DEFAULTS.frpAccess.serverName).toLowerCase(),
          caFile: text(frpAccess.caFile, DEFAULTS.frpAccess.caFile),
          certFile: text(frpAccess.certFile, DEFAULTS.frpAccess.certFile),
          keyFile: text(frpAccess.keyFile, DEFAULTS.frpAccess.keyFile),
          frpcPath: text(frpAccess.frpcPath, DEFAULTS.frpAccess.frpcPath),
        },
        defaultModel: {
          provider: text(fixModel.provider, DEFAULTS.defaultModel.provider),
          model: text(fixModel.model, DEFAULTS.defaultModel.model),
          reasoningEffort: text(fixModel.reasoningEffort, DEFAULTS.defaultModel.reasoningEffort),
        },
        memo: {
          injectPrompt: typeof memo.injectPrompt === 'boolean' ? memo.injectPrompt : DEFAULTS.memo.injectPrompt,
          reviewPrompt: typeof memo.reviewPrompt === 'string' ? memo.reviewPrompt : DEFAULTS.memo.reviewPrompt,
          autoCallouts: typeof memo.autoCallouts === 'boolean' ? memo.autoCallouts : DEFAULTS.memo.autoCallouts,
          autoExtract: typeof memo.autoExtract === 'boolean' ? memo.autoExtract : DEFAULTS.memo.autoExtract,
          semanticDedupe: typeof memo.semanticDedupe === 'boolean' ? memo.semanticDedupe : DEFAULTS.memo.semanticDedupe,
          extractProvider: text(memo.extractProvider, DEFAULTS.memo.extractProvider),
          extractModel: text(memo.extractModel, DEFAULTS.memo.extractModel),
          extractPrompt: typeof memo.extractPrompt === 'string' ? memo.extractPrompt : DEFAULTS.memo.extractPrompt,
          autoCloseDone: typeof memo.autoCloseDone === 'boolean' ? memo.autoCloseDone : DEFAULTS.memo.autoCloseDone,
          doubleClick: pickDoubleClick(memo.doubleClick, DEFAULTS.memo.doubleClick),
        },
        machine: {
          label: text(machine.label, DEFAULTS.machine.label),
          items: Object.fromEntries(MACHINE_ITEM_KEYS.map((key) => [key, typeof machineItems[key] === 'boolean' ? machineItems[key] : DEFAULTS.machine.items[key]])),
          thresholds: Object.fromEntries(MACHINE_METRIC_KEYS.map((key) => [key, normalizeMachineThreshold(machineThresholds[key], DEFAULTS.machine.thresholds[key])])),
          maxLines: clampInt(machine.maxLines, DEFAULTS.machine.maxLines, 1, 6),
        },
        update: {
          latest: text(update.latest, DEFAULTS.update.latest),
        },
      }
    }

    let cfg = normalize(DEFAULTS)
    const listeners = new Set()
    let memoDefaults = { prompt: '', review: '' }
    /** 会话作用域服务：`sessions.scope(id).conversation.loadOlder()` 是 Chat 翻历史的正式入口。 */
    let memoSessions = null
    /** 侧栏服务：面板的展开状态与关闭入口都在这里，最后一条勾完时用它收起面板。 */
    let memoSidebar = null

    function emit() {
      if (cfg.features.activeSessions !== true && dashboardState.open === true) dashboardState.open = false
      dashboardBump()
      for (const listener of listeners) listener(cfg)
    }

    function load() {
      fetch(CONFIG_URL, { headers: { accept: 'application/json' } })
        .then((response) => response.json())
        .then((body) => {
          if (body && body.config) {
            cfg = normalize(body.config)
            if (body.memoDefaults !== null && body.memoDefaults !== undefined) {
              memoDefaults = {
                prompt: typeof body.memoDefaults.prompt === 'string' ? body.memoDefaults.prompt : '',
                review: typeof body.memoDefaults.review === 'string' ? body.memoDefaults.review : '',
              }
            }
            emit()
          }
        })
        .catch(() => {})
    }

    function save(next) {
      cfg = normalize(next)
      emit()
      return fetch(CONFIG_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(cfg),
      }).then((response) => response.ok).catch(() => false)
    }

    function useConfig() {
      const [value, setValue] = React.useState(cfg)
      React.useEffect(() => {
        const listener = (next) => setValue(next)
        listeners.add(listener)
        setValue(cfg)
        return () => listeners.delete(listener)
      }, [])
      return value
    }

    // ---------- OpenCode Go model catalog (Host cache + refresh) ----------

    const OPENCODE_GO_CACHE_KEY = 'dsh-nevstop-lab-flavor:opencode-go-state'
    const OPENCODE_GO_DEFAULT_WEIGHT = 1
    const OPENCODE_GO_MAX_WEIGHT = 10
    const OPENCODE_GO_DEFAULT_TIER = 'go'
    const OPENCODE_GO_TIERS = ['go', 'go-plus', 'go-teams']
    const OPENCODE_GO_TIER_ALLOWANCE = { go: 'go', 'go-plus': 'goPlus', 'go-teams': 'goTeams' }
    const OPENCODE_GO_LIMIT_SHARE = { rolling: 0.2, weekly: 0.5, monthly: 1 }
    const OPENCODE_GO_DEFAULT_PACE = { monthly: 70, weekly: 30 }
    const OPENCODE_GO_EXHAUSTION_PENALTY = 10
    const OPENCODE_GO_DEFAULT_MIN_USD = 1
    const OPENCODE_GO_MAX_MIN_USD = 1000
    const OPENCODE_GO_WEEK_MS = 7 * 24 * 60 * 60 * 1000

    function opencodeGoStorage() {
      try {
        return globalThis !== undefined && globalThis.localStorage !== null && globalThis.localStorage !== undefined ? globalThis.localStorage : null
      } catch {
        return null
      }
    }

    const opencodeGoStore = {
      state: { configured: false, status: 'idle', refreshing: false, models: [], subscriptions: [], selection: null, thresholds: { rolling: 10, weekly: 10 }, paceWeights: { monthly: 70, weekly: 30 }, minRemainingUsd: 1, fetchedAt: null, appliedAt: null, error: null },
      pending: {},
      sequence: 0,
      listeners: new Set(),
    }

    function readOpencodeGoClientCache() {
      const storage = opencodeGoStorage()
      if (storage === null) return null
      try {
        const parsed = JSON.parse(storage.getItem(OPENCODE_GO_CACHE_KEY))
        if (parsed === null || typeof parsed !== 'object' || parsed.version !== 1) return null
        return parsed.state !== null && typeof parsed.state === 'object' ? parsed.state : null
      } catch {
        return null
      }
    }

    function writeOpencodeGoClientCache(state) {
      const storage = opencodeGoStorage()
      if (storage === null) return
      try {
        storage.setItem(OPENCODE_GO_CACHE_KEY, JSON.stringify({
          version: 1,
          state: {
            configured: state.configured,
            status: state.status,
            refreshing: false,
            models: state.models,
            subscriptions: state.subscriptions,
            selection: state.selection,
            thresholds: state.thresholds,
            paceWeights: state.paceWeights,
            minRemainingUsd: state.minRemainingUsd,
            fetchedAt: state.fetchedAt,
            appliedAt: state.appliedAt,
            error: state.error,
          },
        }))
      } catch {
        // 浏览器禁用存储或配额不足时只使用 Host 缓存。
      }
    }

    function normalizeOpencodeGoState(raw, previousSubscriptions) {
      if (raw === null || typeof raw !== 'object') return opencodeGoStore.state
      const models = Array.isArray(raw.models) ? raw.models.filter((model) => model !== null && typeof model === 'object' && typeof model.id === 'string') : []
      const cachedUsage = new Map()
      const priorLists = [
        Array.isArray(previousSubscriptions) ? previousSubscriptions : [],
        Array.isArray(opencodeGoStore.state.subscriptions) ? opencodeGoStore.state.subscriptions : [],
        Array.isArray(readOpencodeGoClientCache()?.subscriptions) ? readOpencodeGoClientCache().subscriptions : [],
      ]
      for (const list of priorLists) {
        for (const sub of list) {
          if (sub !== null && typeof sub === 'object' && typeof sub.route === 'string' && sub.usage !== null && typeof sub.usage === 'object' && sub.usage.state === 'ready' && !cachedUsage.has(sub.route)) {
            cachedUsage.set(sub.route, sub.usage)
          }
        }
      }
      const subscriptions = Array.isArray(raw.subscriptions)
        ? raw.subscriptions.filter((sub) => sub !== null && typeof sub === 'object' && typeof sub.id === 'string' && typeof sub.route === 'string').map((sub) => {
            let usage = sub.usage !== null && typeof sub.usage === 'object' ? sub.usage : null
            if ((usage === null || usage.state !== 'ready') && cachedUsage.has(sub.route)) usage = { ...cachedUsage.get(sub.route), stale: true }
            return { ...sub, weight: opencodeGoWeightOf(sub), tier: opencodeGoTierOf(sub), usage }
          })
        : []
      const thresholds = raw.thresholds !== null && typeof raw.thresholds === 'object' ? raw.thresholds : { rolling: 10, weekly: 10 }
      const paceSource = raw.paceWeights !== null && typeof raw.paceWeights === 'object' ? raw.paceWeights : null
      const paceRawMonthly = Number(paceSource?.monthly)
      const paceRawWeekly = Number(paceSource?.weekly)
      let paceMonthly = Number.isFinite(paceRawMonthly) ? Math.max(0, Math.min(100, paceRawMonthly)) : OPENCODE_GO_DEFAULT_PACE.monthly
      let paceWeekly = Number.isFinite(paceRawWeekly) ? Math.max(0, Math.min(100, paceRawWeekly)) : OPENCODE_GO_DEFAULT_PACE.weekly
      if (paceMonthly + paceWeekly <= 0) {
        paceMonthly = OPENCODE_GO_DEFAULT_PACE.monthly
        paceWeekly = OPENCODE_GO_DEFAULT_PACE.weekly
      } else {
        const total = paceMonthly + paceWeekly
        paceMonthly = Math.round((paceMonthly / total) * 10000) / 100
        paceWeekly = Math.round((100 - paceMonthly) * 100) / 100
      }
      const minRaw = Number(raw.minRemainingUsd)
      const minRemainingUsd = raw.minRemainingUsd !== null && raw.minRemainingUsd !== undefined && raw.minRemainingUsd !== '' && Number.isFinite(minRaw)
        ? Math.round(Math.max(0, Math.min(OPENCODE_GO_MAX_MIN_USD, minRaw)) * 100) / 100
        : OPENCODE_GO_DEFAULT_MIN_USD
      return {
        configured: raw.configured === true,
        status: typeof raw.status === 'string' ? raw.status : 'idle',
        refreshing: raw.refreshing === true,
        models,
        subscriptions,
        selection: raw.selection !== null && typeof raw.selection === 'object' && typeof raw.selection.route === 'string' ? raw.selection : null,
        thresholds: {
          rolling: Number.isFinite(Number(thresholds.rolling)) ? Math.max(0, Math.min(100, Number(thresholds.rolling))) : 10,
          weekly: Number.isFinite(Number(thresholds.weekly)) ? Math.max(0, Math.min(100, Number(thresholds.weekly))) : 10,
        },
        paceWeights: { monthly: paceMonthly, weekly: paceWeekly },
        minRemainingUsd,
        fetchedAt: typeof raw.fetchedAt === 'number' ? raw.fetchedAt : null,
        appliedAt: typeof raw.appliedAt === 'number' ? raw.appliedAt : null,
        error: typeof raw.error === 'string' ? raw.error : null,
      }
    }

    function applyOpencodeGoState(raw) {
      const next = normalizeOpencodeGoState(raw)
      opencodeGoStore.state = next
      writeOpencodeGoClientCache(next)
      for (const listener of opencodeGoStore.listeners) listener(next)
      return next
    }

    const initialOpencodeGoCache = readOpencodeGoClientCache()
    if (initialOpencodeGoCache !== null) {
      const hydrated = normalizeOpencodeGoState(initialOpencodeGoCache, [])
      opencodeGoStore.state = { ...hydrated, refreshing: false }
    }

    /** 读取缓存或触发一次强制刷新；按槽位与模型去重，过期响应不覆盖较新的状态。 */
    function opencodeGoLoad(force, model) {
      const modelId = typeof model === 'string' && model !== '' ? model : ''
      const slot = (force === true ? 'refresh' : 'get') + ':' + modelId
      if (opencodeGoStore.pending[slot]) return opencodeGoStore.pending[slot]
      const sequence = ++opencodeGoStore.sequence
      const url = force === true
        ? OPENCODE_GO_REFRESH_URL
        : OPENCODE_GO_URL + (modelId === '' ? '' : '?model=' + encodeURIComponent(modelId))
      const request = fetch(url, {
        method: force === true ? 'POST' : 'GET',
        headers: force === true
          ? { accept: 'application/json', 'content-type': 'application/json' }
          : { accept: 'application/json' },
        ...(force === true ? { body: JSON.stringify(modelId === '' ? {} : { model: modelId }) } : {}),
      })
        .then((response) => response.json())
        .then((body) => {
          if (sequence !== opencodeGoStore.sequence) return opencodeGoStore.state
          if (body && body.ok === true && body.state) return applyOpencodeGoState(body.state)
          return opencodeGoStore.state
        })
        .catch(() => opencodeGoStore.state)
        .finally(() => {
          if (opencodeGoStore.pending[slot] === request) opencodeGoStore.pending[slot] = null
        })
      opencodeGoStore.pending[slot] = request
      return request
    }

    function useOpencodeGoState() {
      const [value, setValue] = React.useState(opencodeGoStore.state)
      React.useEffect(() => {
        const listener = (next) => setValue(next)
        opencodeGoStore.listeners.add(listener)
        setValue(opencodeGoStore.state)
        return () => opencodeGoStore.listeners.delete(listener)
      }, [])
      return value
    }

    /** POST 变更 Key 列表或选路策略；响应中的最新状态统一写回 store。 */
    function opencodeGoAction(payload, model) {
      const sequence = ++opencodeGoStore.sequence
      return fetch(OPENCODE_GO_KEYS_URL, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({
          ...(payload || {}),
          ...(typeof model === 'string' && model !== '' ? { model } : {}),
        }),
      })
        .then((response) => response.json())
        .then((body) => {
          if (sequence !== opencodeGoStore.sequence) return { ok: false, error: 'superseded', state: opencodeGoStore.state }
          if (body && body.ok === true && body.state) {
            const next = applyOpencodeGoState(body.state)
            return { ok: true, state: next }
          }
          return { ok: false, error: body && typeof body.error === 'string' ? body.error : 'failed', state: opencodeGoStore.state }
        })
        .catch(() => ({ ok: false, error: 'failed', state: opencodeGoStore.state }))
    }

    function isOpencodeGoRoute(providerId, state) {
      if (typeof providerId !== 'string' || providerId === '') return false
      if (providerId === 'opencode-go' || /^opencode-go-\d+$/.test(providerId)) return true
      const subscriptions = state !== null && state !== undefined && Array.isArray(state.subscriptions) ? state.subscriptions : []
      return subscriptions.some((sub) => sub !== null && sub.route === providerId)
    }

    function opencodeGoModelInfo(providerId, modelId, state) {
      if (!isOpencodeGoRoute(providerId, state) || typeof modelId !== 'string' || state === null || state === undefined) return null
      const models = Array.isArray(state.models) ? state.models : []
      return models.find((model) => model !== null && model.id === modelId) || null
    }

    function opencodeGoSubscriptionInfo(providerId, state) {
      if (state === null || state === undefined || !Array.isArray(state.subscriptions)) return null
      return state.subscriptions.find((sub) => sub !== null && typeof sub === 'object' && sub.route === providerId) || null
    }

    function opencodeGoWeightOf(subscription) {
      const raw = subscription?.weight
      const value = Number(raw)
      return raw !== null && raw !== undefined && raw !== '' && typeof raw !== 'boolean' && Number.isFinite(value)
        ? Math.round(Math.max(0, Math.min(OPENCODE_GO_MAX_WEIGHT, value)) * 100) / 100
        : OPENCODE_GO_DEFAULT_WEIGHT
    }

    function opencodeGoTierOf(subscription) {
      const value = typeof subscription?.tier === 'string' ? subscription.tier.trim().toLowerCase() : ''
      return OPENCODE_GO_TIERS.includes(value) ? value : OPENCODE_GO_DEFAULT_TIER
    }

    /** 归一化选路策略，与 Host 保持同一口径。 */
    function opencodeGoPolicyOf(state) {
      const rawThresholds = state?.thresholds !== null && typeof state?.thresholds === 'object' ? state.thresholds : {}
      const rolling = Number(rawThresholds.rolling)
      const weekly = Number(rawThresholds.weekly)
      let monthly = Number(state?.paceWeights?.monthly)
      let weeklyPace = Number(state?.paceWeights?.weekly)
      if (!Number.isFinite(monthly)) monthly = OPENCODE_GO_DEFAULT_PACE.monthly
      if (!Number.isFinite(weeklyPace)) weeklyPace = OPENCODE_GO_DEFAULT_PACE.weekly
      monthly = Math.max(0, Math.min(100, monthly))
      weeklyPace = Math.max(0, Math.min(100, weeklyPace))
      if (monthly + weeklyPace <= 0) {
        monthly = OPENCODE_GO_DEFAULT_PACE.monthly
        weeklyPace = OPENCODE_GO_DEFAULT_PACE.weekly
      } else {
        const total = monthly + weeklyPace
        monthly = Math.round((monthly / total) * 10000) / 100
        weeklyPace = Math.round((100 - monthly) * 100) / 100
      }
      const minRaw = Number(state?.minRemainingUsd)
      const minRemainingUsd = state?.minRemainingUsd !== null && state?.minRemainingUsd !== undefined && state?.minRemainingUsd !== '' && Number.isFinite(minRaw)
        ? Math.round(Math.max(0, Math.min(OPENCODE_GO_MAX_MIN_USD, minRaw)) * 100) / 100
        : OPENCODE_GO_DEFAULT_MIN_USD
      return {
        thresholds: {
          rolling: Number.isFinite(rolling) ? Math.max(0, Math.min(100, rolling)) : 10,
          weekly: Number.isFinite(weekly) ? Math.max(0, Math.min(100, weekly)) : 10,
        },
        paceWeights: { monthly, weekly: weeklyPace },
        minRemainingUsd,
      }
    }

    function opencodeGoRemainingOf(subscription, window) {
      const row = subscription?.usage?.[window]
      if (row?.status === 'rate-limited') return 0
      const value = row?.remainingPercent
      return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : null
    }

    /** 余量 100% 无惩罚，趋近 0 时惩罚快速下降，耗尽为 -Infinity。 */
    function opencodeGoExhaustionPenalty(remainingPercent) {
      if (remainingPercent === null || remainingPercent === undefined) return 0
      return remainingPercent > 0 ? OPENCODE_GO_EXHAUSTION_PENALTY * Math.log(remainingPercent / 100) : -Infinity
    }

    /**
     * 与 Host 同口径：把三档原始剩余换算成各窗口的真实可用剩余。
     * 周被月总额度封顶；5 小时同时被周和月封顶。
     */
    function opencodeGoRealRemaining(rolling, weekly, monthly) {
      const finite = (value) => typeof value === 'number' && Number.isFinite(value)
      const raw = {
        rolling: finite(rolling) ? Math.max(0, Math.min(100, rolling)) : null,
        weekly: finite(weekly) ? Math.max(0, Math.min(100, weekly)) : null,
        monthly: finite(monthly) ? Math.max(0, Math.min(100, monthly)) : null,
      }
      const points = {
        rolling: raw.rolling === null ? null : (raw.rolling / 100) * OPENCODE_GO_LIMIT_SHARE.rolling,
        weekly: raw.weekly === null ? null : (raw.weekly / 100) * OPENCODE_GO_LIMIT_SHARE.weekly,
        monthly: raw.monthly === null ? null : (raw.monthly / 100) * OPENCODE_GO_LIMIT_SHARE.monthly,
      }
      return {
        rolling: points.rolling === null || points.weekly === null || points.monthly === null
          ? null
          : Math.max(0, Math.min(100, (Math.min(points.rolling, points.weekly, points.monthly) / OPENCODE_GO_LIMIT_SHARE.rolling) * 100)),
        weekly: points.weekly === null || points.monthly === null
          ? null
          : Math.max(0, Math.min(100, (Math.min(points.weekly, points.monthly) / OPENCODE_GO_LIMIT_SHARE.weekly) * 100)),
        monthly: raw.monthly,
      }
    }

    function opencodeGoMonthBefore(resetMs) {
      const date = new Date(resetMs)
      const year = date.getUTCFullYear()
      const month = date.getUTCMonth()
      const day = date.getUTCDate()
      const targetYear = month === 0 ? year - 1 : year
      const targetMonth = month === 0 ? 11 : month - 1
      const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate()
      date.setUTCFullYear(targetYear, targetMonth, Math.min(day, lastDay))
      return date.getTime()
    }

    function opencodeGoProgressOf(subscription, window, nowMs = Date.now()) {
      const value = subscription?.usage?.[window]?.resetAt
      if (typeof value !== 'string' || value === '') return 0
      const resetMs = Date.parse(value)
      if (!Number.isFinite(resetMs)) return 0
      const startMs = window === 'monthly' ? opencodeGoMonthBefore(resetMs) : resetMs - OPENCODE_GO_WEEK_MS
      if (!(resetMs > startMs)) return 0
      return Math.max(0, Math.min(1, (Number(nowMs) - startMs) / (resetMs - startMs)))
    }

    /** 与 Host 选路同公式：计算相对日期消耗、比例与剩余金额；返回未四舍五入的数值。 */
    function opencodeGoSubscriptionPace(subscription, state, nowMs = Date.now(), modelId = undefined) {
      const at = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now()
      const list = Array.isArray(state?.subscriptions)
        ? state.subscriptions.filter((sub) => sub !== null && sub !== undefined && typeof sub === 'object' && sub.configured === true)
        : []
      const weights = list.map((sub) => opencodeGoWeightOf(sub))
      const positive = weights.filter((weight) => weight > 0)
      const weightBar = positive.length > 0 ? positive.reduce((sum, weight) => sum + weight, 0) / positive.length : 1
      const weight = opencodeGoWeightOf(subscription)
      const tier = opencodeGoTierOf(subscription)
      const policy = opencodeGoPolicyOf(state)
      const remaining = {
        rolling: opencodeGoRemainingOf(subscription, 'rolling'),
        weekly: opencodeGoRemainingOf(subscription, 'weekly'),
        monthly: opencodeGoRemainingOf(subscription, 'monthly'),
      }
      const realRemaining = opencodeGoRealRemaining(remaining.rolling, remaining.weekly, remaining.monthly)
      const used = {
        rolling: realRemaining.rolling === null ? 0 : 100 - realRemaining.rolling,
        weekly: realRemaining.weekly === null ? 0 : 100 - realRemaining.weekly,
        monthly: realRemaining.monthly === null ? 0 : 100 - realRemaining.monthly,
      }
      const progress = {
        monthly: opencodeGoProgressOf(subscription, 'monthly', at),
        weekly: opencodeGoProgressOf(subscription, 'weekly', at),
      }
      const factor = weight / weightBar
      const target = {
        monthly: progress.monthly * 100 * factor,
        weekly: progress.weekly * 100 * factor,
      }
      const deficit = {
        monthly: target.monthly - used.monthly,
        weekly: target.weekly - used.weekly,
      }
      const penalty = {
        monthly: opencodeGoExhaustionPenalty(realRemaining.monthly),
        weekly: opencodeGoExhaustionPenalty(realRemaining.weekly),
      }
      const adjusted = {
        monthly: deficit.monthly + penalty.monthly,
        weekly: deficit.weekly + penalty.weekly,
      }
      const exhausted = adjusted.monthly === -Infinity || adjusted.weekly === -Infinity
      const score = exhausted
        ? -Infinity
        : (policy.paceWeights.monthly / 100) * adjusted.monthly + (policy.paceWeights.weekly / 100) * adjusted.weekly
      const ratio = target.monthly > 0 ? used.monthly / target.monthly : null
      const models = Array.isArray(state?.models) ? state.models : []
      const model = typeof modelId === 'string' && modelId !== '' ? models.find((item) => item !== null && item !== undefined && item.id === modelId) || null : null
      let amounts
      if (model !== null && model.free === true) {
        amounts = { mode: 'free', tier, allowance: null, remaining: null, threshold: policy.minRemainingUsd, pass: true }
      } else {
        const key = OPENCODE_GO_TIER_ALLOWANCE[tier]
        const rawAllowance = Number(model?.allowances?.[key])
        const allowance = Number.isFinite(rawAllowance) && rawAllowance > 0 ? rawAllowance : null
        if (allowance === null) {
          amounts = { mode: 'unknown', tier, allowance: null, remaining: null, threshold: policy.minRemainingUsd, pass: true }
        } else if (realRemaining.rolling === null || realRemaining.weekly === null || realRemaining.monthly === null) {
          amounts = { mode: 'paid', tier, allowance, remaining: null, threshold: policy.minRemainingUsd, pass: true }
        } else {
          const money = {
            rolling: (realRemaining.rolling / 100) * OPENCODE_GO_LIMIT_SHARE.rolling * allowance,
            weekly: (realRemaining.weekly / 100) * OPENCODE_GO_LIMIT_SHARE.weekly * allowance,
            monthly: (realRemaining.monthly / 100) * OPENCODE_GO_LIMIT_SHARE.monthly * allowance,
          }
          amounts = {
            mode: 'paid',
            tier,
            allowance,
            remaining: money,
            threshold: policy.minRemainingUsd,
            pass: policy.minRemainingUsd <= 0 || ['rolling', 'weekly', 'monthly'].every((window) => money[window] + 1e-9 >= policy.minRemainingUsd),
          }
        }
      }
      return { weight, tier, modelId: typeof modelId === 'string' ? modelId : null, remaining, realRemaining, used, progress, target, deficit, penalty, adjusted, exhausted, score, ratio, amounts, policy }
    }

    function formatOpencodeGoComposite(value) {
      const numeric = Number(value)
      if (numeric === -Infinity) return '-∞'
      const rounded = Math.round(numeric * 100) / 100
      if (!Number.isFinite(rounded)) return '—'
      const absolute = Math.abs(rounded).toFixed(2)
      return rounded > 0 ? '+' + absolute : rounded < 0 ? '-' + absolute : '0.00'
    }

    function modelDisplayName(providerId, model, state) {
      if (!model) return ''
      const base = typeof model.name === 'string' && model.name.trim() !== '' ? model.name.trim() : (typeof model.id === 'string' ? model.id.trim() : '')
      const info = opencodeGoModelInfo(providerId, model.id, state)
      if (info !== null && info.free === true && !base.endsWith('(free)')) return base + ' (free)'
      return base
    }

    /**
     * 插件配置页的 OpenCode Go 下拉选项：把 opencode-go 与额外子路由合并成唯一一项，
     * 不展示其它供应商；目录尚无 opencode-go 组时保持原目录。
     */
    function opencodeGoPickerGroups(groups, opencodeGoState) {
      const list = Array.isArray(groups) ? groups.filter((group) => group !== null && typeof group === 'object' && typeof group.id === 'string') : []
      const merged = new Map()
      for (const group of list) {
        if (!isOpencodeGoRoute(group.id, opencodeGoState)) continue
        for (const model of Array.isArray(group.models) ? group.models : []) {
          if (model !== null && typeof model === 'object' && typeof model.id === 'string' && !merged.has(model.id)) merged.set(model.id, model)
        }
      }
      if (merged.size === 0) return list
      return [{ id: 'opencode-go', name: 'opencode-go', models: [...merged.values()] }]
    }

    function opencodeGoPickerModels(groups, providerId, opencodeGoState) {
      if (!isOpencodeGoRoute(providerId, opencodeGoState)) return []
      const go = opencodeGoPickerGroups(groups, opencodeGoState)
      const group = go.find((item) => item.id === providerId) || (isOpencodeGoRoute(providerId, opencodeGoState) ? go[0] : null)
      return group !== null && group !== undefined && Array.isArray(group.models) ? group.models : []
    }

    // ---------- active-session dashboard: open state ----------

    const dashboardState = { open: false, pending: null, pendingTimer: null, revision: 0, listeners: new Set() }

    function dashboardSnapshot() {
      return dashboardState.revision
    }

    function dashboardSubscribe(listener) {
      dashboardState.listeners.add(listener)
      return () => dashboardState.listeners.delete(listener)
    }

    function dashboardBump() {
      dashboardState.revision += 1
      for (const listener of dashboardState.listeners) listener()
    }

    /** 打开或关闭 Dashboard 页面；开合状态不持久化，刷新后回到关闭。 */
    function setDashboardOpen(open) {
      const next = open === true
      if (dashboardState.open === next) return
      dashboardState.open = next
      // 关掉看板时清掉乐观选中与其定时器，下次打开不会先高亮上一个点击目标。
      dashboardState.pending = null
      if (dashboardState.pendingTimer !== null) {
        window.clearTimeout(dashboardState.pendingTimer)
        dashboardState.pendingTimer = null
      }
      dashboardBump()
      active.signature = ''
      syncActiveSessions()
    }

    /** 点击后立即高亮的会话：宿主切换完成前先给反馈；会话到位或超时后回落到真实状态。 */
    function setDashboardPending(sessionId) {
      // 定时器随新的乐观选中重置：连点 A→B→A 时不能被第一次点击的 5 秒截短。
      if (dashboardState.pendingTimer !== null) {
        window.clearTimeout(dashboardState.pendingTimer)
        dashboardState.pendingTimer = null
      }
      if (dashboardState.pending === sessionId) return
      dashboardState.pending = sessionId
      if (sessionId !== null) {
        dashboardState.pendingTimer = window.setTimeout(() => {
          dashboardState.pendingTimer = null
          if (dashboardState.pending !== sessionId) return
          dashboardState.pending = null
          dashboardBump()
        }, 5000)
      }
      dashboardBump()
    }

    function useDashboardState() {
      const revision = React.useSyncExternalStore(dashboardSubscribe, dashboardSnapshot, dashboardSnapshot)
      return {
        open: dashboardState.open,
        pending: dashboardState.pending,
        enabled: cfg.features.activeSessions === true,
        rows: cfg.dashboard.rows,
        columns: cfg.dashboard.columns,
        scale: cfg.dashboard.scale,
        revision,
      }
    }

    // ---------- machine badge: 本机标识 ----------

    /**
     * 主机名、登录用户、平台与 DSH 版本只有 Host 拿得到：远程访问时浏览器看到的
     * location.host 是隧道地址或 127.0.0.1，无法据此判断是哪台机器。
     */
    const MACHINE_STYLE_ID = 'dsh-nevstop-lab-flavor-machine-style'
    const MACHINE_ROW_ATTR = 'data-dsh-nlf-machine'
    const MACHINE_FOOT_SELECTOR = '[class*="_footArea"]'
    const MACHINE_SETTINGS_SELECTOR = '[class*="_settingsArea"]'
    const MACHINE_DETAIL_LINE_HEIGHT = 15
    const MACHINE_CSS = [
      '.nlf-machine{display:flex;align-items:flex-start;gap:var(--dsh-sidebar-label-gap,8px);width:100%;box-sizing:border-box;min-height:42px;margin:0;padding:4px calc(var(--dsh-sidebar-row-padding,12px) - var(--dsh-sidebar-paint-inset,3px));border-radius:var(--dsw-radius-md);color:var(--dsw-alias-label-tertiary);font:inherit;font-size:14px;line-height:22px;overflow:hidden}',
      '.nlf-machine>.nlf-machine-text{display:flex;flex-direction:column;min-width:0;flex:1;gap:1px}',
      '.nlf-machine>svg{width:16px;height:16px;flex:none;display:block;margin-top:3px}',
      '.nlf-machine .nlf-machine-item{font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:10px;line-height:15px;letter-spacing:.02em;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}',
      '.nlf-machine .nlf-machine-head{display:flex;align-items:baseline;min-width:0;overflow:hidden;white-space:nowrap}',
      '.nlf-machine .nlf-machine-head .nlf-machine-item{line-height:22px}',
      '.nlf-machine .nlf-machine-name{min-width:0;flex:0 1 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;line-height:22px}',
      '.nlf-machine .nlf-machine-version{flex:none;white-space:pre;font-size:10px}',
      '.nlf-machine .nlf-machine-details{display:flex;flex-wrap:wrap;align-items:baseline;min-width:0;overflow:hidden}',
      '.nlf-machine .nlf-machine-details .nlf-machine-item{flex:0 0 auto;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.nlf-machine .nlf-machine-single{display:block;min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.nlf-machine .nlf-machine-single .nlf-machine-item{display:inline;white-space:pre;line-height:22px}',
      '.nlf-machine .nlf-machine-single .nlf-machine-name{font-size:12px}',
      '.nlf-machine .nlf-machine-item[data-level="warn"]{color:var(--dsw-alias-state-warn-primary,#f2b84b)}',
      '.nlf-machine .nlf-machine-item[data-level="danger"]{color:var(--dsw-alias-state-error-primary,#ef6464)}',
      '.nlf-machine.rail>.nlf-machine-text{display:none}',
      '.nlf-machine.rail{width:36px;height:36px;align-items:center;justify-content:center;padding:0;gap:0;margin:0 auto}',
      '.nlf-machine.rail>svg{margin-top:0}',
    ].join('')
    /** 本机图标：与 assets/icons/machine.svg 同一份几何，DOM 行不走 React 组件。 */
    const MACHINE_ICON =
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#5686FE" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="2.9" y="4.2" width="18.2" height="12.2" rx="2.6"></rect><path d="M8.4 20.2h7.2"></path><path d="M12 16.4v3.8"></path><circle cx="17.4" cy="8.2" r="1" fill="#5686FE" stroke="none"></circle></svg>'

    let machineInfo = null
    const machineListeners = new Set()
    /** 用量轮询间隔：4 秒一次，页面不可见时跳过，避免无谓的请求与服务端采样。 */
    const MACHINE_USAGE_POLL_MS = 4000

    /** 页面启动注入的 DSH 版本：Host 读不到 package.json 时的兜底。 */
    function bootDshVersion() {
      if (typeof window === 'undefined') return ''
      const boot = window.__DSH_BOOT__
      if (boot === null || typeof boot !== 'object') return ''
      const release = boot.release
      const version = release !== null && typeof release === 'object'
        ? release.version
        : typeof release === 'string'
          ? release
          : boot.version
      return typeof version === 'string' ? version.trim() : ''
    }

    /** DSH 版本：优先 Host 返回的 package.json 版本，缺失时回退页面启动注入的版本。 */
    function machineVersionOf(info) {
      if (info !== null && info !== undefined && typeof info.version === 'string' && info.version.trim() !== '') return info.version.trim()
      return bootDshVersion()
    }

    /** 主标识：填了自定义显示名就用它，否则用主机名。 */
    function machineDisplayLabel(config, info) {
      const custom = config !== null && config !== undefined && config.machine !== null && config.machine !== undefined ? config.machine.label : ''
      if (typeof custom === 'string' && custom.trim() !== '') return custom.trim()
      const host = info !== null && info !== undefined && typeof info.hostname === 'string' ? info.hostname.trim() : ''
      return host
    }

    /** 当前宿主加载的 profile 名；旧版 Host 不返回时留空。 */
    function machineProfileOf(info) {
      if (info === null || info === undefined) return ''
      return typeof info.profile === 'string' ? info.profile.trim() : ''
    }

    function machineIpOf(info) {
      if (info === null || info === undefined) return ''
      return typeof info.ip === 'string' ? info.ip.trim() : ''
    }

    function machineThresholdOf(config, metric) {
      const fallback = DEFAULTS.machine.thresholds[metric]
      const thresholds = config !== null && config !== undefined && config.machine !== null && config.machine !== undefined ? config.machine.thresholds : null
      const raw = thresholds !== null && thresholds !== undefined ? thresholds[metric] : null
      const source = raw !== null && raw !== undefined && typeof raw === 'object' ? raw : {}
      const danger = clampInt(source.danger, fallback.danger, 2, 100)
      return { warn: Math.min(clampInt(source.warn, fallback.warn, 1, 99), danger - 1), danger }
    }

    function machineLevelOf(percent, threshold) {
      if (percent >= threshold.danger) return 'danger'
      if (percent >= threshold.warn) return 'warn'
      return 'normal'
    }

    /** 单个百分比指标：按显示整数和所属指标的阈值分档。 */
    function machineMetricOf(config, info, metric, labelKey, translate) {
      const usage = info !== null && info !== undefined && info.usage !== null && typeof info.usage === 'object' ? info.usage : null
      if (usage === null) return null
      let ratio = null
      if (metric === 'cpu') ratio = typeof usage.cpu === 'number' && Number.isFinite(usage.cpu) ? usage.cpu : null
      else if (usage[metric] !== null && usage[metric] !== undefined && typeof usage[metric].ratio === 'number' && Number.isFinite(usage[metric].ratio)) ratio = usage[metric].ratio
      if (ratio === null) return null
      const percent = Math.round(Math.min(1, Math.max(0, ratio)) * 100)
      const label = typeof translate === 'function' ? translate(labelKey) : t(labelKey)
      return {
        key: metric,
        group: 'detail',
        text: label + ': ' + String(percent) + '%',
        percent,
        level: machineLevelOf(percent, machineThresholdOf(config, metric)),
      }
    }

    /**
     * 把配置与本机数据换算成显示行：
     * - head：主机名/别名与 DSH 版本；
     * - details：IP、profile、CPU、内存、磁盘，按配置顺序自动换行；
     * - maxLines 为 1 时合并为单行截断；为多行时 head 占第一行，details 使用其余行。
     */
    function machineView(config, info, translate) {
      const items = config !== null && config !== undefined && config.machine !== null && config.machine !== undefined && config.machine.items !== null && config.machine.items !== undefined
        ? config.machine.items
        : DEFAULTS.machine.items
      const show = (key) => (typeof items[key] === 'boolean' ? items[key] : DEFAULTS.machine.items[key])
      const maxLines = clampInt(config !== null && config !== undefined && config.machine !== null && config.machine !== undefined ? config.machine.maxLines : undefined, DEFAULTS.machine.maxLines, 1, 6)
      const hasInfo = info !== null && info !== undefined
      const label = machineDisplayLabel(config, info)
      if (!hasInfo && label === '') {
        return { empty: true, single: false, maxLines, head: [], details: [], all: [], detailLines: 0, aria: translate('machineBadge.title') }
      }
      const head = []
      const details = []
      if (show('hostname')) {
        if (label !== '') head.push({ key: 'hostname', group: 'head', text: label, level: 'normal' })
      }
      if (show('version')) {
        const version = machineVersionOf(info)
        if (version !== '') head.push({ key: 'version', group: 'head', text: 'DSH:' + version, level: 'normal' })
      }
      if (show('ip')) {
        const ip = machineIpOf(info)
        if (ip !== '') details.push({ key: 'ip', group: 'detail', text: translate('machineBadge.ip') + ': ' + ip, level: 'normal' })
      }
      if (show('profile')) {
        const profile = machineProfileOf(info)
        if (profile !== '') details.push({ key: 'profile', group: 'detail', text: translate('machineBadge.profile') + ': ' + profile, level: 'normal' })
      }
      if (show('cpu')) {
        const cpu = machineMetricOf(config, info, 'cpu', 'machineBadge.cpu', translate)
        if (cpu !== null) details.push(cpu)
      }
      if (show('memory')) {
        const memory = machineMetricOf(config, info, 'memory', 'machineBadge.memory', translate)
        if (memory !== null) details.push(memory)
      }
      if (show('disk')) {
        const disk = machineMetricOf(config, info, 'disk', 'machineBadge.disk', translate)
        if (disk !== null) details.push(disk)
      }
      const all = head.concat(details)
      const empty = all.length === 0
      const single = maxLines <= 1
      const detailLines = single || details.length === 0 ? 0 : Math.max(1, maxLines - (head.length > 0 ? 1 : 0))
      return {
        empty,
        single,
        maxLines,
        head,
        details,
        all,
        detailLines,
        aria: translate('machineBadge.title') + ': ' + all.map((token) => token.text).join(' · '),
      }
    }

    function machineTokenClass(token) {
      const suffix = token.key === 'hostname' ? 'name' : token.key === 'memory' ? 'mem' : token.key
      return 'nlf-machine-item nlf-machine-' + suffix
    }

    function machineTokenSeparator(tokens, index) {
      if (index <= 0) return ''
      const previous = tokens[index - 1]
      const current = tokens[index]
      return previous.group === 'head' && current.group === 'head' ? ' | ' : ' · '
    }

    function renderMachineTokensDom(parent, tokens, doc) {
      parent.textContent = ''
      tokens.forEach((token, index) => {
        const span = doc.createElement('span')
        span.className = machineTokenClass(token)
        span.setAttribute('data-machine-item', token.key)
        if (token.level !== 'normal') span.setAttribute('data-level', token.level)
        span.textContent = machineTokenSeparator(tokens, index) + token.text
        parent.appendChild(span)
      })
    }

    function applyMachineViewDom(row, view, doc) {
      const text = row.querySelector('.nlf-machine-text')
      if (text === null) return
      const signature = JSON.stringify({
        single: view.single,
        maxLines: view.maxLines,
        detailLines: view.detailLines,
        head: view.head.map((token) => [token.key, token.text, token.level]),
        details: view.details.map((token) => [token.key, token.text, token.level]),
      })
      if (row.getAttribute('data-nlf-machine-state') === signature) return
      row.setAttribute('data-nlf-machine-state', signature)
      row.setAttribute('data-max-lines', String(view.maxLines))
      text.textContent = ''
      if (view.single) {
        const single = doc.createElement('span')
        single.className = 'nlf-machine-single'
        renderMachineTokensDom(single, view.all, doc)
        text.appendChild(single)
        return
      }
      if (view.head.length > 0) {
        const head = doc.createElement('span')
        head.className = 'nlf-machine-head'
        renderMachineTokensDom(head, view.head, doc)
        text.appendChild(head)
      }
      if (view.details.length > 0) {
        const details = doc.createElement('span')
        details.className = 'nlf-machine-details'
        details.style.maxHeight = String(view.detailLines * MACHINE_DETAIL_LINE_HEIGHT) + 'px'
        renderMachineTokensDom(details, view.details, doc)
        text.appendChild(details)
      }
    }

    function loadMachineInfo() {
      fetch(MACHINE_URL, { headers: { accept: 'application/json' } })
        .then((response) => response.json())
        .then((body) => {
          if (body === null || body === undefined || body.machine === null || body.machine === undefined) return
          if (typeof body.machine !== 'object') return
          machineInfo = body.machine
          for (const listener of machineListeners) listener(machineInfo)
          syncMachineRow()
          applyTitlePrefix()
        })
        .catch(() => {})
    }

    function useMachineInfo() {
      const [value, setValue] = React.useState(machineInfo)
      React.useEffect(() => {
        machineListeners.add(setValue)
        setValue(machineInfo)
        return () => machineListeners.delete(setValue)
      }, [])
      return value
    }

    function syncMachineStyle() {
      if (typeof document === 'undefined' || document.head === null) return
      const existing = document.getElementById(MACHINE_STYLE_ID)
      if (!cfg.features.machineBadge) {
        if (existing !== null) existing.remove()
        return
      }
      const style = existing !== null ? existing : document.createElement('style')
      if (existing === null) {
        style.id = MACHINE_STYLE_ID
        document.head.appendChild(style)
      }
      if (style.textContent !== MACHINE_CSS) style.textContent = MACHINE_CSS
    }

    /** 本插件写进标题的历史前缀：处理时先剥掉这些，再按当前前缀写一次，避免叠加。 */
    const knownTitlePrefixes = []
    const KNOWN_PREFIX_LIMIT = 8

    function rememberTitlePrefix(prefix) {
      if (prefix === '' || knownTitlePrefixes.includes(prefix)) return
      knownTitlePrefixes.push(prefix)
      if (knownTitlePrefixes.length > KNOWN_PREFIX_LIMIT) knownTitlePrefixes.shift()
    }

    function stripTitlePrefixes(text) {
      let value = text
      let changed = true
      while (changed) {
        changed = false
        for (const prefix of knownTitlePrefixes) {
          if (value.startsWith(prefix)) {
            value = value.slice(prefix.length)
            changed = true
            break
          }
        }
      }
      return value
    }

    function titlePrefix() {
      if (!cfg.features.machineBadge) return ''
      const label = machineDisplayLabel(cfg, machineInfo)
      return label === '' ? '' : '[' + label + '] '
    }

    /**
     * 宿主每次切换会话都会重设 document.title；这里先剥掉自己写过的全部前缀，
     * 再写回当前前缀，因此重复触发或多处写入都只会留下一个前缀。
     */
    function applyTitlePrefix() {
      if (typeof document === 'undefined' || document.head === null) return
      const title = document.querySelector('title')
      if (title === null) return
      const prefix = titlePrefix()
      rememberTitlePrefix(prefix)
      const current = title.textContent || ''
      const next = prefix + stripTitlePrefixes(current)
      if (next !== current) title.textContent = next
    }

    function clearTitlePrefix() {
      if (typeof document === 'undefined') return
      const title = document.querySelector('title')
      if (title === null) return
      const current = title.textContent || ''
      const next = stripTitlePrefixes(current)
      if (next !== current) title.textContent = next
    }

    let machineRow = null

    /** 当前页面里所有本机标识行（可能来自重复加载的多个实例）。 */
    function machineRows() {
      if (typeof document === 'undefined') return []
      return Array.from(document.querySelectorAll('[' + MACHINE_ROW_ATTR + ']'))
    }

    function createMachineRow() {
      const row = document.createElement('div')
      row.className = 'nlf-machine'
      row.setAttribute(MACHINE_ROW_ATTR, '')
      row.setAttribute('role', 'note')
      row.innerHTML = MACHINE_ICON + '<span class="nlf-machine-text"></span>'
      return row
    }

    function clearMachineRow() {
      if (typeof document === 'undefined') return
      if (machineRow !== null) {
        machineRow.remove()
        machineRow = null
      }
      for (const row of machineRows()) row.remove()
    }

    /**
     * 本机标识独占一行：宿主侧栏底部的 footArea 是纵向容器，footerActions（工具箱等入口）
     * 与 settingsArea（头像 / 设置）各占一块；插在 settingsArea 之前，就排在工具箱条目的下面。
     *
     * 重复安装或调试时同一页面可能同时跑着多个本插件实例，各自都会走到这里。这一行因此以
     * DOM 为准只保留一份：已有的行直接接管，多出来的行删掉，而不是每个实例各插一行。
     */
    function syncMachineRow() {
      try {
        if (typeof document === 'undefined') return
        const foot = document.querySelector(MACHINE_FOOT_SELECTOR)
        const view = cfg.features.machineBadge ? machineView(cfg, machineInfo, t) : null
        if (foot === null || view === null || view.empty) {
          clearMachineRow()
          return
        }
        const rows = machineRows()
        if (machineRow === null || !machineRow.isConnected) {
          const existing = rows.find((row) => row.parentElement === foot)
          machineRow = existing ?? createMachineRow()
        }
        if (!(rows.length === 1 && rows[0] === machineRow)) {
          for (const row of rows) {
            if (row !== machineRow) row.remove()
          }
        }
        const anchor = foot.querySelector(MACHINE_SETTINGS_SELECTOR)
        const frpBefore = foot.querySelector(FRP_FOOTER_SELECTOR)
        const before = frpBefore !== null ? frpBefore : anchor
        const placed = before !== null ? machineRow.nextElementSibling === before : machineRow.parentElement === foot && machineRow.nextElementSibling === null
        if (machineRow.parentElement !== foot || !placed) {
          if (before !== null) foot.insertBefore(machineRow, before)
          else foot.appendChild(machineRow)
        }
        machineRow.classList.toggle('rail', sidebarCollapsed(foot))
        applyMachineViewDom(machineRow, view, document)
        if (machineRow.getAttribute('aria-label') !== view.aria) machineRow.setAttribute('aria-label', view.aria)
      } catch {
        // 侧栏结构变化时保持原样，不影响其余功能。
      }
    }

    function watchMachineRow() {
      const sync = () => {
        syncMachineStyle()
        syncMachineRow()
        applyTitlePrefix()
      }
      listeners.add(sync)
      sync()
      const poll = () => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
        if (cfg.features.machineBadge !== true) return
        loadMachineInfo()
      }
      const usageTimer = window.setInterval(poll, MACHINE_USAGE_POLL_MS)
      const onVisibility = () => { if (document.visibilityState === 'visible') poll() }
      document.addEventListener('visibilitychange', onVisibility)
      let scheduled = false
      const observer =
        typeof document !== 'undefined' && document.body !== null
          ? new MutationObserver(() => {
              if (scheduled) return
              scheduled = true
              requestAnimationFrame(() => {
                scheduled = false
                syncMachineRow()
                applyTitlePrefix()
              })
            })
          : null
      if (observer !== null) {
        observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class'] })
        // 宿主每次切换会话都会重写 title；标题在 head 里，单独观察一次。
        observer.observe(document.head, { childList: true, subtree: true, characterData: true })
      }
      return () => {
        listeners.delete(sync)
        if (observer !== null) observer.disconnect()
        window.clearInterval(usageTimer)
        document.removeEventListener('visibilitychange', onVisibility)
        clearMachineRow()
        clearTitlePrefix()
        if (typeof document !== 'undefined') {
          const style = document.getElementById(MACHINE_STYLE_ID)
          if (style !== null) style.remove()
        }
      }
    }

    // ---------- queue dock: 排队消息默认展开 ----------

    /**
     * DSH 的排队面板带 `data-queue-dock`，多条排队消息时只渲染计数头部，内容默认折叠。
     * 本功能在面板首次出现时替用户展开一次；之后的展开/收起完全交给用户，不再干预。
     *
     * 判定与边界：
     * - 单条消息没有头部按钮，列表本来就可见，不处理；
     * - 已展开的面板只记一笔，不点击；
     * - 头部在编辑或操作进行中处于 disabled，跳过而不记，等下一次 DOM 变更再试；
     * - 每个面板元素只处理一次（WeakSet），用户手动收起后不会被再次打开；
     * - 关闭功能时什么都不做，回到 DSH 原生行为；重新开启允许已存在的面板再处理一次。
     */
    const QUEUE_DOCK_SELECTOR = '[data-queue-dock]'
    const QUEUE_DOCK_HEADER_SELECTOR = 'button[aria-expanded]'

    let queueHandledDocks = new WeakSet()
    let queueFeatureState = null

    function syncQueueDock() {
      try {
        if (typeof document === 'undefined') return
        const enabled = cfg.features.queueDock === true
        if (enabled !== queueFeatureState) {
          queueFeatureState = enabled
          queueHandledDocks = new WeakSet()
        }
        if (!enabled) return
        for (const dock of document.querySelectorAll(QUEUE_DOCK_SELECTOR)) {
          if (queueHandledDocks.has(dock)) continue
          const header = dock.querySelector(QUEUE_DOCK_HEADER_SELECTOR)
          if (header === null) continue
          if (header.getAttribute('aria-expanded') === 'true') {
            queueHandledDocks.add(dock)
            continue
          }
          if (header.disabled) continue
          queueHandledDocks.add(dock)
          header.click()
        }
      } catch {
        // 宿主结构变化时保持原样，不影响其余功能。
      }
    }

    function watchQueueDock() {
      const sync = () => {
        syncQueueDock()
      }
      listeners.add(sync)
      sync()
      const poll = () => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
        if (cfg.features.machineBadge !== true) return
        loadMachineInfo()
      }
      const usageTimer = window.setInterval(poll, MACHINE_USAGE_POLL_MS)
      const onVisibility = () => { if (document.visibilityState === 'visible') poll() }
      document.addEventListener('visibilitychange', onVisibility)
      let scheduled = false
      const observer =
        typeof document !== 'undefined' && document.body !== null
          ? new MutationObserver(() => {
              if (scheduled) return
              scheduled = true
              requestAnimationFrame(() => {
                scheduled = false
                syncQueueDock()
              })
            })
          : null
      if (observer !== null) observer.observe(document.body, { childList: true, subtree: true })
      return () => {
        listeners.delete(sync)
        if (observer !== null) observer.disconnect()
      }
    }

    // ---------- frp status footer ----------

    const FRP_FOOTER_ATTR = 'data-dsh-nlf-frp'
    const FRP_FOOTER_SELECTOR = '[' + FRP_FOOTER_ATTR + ']'
    const FRP_FOOTER_STYLE_ID = 'dsh-nevstop-lab-flavor-frp-style'
    const FRP_FOOTER_POLL_MS = 4000
    const FRP_FOOTER_CSS = [
      '.nlf-frp{display:flex;align-items:center;gap:var(--dsh-sidebar-label-gap,8px);width:100%;box-sizing:border-box;min-height:32px;margin:0;padding:5px calc(var(--dsh-sidebar-row-padding,12px) - var(--dsh-sidebar-paint-inset,3px));border:0;border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:13px;line-height:20px;text-align:left;cursor:pointer;overflow:hidden}',
      '.nlf-frp:hover{background:var(--dsw-alias-interactive-bg-hover)}',
      '.nlf-frp:focus-visible{outline:2px solid var(--dsw-focus-ring-color,#60a5fa);outline-offset:-2px}',
      '.nlf-frp-dot{width:8px;height:8px;border-radius:50%;flex:none;background:var(--dsw-alias-label-tertiary)}',
      '.nlf-frp[data-tone="ok"] .nlf-frp-dot{background:var(--dsw-alias-state-success-primary,#67c58a)}',
      '.nlf-frp[data-tone="warn"] .nlf-frp-dot{background:var(--dsw-alias-state-warning-primary,#d6a43a)}',
      '.nlf-frp[data-tone="danger"] .nlf-frp-dot{background:var(--dsw-alias-state-error-primary,#ef6464)}',
      '.nlf-frp-label{min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.nlf-frp.rail{justify-content:center;width:36px;height:36px;min-height:36px;padding:0;margin:0 auto}',
      '.nlf-frp.rail .nlf-frp-label{display:none}',
    ].join('')
    const FRP_FOOTER_STATES = ['connected', 'connecting', 'registering', 'provisioning', 'waiting', 'reconnecting', 'error', 'disabled']
    const FRP_FOOTER_TONES = { connected: 'ok', reconnecting: 'warn', error: 'danger', unknown: 'warn' }
    let frpRow = null
    let frpFooterStatus = null
    let frpFooterFailed = false
    let frpFooterOpen = null
    let pendingConfigCard = null
    const configCardListeners = new Set()

    /** 点击状态行后要展开的配置卡片；配置页尚未挂载时先记下，挂载后消费。 */
    function requestConfigCard(key) {
      if (typeof key !== 'string' || key === '') return
      pendingConfigCard = key
      if (configCardListeners.size === 0) return
      const callbacks = Array.from(configCardListeners)
      pendingConfigCard = null
      for (const callback of callbacks) {
        try {
          callback(key)
        } catch {
          // 某个实例异常不影响其余实例。
        }
      }
    }

    function consumePendingConfigCard() {
      const key = pendingConfigCard
      pendingConfigCard = null
      return key
    }

    /** 把状态接口的响应换算成状态行的短文案、色调与完整提示。 */
    function frpFooterSummary(data, failed, translate) {
      const tr = typeof translate === 'function' ? translate : t
      if (data === null || data === undefined || typeof data !== 'object') {
        const unknown = failed === true
        const label = tr(unknown ? 'frpAccess.footer.unknown' : 'frpAccess.footer.checking')
        const parts = [tr('frpAccess.footer.title') + ': ' + label]
        if (unknown) parts.push(tr('frpAccess.failed'))
        parts.push(tr('frpAccess.footer.openConfig'))
        return {
          state: unknown ? 'unknown' : 'checking',
          label,
          tone: unknown ? 'warn' : 'busy',
          title: parts.join(' · '),
        }
      }
      const rawState = typeof data.state === 'string' ? data.state : ''
      let state = FRP_FOOTER_STATES.includes(rawState) ? rawState : 'unknown'
      if (state === 'disabled' || data.enabled !== true) state = 'waiting'
      const labelKey = 'frpAccess.footer.' + (state === 'unknown' ? 'unknown' : state)
      const label = tr(labelKey)
      const fullState = state === 'unknown' ? tr('frpAccess.footer.unknown') : tr('frpAccess.state.' + state)
      const parts = [tr('frpAccess.footer.title') + ': ' + fullState]
      if (typeof data.publicUrl === 'string' && data.publicUrl !== '') parts.push(data.publicUrl)
      if (Array.isArray(data.missing) && data.missing.length > 0) {
        const items = data.missing
          .filter((code) => typeof code === 'string')
          .map((code) => {
            const key = 'frpAccess.missing.' + code
            const value = tr(key)
            return value === key ? code : value
          })
          .join(', ')
        if (items !== '') parts.push(tr('frpAccess.missing').replace('{items}', items))
      }
      if (typeof data.lastError === 'string' && data.lastError !== '') {
        const detail = typeof data.errorDetail === 'string' && data.errorDetail !== '' ? ' — ' + data.errorDetail : ''
        parts.push(tr('frpAccess.lastError').replace('{error}', data.lastError + detail))
      }
      parts.push(tr('frpAccess.footer.openConfig'))
      return {
        state,
        label,
        tone: FRP_FOOTER_TONES[state] || 'busy',
        title: parts.join(' · '),
      }
    }

    function frpFooterRows() {
      if (typeof document === 'undefined') return []
      return Array.from(document.querySelectorAll(FRP_FOOTER_SELECTOR))
    }

    function createFrpRow() {
      const row = document.createElement('button')
      row.setAttribute('type', 'button')
      row.className = 'nlf-frp'
      row.setAttribute(FRP_FOOTER_ATTR, '')
      row.setAttribute('data-tone', 'busy')
      const dot = document.createElement('span')
      dot.className = 'nlf-frp-dot'
      dot.setAttribute('aria-hidden', 'true')
      const label = document.createElement('span')
      label.className = 'nlf-frp-label'
      row.appendChild(dot)
      row.appendChild(label)
      row.addEventListener('click', () => {
        try {
          if (typeof frpFooterOpen === 'function') frpFooterOpen()
        } catch {
          // 打开配置页失败时不影响状态显示。
        }
      })
      return row
    }

    function clearFrpRow() {
      if (typeof document === 'undefined') return
      if (frpRow !== null) {
        frpRow.remove()
        frpRow = null
      }
      for (const row of frpFooterRows()) row.remove()
    }

    function syncFrpStyle() {
      if (typeof document === 'undefined' || document.head === null) return
      const existing = document.getElementById(FRP_FOOTER_STYLE_ID)
      if (cfg.features.frpAccess !== true) {
        if (existing !== null) existing.remove()
        return
      }
      const style = existing !== null ? existing : document.createElement('style')
      if (existing === null) {
        style.id = FRP_FOOTER_STYLE_ID
        document.head.appendChild(style)
      }
      if (style.textContent !== FRP_FOOTER_CSS) style.textContent = FRP_FOOTER_CSS
    }

    /** 插在设置按钮前：本机标识行已存在时排在其后，否则成为底部最后一项。 */
    function syncFrpRow() {
      try {
        if (typeof document === 'undefined') return
        const foot = document.querySelector(MACHINE_FOOT_SELECTOR)
        if (foot === null || cfg.features.frpAccess !== true) {
          clearFrpRow()
          return
        }
        const rows = frpFooterRows()
        if (frpRow === null || !frpRow.isConnected) {
          const existing = rows.find((row) => row.parentElement === foot)
          frpRow = existing ?? createFrpRow()
        }
        if (!(rows.length === 1 && rows[0] === frpRow)) {
          for (const row of rows) {
            if (row !== frpRow) row.remove()
          }
        }
        const anchor = foot.querySelector(MACHINE_SETTINGS_SELECTOR)
        const placed = anchor !== null ? frpRow.nextElementSibling === anchor : frpRow.parentElement === foot && frpRow.nextElementSibling === null
        if (frpRow.parentElement !== foot || !placed) {
          if (anchor !== null) foot.insertBefore(frpRow, anchor)
          else foot.appendChild(frpRow)
        }
        const summary = frpFooterSummary(frpFooterStatus, frpFooterFailed, t)
        frpRow.setAttribute('data-tone', summary.tone)
        frpRow.setAttribute('data-state', summary.state)
        frpRow.setAttribute('title', summary.title)
        frpRow.setAttribute('aria-label', summary.title)
        const label = frpRow.querySelector('.nlf-frp-label')
        if (label !== null && label.textContent !== summary.label) label.textContent = summary.label
        frpRow.classList.toggle('rail', sidebarCollapsed(foot))
      } catch {
        // 侧栏结构变化时保持原样，不影响其余功能。
      }
    }

    function loadFrpStatus() {
      if (cfg.features.frpAccess !== true) return
      fetch(FRP_STATUS_URL, { cache: 'no-store', headers: { accept: 'application/json' } })
        .then((response) => response.json())
        .then((body) => {
          if (cfg.features.frpAccess !== true) return
          if (body !== null && typeof body === 'object' && body.ok === true) {
            frpFooterStatus = body
            frpFooterFailed = false
          } else {
            frpFooterStatus = null
            frpFooterFailed = true
          }
          syncFrpRow()
        })
        .catch(() => {
          if (cfg.features.frpAccess !== true) return
          frpFooterStatus = null
          frpFooterFailed = true
          syncFrpRow()
        })
    }

    function watchFrpStatusRow(openConfig) {
      frpFooterOpen = typeof openConfig === 'function' ? openConfig : null
      const sync = () => {
        syncFrpStyle()
        syncFrpRow()
      }
      const onConfig = () => {
        sync()
        if (cfg.features.frpAccess === true) {
          loadFrpStatus()
        } else {
          frpFooterStatus = null
          frpFooterFailed = false
        }
      }
      listeners.add(onConfig)
      sync()
      if (cfg.features.frpAccess === true) loadFrpStatus()
      const poll = () => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
        if (cfg.features.frpAccess !== true) return
        loadFrpStatus()
      }
      const timer = window.setInterval(poll, FRP_FOOTER_POLL_MS)
      const onVisibility = () => { if (document.visibilityState === 'visible') poll() }
      document.addEventListener('visibilitychange', onVisibility)
      let scheduled = false
      const observer =
        typeof document !== 'undefined' && document.body !== null
          ? new MutationObserver(() => {
              if (scheduled) return
              scheduled = true
              requestAnimationFrame(() => {
                scheduled = false
                sync()
              })
            })
          : null
      if (observer !== null) observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] })
      return () => {
        listeners.delete(onConfig)
        if (observer !== null) observer.disconnect()
        window.clearInterval(timer)
        document.removeEventListener('visibilitychange', onVisibility)
        clearFrpRow()
        if (frpFooterOpen === openConfig) frpFooterOpen = null
        const style = document.getElementById(FRP_FOOTER_STYLE_ID)
        if (style !== null) style.remove()
      }
    }

    // ---------- feature 1: provider label ----------

    const providerName = (provider) => {
      if (!provider) return ''
      const name = typeof provider.name === 'string' ? provider.name.trim() : ''
      if (name) return name
      return typeof provider.id === 'string' ? provider.id.trim() : ''
    }

    const modelName = (model) => {
      if (!model) return ''
      const name = typeof model.name === 'string' ? model.name.trim() : ''
      if (name) return name
      return typeof model.id === 'string' ? model.id.trim() : ''
    }

    const muted = { opacity: 0.62, fontWeight: 400 }

    function ProviderModelLabel(props) {
      const config = useConfig()
      const opencodeGo = useOpencodeGoState()
      const model = modelDisplayName(props && props.provider ? props.provider.id : '', props && props.model, opencodeGo)
      const provider = providerName(props && props.provider)
      const placement = props && props.placement
      if (!config.features.providerLabel || !provider || placement === 'option') {
        return h('span', { className: 'dsnvpf-model' }, model)
      }
      return h(
        'span',
        { className: 'dsnvpf-root', 'data-placement': placement || '' },
        h('span', { className: 'dsnvpf-provider', style: muted }, provider),
        h('span', { className: 'dsnvpf-sep', style: muted, 'aria-hidden': 'true' }, ' · '),
        h('span', { className: 'dsnvpf-model' }, model),
      )
    }

    // ---------- feature 2: composer keys ----------

    const HANDLED = Symbol.for('dsh-nevstop-lab-flavor/handled')
    const REPLAY = Symbol.for('dsh-nevstop-lab-flavor/replay')

    function shadow(event, flags) {
      let ok = true
      for (const key of Object.keys(flags)) {
        const value = flags[key]
        try {
          Object.defineProperty(event, key, { value, configurable: true })
        } catch {
          ok = false
        }
        if (event[key] !== value) ok = false
      }
      return ok
    }

    function replay(event, input, flags) {
      try {
        event.preventDefault()
        event.stopPropagation()
        if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation()
        const next = new KeyboardEvent('keydown', {
          key: 'Enter',
          code: 'Enter',
          bubbles: true,
          cancelable: true,
          composed: true,
          shiftKey: flags.shiftKey === true,
          ctrlKey: flags.ctrlKey === true,
          metaKey: flags.metaKey === true,
        })
        Object.defineProperty(next, REPLAY, { value: true })
        input.dispatchEvent(next)
      } catch {
        // 合成失败时宁可不动：误发半截提示词才是要解决的问题。
      }
    }

    function rewrite(event, input, flags) {
      if (shadow(event, flags)) return
      replay(event, input, flags)
    }

    function onKeyDown(event) {
      try {
        if (!cfg.features.composerKeys) return
        if (event[REPLAY] === true || event[HANDLED] === true) return
        if (event.key !== 'Enter') return
        if (event.defaultPrevented) return
        if (event.isComposing || event.keyCode === 229) return

        const target = event.target
        if (!(target instanceof Element)) return
        const input = target.closest('[data-composer-input]')
        if (input === null || input.isContentEditable !== true) return
        if (typeof event.getModifierState === 'function' && event.getModifierState('AltGraph')) return
        if (event.shiftKey && (event.ctrlKey || event.metaKey)) return
        if (event.ctrlKey && event.metaKey) return

        const card = input.closest('[data-composer-card]')
        const scope = card !== null ? card : document
        if (scope.querySelector('[data-trigger-menu], [data-composer-overlay] [role="listbox"]') !== null) return

        const altOnly = event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
        if (event.altKey && !altOnly) return
        const behavior = altOnly
          ? cfg.composerKeys.altEnter
          : event.ctrlKey || event.metaKey
            ? cfg.composerKeys.ctrlEnter
            : event.shiftKey
              ? cfg.composerKeys.shiftEnter
              : cfg.composerKeys.enter

        try {
          Object.defineProperty(event, HANDLED, { value: true })
        } catch {
          // 标记失败不影响判断。
        }

        if (behavior === 'newline') {
          rewrite(event, input, { altKey: false, shiftKey: true, ctrlKey: false, metaKey: false })
          return
        }

        // 排队 / 插话：先判断内置的普通回车当前走哪种投递，再决定用普通还是加速手势。
        const emptyDraft = scope.querySelector('[data-composer-placeholder]') !== null
        let plainMode = null
        for (const button of scope.querySelectorAll('button[aria-label]')) {
          const label = button.getAttribute('aria-label') || ''
          if (QUEUE_LABELS.includes(label)) {
            plainMode = 'queue'
            break
          }
          if (STEER_LABELS.includes(label)) {
            plainMode = 'steer'
            break
          }
        }

        // 草稿为空时把回车让给内置：Ctrl/Cmd+Enter 保留「插话发送全部排队消息」，普通回车为空不发送。
        if (emptyDraft) return
        if (plainMode === null || behavior === plainMode) {
          rewrite(event, input, { altKey: false, shiftKey: false, ctrlKey: false, metaKey: false })
          return
        }
        rewrite(event, input, { altKey: false, shiftKey: false, ctrlKey: true, metaKey: false })
      } catch (error) {
        console.error('[nevstop-lab-flavor] enter handling failed', error)
      }
    }

    // ---------- placeholder hint ----------

    const PLACEHOLDER_SELECTOR = '[data-composer-placeholder]'
    const TEXT_NODE = 3
    /** 每个占位元素上次写入的宿主原文、完整文案与追加的键位提示后缀。 */
    const baseText = new WeakMap()
    let hintObserver = null
    let hintScheduled = false

    function behaviorShort(behavior) {
      return t('key.short.' + behavior)
    }

    function keyboardHint() {
      const keys = cfg.composerKeys
      return 'Enter ' + behaviorShort(keys.enter) + ' · Ctrl+Enter ' + behaviorShort(keys.ctrlEnter) + ' · Shift+Enter ' + behaviorShort(keys.shiftEnter) + ' · Alt+Enter ' + behaviorShort(keys.altEnter)
    }

    /** 占位区现有的文本节点；不创建也不移动节点。 */
    function placeholderTextNodes(element) {
      const nodes = []
      const walker = document.createTreeWalker(element, 4)
      let node = walker.nextNode()
      while (node !== null) {
        if (node.nodeType === TEXT_NODE) nodes.push(node)
        node = walker.nextNode()
      }
      return nodes
    }

    /**
     * 把完整文案写回占位区已有的文本节点，只改最后一个文本节点的 nodeValue。
     * 0.2.x 的占位区直接是文本节点，0.3.x 的占位区由 conversation.input.placeholder 插槽链承载；
     * 覆盖 element.textContent 会移走宿主节点，宿主随后卸载该节点时 React 抛错并使输入区整块消失。
     */
    function writePlaceholderText(nodes, text) {
      if (nodes.length === 0) return
      let prefix = ''
      for (let index = 0; index < nodes.length - 1; index += 1) prefix += nodes[index].nodeValue || ''
      if (!text.startsWith(prefix)) return
      const tail = text.slice(prefix.length)
      const last = nodes[nodes.length - 1]
      if (last.nodeValue !== tail) last.nodeValue = tail
    }

    function syncPlaceholder(element) {
      try {
        const current = element.textContent || ''
        // 运行中且有排队消息时，官方会换成「Cmd/Ctrl+Enter 插话发送全部排队消息」，保持原生语义不改。
        if (current.indexOf('Cmd/Ctrl+Enter') !== -1 || current.indexOf('Cmd/Strg') !== -1) return
        const previous = baseText.get(element)
        const previousSuffix = previous !== undefined ? previous.suffix : ''
        // 宿主文案变化后以新的官方文案为基线；宿主只改了前面的文本节点时，先剥掉仍挂在末尾的旧提示。
        const base = previous !== undefined && current === previous.next
          ? previous.base
          : previousSuffix !== '' && current.endsWith(previousSuffix)
            ? current.slice(0, -previousSuffix.length)
            : current
        const suffix = cfg.features.composerKeys ? ' · ' + keyboardHint() : ''
        const next = base + suffix
        baseText.set(element, { base, next, suffix })
        if (current === next) return
        writePlaceholderText(placeholderTextNodes(element), next)
      } catch {
        // 占位提示只是装饰，失败时保持官方文案。
      }
    }

    function syncPlaceholders() {
      if (typeof document === 'undefined') return
      for (const element of document.querySelectorAll(PLACEHOLDER_SELECTOR)) syncPlaceholder(element)
    }

    function watchPlaceholders() {
      syncPlaceholders()
      hintObserver = new MutationObserver(() => {
        if (hintScheduled) return
        hintScheduled = true
        requestAnimationFrame(() => {
          hintScheduled = false
          syncPlaceholders()
        })
      })
      hintObserver.observe(document.body, { childList: true, subtree: true, characterData: true })
      const onConfig = () => syncPlaceholders()
      listeners.add(onConfig)
      return () => {
        listeners.delete(onConfig)
        if (hintObserver !== null) {
          hintObserver.disconnect()
          hintObserver = null
        }
      }
    }

    // ---------- composer send button ----------

    const SEND_BUTTON_SELECTOR = '[data-composer-card] button[class*="_primary"]'
    const SEND_STYLE_ID = 'dsh-nevstop-lab-flavor-send-style'
    const SEND_HINT_ATTR = 'data-dsh-nlf-send-hint'
    const SEND_CSS = [
      // 内置发送/停止按钮是 34px 圆形并上移 2px：改成 28px 高、圆角 12px（28px 高时 >=14px 会被裁成胶囊），按钮内横排图标与快捷键。
      '[data-composer-card] button[class*="_primary"]{width:auto;min-width:28px;height:28px;padding:0 6px;border-radius:var(--dsw-radius-md);transform:none;display:flex;align-items:center;justify-content:center;gap:4px}',
      '[' + SEND_HINT_ATTR + ']{font-size:10px;line-height:12px;font-weight:500;white-space:nowrap;user-select:none;pointer-events:none;color:inherit;opacity:.85}',
      '@media (width<=767px){[' + SEND_HINT_ATTR + ']{display:none}}',
    ].join('')

    let sendHint = null

    /** 当前配置里用于发送的快捷键文本（优先「排队发送」键，其次「插话发送」键）。 */
    function sendKeyLabel() {
      const darwin = document.documentElement.getAttribute('data-platform') === 'darwin'
      const rows = [
        ['enter', 'Enter'],
        ['ctrlEnter', darwin ? 'Cmd+Enter' : 'Ctrl+Enter'],
        ['shiftEnter', 'Shift+Enter'],
        ['altEnter', 'Alt+Enter'],
      ]
      const pick = (behavior) => {
        const row = rows.find(([key]) => cfg.composerKeys[key] === behavior)
        return row === undefined ? null : row[1]
      }
      return pick('queue') ?? pick('steer')
    }

    function clearSendHints() {
      for (const node of document.querySelectorAll('[' + SEND_HINT_ATTR + ']')) node.remove()
      sendHint = null
    }

    function clearSendButton() {
      const style = document.getElementById(SEND_STYLE_ID)
      if (style !== null) style.remove()
      clearSendHints()
    }

    function syncSendButton() {
      try {
        // 方形外观、发送键与 Esc 提示都跟随「编写器键位」开关，关闭即恢复原生按钮。
        if (!cfg.features.composerKeys) {
          clearSendButton()
          return
        }
        if (document.getElementById(SEND_STYLE_ID) === null) {
          const style = document.createElement('style')
          style.id = SEND_STYLE_ID
          style.textContent = SEND_CSS
          document.head.appendChild(style)
        }
        // 格子里的隐藏预览 composer 也会命中该选择器；只装饰主输入框的按钮。
        const buttons = Array.from(document.querySelectorAll(SEND_BUTTON_SELECTOR))
          .filter((candidate) => candidate.closest('.nlf-dash-cell') === null)
        const button = buttons.length === 0 ? null : buttons[buttons.length - 1]
        // 图标形状区分状态：方块 = 停止（连按两次 ESC），圆环 = 发送中，箭头 = 可发送。
        // 内置的停止快捷键是「双击 ESC」：第一次只记录，第二次才真正取消，所以提示写两次。
        const icon = button === null ? null : button.querySelector('svg')
        const stops = icon !== null && icon.querySelector('rect') !== null
        const sending = icon !== null && icon.querySelector('circle') !== null
        const label = button === null ? null : stops ? 'ESC ESC' : sending || icon === null ? null : sendKeyLabel()
        if (button === null || label === null) {
          clearSendHints()
          return
        }
        // 按钮可能被宿主重建或短暂存在多个：只保留目标按钮内的一个提示节点，其余清掉。
        let hint = null
        for (const node of document.querySelectorAll('[' + SEND_HINT_ATTR + ']')) {
          if (hint === null && node.parentElement === button) hint = node
          else node.remove()
        }
        sendHint = hint
        if (sendHint === null) {
          sendHint = document.createElement('span')
          sendHint.setAttribute(SEND_HINT_ATTR, '')
          sendHint.setAttribute('aria-hidden', 'true')
        }
        if (sendHint.textContent !== label) sendHint.textContent = label
        // 放在箭头图标右侧、按钮内部。
        if (sendHint.previousElementSibling !== icon) button.insertBefore(sendHint, icon.nextSibling)
      } catch {
        // 装饰失败时保持原生按钮外观。
      }
    }

    function watchSendButton() {
      syncSendButton()
      let scheduled = false
      const observer = new MutationObserver(() => {
        if (scheduled) return
        scheduled = true
        requestAnimationFrame(() => {
          scheduled = false
          syncSendButton()
        })
      })
      observer.observe(document.body, { childList: true, subtree: true })
      const onConfig = () => syncSendButton()
      listeners.add(onConfig)
      return () => {
        listeners.delete(onConfig)
        observer.disconnect()
        clearSendButton()
      }
    }

    // ---------- sidebar panel icons ----------

    const PANEL_STYLE_ID = 'dsh-nevstop-lab-flavor-panel-style'
    const SWITCH_STYLE_ID = 'dsh-nevstop-lab-flavor-switch-style'
    const PANEL_LIST_SELECTOR = 'nav[class*="_panelList"]'
    const NEW_SESSION_SELECTOR = 'button[class*="_newSession"]'
    const NEW_SESSION_HIDDEN_ATTR = 'data-dsh-nlf-new-session-hidden'
    const NEW_SESSION_ATTR = 'data-dsh-nlf-new-session'
    const SWITCH_ATTR = 'data-dsh-nlf-switch'
    const PANEL_ENTRY_SELECTOR = 'div[class*="_panelEntry"]'
    const MORE_ANCHOR_SELECTOR = 'span[class*="_moreAnchor"]'
    const PANEL_UNPIN_SELECTOR = 'button[class*="_panelUnpin"]'
    const ITEM_SIZE = '34px'
    const SWITCH_ICON_GRID =
      '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1"/><rect x="9" y="2.5" width="4.5" height="4.5" rx="1"/><rect x="2.5" y="9" width="4.5" height="4.5" rx="1"/><rect x="9" y="9" width="4.5" height="4.5" rx="1"/></svg>'
    const SWITCH_ICON_LIST =
      '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><path d="M3 4h10M3 8h10M3 12h7"/></svg>'

    /**
     * 面板列表在两种宿主结构上都存在：
     * - legacy：0.2.2-rc.1 及更早，nav 的直接子元素就是面板按钮；
     * - entry：0.2.2-rc.3 起，nav > div.panelEntry > button.panelRow，并带 unpin 按钮与 More 菜单。
     */
    const PANEL_CSS = [
      '[data-dsh-nlf-panels]{display:flex;flex-direction:row;flex-wrap:wrap;align-items:center;gap:6px;justify-content:flex-start}',
      '[data-dsh-nlf-panels]:has(>' + MORE_ANCHOR_SELECTOR + '){gap:4px}',
      '[data-dsh-nlf-panels] [class*="_panelTitle"]{display:none}',
      '[data-dsh-nlf-panels] [class*="_panelTrailing"]{display:none}',
      '[data-dsh-nlf-panels] ' + PANEL_UNPIN_SELECTOR + '{display:none}',
      '[data-dsh-nlf-panels="legacy"]>button{width:auto;min-width:' + ITEM_SIZE + ';height:' + ITEM_SIZE + ';padding:0 8px;justify-content:center}',
      '[data-dsh-nlf-panels="legacy"]>button:hover{background:var(--dsw-alias-interactive-bg-hover)}',
      '[data-dsh-nlf-panels="entry"]>div[class*="_panelEntry"]{flex:0 0 auto;width:' + ITEM_SIZE + ';height:' + ITEM_SIZE + ';border-inline:0;background:0 0}',
      '[data-dsh-nlf-panels="entry"]>div[class*="_panelEntry"]>:first-child{flex:0 0 auto;min-width:0}',
      '[data-dsh-nlf-panels="entry"]>div[class*="_panelEntry"]>button[class*="_panelRow"]{width:' + ITEM_SIZE + ';height:' + ITEM_SIZE + ';min-height:0;padding:0;margin:0;border-inline:0;background:0 0;justify-content:center;background-clip:border-box}',
      '[data-dsh-nlf-panels="entry"]>div[class*="_panelEntry"]>button[class*="_panelRow"]:hover{background:var(--dsw-alias-interactive-bg-hover)}',
      '[data-dsh-nlf-panels]>' + MORE_ANCHOR_SELECTOR + '{flex:0 0 auto;width:' + ITEM_SIZE + ';height:' + ITEM_SIZE + ';display:flex;flex-direction:column;background:0 0}',
      '[data-dsh-nlf-panels]>' + MORE_ANCHOR_SELECTOR + '>button[class*="_panelRow"]{width:' + ITEM_SIZE + ';height:' + ITEM_SIZE + ';min-height:0;padding:0;margin:0;border-inline:0;background:0 0;justify-content:center;background-clip:border-box}',
      '[data-dsh-nlf-panels]>' + MORE_ANCHOR_SELECTOR + '>button[class*="_panelRow"]:hover,[data-dsh-nlf-panels]>' + MORE_ANCHOR_SELECTOR + '>button[class*="_panelRow"][aria-expanded="true"]{background:var(--dsw-alias-interactive-bg-hover)}',
      '[' + NEW_SESSION_ATTR + ']{display:inline-flex;align-items:center;justify-content:center;width:' + ITEM_SIZE + ';height:' + ITEM_SIZE + ';padding:0;border:0;border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-primary);cursor:pointer;flex:0 0 auto}',
      '[' + NEW_SESSION_ATTR + ']>svg{width:16px;height:16px;flex:none}',
      '[' + NEW_SESSION_ATTR + ']:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}',
      '[' + NEW_SESSION_HIDDEN_ATTR + ']{display:none!important}',
    ].join('')

    /** 形态切换按钮的样式单独成表：装饰关闭时仍要保留这个按钮。官方列表形态占满一行并带文字，图标排形态收成方块。 */
    const SWITCH_CSS = [
      '[' + SWITCH_ATTR + ']{display:flex;align-items:center;gap:var(--dsh-sidebar-label-gap,6px);width:100%;min-height:32px;padding:5px calc(var(--dsh-sidebar-row-padding,12px) - var(--dsh-sidebar-paint-inset,3px));box-sizing:border-box;border:0;border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:14px;line-height:22px;cursor:pointer;text-align:left}',
      '[' + SWITCH_ATTR + ']:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}',
      '[' + SWITCH_ATTR + ']:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}',
      '[' + SWITCH_ATTR + ']>svg{width:16px;height:16px;flex:none}',
      '[' + SWITCH_ATTR + ']>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '[data-dsh-nlf-panels] [' + SWITCH_ATTR + ']{width:' + ITEM_SIZE + ';height:' + ITEM_SIZE + ';min-height:0;padding:0;gap:0;justify-content:center;flex:0 0 auto}',
      '[data-dsh-nlf-panels] [' + SWITCH_ATTR + ']>span{display:none}',
    ].join('')

    /** 收进图标排的「新会话」按钮：我们自己的节点，点击转发给内置按钮。 */
    let newSessionClone = null
    let newSessionIconMarkup = ''

    function restoreNewSession() {
      for (const button of document.querySelectorAll('[' + NEW_SESSION_HIDDEN_ATTR + ']')) {
        button.removeAttribute(NEW_SESSION_HIDDEN_ATTR)
      }
      for (const clone of document.querySelectorAll('[' + NEW_SESSION_ATTR + ']')) clone.remove()
      newSessionClone = null
      newSessionIconMarkup = ''
    }

    /**
     * 内置「新会话」按钮是单独一行的大按钮；把它收进面板图标排的第一个位置。
     * 不改 React 管理的节点：隐藏原按钮，插入我们自己的图标按钮转发点击。
     * 侧边栏收起成窄栏时内置按钮本身就是图标，保持原样。
     */
    function syncNewSession(list, collapsed) {
      const source = document.querySelector(NEW_SESSION_SELECTOR)
      const svg = source === null ? null : source.querySelector('svg')
      if (list === null || source === null || svg === null || collapsed) {
        restoreNewSession()
        return
      }
      // A rebuilt module instance adopts the icon button already in the page instead of adding another.
      if (newSessionClone === null || !newSessionClone.isConnected) {
        const existing = document.querySelector('[' + NEW_SESSION_ATTR + ']')
        if (existing !== null) {
          newSessionClone = existing
          newSessionIconMarkup = existing.innerHTML
        } else {
          const clone = document.createElement('button')
          clone.type = 'button'
          clone.setAttribute(NEW_SESSION_ATTR, '')
          clone.addEventListener('click', () => {
            const target = document.querySelector(NEW_SESSION_SELECTOR)
            if (target !== null) target.click()
          })
          newSessionClone = clone
        }
      }
      for (const stale of document.querySelectorAll('[' + NEW_SESSION_ATTR + ']')) {
        if (stale !== newSessionClone) stale.remove()
      }
      const markup = svg.outerHTML
      if (markup !== newSessionIconMarkup) {
        newSessionClone.innerHTML = markup
        newSessionIconMarkup = markup
      }
      const label = (source.getAttribute('aria-label') || '').trim()
      if (label !== '') {
        if (newSessionClone.getAttribute('title') !== label) newSessionClone.setAttribute('title', label)
        if (newSessionClone.getAttribute('aria-label') !== label) newSessionClone.setAttribute('aria-label', label)
      }
      const shortcut = source.getAttribute('aria-keyshortcuts')
      if (shortcut !== null && newSessionClone.getAttribute('aria-keyshortcuts') !== shortcut) {
        newSessionClone.setAttribute('aria-keyshortcuts', shortcut)
      }
      if (source.getAttribute(NEW_SESSION_HIDDEN_ATTR) === null) {
        source.setAttribute(NEW_SESSION_HIDDEN_ATTR, '')
      }
      if (list.firstElementChild !== newSessionClone) {
        list.insertBefore(newSessionClone, list.firstElementChild)
      }
    }

    function classHasSuffix(element, suffix) {
      if (!element) return false
      for (const name of element.classList) if (name.endsWith(suffix)) return true
      return false
    }

    /** 侧边栏收起时宿主本身就是图标态，这里不再插手。 */
    function sidebarCollapsed(list) {
      let node = list === null ? null : list.parentElement
      while (node !== null && node !== document.body) {
        if (classHasSuffix(node, '_root')) return classHasSuffix(node, '_collapsed')
        node = node.parentElement
      }
      return list !== null && classHasSuffix(list.parentElement, '_collapsed')
    }

    /** 面板列表的宿主结构；跳过我们自己插入的节点。 */
    function panelStructure(list) {
      for (const child of list.children) {
        if (child.hasAttribute(SWITCH_ATTR) || child.hasAttribute(NEW_SESSION_ATTR)) continue
        if (child.matches(MORE_ANCHOR_SELECTOR)) continue
        if (child.matches(PANEL_ENTRY_SELECTOR)) return 'entry'
        if (child.matches('button')) return 'legacy'
        return 'unknown'
      }
      return 'empty'
    }

    function ensureStyle(id, css) {
      if (document.getElementById(id) !== null) return
      const style = document.createElement('style')
      style.id = id
      style.textContent = css
      document.head.appendChild(style)
    }

    function clearDecor() {
      const style = document.getElementById(PANEL_STYLE_ID)
      if (style !== null) style.remove()
      for (const list of document.querySelectorAll('[data-dsh-nlf-panels]')) {
        list.removeAttribute('data-dsh-nlf-panels')
        for (const button of list.querySelectorAll('button')) {
          if (button.getAttribute('data-dsh-nlf-tip') === '1') {
            button.removeAttribute('title')
            button.removeAttribute('data-dsh-nlf-tip')
          }
        }
      }
    }

    function clearSidebarPanels() {
      clearDecor()
      restoreNewSession()
    }

    /**
     * 形态切换按钮：无论当前是图标排还是官方列表，都放在面板列表末尾。
     * 用 pointerdown 触发：同步会在点击后移动节点，click 事件可能因此丢失。
     */
    function syncSwitch(list) {
      let button = list.querySelector('[' + SWITCH_ATTR + ']')
      if (button === null) {
        button = document.createElement('button')
        button.type = 'button'
        button.setAttribute(SWITCH_ATTR, '')
        button.addEventListener('pointerdown', (event) => {
          if (event.button !== 0) return
          event.preventDefault()
          event.stopPropagation()
          save({ ...cfg, features: { ...cfg.features, sidebarPanels: !cfg.features.sidebarPanels } })
        })
      }
      ensureStyle(SWITCH_STYLE_ID, SWITCH_CSS)
      const target = cfg.features.sidebarPanels ? 'list' : 'grid'
      if (button.getAttribute('data-dsh-nlf-target') !== target) {
        button.innerHTML = (target === 'list' ? SWITCH_ICON_LIST : SWITCH_ICON_GRID) + '<span></span>'
        button.setAttribute('data-dsh-nlf-target', target)
      }
      const label = cfg.features.sidebarPanels ? t('sidebarPanels.toOfficial') : t('sidebarPanels.toIcons')
      const text = button.querySelector('span')
      if (text !== null && text.textContent !== label) text.textContent = label
      if (button.getAttribute('title') !== label) button.setAttribute('title', label)
      if (button.getAttribute('aria-label') !== label) button.setAttribute('aria-label', label)
      if (list.lastElementChild !== button) list.appendChild(button)
    }

    function syncSidebarPanels() {
      try {
        const list = document.querySelector(PANEL_LIST_SELECTOR)
        if (list === null) {
          restoreNewSession()
          return
        }
        syncSwitch(list)
        const structure = panelStructure(list)
        const collapsed = sidebarCollapsed(list)
        const decorate = cfg.features.sidebarPanels && !collapsed && structure !== 'empty' && structure !== 'unknown'
        if (!decorate) {
          clearDecor()
          restoreNewSession()
          return
        }
        list.setAttribute('data-dsh-nlf-panels', structure)
        ensureStyle(PANEL_STYLE_ID, PANEL_CSS)
        if (structure === 'legacy') {
          for (const button of list.querySelectorAll('button')) {
            if (button.hasAttribute(SWITCH_ATTR)) continue
            const text = (button.getAttribute('aria-label') || '').trim()
            if (text === '') continue
            if (button.getAttribute('title') !== text) button.setAttribute('title', text)
            if (button.getAttribute('data-dsh-nlf-tip') !== '1') button.setAttribute('data-dsh-nlf-tip', '1')
          }
        }
        syncNewSession(list, collapsed)
      } catch {
        // 侧边栏装饰失败时保持原样。
      }
    }

    function watchSidebarPanels() {
      syncSidebarPanels()
      let scheduled = false
      const observer = new MutationObserver(() => {
        if (scheduled) return
        scheduled = true
        requestAnimationFrame(() => {
          scheduled = false
          syncSidebarPanels()
        })
      })
      observer.observe(document.body, { childList: true, subtree: true, characterData: true })
      const onConfig = () => syncSidebarPanels()
      listeners.add(onConfig)
      return () => {
        listeners.delete(onConfig)
        observer.disconnect()
        clearSidebarPanels()
      }
    }

    // ---------- feature 5: active sessions ----------

    const ACTIVE_STYLE_ID = 'dsh-nevstop-lab-flavor-active-style'
    const REGION_SELECTOR = 'div[class*="_regionArea"]'
    const ACTIVE_ATTR = 'data-dsh-nlf-active'
    const WORKSPACES_ATTR = 'data-dsh-nlf-workspaces'
    const WORKSPACE_HEADER_ATTR = 'data-dsh-nlf-workspace-header'
    const WORKSPACES_COLLAPSED_ATTR = 'data-dsh-nlf-workspaces-collapsed'
    const RAIL_ATTR = 'data-dsh-nlf-rail'
    /** 活跃区图标：与 assets/icons/sessions.svg 同一份几何，DOM 头部不走 React 组件。 */
    const ACTIVE_ICON =
      '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#5686FE" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="3" y="4.4" width="18" height="6.2" rx="3.1"></rect><circle cx="6.8" cy="7.5" r="1.2" fill="#5686FE" stroke="none"></circle><path d="M9.8 7.5h7.7"></path><circle cx="6.8" cy="12.5" r="1.2" fill="#5686FE" stroke="none"></circle><path d="M9.8 12.5h9.2"></path><circle cx="6.8" cy="17.4" r="1.2" fill="#5686FE" stroke="none"></circle><path d="M9.8 17.4h6.7"></path></svg>'
    /** Dashboard 按钮：四宫格，跟随头部 currentColor，不进入功能图标清单。 */
    const DASH_ICON =
      '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="3.5" y="3.5" width="7" height="7" rx="1.6"></rect><rect x="13.5" y="3.5" width="7" height="7" rx="1.6"></rect><rect x="3.5" y="13.5" width="7" height="7" rx="1.6"></rect><rect x="13.5" y="13.5" width="7" height="7" rx="1.6"></rect></svg>'
    const ACTIVE_CSS = [
      '[' + ACTIVE_ATTR + ']{display:flex;flex-direction:column;min-height:0;flex:0 0 auto;margin-top:2px}',
      '[' + ACTIVE_ATTR + '][hidden]{display:none!important}',
      '.nlf-head-row{display:flex;align-items:center;gap:2px;width:100%;min-width:0}',
      '.nlf-head{display:flex;align-items:center;gap:4px;flex:1;min-width:0;height:36px;padding:0 0 0 var(--dsh-sidebar-row-padding);box-sizing:border-box;border:0;border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:14px;line-height:20px;cursor:pointer;text-align:left;overflow:hidden}',
      '.nlf-head:hover{color:var(--dsw-alias-label-secondary)}',
      '.nlf-head:focus-visible{outline:var(--dsh-focus-ring-width) solid var(--dsh-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}',
      '.nlf-head-chevron{width:0;height:0;border-left:5px solid currentColor;border-top:4px solid transparent;border-bottom:4px solid transparent;flex:none;transform:rotate(90deg);transition:transform 120ms ease}',
      '.nlf-head[aria-expanded="false"] .nlf-head-chevron{transform:rotate(0deg)}',
      '.nlf-head-label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.nlf-dash{width:26px;height:26px;margin:0 4px 0 0;padding:0;border:0;border-radius:var(--dsw-radius-xs);background:transparent;color:var(--dsw-alias-label-tertiary);display:inline-flex;align-items:center;justify-content:center;flex:none;cursor:pointer}',
      '.nlf-dash:hover{color:var(--dsw-alias-label-primary)}',
      '.nlf-dash[aria-pressed="true"]{color:var(--dsw-alias-state-business-primary);background:var(--dsw-alias-interactive-bg-hover)}',
      '.nlf-dash:focus-visible{outline:var(--dsh-focus-ring-width) solid var(--dsh-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}',
      '.nlf-body{display:flex;flex-direction:column;min-height:0;overflow:visible;padding-bottom:4px}',
      '.nlf-body[hidden]{display:none}',
      '.nlf-caption{margin:2px 0 4px;padding-left:var(--dsh-sidebar-row-padding);font-size:11px;line-height:15px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.nlf-empty{padding:2px var(--dsh-sidebar-row-padding) 6px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}',
      '.nlf-row{display:flex;flex-direction:column;justify-content:center;gap:0;padding:5px 8px;border-inline:var(--dsh-sidebar-paint-inset) solid transparent;border-radius:var(--dsw-radius-md);background-clip:padding-box;box-sizing:border-box;color:var(--dsw-alias-label-primary);cursor:pointer;-webkit-user-select:none;user-select:none;padding-inline-start:calc(var(--dsh-sidebar-row-padding) - var(--dsh-sidebar-paint-inset))}',
      '.nlf-row:hover,.nlf-row.nlf-selected:not([data-busy-session]){background-color:var(--dsw-alias-interactive-bg-hover)}',
      '.nlf_state_dot,.nlf_time,.nlf_slot{display:none!important}',
      '.nlf-row:focus-visible{outline:var(--dsh-focus-ring-width) solid var(--dsh-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}',
      '.nlf-row-main{display:flex;align-items:center;gap:var(--dsh-sidebar-label-gap);min-width:0;height:22px}',
      '.nlf-status{width:16px;height:16px;flex:none;display:inline-flex;align-items:center;justify-content:center}',
      '.nlf-dot{width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-brand-primary);animation:nlf-pulse 1.2s ease-in-out infinite}',
      '@keyframes nlf-pulse{0%,100%{opacity:1}50%{opacity:.35}}',
      '.nlf-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px;line-height:21px}',
      '.nlf-more{width:24px;height:24px;margin:-4px;padding:0;border:0;border-radius:var(--dsw-radius-xs);background:transparent;color:var(--dsw-alias-label-tertiary);display:inline-flex;align-items:center;justify-content:center;flex:none;cursor:pointer;opacity:0}',
      '.nlf-row:hover .nlf-more,.nlf-row:focus-within .nlf-more{opacity:1}',
      '.nlf-more:hover{color:var(--dsw-alias-label-primary)}',
      '.nlf-more:focus-visible{opacity:1;outline-offset:-2px}',
      '.nlf-meta{font-size:11px;line-height:15px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding-left:calc(16px + var(--dsh-sidebar-label-gap))}',
      '.nlf-card{position:fixed;z-index:1100;display:flex;flex-direction:column;gap:4px;max-width:280px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-primary);box-shadow:0 8px 24px rgba(0,0,0,.24);pointer-events:none}',
      '.nlf-card[hidden]{display:none}',
      '.nlf-card-title{font-size:14px;line-height:20px;overflow-wrap:break-word}',
      '.nlf-card-path,.nlf-card-time{font-size:12px;line-height:16px;color:var(--dsw-alias-label-secondary);overflow-wrap:break-word;word-break:break-all}',
      '[' + WORKSPACES_ATTR + '][' + WORKSPACES_COLLAPSED_ATTR + ']{flex:0 0 auto!important}',
      '[' + WORKSPACES_ATTR + '][' + WORKSPACES_COLLAPSED_ATTR + ']>:not([' + WORKSPACE_HEADER_ATTR + ']){display:none!important}',
      '[' + WORKSPACE_HEADER_ATTR + ']{cursor:pointer}',
      '[' + WORKSPACE_HEADER_ATTR + ']::before{content:"";width:0;height:0;border-left:5px solid currentColor;border-top:4px solid transparent;border-bottom:4px solid transparent;margin-right:4px;flex:none;transform:rotate(90deg);transition:transform 120ms ease}',
      '[' + WORKSPACES_ATTR + '][' + WORKSPACES_COLLAPSED_ATTR + ']>[' + WORKSPACE_HEADER_ATTR + ']::before{transform:rotate(0deg)}',
      // rail：头部换成图标、区块一律展开、行只留标题开头几个字，悬停卡片仍给完整标题。
      '.nlf-head-icon{display:none;align-items:center;justify-content:center;width:100%;height:100%}',
      '.nlf-head-icon>svg{display:block;width:18px;height:18px}',
      '[' + RAIL_ATTR + ']{width:100%;align-items:center}',
      '[' + RAIL_ATTR + '] .nlf-head-row{justify-content:center;flex-direction:column;gap:2px}',
      '[' + RAIL_ATTR + '] .nlf-head{flex:0 0 36px;max-width:36px;height:36px;margin:0 auto;padding:0;gap:0;justify-content:center;cursor:default;color:var(--dsw-alias-label-primary)}',
      '[' + RAIL_ATTR + '] .nlf-dash{display:inline-flex;width:32px;height:32px;margin:0 auto}',
      '[' + RAIL_ATTR + '] .nlf-head-chevron{display:none}',
      '[' + RAIL_ATTR + '] .nlf-head-label{display:none}',
      '[' + RAIL_ATTR + '] .nlf-head-icon{display:flex}',
      '[' + RAIL_ATTR + '] .nlf-body{width:100%;gap:3px;align-items:center;padding:2px 0}',
      // 行做成 28×28 的方形首字块：rail 只有 36px，标题首字 + 省略号会挤成半截文字。
      '[' + RAIL_ATTR + '] .nlf-row{width:28px;height:28px;margin:0 auto;padding:0;flex-direction:row;align-items:center;justify-content:center;border-radius:8px;border-inline-width:0}',
      '[' + RAIL_ATTR + '] .nlf-row-main{width:100%;height:100%;justify-content:center;gap:0}',
      // 行内除标题首字外一律隐藏：busy-workspace 的子智能体胶囊与徽标会溢出 36px 宽度。
      '[' + RAIL_ATTR + '] .nlf-row>:not(.nlf-row-main),[' + RAIL_ATTR + '] .nlf-row-main>:not(.nlf-title){display:none!important}',
      '[' + RAIL_ATTR + '] .nlf-status,[' + RAIL_ATTR + '] .nlf-more,[' + RAIL_ATTR + '] .nlf-meta,[' + RAIL_ATTR + '] .nlf-caption,[' + RAIL_ATTR + '] .nlf-empty{display:none!important}',
      '[' + RAIL_ATTR + '] .nlf-title{flex:none;width:100%;text-align:center;font-size:13px;line-height:1;font-weight:600;text-transform:uppercase;text-overflow:clip}',
      '[' + RAIL_ATTR + '] .nlf-title-dots{display:none!important}',
      // busy-workspace 把子智能体数量写在行上的 ::after 伪元素里，rail 下会压到图标条外面。
      '[' + RAIL_ATTR + '] .nlf-row::after{content:none!important}',
      // 标题内部的嵌套节点（省略号、胶囊文字）同样不显示。
      '[' + RAIL_ATTR + '] .nlf-title *{display:none!important}',
    ].join('')

    const active = {
      services: null,
      container: null,
      head: null,
      headLabel: null,
      dash: null,
      body: null,
      card: null,
      timer: 0,
      hoverSessionId: null,
      workspaceCollapsed: true,
      collapsed: false,
      rail: false,
      enabled: false,
      dirty: false,
      searchExpanded: false,
      statuses: null,
      schedule: null,
      signature: '',
    }

    function activeStyleEnsure() {
      if (document.getElementById(ACTIVE_STYLE_ID) !== null) return
      const style = document.createElement('style')
      style.id = ACTIVE_STYLE_ID
      style.textContent = ACTIVE_CSS
      document.head.appendChild(style)
    }

    function relativeLabel(ms) {
      const minutes = Math.floor(Math.max(0, Date.now() - ms) / 60000)
      if (minutes < 1) return t('time.now')
      if (minutes < 60) return t('time.minutes', { n: minutes })
      const hours = Math.floor(minutes / 60)
      if (hours < 24) return t('time.hours', { n: hours })
      const days = Math.floor(hours / 24)
      if (days < 30) return t('time.days', { n: days })
      const date = new Date(ms)
      return t('time.date', {
        date: date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0'),
      })
    }

    function pendingLabelOf(pending) {
      const kind = pending !== null && pending !== undefined && typeof pending === 'object' ? pending.kind : null
      if (kind === 'approval') return t('busy.pending.approval')
      if (kind === 'plan-review') return t('busy.pending.planReview')
      if (kind === 'question') return t('busy.pending.question')
      return t('busy.pending.default')
    }

    /**
     * 与内置会话行一致的四态推导：优先用根钩子 sessionStatus，缺失时退回快照里的 running。
     * 供自绘行写出 dsh-plugin-busy-workspace 读取的 data-state 契约。
     */
    function sessionStateOf(sessionId, session) {
      const map = active.statuses
      const status = map !== null && map !== undefined && typeof map.get === 'function' ? map.get(sessionId) : undefined
      const pending = status !== null && status !== undefined ? status.pendingInteraction : undefined
      const running = status !== null && status !== undefined && status.running !== undefined ? status.running === true : session.running === true
      const unread = status !== null && status !== undefined ? status.completionUnread === true : false
      const hasPending = pending !== null && pending !== undefined
      return {
        pending: hasPending ? pending : null,
        running,
        unread,
        state: hasPending ? 'warning' : running ? 'ongoing' : unread ? 'done' : 'idle',
      }
    }

    /** 运行中的直接子智能体数量；与内置行一致，供 busy-workspace 的子智能体胶囊读取。 */
    function runningSubagentCount(sessionId) {
      try {
        if (active.services === null) return 0
        const list = active.services.sessions.list.getSnapshot()
        const catalog = list.projectionsBySession !== null && list.projectionsBySession !== undefined && list.projectionsBySession[sessionId] !== undefined
          ? list.projectionsBySession[sessionId].values
          : undefined
        const children = catalog !== null && catalog !== undefined && Array.isArray(catalog.subagentCatalog) ? catalog.subagentCatalog : []
        let count = 0
        for (const child of children) {
          if (child === null || child === undefined) continue
          const status = active.statuses !== null && active.statuses !== undefined && typeof active.statuses.get === 'function' ? active.statuses.get(child.id) : undefined
          const running = status !== undefined ? status.running === true : list.byId[child.id] !== undefined && list.byId[child.id].running === true
          if (running) count += 1
        }
        return count
      } catch {
        return 0
      }
    }

    /** busy-workspace 的时间解析要求「5分钟」这种整串格式，带「前」会解析失败。 */
    function busyAgeLabel(ms) {
      const minutes = Math.floor(Math.max(0, Date.now() - ms) / 60000)
      if (minutes < 1) return t('busy.age.now')
      if (minutes < 60) return t('busy.age.minutes', { n: minutes })
      const hours = Math.floor(minutes / 60)
      if (hours < 24) return t('busy.age.hours', { n: hours })
      const days = Math.floor(hours / 24)
      if (days < 30) return t('busy.age.days', { n: days })
      if (days < 365) return t('busy.age.months', { n: Math.floor(days / 30) })
      return t('busy.age.years', { n: Math.floor(days / 365) })
    }

    /**
     * 状态桥：注册在常驻的 shell.overlay 槽位上，用槽位的标准属性 useSessionStatus
     * 读取内置四态与待处理分类，供自绘行和 dsh-plugin-busy-workspace 的契约共享。
     */
    function ActiveStatusSource(props) {
      const hook = props !== null && props !== undefined ? props.useSessionStatus : undefined
      if (typeof hook !== 'function') return null
      return h(ActiveStatusBridge, props)
    }

    function ActiveStatusBridge(props) {
      const statuses = props.useSessionStatus((state) => state)
      React.useEffect(() => {
        if (statuses === null || statuses === undefined || typeof statuses.get !== 'function') return
        if (active.statuses === statuses) return
        active.statuses = statuses
        active.signature = ''
        if (typeof active.schedule === 'function') active.schedule()
      }, [statuses])
      return null
    }

    function entryTitle(entry) {
      const raw = typeof entry.session.title === 'string' ? entry.session.title.trim() : ''
      return raw !== '' ? raw : t('activeSessions.untitled')
    }

    /** rail 只有 36px 宽：只留标题首字，后面带一个省略号表示被截断。 */
    function railLead(text) {
      const chars = Array.from(text)
      return { lead: chars.length <= 1 ? text : chars[0], truncated: chars.length > 1 }
    }

    /** 工作区显示名：默认工作区用统一文案，缺名时也回落到它。 */
    function workspaceNameOf(workspace) {
      if (workspace === null || workspace === undefined) return ''
      const raw = typeof workspace.title === 'string' ? workspace.title.trim() : ''
      if (raw === '' || raw === 'default-workspace') return t('activeSessions.defaultWorkspace')
      return raw
    }

    function workspaceLabel(entry) {
      const workspace = entry.workspace
      if (workspace === null) return t('activeSessions.ungrouped')
      const raw = typeof workspace.title === 'string' ? workspace.title.trim() : ''
      if (raw === '' || raw === 'default-workspace') return t('activeSessions.defaultWorkspace')
      return raw
    }

    /** 按最后活动时间倒序取活跃会话；窗口内为空时退回最近的若干条。 */
    function sessionEntriesFrom(list, workspaces, hours, fallbackCount) {
      const empty = { entries: [], fallback: false, hours, fallbackCount }
      if (list === null || list === undefined || workspaces === null || workspaces === undefined) return empty
      const byId = list.byId !== null && typeof list.byId === 'object' ? list.byId : {}
      const ids = Array.isArray(list.ids) ? list.ids : Object.keys(byId)
      const archived = new Set(Array.isArray(workspaces.archivedSessionIds) ? workspaces.archivedSessionIds : [])
      const bySession = new Map()
      for (const workspace of Array.isArray(workspaces.items) ? workspaces.items : []) {
        if (workspace === null || workspace === undefined) continue
        for (const id of Array.isArray(workspace.sessionIds) ? workspace.sessionIds : []) bySession.set(id, workspace)
      }
      const cutoff = Date.now() - hours * 3600000
      const pool = []
      for (const id of ids) {
        const session = byId[id]
        if (session === null || session === undefined) continue
        if (session.blank === true) continue
        if (session.origin === 'subagent') continue
        if (archived.has(id)) continue
        if (typeof session.updatedAt !== 'number') continue
        pool.push({
          session,
          workspace: bySession.has(id) ? bySession.get(id) : null,
          activeNow: session.updatedAt >= cutoff || session.running === true,
        })
      }
      const newest = (left, right) => right.session.updatedAt - left.session.updatedAt || String(left.session.id).localeCompare(String(right.session.id))
      const activeRows = pool.filter((entry) => entry.activeNow === true).sort(newest)
      if (activeRows.length > 0) return { entries: activeRows, fallback: false, hours, fallbackCount }
      return { entries: pool.sort(newest).slice(0, fallbackCount), fallback: true, hours, fallbackCount }
    }

    function sessionEntries(services) {
      const hours = cfg.activeSessions.windowHours
      const fallbackCount = cfg.activeSessions.fallbackCount
      try {
        return sessionEntriesFrom(
          services.sessions.list.getSnapshot(),
          services.workspaces.list.getSnapshot(),
          hours,
          fallbackCount,
        )
      } catch {
        return { entries: [], fallback: false, hours, fallbackCount }
      }
    }

    function activeSignature(model) {
      const compat = cfg.features.busyWorkspaceCompat === true
      const ids = model.entries.map((entry) => {
        const session = entry.session
        const status = sessionStateOf(session.id, session)
        const timeWord = status.pending !== null ? pendingLabelOf(status.pending) : busyAgeLabel(session.updatedAt)
        const selected = session.retainedBy !== null && session.retainedBy !== undefined && (session.retainedBy.mainView || 0) > 0
        return [String(session.id), String(session.updatedAt), status.state, timeWord, compat ? String(runningSubagentCount(session.id)) : '0', selected ? 's' : ''].join(':')
      }).join(',')
      return JSON.stringify([
        cfg.features.activeSessions,
        cfg.features.busyWorkspaceCompat,
        cfg.activeSessions.windowHours,
        cfg.activeSessions.fallbackCount,
        model.fallback,
        model.hours,
        active.rail,
        active.workspaceCollapsed,
        active.collapsed,
        dashboardState.open,
        Math.floor(Date.now() / 30000),
        t('activeSessions.heading'),
        t('dashboard.open'),
        ids,
      ])
    }

    function ensureActiveContainer(region) {
      let container = region.querySelector('[' + ACTIVE_ATTR + ']')
      if (container !== null && container === active.container) return container
      if (container === null) {
        container = document.createElement('div')
        container.setAttribute(ACTIVE_ATTR, '')
        const head = document.createElement('button')
        head.type = 'button'
        head.className = 'nlf-head'
        const chevron = document.createElement('span')
        chevron.className = 'nlf-head-chevron'
        chevron.setAttribute('aria-hidden', 'true')
        const icon = document.createElement('span')
        icon.className = 'nlf-head-icon'
        icon.setAttribute('aria-hidden', 'true')
        icon.innerHTML = ACTIVE_ICON
        const label = document.createElement('span')
        label.className = 'nlf-head-label'
        head.appendChild(icon)
        head.appendChild(chevron)
        head.appendChild(label)
        const body = document.createElement('div')
        body.className = 'nlf-body'
        body.setAttribute('role', 'list')
        body.addEventListener('scroll', hideActiveCard, { passive: true })
        head.addEventListener('click', () => {
          // rail 下这一区固定展开，头部只是图标标签。
          if (active.rail === true) return
          active.collapsed = active.collapsed !== true
          head.setAttribute('aria-expanded', String(active.collapsed !== true))
          body.hidden = active.collapsed
          hideActiveCard()
        })
        const headRow = document.createElement('div')
        headRow.className = 'nlf-head-row'
        headRow.appendChild(head)
        const dash = document.createElement('button')
        dash.type = 'button'
        dash.className = 'nlf-dash'
        dash.setAttribute('aria-pressed', 'false')
        dash.innerHTML = DASH_ICON
        dash.addEventListener('click', (event) => {
          event.preventDefault()
          event.stopPropagation()
          setDashboardOpen(dashboardState.open !== true)
        })
        headRow.appendChild(dash)
        container.appendChild(headRow)
        container.appendChild(body)
      }
      active.container = container
      active.head = container.querySelector('.nlf-head')
      active.headLabel = container.querySelector('.nlf-head-label')
      active.dash = container.querySelector('.nlf-dash')
      active.body = container.querySelector('.nlf-body')
      if (region.firstElementChild !== container) region.insertBefore(container, region.firstElementChild)
      return container
    }

    function ensureActiveCard() {
      if (active.card !== null && active.card.isConnected) return active.card
      const card = document.createElement('div')
      card.className = 'nlf-card'
      card.hidden = true
      document.body.appendChild(card)
      active.card = card
      return card
    }

    function hideActiveCard() {
      if (typeof window !== 'undefined') window.clearTimeout(active.timer)
      active.hoverSessionId = null
      if (active.card !== null && active.card.hidden === false) active.card.hidden = true
    }

    function showActiveCard(row, entry) {
      if (!row.isConnected) return
      const card = ensureActiveCard()
      const session = entry.session
      while (card.firstChild !== null) card.removeChild(card.firstChild)
      const title = document.createElement('div')
      title.className = 'nlf-card-title'
      title.textContent = entryTitle(entry)
      card.appendChild(title)
      const path = entry.workspace !== null && typeof entry.workspace.path === 'string' ? entry.workspace.path : ''
      if (path !== '') {
        const pathLine = document.createElement('div')
        pathLine.className = 'nlf-card-path'
        pathLine.textContent = path
        card.appendChild(pathLine)
      }
      const time = document.createElement('div')
      time.className = 'nlf-card-time'
      const state = sessionStateOf(session.id, session)
      const phase = state.pending !== null
        ? pendingLabelOf(state.pending)
        : state.running === true
          ? t('activeSessions.running')
          : t('activeSessions.idle')
      time.textContent = relativeLabel(session.updatedAt) + ' · ' + phase
      card.appendChild(time)
      active.hoverSessionId = session.id
      card.hidden = false
      const rect = row.getBoundingClientRect()
      const width = card.offsetWidth
      const height = card.offsetHeight
      let left = rect.right + 8
      if (left + width > window.innerWidth - 8) left = rect.left - width - 8
      if (left < 8) left = 8
      let top = rect.top
      if (top + height > window.innerHeight - 8) top = Math.max(8, window.innerHeight - height - 8)
      card.style.left = left + 'px'
      card.style.top = top + 'px'
    }

    function scheduleActiveCard(row, entry) {
      window.clearTimeout(active.timer)
      if (active.card !== null && active.card.isConnected && active.card.hidden === false) {
        if (active.hoverSessionId !== entry.session.id) showActiveCard(row, entry)
        return
      }
      active.timer = window.setTimeout(() => showActiveCard(row, entry), 600)
    }

    function openActiveEntry(entry) {
      try {
        active.services.uiWorkspace.openSession(entry.session.id)
      } catch {
        // 导航失败时保持原样。
      }
    }

    function openActiveMenu(entry, event) {
      const menus = typeof active.services.getMenus === 'function' ? active.services.getMenus() : null
      if (menus === null || menus === undefined || typeof menus.open !== 'function') return
      const session = entry.session
      let point
      if (event !== null && event !== undefined && typeof event.clientX === 'number' && event.type === 'contextmenu') {
        point = { x: event.clientX, y: event.clientY }
      } else if (event !== null && event !== undefined && event.currentTarget !== null && typeof event.currentTarget.getBoundingClientRect === 'function') {
        const rect = event.currentTarget.getBoundingClientRect()
        point = { x: rect.right - 6, y: rect.bottom + 4 }
      }
      const current = menus.active !== null && menus.active !== undefined && typeof menus.active.getSnapshot === 'function' ? menus.active.getSnapshot() : null
      const same = current !== null && current !== undefined && current.kind === 'session' && current.value !== null && current.value !== undefined && current.value.sessionId === session.id
      if (event !== null && event !== undefined && event.type === 'click' && same === true && typeof menus.close === 'function') menus.close()
      else menus.open({ kind: 'session', value: { sessionId: session.id, displayTitle: entryTitle(entry) } }, point)
    }

    function createActiveRow(entry) {
      const session = entry.session
      const state = sessionStateOf(session.id, session)
      const compat = cfg.features.busyWorkspaceCompat === true
      const selected = session.retainedBy !== null && session.retainedBy !== undefined && (session.retainedBy.mainView || 0) > 0
      const timeWord = state.pending !== null ? pendingLabelOf(state.pending) : busyAgeLabel(session.updatedAt)
      const subagents = compat ? runningSubagentCount(session.id) : 0
      const row = document.createElement('div')
      // nlf_sessionRow / nlf_title / nlf_time / nlf_selected 是 dsh-plugin-busy-workspace
      // 读取的官方 DOM 契约后缀；兼容开关关闭时不写，避免该插件对我们生效。
      row.className = 'nlf-row'
        + (compat ? ' nlf_sessionRow' : '')
        + (selected ? ' nlf-selected' + (compat ? ' nlf_selected' : '') : '')
      row.setAttribute('role', 'listitem')
      if (compat) {
        row.setAttribute('aria-selected', selected ? 'true' : 'false')
        row.setAttribute('data-row-key', 'session:' + String(session.id))
      }
      row.tabIndex = 0
      row.dataset.sessionId = String(session.id)
      const fullTitle = entryTitle(entry)
      row.title = fullTitle
      const main = document.createElement('div')
      main.className = 'nlf-row-main'
      const statusCell = document.createElement('span')
      statusCell.className = 'nlf-status'
      if (state.running === true) {
        const dot = document.createElement('span')
        dot.className = 'nlf-dot'
        dot.setAttribute('aria-hidden', 'true')
        statusCell.appendChild(dot)
      }
      const title = document.createElement('span')
      title.className = 'nlf-title' + (compat ? ' nlf_title' : '')
      if (active.rail === true) {
        const lead = railLead(fullTitle)
        title.textContent = lead.lead
        if (lead.truncated) {
          const dots = document.createElement('span')
          dots.className = 'nlf-title-dots'
          dots.textContent = '…'
          title.appendChild(dots)
        }
      } else {
        title.textContent = fullTitle
      }
      const more = document.createElement('button')
      more.type = 'button'
      more.className = 'nlf-more'
      more.tabIndex = -1
      more.setAttribute('aria-label', t('activeSessions.actions'))
      more.title = t('activeSessions.actions')
      const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
      icon.setAttribute('viewBox', '0 0 16 16')
      icon.setAttribute('width', '16')
      icon.setAttribute('height', '16')
      icon.setAttribute('fill', 'currentColor')
      icon.setAttribute('aria-hidden', 'true')
      for (const cx of ['3', '8', '13']) {
        const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle')
        circle.setAttribute('cx', cx)
        circle.setAttribute('cy', '8')
        circle.setAttribute('r', '1.3')
        icon.appendChild(circle)
      }
      more.appendChild(icon)
      main.appendChild(statusCell)
      main.appendChild(title)
      main.appendChild(more)
      const meta = document.createElement('div')
      meta.className = 'nlf-meta'
      meta.textContent = workspaceLabel(entry) + ' · ' + (state.pending !== null ? pendingLabelOf(state.pending) : relativeLabel(session.updatedAt))
      row.appendChild(main)
      row.appendChild(meta)
      if (compat) {
        // 以下三个节点只供 busy-workspace 读取，不参与布局；开关关闭时不写。
        const stateDot = document.createElement('span')
        stateDot.className = 'nlf_state_dot'
        stateDot.setAttribute('data-state', state.state)
        stateDot.setAttribute('aria-hidden', 'true')
        const timeNode = document.createElement('span')
        timeNode.className = 'nlf_time'
        timeNode.textContent = timeWord
        const slot = document.createElement('span')
        slot.className = 'nlf_slot'
        if (subagents > 0) {
          const label = document.createElement('span')
          label.className = 'nlf_visuallyHidden'
          label.textContent = t('busy.subagentsRunning', { n: subagents })
          slot.appendChild(label)
        }
        row.appendChild(stateDot)
        row.appendChild(timeNode)
        row.appendChild(slot)
      }
      row.addEventListener('click', (event) => {
        if (event.target !== null && event.target !== undefined && typeof event.target.closest === 'function' && event.target.closest('.nlf-more') !== null) return
        hideActiveCard()
        openActiveEntry(entry)
      })
      row.addEventListener('contextmenu', (event) => {
        event.preventDefault()
        hideActiveCard()
        openActiveMenu(entry, event)
      })
      row.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar') return
        if (event.target !== null && event.target !== undefined && typeof event.target.closest === 'function' && event.target.closest('.nlf-more') !== null) return
        event.preventDefault()
        hideActiveCard()
        row.click()
      })
      more.addEventListener('click', (event) => {
        event.stopPropagation()
        hideActiveCard()
        openActiveMenu(entry, event)
      })
      row.addEventListener('pointerenter', () => scheduleActiveCard(row, entry))
      row.addEventListener('pointerleave', hideActiveCard)
      row.addEventListener('focus', () => scheduleActiveCard(row, entry))
      row.addEventListener('blur', hideActiveCard)
      return row
    }

    function renderActiveRows(model) {
      const body = active.body
      if (body === null) return
      while (body.firstChild !== null) body.removeChild(body.firstChild)
      if (model.entries.length === 0) {
        const empty = document.createElement('div')
        empty.className = 'nlf-empty'
        empty.textContent = t('activeSessions.empty', { hours: model.hours })
        body.appendChild(empty)
        return
      }
      if (model.fallback === true) {
        const hint = document.createElement('div')
        hint.className = 'nlf-caption'
        hint.textContent = t('activeSessions.fallbackHint', { hours: model.hours, count: model.entries.length })
        body.appendChild(hint)
      }
      for (const entry of model.entries) body.appendChild(createActiveRow(entry))
    }

    /**
     * rail 判定：真实结构里 regionArea 的父节点是 scrollArea，收起类名在侧栏根上，
     * 所以要沿祖先找到 `_root` 再看它是否同时带 `_collapsed`。
     */
    function sidebarIsCollapsed(region) {
      return sidebarCollapsed(region)
    }

    function syncActiveSessions() {
      try {
        if (!cfg.features.activeSessions || active.services === null) {
          teardownActiveSessions()
          return
        }
        if (active.enabled !== true) {
          active.enabled = true
          active.workspaceCollapsed = true
          active.collapsed = false
          active.searchExpanded = false
          active.signature = ''
        }
        const region = document.querySelector(REGION_SELECTOR)
        if (region === null) {
          teardownActiveSessions()
          return
        }
        activeStyleEnsure()
        const container = ensureActiveContainer(region)
        if (container === null) return
        active.dirty = true
        const collapsed = sidebarIsCollapsed(region)
        active.rail = collapsed
        if (collapsed) {
          // rail 下工作区保持原生行为：不折叠、不打标记，也就不会出现我们的折叠箭头。
          for (const stale of region.querySelectorAll('[' + WORKSPACES_ATTR + ']')) {
            stale.removeAttribute(WORKSPACES_ATTR)
            stale.removeAttribute(WORKSPACES_COLLAPSED_ATTR)
          }
          for (const stale of region.querySelectorAll('[' + WORKSPACE_HEADER_ATTR + ']')) stale.removeAttribute(WORKSPACE_HEADER_ATTR)
        } else {
          // 槽位渲染器会在 regionArea 与 WorkSpaceBrowser 之间放一层 display:contents 锚点，
          // 所以以分区标题的直接父节点作为折叠锚点，而不是 regionArea 的相邻兄弟。
          const header = region.querySelector('[class*="_sectionHeader"]')
          if (header === null || header.parentElement === null) {
            if (container.hidden !== true) container.hidden = true
            hideActiveCard()
            return
          }
          const browser = header.parentElement
          if (!browser.hasAttribute(WORKSPACES_ATTR)) browser.setAttribute(WORKSPACES_ATTR, '')
          if (!header.hasAttribute(WORKSPACE_HEADER_ATTR)) header.setAttribute(WORKSPACE_HEADER_ATTR, '')
          for (const stale of region.querySelectorAll('[' + WORKSPACES_ATTR + ']')) {
            if (stale !== browser) {
              stale.removeAttribute(WORKSPACES_ATTR)
              stale.removeAttribute(WORKSPACES_COLLAPSED_ATTR)
            }
          }
          for (const stale of region.querySelectorAll('[' + WORKSPACE_HEADER_ATTR + ']')) {
            if (stale !== header) stale.removeAttribute(WORKSPACE_HEADER_ATTR)
          }
          const searchExpanded = browser.querySelector('[class*="_searchExpanded"]') !== null
          if (active.workspaceCollapsed === true) {
            // 折叠时工作区只保留标题行，紧贴在活跃会话区下方。
            if (!browser.hasAttribute(WORKSPACES_COLLAPSED_ATTR)) browser.setAttribute(WORKSPACES_COLLAPSED_ATTR, '')
            if (searchExpanded && active.searchExpanded !== true) {
              active.searchExpanded = true
              setWorkspaceCollapsed(false)
              const input = browser.querySelector('input[class*="_searchInput"]')
              if (input !== null && typeof input.focus === 'function') requestAnimationFrame(() => {
                try {
                  input.focus()
                } catch {
                  // 聚焦失败不阻塞展开。
                }
              })
              return
            }
            if (!searchExpanded) active.searchExpanded = false
          } else {
            if (browser.hasAttribute(WORKSPACES_COLLAPSED_ATTR)) browser.removeAttribute(WORKSPACES_COLLAPSED_ATTR)
            active.searchExpanded = searchExpanded
          }
        }
        if (container.hidden !== false) container.hidden = false
        // rail 下这一区换成图标 + 标题首字，且固定展开；宽栏恢复原布局。
        if (collapsed) {
          if (!container.hasAttribute(RAIL_ATTR)) container.setAttribute(RAIL_ATTR, '')
        } else if (container.hasAttribute(RAIL_ATTR)) {
          container.removeAttribute(RAIL_ATTR)
        }
        const model = sessionEntries(active.services)
        const signature = activeSignature(model)
        if (signature === active.signature) return
        active.signature = signature
        if (active.headLabel !== null) active.headLabel.textContent = t('activeSessions.heading')
        if (active.head !== null) {
          if (collapsed) {
            active.head.setAttribute('aria-label', t('activeSessions.heading'))
            active.head.removeAttribute('aria-expanded')
            active.head.tabIndex = -1
          } else {
            active.head.setAttribute('aria-label', t('activeSessions.toggle'))
            active.head.setAttribute('aria-expanded', String(active.collapsed !== true))
            active.head.tabIndex = 0
          }
        }
        if (active.dash !== null) {
          active.dash.setAttribute('aria-pressed', dashboardState.open === true ? 'true' : 'false')
          active.dash.setAttribute('aria-label', t('dashboard.open'))
          active.dash.title = t('dashboard.open')
          active.dash.tabIndex = 0
        }
        if (active.body !== null) active.body.hidden = collapsed !== true && active.collapsed === true
        renderActiveRows(model)
        if (active.body !== null && active.body.hidden === true) hideActiveCard()
      } catch {
        // 装饰失败时保持内置侧栏原样。
      }
    }

    function setWorkspaceCollapsed(value) {
      active.workspaceCollapsed = value === true
      active.signature = ''
      syncActiveSessions()
    }

    function teardownActiveSessions() {
      active.enabled = false
      if (active.dirty !== true) return
      active.dirty = false
      active.signature = ''
      if (active.container !== null && active.container.parentElement !== null) active.container.remove()
      active.container = null
      active.head = null
      active.headLabel = null
      active.dash = null
      active.body = null
      const style = document.getElementById(ACTIVE_STYLE_ID)
      if (style !== null) style.remove()
      for (const browser of document.querySelectorAll('[' + WORKSPACES_ATTR + ']')) {
        browser.removeAttribute(WORKSPACES_ATTR)
        browser.removeAttribute(WORKSPACES_COLLAPSED_ATTR)
      }
      for (const header of document.querySelectorAll('[' + WORKSPACE_HEADER_ATTR + ']')) header.removeAttribute(WORKSPACE_HEADER_ATTR)
      hideActiveCard()
      if (active.card !== null) {
        active.card.remove()
        active.card = null
      }
    }

    function watchActiveSessions(services) {
      active.services = services
      active.workspaceCollapsed = true
      active.collapsed = false
      active.signature = ''
      let scheduled = false
      const schedule = () => {
        if (scheduled) return
        scheduled = true
        requestAnimationFrame(() => {
          scheduled = false
          syncActiveSessions()
        })
      }
      active.schedule = schedule
      const subscriptions = []
      for (const store of [services.sessions.list, services.workspaces.list]) {
        if (store !== null && store !== undefined && typeof store.subscribe === 'function') {
          try {
            subscriptions.push(store.subscribe(schedule))
          } catch {
            // 订阅失败时仍保留周期刷新。
          }
        }
      }
      const observer = new MutationObserver(schedule)
      observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] })
      const interval = window.setInterval(schedule, 30000)
      const onRegionClick = (event) => {
        const target = event.target
        if (target === null || target === undefined || typeof target.closest !== 'function') return
        const header = target.closest('[' + WORKSPACE_HEADER_ATTR + ']')
        if (header === null) return
        const interactive = target.closest('button, input, textarea, select, a, [contenteditable="true"]')
        if (interactive !== null) {
          setWorkspaceCollapsed(false)
          return
        }
        setWorkspaceCollapsed(active.workspaceCollapsed !== true)
      }
      const onFocusIn = (event) => {
        const target = event.target
        if (target === null || target === undefined || typeof target.closest !== 'function') return
        if (target.closest('input[class*="_searchInput"]') !== null) setWorkspaceCollapsed(false)
      }
      document.addEventListener('click', onRegionClick, true)
      document.addEventListener('focusin', onFocusIn, true)
      const onConfig = () => schedule()
      listeners.add(onConfig)
      syncActiveSessions()
      return () => {
        for (const dispose of subscriptions) {
          try {
            dispose()
          } catch {
            // 已失效的订阅直接忽略。
          }
        }
        observer.disconnect()
        window.clearInterval(interval)
        listeners.delete(onConfig)
        document.removeEventListener('click', onRegionClick, true)
        document.removeEventListener('focusin', onFocusIn, true)
        active.services = null
        active.schedule = null
        active.statuses = null
        teardownActiveSessions()
        active.workspaceCollapsed = true
        active.collapsed = false
      }
    }

    // ---------- active-session dashboard: page ----------

    const DASHBOARD_STYLE_ID = 'dsh-nevstop-lab-flavor-dashboard-style'
    const DASHBOARD_CSS = [
      '.nlf-dash-page{position:fixed;z-index:5;display:flex;flex-direction:column;min-height:0;min-width:0;overflow:hidden;padding-bottom:12px;box-sizing:border-box;background:var(--dsw-alias-bg-base);border-bottom:0.5px solid var(--dsw-alias-border-l3)}',
      '.nlf-dash-head{display:flex;align-items:center;gap:8px;flex:none;height:36px;padding:0 8px 0 14px;box-sizing:border-box;border-bottom:0.5px solid var(--dsw-alias-border-l3);color:var(--dsw-alias-label-primary);font-size:13px;line-height:18px}',
      '.nlf-dash-title{flex:none;font-weight:600;font-size:13px;line-height:18px;white-space:nowrap}',
      '.nlf-dash-hint{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;color:var(--dsw-alias-label-tertiary)}',
      '.nlf-dash-controls{display:flex;align-items:center;gap:6px;flex:none;margin-left:auto;-webkit-app-region:no-drag}',
      '.nlf-dash-select{position:relative;display:inline-flex;align-items:center;flex:none;-webkit-app-region:no-drag}',
      '.nlf-dash-select select{height:24px;padding:0 17px 0 7px;border:1px solid var(--dsw-alias-border-l2);border-radius:7px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:11px;line-height:22px;cursor:pointer;appearance:none;outline:none}',
      '.nlf-dash-select::after{content:"▾";position:absolute;right:5px;top:50%;transform:translateY(-50%);font-size:9px;color:var(--dsw-alias-label-tertiary);pointer-events:none}',
      '.nlf-dash-select select:focus-visible{outline:var(--dsh-focus-ring-width) solid var(--dsh-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}',
      '.nlf-dash-close{width:24px;height:24px;margin-left:2px;padding:0;border:0;border-radius:var(--dsw-radius-xs);background:transparent;color:var(--dsw-alias-label-tertiary);display:inline-flex;align-items:center;justify-content:center;flex:none;cursor:pointer;font-size:18px;line-height:1}',
      '.nlf-dash-close:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}',
      '.nlf-dash-close:focus-visible{outline:var(--dsh-focus-ring-width) solid var(--dsh-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}',
      '.nlf-dash-grid{flex:1;min-height:0;display:grid;gap:10px;padding:10px;overflow:hidden;box-sizing:border-box}',
      '.nlf-dash-cell{position:relative;display:flex;flex-direction:column;min-width:0;min-height:0;overflow:hidden;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-base);box-shadow:0 2px 6px rgba(0,0,0,.08),0 1px 2px rgba(0,0,0,.04);transition:border-color .16s ease,box-shadow .16s ease,transform .16s ease}',
      '.nlf-dash-cell[data-selected="true"]{border-color:var(--dsw-alias-state-business-primary);box-shadow:0 0 0 1px var(--dsw-alias-state-business-primary),0 2px 8px rgba(0,0,0,.08)}',
      '.nlf-dash-cell-head{display:flex;align-items:center;gap:6px;flex:none;height:34px;padding:0 8px;box-sizing:border-box;border-bottom:0.5px solid var(--dsw-alias-border-l3);background:color-mix(in srgb, var(--nlf-title-accent, var(--dsw-alias-label-primary)) 18%, var(--dsw-alias-bg-base) 82%);cursor:pointer;-webkit-user-select:none;user-select:none}',
      '.nlf-dash-cell[data-selected="true"] .nlf-dash-cell-head{background:transparent}',
      '.nlf-dash-cell:not([data-selected="true"]):not(.nlf-dash-empty):not(.nlf-dash-new-task):hover{border-color:var(--dsw-alias-border-l1, var(--dsw-alias-border-l2));box-shadow:0 8px 20px rgba(0,0,0,.12),0 2px 4px rgba(0,0,0,.06);transform:translateY(-1px)}',
      '.nlf-dash-cell[data-selected="true"]:hover{background:var(--dsw-alias-bg-base);border-color:var(--dsw-alias-state-business-primary);box-shadow:0 0 0 1px var(--dsw-alias-state-business-primary),0 8px 22px rgba(0,0,0,.12);transform:none}',
      '.nlf-dash-cell[data-state="warning"]{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#f2b84b) 14%,var(--dsw-alias-bg-base));border-color:var(--dsw-alias-border-l2);box-shadow:0 2px 6px rgba(0,0,0,.08)}',
      '.nlf-dash-cell[data-state="warning"]:hover{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#f2b84b) 14%,var(--dsw-alias-bg-base));border-color:var(--dsw-alias-border-l1, var(--dsw-alias-border-l2));box-shadow:0 8px 20px rgba(0,0,0,.12);transform:translateY(-1px)}',
      '.nlf-dash-cell[data-selected="true"][data-state="warning"]{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#f2b84b) 14%,var(--dsw-alias-bg-base));border-color:var(--dsw-alias-state-business-primary);box-shadow:0 0 0 1px var(--dsw-alias-state-business-primary),0 2px 8px rgba(0,0,0,.08);transform:none}',
      '.nlf-dash-cell[data-selected="true"][data-state="warning"]:hover{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#f2b84b) 14%,var(--dsw-alias-bg-base));border-color:var(--dsw-alias-state-business-primary);box-shadow:0 0 0 1px var(--dsw-alias-state-business-primary),0 8px 22px rgba(0,0,0,.12);transform:none}',
      '.nlf-dash-cell-head:focus-visible{outline:var(--dsh-focus-ring-width) solid var(--dsh-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}',
      '.nlf-dash-dot{width:7px;height:7px;border-radius:50%;flex:none;background:var(--dsw-alias-label-tertiary)}',
      '.nlf-dash-cell[data-state="ongoing"] .nlf-dash-dot{background:var(--dsw-alias-state-business-primary);animation:nlf-dash-pulse 1.2s ease-in-out infinite}',
      '.nlf-dash-cell[data-state="warning"] .nlf-dash-dot{background:var(--dsw-alias-state-warning-primary,#f2b84b);animation:nlf-dash-pulse 1.1s ease-in-out infinite}',
      '.nlf-dash-cell[data-state="done"] .nlf-dash-dot{background:var(--dsw-alias-state-success-primary,#67c58a)}',
      '@keyframes nlf-dash-pulse{0%,100%{opacity:1}50%{opacity:.35}}',
      '.nlf-dash-cell-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;line-height:16px;color:var(--dsw-alias-label-primary)}',
      '.nlf-dash-team-chip{flex:none;max-width:46%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:0 6px;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-tertiary);font-size:10px;line-height:14px;font-variant-numeric:tabular-nums}',
      '.nlf-dash-team-chip[data-active="true"]{color:var(--dsw-alias-state-business-primary);background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 12%,transparent)}',
      '.nlf-dash-badge{flex:none;padding:0 5px;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary);font-size:10px;line-height:14px;white-space:nowrap}',
      '.nlf-dash-cell[data-state="warning"] .nlf-dash-badge{background:var(--dsw-alias-state-warning-surface,#fdf3dc);color:var(--dsw-alias-state-warning-primary,#b7791f)}',
      '.nlf-dash-cell-body{position:relative;flex:1;min-height:0;overflow:hidden;display:flex;flex-direction:column}',
      '.nlf-dash-cell-body>[data-conversation-content]{position:absolute;top:0;left:0;width:calc(100% / var(--nlf-dash-scale, 0.9));height:calc(100% / var(--nlf-dash-scale, 0.9));min-width:0;min-height:0;transform:scale(var(--nlf-dash-scale, 0.9));transform-origin:top left}',
      '.nlf-dash-cell-body [data-composer-seat],.nlf-dash-cell-body [data-conversation-region="composer"]{display:none!important}',
      '.nlf-dash-empty{border-style:dashed;background:transparent;box-shadow:none}',
      '.nlf-dash-new-task{border-color:var(--dsw-alias-border-l2)}',
      '.nlf-dash-new-task-head{display:flex;align-items:center;gap:6px;flex:none;height:34px;padding:0 8px;box-sizing:border-box;border-bottom:0.5px solid var(--dsw-alias-border-l3);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:16px}',
      '.nlf-dash-new-task-plus{width:14px;height:14px;border-radius:4px;display:inline-flex;align-items:center;justify-content:center;flex:none;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1}',
      '.nlf-dash-new-task-title{flex:none;font-weight:600;color:var(--dsw-alias-label-primary)}',
      '.nlf-dash-new-task-where{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;color:var(--dsw-alias-label-tertiary);text-align:right}',
      '.nlf-dash-new-task-body{flex:1;min-height:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:12px;border-radius:0 0 10px 10px;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;text-align:center;cursor:pointer}',
      '.nlf-dash-new-task-body:hover{background:var(--dsw-alias-fill-hover, rgba(127,127,127,.08));color:var(--dsw-alias-label-secondary)}',
      '.nlf-dash-new-task-body:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}',
      '.nlf-dash-new-task-glyph{width:28px;height:28px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary);font-size:16px;line-height:1}',
      '.nlf-dash-new-task-hint{max-width:260px}',
      '.nlf-dash-new-task-status{flex:1;min-height:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:12px;text-align:center;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}',
      '.nlf-dash-new-task-status[data-state="failed"]{color:var(--dsw-alias-state-warning-primary,#b7791f)}',
      '.nlf-dash-new-task-retry{padding:2px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-xs);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;line-height:16px;cursor:pointer}',
      '.nlf-dash-new-task-retry:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}',
      '.nlf-dash-error{align-items:center;justify-content:center;gap:6px;padding:8px;text-align:center}',
      '.nlf-dash-error-title{min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;color:var(--dsw-alias-label-secondary)}',
      '.nlf-dash-retry{max-width:100%;padding:2px 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-xs);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;line-height:16px;cursor:pointer}',
      '.nlf-dash-retry:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}',
      'body[data-nlf-dashboard-open] [data-slot="main.conversation"] [data-slot="conversation.session"]{visibility:hidden!important}',
      'body[data-nlf-dashboard-open] [data-slot="main.conversation"] [data-phase] > [data-slot="conversation.header"]{visibility:hidden!important}',
      'body[data-nlf-dashboard-open] [data-slot="main.conversation"] [data-composer-seat],body[data-nlf-dashboard-open] [data-slot="main.conversation"] [class*="_composerStack"]{z-index:30}',
      'body[data-nlf-dashboard-open] [data-slot="main.conversation"] [data-conversation-region="composer"],body[data-nlf-dashboard-open] [data-slot="main.conversation"] [data-slot="conversation.input.dock"]{z-index:30}',
      'body[data-nlf-dashboard-open] [data-slot="main.conversation"] [data-conversation-scroll]{justify-content:flex-end!important}',
      'body[data-nlf-dashboard-open] [data-slot="main.conversation"] [class*="_composerHero"]>:first-child{display:none!important}',
      '@media (max-width:720px){.nlf-dash-title{display:none}.nlf-dash-head{height:auto;min-height:44px;padding:6px 8px}.nlf-dash-hint{display:none}.nlf-dash-controls{margin-left:auto}.nlf-dash-select select{height:32px;font-size:12px;padding:0 20px 0 8px}.nlf-dash-close{width:32px;height:32px;font-size:20px}.nlf-dash-grid{grid-template-columns:1fr!important;grid-template-rows:none!important;grid-auto-rows:minmax(300px,1fr);overflow-x:hidden!important;overflow-y:auto!important}.nlf-dash-cell{min-height:300px}body[data-nlf-dashboard-open] [role="dialog"]{z-index:10050!important}}',
    ].join('')

    function dashboardStyleEnsure() {
      if (document.getElementById(DASHBOARD_STYLE_ID) !== null) return
      const style = document.createElement('style')
      style.id = DASHBOARD_STYLE_ID
      style.textContent = DASHBOARD_CSS
      document.head.appendChild(style)
    }

    /** 最近一次由 Dashboard 格子/自动选择设置的会话；用于区分外部（侧栏）导航。 */
    let dashboardExpectedSession = null

    /** 默认模型钉定方法（`remote.session.selectModel`）；看板新建任务沿用同一份配置。 */
    let selectSessionModel = null
    /** 看板「新建任务」格复用的空白会话 id；发送后清空，下次重新准备。 */
    let dashboardBlankSessionId = null

    const DASHBOARD_TITLE_ACCENTS = ['#2f6fbf', '#1f8a74', '#a86b1f', '#7a5fb0', '#4f7288', '#b05570']

    function dashboardScaleOptions(current) {
      const values = []
      for (let value = 50; value <= 100; value += 5) values.push(value)
      if (typeof current === 'number' && current >= 50 && current <= 100 && values.indexOf(current) === -1) values.push(current)
      return values.sort((left, right) => left - right)
    }

    /** 页头快捷行列选项：1–4 的笛卡尔积，按行优先排列，标签与插件配置页一致。 */
    function dashboardGridOptions() {
      const options = []
      for (let rows = 1; rows <= 4; rows += 1) {
        for (let columns = 1; columns <= 4; columns += 1) options.push({ rows, columns })
      }
      return options
    }

    function dashboardGridKey(rows, columns) {
      return String(rows) + 'x' + String(columns)
    }

    /** 看板新建任务的目标工作区：当前主会话所属工作区；找不到时交给宿主默认。 */
    function dashboardWorkspaceIdOf(services, sessionId) {
      try {
        const workspaces = services !== null && services !== undefined ? services.workspaces.list.getSnapshot() : null
        const items = workspaces !== null && workspaces !== undefined && Array.isArray(workspaces.items) ? workspaces.items : []
        for (const item of items) {
          if (item !== null && item !== undefined && Array.isArray(item.sessionIds) && item.sessionIds.indexOf(sessionId) !== -1) {
            return item.workspaceId
          }
        }
      } catch {
        // 工作区读取失败时用宿主默认工作区。
      }
      return undefined
    }

    /**
     * 一个会话自己的 agent team：直接子智能体总数与其中运行中的个数。
     * 用看板自己的会话/状态快照求值，子智能体状态变化时格子跟着更新。
     */
    function dashboardTeamOf(list, statuses, sessionId) {
      try {
        const snapshot = list !== null && list !== undefined && list.projectionsBySession !== null && list.projectionsBySession !== undefined
          ? list.projectionsBySession[sessionId]
          : undefined
        const values = snapshot !== null && snapshot !== undefined ? snapshot.values : undefined
        const children = values !== null && values !== undefined && Array.isArray(values.subagentCatalog) ? values.subagentCatalog : []
        let running = 0
        for (const child of children) {
          if (child === null || child === undefined || child.id === undefined) continue
          const status = statuses !== null && statuses !== undefined && typeof statuses.get === 'function' ? statuses.get(child.id) : undefined
          const row = list.byId !== null && list.byId !== undefined ? list.byId[child.id] : undefined
          const childRunning = status !== undefined ? status.running === true : row !== undefined && row.running === true
          if (childRunning) running += 1
        }
        return { total: children.length, running }
      } catch {
        return { total: 0, running: 0 }
      }
    }

    function dashboardTitleAccent(sessionId) {
      let hash = 0
      for (let index = 0; index < sessionId.length; index += 1) hash = ((hash * 31) + sessionId.charCodeAt(index)) >>> 0
      return DASHBOARD_TITLE_ACCENTS[hash % DASHBOARD_TITLE_ACCENTS.length]
    }

    const DASHBOARD_BODY_ATTR = 'data-nlf-dashboard-open'

    function dashboardTitleOf(entry) {
      const session = entry.session
      const raw = typeof session.title === 'string' && session.title.trim() !== ''
        ? session.title.trim()
        : typeof session.displayTitle === 'string' ? session.displayTitle.trim() : ''
      return raw !== '' ? raw : t('activeSessions.untitled')
    }

    function dashboardViewState(session, status) {
      const pending = status !== null && status !== undefined && status.pendingInteraction !== null && status.pendingInteraction !== undefined
        ? status.pendingInteraction
        : null
      const running = status !== null && status !== undefined && status.running !== undefined
        ? status.running === true
        : session.running === true
      const unread = status !== null && status !== undefined && status.completionUnread === true
      return {
        pending,
        running,
        unread,
        state: pending !== null ? 'warning' : running ? 'ongoing' : unread ? 'done' : 'idle',
      }
    }

    /** 当前下方对话对应的会话：mainView 引用数大于 0 的那一个。 */
    function dashboardCurrentId(list) {
      if (list === null || list === undefined || !Array.isArray(list.ids) || list.byId === null || list.byId === undefined) return undefined
      for (const id of list.ids) {
        const row = list.byId[id]
        if (row !== null && row !== undefined && row.retainedBy !== null && row.retainedBy !== undefined && (row.retainedBy.mainView || 0) > 0) return id
      }
      return undefined
    }

    /**
     * 打开看板期间固定格子顺序：活跃顺序（updatedAt）变化只更新格子内容，不重排位置；
     * 新进入活跃列表的会话接在末尾，离开列表的直接移除。关闭看板时清空顺序，
     * 下次打开重新按活跃顺序排列。
     * @param {Array} entries 当前活跃会话（已按活跃顺序排好）
     * @param {{ current: string[] | null }} orderRef 打开期间记住的会话顺序
     * @param {boolean} open 看板是否打开
     */
    function stableDashboardOrder(entries, orderRef, open) {
      if (open !== true) {
        orderRef.current = null
        return entries
      }
      const previous = orderRef.current
      if (previous === null) {
        orderRef.current = entries.map((entry) => entry.session.id)
        return entries
      }
      const rank = new Map()
      for (let index = 0; index < previous.length; index += 1) rank.set(previous[index], index)
      const kept = entries.filter((entry) => rank.has(entry.session.id))
      const added = entries.filter((entry) => !rank.has(entry.session.id))
      kept.sort((left, right) => rank.get(left.session.id) - rank.get(right.session.id))
      const next = kept.concat(added)
      orderRef.current = next.map((entry) => entry.session.id)
      return next
    }

    /** 固定 Chat 视图：格子只预览对话，不跟随用户在其他会话里选的 Trajectory 等视图。 */
    function FixedChatConversationView(props) {
      return h(React.Fragment, null, props.renderSlot('conversation.session', { view: 'chat' }))
    }

    /** 取某个会话 composer 的 Lexical editor；宿主没有暴露该面时为 null。 */
    let composerEditorOf = null

    /**
     * 主 composer 的输入框与它当前显示的会话。
     * 会话 id 取自对话内容节点，和输入框属于同一次提交。
     */
    function mainComposerTarget() {
      if (typeof document === 'undefined') return null
      const root = document.querySelector('[data-slot="main.conversation"] [data-phase]')
      const content = root !== null ? root.querySelector(':scope > [data-conversation-content]') : null
      if (content === null) return null
      const sessionId = content.getAttribute('data-conversation-session')
      if (sessionId === null || sessionId === '') return null
      const seat = content.querySelector('[data-conversation-region="composer"]')
      const input = seat !== null ? seat.querySelector('[data-composer-input="true"]') : null
      return input === null ? null : { sessionId, input }
    }

    /**
     * 主 composer 的 editor 绑定自愈。
     *
     * 宿主按会话持有一个 Lexical editor（SessionInputShell），而 Dashboard 格子的
     * conversation.content 会渲染同一份 composer：格子挂载把 editor root 绑到隐藏的
     * 预览输入框，格子卸载又把 root 置空。主输入框此后只接收原生 DOM 输入，草稿状态
     * 仍是空串，占位提示盖在文字上、发送按钮不可用。这里把 root 重新绑回主输入框。
     * @returns 是否真的重新绑定。
     */
    function rebindMainComposer() {
      if (composerEditorOf === null) return false
      const target = mainComposerTarget()
      if (target === null) return false
      let editor = null
      try {
        editor = composerEditorOf(target.sessionId)
      } catch {
        return false
      }
      if (editor === null) return false
      try {
        if (editor.getRootElement() === target.input) return false
        editor.setRootElement(target.input)
        return true
      } catch {
        return false
      }
    }

    let composerRebindFrame = 0

    /** 下一帧再修一次：格子的卸载清理先把 root 置空，修复必须排在它之后。 */
    function scheduleComposerRebind() {
      if (typeof window === 'undefined' || composerRebindFrame !== 0) return
      composerRebindFrame = window.requestAnimationFrame(() => {
        composerRebindFrame = 0
        rebindMainComposer()
      })
    }

    /** 把焦点送回下方真正的主 composer；等主对话确实切到目标会话后再聚焦。 */
    function dashboardFocusComposer(sessionId) {
      let tries = 0
      const focus = () => {
        const root = document.querySelector('[data-slot="main.conversation"] [data-phase]')
        const content = root !== null ? root.querySelector(':scope > [data-conversation-content]') : null
        const current = content !== null ? content.getAttribute('data-conversation-session') : null
        if (content !== null && current === sessionId) {
          rebindMainComposer()
          const seat = content.querySelector('[data-conversation-region="composer"]')
          const editable = seat !== null ? seat.querySelector('[data-composer-input="true"]') : null
          if (editable !== null && typeof editable.focus === 'function') {
            try {
              editable.focus()
            } catch {
              // 聚焦失败不阻塞切换。
            }
            if (document.activeElement === editable) return
          }
        }
        tries += 1
        if (tries < 180) requestAnimationFrame(focus)
      }
      requestAnimationFrame(focus)
    }

    function dashboardOpenSession(sessionId) {
      const list = active.services !== null && active.services !== undefined ? active.services.sessions.list.getSnapshot() : null
      const current = dashboardCurrentId(list)
      const ui = active.services !== null && active.services !== undefined ? active.services.uiWorkspace : null
      if (current === sessionId || ui === null || ui === undefined || typeof ui.openSession !== 'function') return
      dashboardExpectedSession = sessionId
      try {
        // 先让当前 composer 失焦，触发它把草稿写回 Session；再切换。
        if (typeof document !== 'undefined' && document.activeElement !== null && typeof document.activeElement.blur === 'function') document.activeElement.blur()
      } catch {
        // 失焦失败不阻塞切换。
      }
      try {
        ui.openSession(sessionId)
      } catch {
        // 导航失败时保留当前会话，不阻塞 Dashboard。
      }
    }

    function dashboardActivate(sessionId, event) {
      // 双击标题会先关看板再激活会话：此时没有格子可高亮，直接导航。
      if (dashboardState.open !== true) {
        dashboardOpenSession(sessionId)
        return
      }
      const selection = typeof window !== 'undefined' && typeof window.getSelection === 'function'
        ? String(window.getSelection().toString() || '')
        : ''
      const target = event !== null && event !== undefined && event.target !== null && event.target !== undefined ? event.target : null
      const inHead = target === null || typeof target.closest !== 'function' ? true : target.closest('.nlf-dash-cell-head') !== null
      // 选中的文字是要复制的内容，点正文时不抢切换；标题条是导航控件，一律响应。
      if (selection !== '' && !inHead) return
      // 点击当下直接改 DOM 属性，蓝框不等 React 与宿主切换；随后 React 按乐观选中再对齐一次。
      if (target !== null && typeof target.closest === 'function') {
        const cellEl = target.closest('.nlf-dash-cell')
        if (cellEl !== null) {
          for (const other of document.querySelectorAll('.nlf-dash-page .nlf-dash-cell[data-selected="true"]')) other.setAttribute('data-selected', 'false')
          cellEl.setAttribute('data-selected', 'true')
        }
      }
      setDashboardPending(sessionId)
      dashboardOpenSession(sessionId)
      // 点标题或空白区才把焦点送进输入框；点对话里的链接/工具按钮时保留其原有焦点。
      const interactive = target !== null && typeof target.closest === 'function'
        && target.closest('a, button, [role="button"], input, textarea, select, [contenteditable="true"]') !== null
      if (inHead || !interactive) dashboardFocusComposer(sessionId)
    }

    /** Dashboard 格子里的 content 是预览，预览内的 composer 槽位不应启动余额轮询。 */
    const DashboardPreviewContext = React.createContext(false)

    function DashboardCell(props) {
      const sessionId = props.sessionId
      const bodyRef = React.useRef(null)
      const session = props.useSession((value) => value)
      const conversation = props.useConversation((value) => value)
      const title = props.useSessions((state) => {
        const row = state.byId !== null && state.byId !== undefined ? state.byId[sessionId] : undefined
        const raw = row !== null && row !== undefined
          ? (typeof row.title === 'string' && row.title.trim() !== '' ? row.title.trim() : (typeof row.displayTitle === 'string' ? row.displayTitle.trim() : ''))
          : ''
        return raw !== '' ? raw : t('activeSessions.untitled')
      })
      const summaryBlank = props.useSessions((state) => state.byId !== null && state.byId !== undefined && state.byId[sessionId] !== undefined ? state.byId[sessionId].blank : undefined)
      const writable = typeof props.useAccess === 'function' ? props.useAccess('session/prompt') === true : true
      const active = conversation !== null && conversation !== undefined && conversation.activeTargets !== null && conversation.activeTargets !== undefined
        ? conversation.activeTargets.size > 0
        : false
      const shellPhase = active || (session !== null && session !== undefined && ((session.blank !== true && session.awaitingFirstTurn !== true) || session.running === true))
        ? 'active'
        : session !== null && session !== undefined && session.promptAttempted === true ? 'engaging' : 'blank'
      const settling = shellPhase === 'blank' && session !== null && session !== undefined && session.openState === 'loading' && summaryBlank !== true
      const hero = shellPhase === 'blank' && session !== null && session !== undefined && (session.openState === 'open' || summaryBlank === true)
      const phase = settling ? 'settling' : hero ? 'hero' : 'active'
      const state = typeof props.state === 'string' ? props.state : 'idle'
      const pendingLabel = typeof props.pendingLabel === 'string' ? props.pendingLabel : ''
      // 预览默认展示最新进度：加载历史的过程中反复贴到底部；用户一滚动/点击就停止。
      React.useEffect(() => {
        const body = bodyRef.current
        if (body === null) return undefined
        let stopped = false
        const pin = () => {
          if (stopped) return
          const scroller = body.querySelector('[data-conversation-scroll]')
          if (scroller !== null && scroller.scrollHeight > scroller.clientHeight) scroller.scrollTop = scroller.scrollHeight
        }
        const stop = () => { stopped = true }
        const onPointerDown = (event) => {
          const target = event !== null && event !== undefined ? event.target : null
          if (target !== null && typeof target.closest === 'function' && target.closest('.nlf-dash-cell-head') !== null) return
          stopped = true
        }
        body.addEventListener('wheel', stop, { passive: true })
        body.addEventListener('pointerdown', onPointerDown, true)
        body.addEventListener('keydown', stop, true)
        const timers = [0, 200, 500, 1000, 1800, 3000, 5000, 8000, 12000, 18000, 25000]
          .map((ms) => setTimeout(pin, ms))
        return () => {
          stopped = true
          for (const timer of timers) clearTimeout(timer)
          body.removeEventListener('wheel', stop)
          body.removeEventListener('pointerdown', onPointerDown, true)
          body.removeEventListener('keydown', stop, true)
        }
      }, [sessionId])
      return h(
        'div',
        {
          className: 'nlf-dash-cell',
          'data-selected': props.selected === true ? 'true' : 'false',
          'data-state': state,
          'data-readonly': writable === false ? 'true' : 'false',
          onClick: (event) => props.onActivate(event),
        },
        h(
          'div',
          {
            className: 'nlf-dash-cell-head',
            style: { '--nlf-title-accent': dashboardTitleAccent(sessionId) },
            title,
            role: 'button',
            tabIndex: 0,
            onKeyDown: (event) => {
              if (event.key !== 'Enter' && event.key !== ' ') return
              event.preventDefault()
              props.onActivate(event)
            },
            onDoubleClick: (event) => {
              event.preventDefault()
              event.stopPropagation()
              props.onOpen()
            },
          },
          h('span', { className: 'nlf-dash-dot', 'aria-hidden': 'true' }),
          h('span', { className: 'nlf-dash-cell-title' }, title),
          h('span', {
            className: 'nlf-dash-team-chip',
            'data-active': props.team !== null && props.team !== undefined && props.team.running > 0 ? 'true' : 'false',
            title: t('dashboard.teamHint', {
              total: props.team !== null && props.team !== undefined ? props.team.total : 0,
              running: props.team !== null && props.team !== undefined ? props.team.running : 0,
            }),
          }, t('dashboard.teamChip', {
            total: props.team !== null && props.team !== undefined ? props.team.total : 0,
            running: props.team !== null && props.team !== undefined ? props.team.running : 0,
          })),
          pendingLabel !== '' ? h('span', { className: 'nlf-dash-badge' }, pendingLabel) : null,
          writable === false ? h('span', { className: 'nlf-dash-badge' }, t('dashboard.readOnly')) : null,
          props.current === true ? h('span', { className: 'nlf-dash-badge' }, t('dashboard.current')) : null,
        ),
        h(
          'div',
          { className: 'nlf-dash-cell-body', ref: bodyRef },
          h(
            DashboardPreviewContext.Provider,
            { value: true },
            props.renderFactorySlot(
              'conversation.content',
              { variant: 'embedded', phase, hero: false },
              { slots: { views: FixedChatConversationView } },
            ),
          ),
        ),
      )
    }

    /**
     * 第一个空格子里的「新建任务」：格子只是入口，点击后把下方输入目标切到准备好的空白会话。
     * 格内不放第二个输入区——那是另一个会话的另一份状态，工作区/预设/审批都按会话存，
     * 上下两份并存时必然出现「上面选的和下面用的不一致」，所以输入统一在下方这一份。
     */
    function DashboardNewTaskCell(props) {
      const where = typeof props.where === 'string' ? props.where : ''
      const activate = typeof props.onActivate === 'function' ? props.onActivate : null
      const run = (event) => {
        if (activate !== null) activate(event)
      }
      return h(
        'div',
        {
          className: 'nlf-dash-cell nlf-dash-new-task',
          'data-nlf-dash-new-task': '',
          'data-selected': props.selected === true ? 'true' : 'false',
          onClick: run,
        },
        h(
          'div',
          { className: 'nlf-dash-new-task-head' },
          h('span', { className: 'nlf-dash-new-task-plus', 'aria-hidden': 'true' }, '＋'),
          h('span', { className: 'nlf-dash-new-task-title' }, t('dashboard.newTask.title')),
          where !== '' ? h('span', { className: 'nlf-dash-new-task-where', title: where }, where) : null,
        ),
        h(
          'div',
          {
            className: 'nlf-dash-new-task-body',
            role: 'button',
            tabIndex: 0,
            onKeyDown: (event) => {
              if (event.key !== 'Enter' && event.key !== ' ') return
              event.preventDefault()
              run(event)
            },
          },
          h('span', { className: 'nlf-dash-new-task-glyph', 'aria-hidden': 'true' }, '＋'),
          h('span', { className: 'nlf-dash-new-task-hint' }, t('dashboard.newTask.hint')),
        ),
      )
    }

    /** 空白会话准备中或失败时的占位，保持与普通格子同样的外框。 */
    function DashboardNewTaskStatusCell(props) {
      const state = typeof props.state === 'string' ? props.state : 'preparing'
      const error = typeof props.error === 'string' ? props.error : ''
      const where = typeof props.where === 'string' ? props.where : ''
      const failed = state === 'failed'
      return h(
        'div',
        { className: 'nlf-dash-cell nlf-dash-new-task', 'data-nlf-dash-new-task': '' },
        h(
          'div',
          { className: 'nlf-dash-new-task-head' },
          h('span', { className: 'nlf-dash-new-task-plus', 'aria-hidden': 'true' }, '＋'),
          h('span', { className: 'nlf-dash-new-task-title' }, t('dashboard.newTask.title')),
          where !== '' ? h('span', { className: 'nlf-dash-new-task-where', title: where }, where) : null,
        ),
        h(
          'div',
          { className: 'nlf-dash-new-task-status', 'data-state': failed ? 'failed' : 'preparing', role: failed ? 'alert' : undefined },
          h('span', null, failed
            ? (error !== '' ? error : t('dashboard.newTask.failed', { message: t('dashboard.newTask.unknownError') }))
            : t('dashboard.newTask.preparing')),
          failed ? h('button', { type: 'button', className: 'nlf-dash-new-task-retry', onClick: () => props.onRetry() }, t('dashboard.newTask.retry')) : null,
        ),
      )
    }

    class DashboardCellBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { failed: false }
      }

      static getDerivedStateFromError() {
        return { failed: true }
      }

      componentDidCatch(error) {
        console.warn('[nevstop-lab-flavor] dashboard cell', error)
      }

      componentDidUpdate(previous) {
        if (previous.sessionId !== this.props.sessionId && this.state.failed === true) this.setState({ failed: false })
      }

      render() {
        return this.state.failed === true ? this.props.fallback : this.props.children
      }
    }

    function DashboardCellMount(props) {      const sessionId = props.sessionId
      const [reference, setReference] = React.useState(null)
      const [failed, setFailed] = React.useState(false)
      const [attempt, setAttempt] = React.useState(0)
      React.useEffect(() => {
        setReference(null)
        setFailed(false)
        const sessions = active.services !== null && active.services !== undefined ? active.services.sessions : null
        if (sessions === null || sessions === undefined || typeof sessions.retain !== 'function') {
          setFailed(true)
          return undefined
        }
        let retained = null
        try {
          retained = sessions.retain(sessionId, { source: 'dashboard', facets: { conversation: true } })
        } catch {
          setFailed(true)
          return undefined
        }
        if (retained === null || retained === undefined) {
          setFailed(true)
          return undefined
        }
        try {
          if (retained.ready !== null && retained.ready !== undefined && typeof retained.ready.catch === 'function') retained.ready.catch(() => {})
        } catch {
          // 初始打开失败由格子里的错误面呈现，不阻塞其他格子。
        }
        setReference(retained)
        return () => {
          try {
            if (typeof retained.release === 'function') retained.release()
          } catch {
            // 已释放的引用直接忽略。
          }
        }
      }, [sessionId, attempt])
      // 格子里渲染的是同一会话的原生 composer：内容在拿到会话引用后才挂载，
      // 所以跟着 reference 再修一次（父级 layout effect 在子级之后执行，此时
      // 预览输入框已完成绑定）；卸载时清理会先把 root 置空，修复排到下一帧。
      React.useLayoutEffect(() => {
        rebindMainComposer()
        return () => { scheduleComposerRebind() }
      }, [sessionId, reference])
      const fallback = h(
        'div',
        { className: 'nlf-dash-cell nlf-dash-error' },
        h('div', { className: 'nlf-dash-error-title' }, props.fallbackTitle),
        h('button', { type: 'button', className: 'nlf-dash-retry', onClick: () => setAttempt((value) => value + 1) }, t('dashboard.loadFailed')),
      )
      if (failed === true) return fallback
      if (reference === null) return h('div', { className: 'nlf-dash-cell nlf-dash-empty', 'aria-hidden': 'true' })
      return h(
        DashboardCellBoundary,
        { key: attempt, sessionId, fallback },
        h(props.SessionProvider, { session: reference }, props.renderSlot('nevstop-lab-flavor.dashboard.cell', props.cellProps)),
      )
    }

    const MemoDashboardCellMount = React.memo(DashboardCellMount, function sameDashboardCell(previous, next) {
      return previous.sessionId === next.sessionId
        && previous.fallbackTitle === next.fallbackTitle
        && previous.cellProps.selected === next.cellProps.selected
        && previous.cellProps.current === next.cellProps.current
        && previous.cellProps.state === next.cellProps.state
        && previous.cellProps.pendingLabel === next.cellProps.pendingLabel
        && previous.cellProps.team.total === next.cellProps.team.total
        && previous.cellProps.team.running === next.cellProps.team.running
    })

    function DashboardOverlay(props) {
      const state = useDashboardState()
      const config = useConfig()
      const [rect, setRect] = React.useState(null)
      const sessions = typeof props.useSessions === 'function' ? props.useSessions((value) => value) : null
      const workspaces = typeof props.useWorkspaces === 'function' ? props.useWorkspaces((value) => value) : null
      const statuses = typeof props.useSessionStatus === 'function' ? props.useSessionStatus((value) => value) : null
      const canRender = typeof props.SessionProvider === 'function' && typeof props.renderSlot === 'function'
      // 打开期间定时重算活跃窗口：会话过期后即使会话快照不变也要移出网格。
      const [, setRefreshTick] = React.useState(0)
      // 新任务格：一个专用空白会话 + 宿主的欢迎页 composer；引用只在格子挂载期间持有。
      const [newTaskSession, setNewTaskSession] = React.useState(null)
      const [newTaskState, setNewTaskState] = React.useState('idle')
      const [newTaskError, setNewTaskError] = React.useState('')
      const [newTaskNonce, setNewTaskNonce] = React.useState(0)
      const newTaskPreparing = React.useRef(false)
      // 打开看板期间记住的格子顺序；关闭时由 stableDashboardOrder 清空。
      const dashboardOrder = React.useRef(null)
      React.useEffect(() => {
        if (state.open !== true || state.enabled !== true) return undefined
        const timer = window.setInterval(() => setRefreshTick((value) => value + 1), 30000)
        return () => window.clearInterval(timer)
      }, [state.open, state.enabled])

      React.useEffect(() => {
        if (state.enabled !== true && dashboardState.open === true) setDashboardOpen(false)
      }, [state.enabled, state.open])

      // 覆盖层定位：从主对话列顶部到主 composer 顶部；只有测到有效页面才隐藏 transcript 与原生 header。
      React.useLayoutEffect(() => {
        if (canRender !== true || state.open !== true || state.enabled !== true) {
          if (document.body.hasAttribute(DASHBOARD_BODY_ATTR)) document.body.removeAttribute(DASHBOARD_BODY_ATTR)
          setRect(null)
          return undefined
        }
        let raf = 0
        let observer = null
        let root = null
        let composer = null
        let missingTicks = 0
        const sameRect = (left, right) => left !== null && right !== null
          && Math.abs(left.left - right.left) < 0.5
          && Math.abs(left.top - right.top) < 0.5
          && Math.abs(left.width - right.width) < 0.5
          && Math.abs(left.height - right.height) < 0.5
        function measure() {
          // 格子的增删可能已把主 composer 的 editor root 换走，每次测量顺带修一次。
          rebindMainComposer()
          const nextRoot = document.querySelector('[data-slot="main.conversation"] [data-phase]')
          const nextComposer = nextRoot !== null ? nextRoot.querySelector('[data-conversation-region="composer"]') : null
          if (nextRoot === null || nextComposer === null) {
            if (document.body.hasAttribute(DASHBOARD_BODY_ATTR)) document.body.removeAttribute(DASHBOARD_BODY_ATTR)
            setRect(null)
            missingTicks += 1
            if (missingTicks > 5) setDashboardOpen(false)
            return
          }
          missingTicks = 0
          if (nextRoot !== root || nextComposer !== composer) {
            root = nextRoot
            composer = nextComposer
            if (observer !== null) observer.disconnect()
            if (typeof ResizeObserver !== 'undefined') {
              observer = new ResizeObserver(schedule)
              observer.observe(root)
              observer.observe(composer)
            }
          }
          const rootBox = root.getBoundingClientRect()
          const composerBox = composer.getBoundingClientRect()
          // 页面底边取「composer 整块」的最高上沿：座位、输入区之外的工作区行、分支/工作树、
          // 齿轮都在这一块里，只按 composer 区域量会把它们盖掉。
          let boundaryTop = composerBox.top
          const minPageHeight = 120
          for (const selector of ['[data-composer-seat]', '[class*="_composerStack"]', '[class*="_composerHero"]']) {
            const node = typeof composer.closest === 'function' ? composer.closest(selector) : null
            if (node === null) continue
            const box = node.getBoundingClientRect()
            // 只是把底边往上让给输入区周边控件；上沿高到会把页面压没的容器不参与。
            if (box.height <= 0 || box.top < rootBox.top + minPageHeight) continue
            if (box.top < boundaryTop) boundaryTop = box.top
          }
          const next = {
            left: rootBox.left,
            top: rootBox.top,
            width: rootBox.width,
            height: Math.max(0, boundaryTop - rootBox.top),
          }
          if (next.width <= 0 || next.height <= 0) {
            if (document.body.hasAttribute(DASHBOARD_BODY_ATTR)) document.body.removeAttribute(DASHBOARD_BODY_ATTR)
            setRect(null)
            return
          }
          if (!document.body.hasAttribute(DASHBOARD_BODY_ATTR)) document.body.setAttribute(DASHBOARD_BODY_ATTR, '')
          setRect((previous) => sameRect(previous, next) ? previous : next)
        }
        function schedule() {
          if (raf !== 0) return
          raf = requestAnimationFrame(() => {
            raf = 0
            measure()
          })
        }
        measure()
        window.addEventListener('resize', schedule)
        const interval = window.setInterval(measure, 1000)
        // 格子可能在首帧之后才完成会话加载并挂上 composer，这里用更短的周期兜住绑定。
        const bindingInterval = window.setInterval(() => { rebindMainComposer() }, 300)
        return () => {
          if (raf !== 0) cancelAnimationFrame(raf)
          window.removeEventListener('resize', schedule)
          window.clearInterval(interval)
          window.clearInterval(bindingInterval)
          if (observer !== null) observer.disconnect()
          if (document.body.hasAttribute(DASHBOARD_BODY_ATTR)) document.body.removeAttribute(DASHBOARD_BODY_ATTR)
          // 关闭 Dashboard 时格子卸载会把共用的 editor root 置空，下一帧修回主输入框。
          scheduleComposerRebind()
        }
      }, [state.open, state.enabled, canRender])

      const model = sessionEntriesFrom(
        sessions,
        workspaces,
        cfg.activeSessions.windowHours,
        cfg.activeSessions.fallbackCount,
      )
      const cellCount = state.rows * state.columns
      // 打开期间保持格子位置稳定，只有重新打开才按当前活跃顺序排列。
      const orderedEntries = stableDashboardOrder(model.entries, dashboardOrder, state.open === true && state.enabled === true)
      const entries = orderedEntries.slice(0, cellCount)
      const currentId = dashboardCurrentId(sessions)
      // 高亮跟着点击走：宿主切换有延迟时先给出乐观选中，到位后自然回落。
      const selectedId = typeof state.pending === 'string' ? state.pending : currentId
      const currentInGrid = typeof selectedId === 'string' && entries.some((entry) => entry.session.id === selectedId)
      const statusOf = (sessionId) => statuses !== null && statuses !== undefined && typeof statuses.get === 'function'
        ? statuses.get(sessionId)
        : undefined
      // 页头与格子共用同一份视图状态，避免同一次渲染里两次求值不一致。
      const views = new Map()
      for (const entry of entries) {
        views.set(entry.session.id, dashboardViewState(entry.session, statusOf(entry.session.id)))
      }
      const currentWorkspace = currentId !== undefined && workspaces !== null && workspaces !== undefined && Array.isArray(workspaces.items)
        ? workspaces.items.find((item) => item !== null && item !== undefined && Array.isArray(item.sessionIds) && item.sessionIds.indexOf(currentId) !== -1)
        : undefined
      const newTaskWhere = currentWorkspace === undefined ? '' : workspaceNameOf(currentWorkspace)
      // 工作区标识：选工作区会顺带切换当前会话，看板要留在原地，靠这个值区分「换工作区」与「点会话」。
      const currentWorkspaceId = currentWorkspace === undefined || currentWorkspace.workspaceId === undefined ? '' : String(currentWorkspace.workspaceId)

      // 乐观选中与会话状态对齐后清掉。
      React.useEffect(() => {
        if (state.pending === null) return
        if (state.pending === currentId) setDashboardPending(null)
      }, [state.pending, currentId])

      // 侧栏/外部导航改变了当前会话时退出 Dashboard；由格子发起的切换与换工作区都不算。
      const lastCurrentRef = React.useRef(currentId)
      const lastWorkspaceRef = React.useRef(currentWorkspaceId)
      const closeTimerRef = React.useRef(0)
      React.useEffect(() => () => {
        if (closeTimerRef.current !== 0) window.clearTimeout(closeTimerRef.current)
      }, [])
      React.useEffect(() => {
        if (closeTimerRef.current !== 0) {
          window.clearTimeout(closeTimerRef.current)
          closeTimerRef.current = 0
        }
        if (state.open !== true || state.enabled !== true) {
          lastCurrentRef.current = currentId
          lastWorkspaceRef.current = currentWorkspaceId
          dashboardExpectedSession = currentId
          return
        }
        const previous = lastCurrentRef.current
        const previousWorkspace = lastWorkspaceRef.current
        lastCurrentRef.current = currentId
        lastWorkspaceRef.current = currentWorkspaceId
        // 选工作区会顺带切换当前会话：看板留在原地，网格改按新工作区的活跃会话排。
        if (currentWorkspaceId !== previousWorkspace) {
          dashboardExpectedSession = currentId
          return
        }
        if (dashboardExpectedSession === null) dashboardExpectedSession = currentId
        if (currentId === dashboardExpectedSession || currentId === previous) return
        // 外部导航：会话与工作区两个快照不一定同时更新，留一拍按工作区是否变了再决定。
        closeTimerRef.current = window.setTimeout(() => {
          closeTimerRef.current = 0
          const nextWorkspace = dashboardWorkspaceIdOf(active.services, currentId)
          const baseWorkspace = dashboardWorkspaceIdOf(active.services, dashboardExpectedSession)
          if (nextWorkspace !== undefined && nextWorkspace !== baseWorkspace) {
            dashboardExpectedSession = currentId
            return
          }
          setDashboardOpen(false)
        }, 150)
      }, [state.open, state.enabled, currentId, currentWorkspaceId])

      // 点击侧栏任意会话行（包括当前会话）都回到普通会话视图。
      React.useEffect(() => {
        if (state.open !== true || state.enabled !== true) return undefined
        const onClick = (event) => {
          const target = event.target
          if (!(target instanceof Element)) return
          if (target.closest('.nlf-dash-page') !== null || target.closest('.nlf-dash') !== null) return
          if (target.closest('.nlf-more') !== null) return
          if (target.closest('.nlf-row') !== null || target.closest('[data-row-key^="session:"]') !== null) {
            setDashboardOpen(false)
          }
        }
        document.addEventListener('click', onClick, true)
        return () => document.removeEventListener('click', onClick, true)
      }, [state.open, state.enabled])

      // 新任务格只在看板打开且还有空格时准备：一个专用空白会话，直接渲染宿主欢迎页。
      const needNewTask = state.open === true && state.enabled === true && entries.length < cellCount

      // 引用只在格子挂载期间持有；换会话或关闭看板时释放。
      React.useEffect(() => {
        if (newTaskSession === null) return undefined
        const current = newTaskSession
        return () => {
          try {
            current.reference.release()
          } catch {
            // 已释放的引用直接忽略。
          }
        }
      }, [newTaskSession])

      // 空白会话一旦被发送就会进入会话列表：清掉旧引用，让下一个空格准备新的空白。
      React.useEffect(() => {
        if (newTaskSession === null) return
        const id = newTaskSession.sessionId
        const row = sessions !== null && sessions !== undefined && sessions.byId !== null && sessions.byId !== undefined
          ? sessions.byId[id]
          : undefined
        const listed = entries.some((entry) => entry.session.id === id)
        if (listed || (row !== undefined && row.blank !== true)) {
          dashboardBlankSessionId = null
          setNewTaskSession(null)
          setNewTaskState('idle')
          setNewTaskError('')
        }
      }, [newTaskSession, sessions, entries])

      // 网格已满或看板关闭时不再占着空白会话。
      React.useEffect(() => {
        if (needNewTask === true || newTaskSession === null) return
        setNewTaskSession(null)
        setNewTaskState('idle')
        setNewTaskError('')
      }, [needNewTask, newTaskSession])

      // 准备空白会话并 retain；复用上一次仍未发送的空白，避免每次开看板都新建。
      React.useEffect(() => {
        if (needNewTask !== true || newTaskSession !== null || newTaskPreparing.current === true) return undefined
        let cancelled = false
        newTaskPreparing.current = true
        setNewTaskState('preparing')
        setNewTaskError('')
        const run = async () => {
          const services = active.services
          const sessionsService = services !== null && services !== undefined ? services.sessions : null
          if (sessionsService === null || sessionsService === undefined
            || typeof sessionsService.create !== 'function' || typeof sessionsService.retain !== 'function') {
            newTaskPreparing.current = false
            if (!cancelled) {
              setNewTaskState('failed')
              setNewTaskError(t('dashboard.newTask.failed', { message: t('dashboard.newTask.unknownError') }))
            }
            return
          }
          let reference = null
          try {
            const list = sessionsService.list.getSnapshot()
            const current = dashboardCurrentId(list)
            let sessionId = dashboardBlankSessionId
            const cached = sessionId !== null && list.byId !== null && list.byId !== undefined ? list.byId[sessionId] : undefined
            if (sessionId === null || cached === undefined || cached.blank !== true || sessionId === current) sessionId = null
            if (sessionId === null) {
              const workspaceId = current === undefined ? undefined : dashboardWorkspaceIdOf(services, current)
              const currentRow = current === undefined || list.byId === null || list.byId === undefined ? undefined : list.byId[current]
              const cwd = currentRow !== undefined && currentRow !== null && typeof currentRow.cwd === 'string' ? currentRow.cwd.trim() : ''
              // create 只接受 workspaceId 或 cwd 其中之一：优先工作区，取不到时沿用当前会话目录，
              // 让新任务会话与当前会话同仓库，输入区上的分支与工作树信息才跟着出现。
              const options = workspaceId !== undefined ? { workspaceId } : (cwd !== '' ? { cwd } : {})
              sessionId = await sessionsService.create(options)
              dashboardBlankSessionId = sessionId
              if (cfg.features.defaultModel === true && cfg.defaultModel.provider !== '' && cfg.defaultModel.model !== ''
                && typeof selectSessionModel === 'function') {
                try {
                  await selectSessionModel({ sessionId, provider: cfg.defaultModel.provider, model: cfg.defaultModel.model })
                } catch {
                  // 钉定失败时用宿主默认模型，不阻塞输入区。
                }
              }
            }
            if (cancelled) return
            reference = sessionsService.retain(sessionId, { source: 'dashboard' })
            await reference.ready
            if (cancelled) {
              try {
                reference.release()
              } catch {
                // 已释放的引用直接忽略。
              }
              return
            }
            setNewTaskSession({ sessionId, reference })
            setNewTaskState('ready')
          } catch (error) {
            if (reference !== null) {
              try {
                reference.release()
              } catch {
                // 已释放的引用直接忽略。
              }
            }
            if (cancelled) return
            const message = error !== null && error !== undefined && typeof error.message === 'string' && error.message !== ''
              ? error.message
              : t('dashboard.newTask.unknownError')
            setNewTaskState('failed')
            setNewTaskError(t('dashboard.newTask.failed', { message }))
          } finally {
            newTaskPreparing.current = false
            if (cancelled) setNewTaskNonce((value) => value + 1)
          }
        }
        void run()
        return () => {
          cancelled = true
        }
      }, [needNewTask, newTaskSession, newTaskNonce])

      if (canRender !== true || state.open !== true || state.enabled !== true || rect === null) return null

      const cells = []
      for (let index = 0; index < cellCount; index += 1) {
        const entry = entries[index]
        if (entry === undefined) {
          // 第一个空位紧挨最后一个会话：放新建任务输入界面；其余空位保持虚线占位。
          if (index === entries.length) {
            if (newTaskSession !== null) {
              cells.push(h(
                props.SessionProvider,
                { key: 'new-task', session: newTaskSession.reference },
                props.renderSlot('nevstop-lab-flavor.dashboard.newtask', {
                  where: newTaskWhere,
                  selected: selectedId === newTaskSession.sessionId,
                  onActivate: (event) => dashboardActivate(newTaskSession.sessionId, event),
                }),
              ))
            } else {
              cells.push(h(DashboardNewTaskStatusCell, {
                key: 'new-task',
                state: newTaskState === 'failed' ? 'failed' : 'preparing',
                error: newTaskError,
                where: newTaskWhere,
                onRetry: () => setNewTaskNonce((value) => value + 1),
              }))
            }
          } else {
            cells.push(h('div', { key: 'empty-' + index, className: 'nlf-dash-cell nlf-dash-empty', 'aria-hidden': 'true' }))
          }
          continue
        }
        const view = views.get(entry.session.id) !== undefined
          ? views.get(entry.session.id)
          : dashboardViewState(entry.session, statusOf(entry.session.id))
        cells.push(h(MemoDashboardCellMount, {
          key: String(entry.session.id),
          sessionId: entry.session.id,
          SessionProvider: props.SessionProvider,
          renderSlot: props.renderSlot,
          fallbackTitle: dashboardTitleOf(entry),
          cellProps: {
            selected: selectedId === entry.session.id,
            current: selectedId === entry.session.id,
            state: view.state,
            pendingLabel: view.pending !== null ? pendingLabelOf(view.pending) : '',
            team: dashboardTeamOf(sessions, statuses, entry.session.id),
            onActivate: (event) => dashboardActivate(entry.session.id, event),
            onOpen: () => {
              setDashboardOpen(false)
              dashboardActivate(entry.session.id)
            },
          },
        }))
      }

      return h(
        'div',
        {
          className: 'nlf-dash-page',
          style: {
            left: rect.left + 'px',
            top: rect.top + 'px',
            width: rect.width + 'px',
            height: rect.height + 'px',
            pointerEvents: 'auto',
            '--nlf-dash-scale': String(state.scale / 100),
          },
          'data-nlf-dash-page': '',
        },
        h(
          'div',
          { className: 'nlf-dash-head', 'data-window-drag': true },
          h('span', { className: 'nlf-dash-title' }, t('dashboard.title')),
          h('span', { className: 'nlf-dash-hint' }, t(currentInGrid ? 'dashboard.hint' : 'dashboard.pickHint')),
          h(
            'div',
            { className: 'nlf-dash-controls' },
            h(
              'label',
              { className: 'nlf-dash-select', title: t('dashboard.scale') },
              h(
                'select',
                {
                  value: String(state.scale),
                  'aria-label': t('dashboard.scale'),
                  onChange: (event) => {
                    const next = clampInt(Number(event.target.value), DEFAULTS.dashboard.scale, 50, 100)
                    save({ ...config, dashboard: { ...config.dashboard, scale: next } })
                  },
                },
                dashboardScaleOptions(state.scale).map((value) => h('option', { key: String(value), value: String(value) }, value + '%')),
              ),
            ),
            h(
              'label',
              { className: 'nlf-dash-select', title: t('dashboard.quickGrid') },
              h(
                'select',
                {
                  value: dashboardGridKey(state.rows, state.columns),
                  'aria-label': t('dashboard.quickGrid'),
                  onChange: (event) => {
                    const parts = String(event.target.value).split('x')
                    const rows = clampInt(Number(parts[0]), DEFAULTS.dashboard.rows, 1, 4)
                    const columns = clampInt(Number(parts[1]), DEFAULTS.dashboard.columns, 1, 4)
                    save({ ...config, dashboard: { ...config.dashboard, rows, columns } })
                  },
                },
                dashboardGridOptions().map((option) => h(
                  'option',
                  { key: dashboardGridKey(option.rows, option.columns), value: dashboardGridKey(option.rows, option.columns) },
                  t('dashboard.grid', { rows: option.rows, columns: option.columns }),
                )),
              ),
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'nlf-dash-close',
                'aria-label': t('dashboard.close'),
                title: t('dashboard.close'),
                onClick: () => setDashboardOpen(false),
              },
              h('span', { 'aria-hidden': 'true' }, '×'),
            ),
          ),
        ),
        h(
          'div',
          {
            className: 'nlf-dash-grid',
            style: {
              gridTemplateColumns: 'repeat(' + state.columns + ', minmax(0, 1fr))',
              gridTemplateRows: 'repeat(' + state.rows + ', minmax(0, 1fr))',
            },
          },
          ...cells,
        ),
      )
    }

    function installDashboardSlots(ctx) {
      ctx.slots.inject?.('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay',
        id: 'nevstop-lab-flavor.dashboard',
        order: 20,
        children: {
          'nevstop-lab-flavor.dashboard.cell': { kind: 'single', scope: 'session' },
          'nevstop-lab-flavor.dashboard.newtask': { kind: 'single', scope: 'session' },
        },
      }, DashboardOverlay))
      ctx.slots.inject?.('nevstop-lab-flavor.dashboard.cell', () => ctx.slots.register({
        name: 'nevstop-lab-flavor.dashboard.cell',
      }, DashboardCell))
      ctx.slots.inject?.('nevstop-lab-flavor.dashboard.newtask', () => ctx.slots.register({
        name: 'nevstop-lab-flavor.dashboard.newtask',
      }, DashboardNewTaskCell))
    }

    // ---------- feature 5: new-session default model ----------

    /**
     * apply 时绑定，供插件配置页读取模型目录。
     * 这里只保存**普通函数引用**：Cordis 的 Service 代理在访问 `remote.session`
     * 这类子命名空间时会检查当前上下文是否 inject 了该路径，组件渲染期没有该
     * 声明，直接访问会抛 `cannot get property "remote.session" without inject`。
     */
    let runtime = null
    /** 0.3.x 起的模型目录接口：`remote.models.catalog()`。 */
    let remoteModelsCatalog = null

    const modelCatalog = { value: null, pending: null, listeners: new Set() }

    function catalogEmit() {
      for (const listener of modelCatalog.listeners) listener(modelCatalog.value)
    }

    /** 读取一次可用模型目录（供应商 → 模型），供插件配置页下拉使用。 */
    function catalogEnsure() {
      if (modelCatalog.value !== null) return Promise.resolve(modelCatalog.value)
      if (modelCatalog.pending !== null) return modelCatalog.pending
      const fetchCatalog = runtime !== null && runtime !== undefined && typeof runtime.modelCatalog === 'function'
        ? runtime.modelCatalog
        : remoteModelsCatalog
      if (typeof fetchCatalog !== 'function') return Promise.resolve(null)
      let request
      try {
        request = fetchCatalog()
      } catch {
        return Promise.resolve(null)
      }
      modelCatalog.pending = Promise.resolve(request)
        .then((response) => {
          modelCatalog.pending = null
          if (response !== null && response !== undefined && response.ok === true && response.value !== null && response.value !== undefined) {
            modelCatalog.value = response.value
            catalogEmit()
          }
          return modelCatalog.value
        })
        .catch(() => {
          modelCatalog.pending = null
          return null
        })
      return modelCatalog.pending
    }

    /** 宿主模型目录更新后，清掉插件配置页缓存并重新读取，让两个下拉立即看到新模型。 */
    function refreshCatalogCache() {
      modelCatalog.value = null
      modelCatalog.pending = null
      catalogEmit()
      return catalogEnsure()
    }

    function catalogGroups() {
      const value = modelCatalog.value
      const groups = value !== null && value !== undefined && Array.isArray(value.groups) ? value.groups : []
      return groups.filter((group) => group !== null && group !== undefined && typeof group.id === 'string')
    }

    function useModelCatalog() {
      const [value, setValue] = React.useState(modelCatalog.value)
      const [, setStatus] = React.useState('idle')
      React.useEffect(() => {
        let alive = true
        setStatus('loading')
        catalogEnsure().then((loaded) => {
          if (!alive) return
          setValue(loaded)
          setStatus(loaded === null ? 'error' : 'ready')
        })
        const listener = (next) => setValue(next)
        modelCatalog.listeners.add(listener)
        return () => {
          alive = false
          modelCatalog.listeners.delete(listener)
        }
      }, [])
      return value
    }

    /** 当前主视图会话的摘要行。 */
    function mainSummary(services) {
      try {
        const list = services.sessions.list.getSnapshot()
        if (list === null || list === undefined) return null
        const ids = Array.isArray(list.ids) ? list.ids : Object.keys(list.byId !== null && list.byId !== undefined ? list.byId : {})
        for (const id of ids) {
          const row = list.byId !== null && list.byId !== undefined ? list.byId[id] : undefined
          if (row !== null && row !== undefined && (row.retainedBy !== null && row.retainedBy !== undefined ? row.retainedBy.mainView ?? 0 : 0) > 0) return row
        }
      } catch {
        // 读取失败时按没有主视图会话处理。
      }
      return null
    }

    const defaultModelState = { applied: new Set(), inFlight: new Set(), attempts: new Map() }
    /** 同一空白会话最多尝试次数；失败到上限后放弃，等配置变更再重来。 */
    const DEFAULT_MODEL_MAX_ATTEMPTS = 3

    /**
     * 把当前未开始的空白会话钉到配置的默认模型。
     * 只在 blank 会话首次出现时执行一次；用户随后手动换模型不会被覆盖。
     */
    function applyDefaultModel(services) {
      try {
        if (!cfg.features.defaultModel) return
        const want = cfg.defaultModel
        if (want.provider === '' || want.model === '') return
        const summary = mainSummary(services)
        if (summary === null || summary.blank !== true) return
        const id = summary.id
        if (defaultModelState.applied.has(id) || defaultModelState.inFlight.has(id)) return
        const selectModel = services !== null && services !== undefined ? services.selectModel : null
        if (typeof selectModel !== 'function') return
        defaultModelState.inFlight.add(id)
        const request = { sessionId: id, provider: want.provider, model: want.model }
        Promise.resolve(selectModel(request))
          .then((result) => {
            defaultModelState.inFlight.delete(id)
            if (result !== null && result !== undefined && result.ok === false) {
              const attempts = (defaultModelState.attempts.get(id) ?? 0) + 1
              defaultModelState.attempts.set(id, attempts)
              if (attempts >= DEFAULT_MODEL_MAX_ATTEMPTS) defaultModelState.applied.add(id)
              return
            }
            defaultModelState.attempts.delete(id)
            defaultModelState.applied.add(id)
          })
          .catch(() => {
            defaultModelState.inFlight.delete(id)
            const attempts = (defaultModelState.attempts.get(id) ?? 0) + 1
            defaultModelState.attempts.set(id, attempts)
            if (attempts >= DEFAULT_MODEL_MAX_ATTEMPTS) defaultModelState.applied.add(id)
          })
      } catch {
        // 设置失败时保留内置模型行为。
      }
    }

    function watchDefaultModel(services) {
      let scheduled = false
      const defaultModelKey = () => JSON.stringify({
        enabled: cfg.features.defaultModel === true,
        provider: cfg.defaultModel.provider,
        model: cfg.defaultModel.model,
        reasoningEffort: cfg.defaultModel.reasoningEffort,
      })
      let lastKey = defaultModelKey()
      const schedule = () => {
        if (scheduled) return
        scheduled = true
        requestAnimationFrame(() => {
          scheduled = false
          applyDefaultModel(services)
        })
      }
      const subscriptions = []
      const store = services.sessions.list
      if (store !== null && store !== undefined && typeof store.subscribe === 'function') {
        try {
          subscriptions.push(store.subscribe(schedule))
        } catch {
          // 订阅失败时仍保留初次应用。
        }
      }
      const onConfig = () => {
        const nextKey = defaultModelKey()
        if (nextKey !== lastKey) {
          lastKey = nextKey
          defaultModelState.applied.clear()
          defaultModelState.attempts.clear()
        }
        schedule()
      }
      listeners.add(onConfig)
      applyDefaultModel(services)
      return () => {
        for (const dispose of subscriptions) {
          try {
            dispose()
          } catch {
            // 已失效的订阅直接忽略。
          }
        }
        listeners.delete(onConfig)
        defaultModelState.applied.clear()
        defaultModelState.inFlight.clear()
        defaultModelState.attempts.clear()
      }
    }

    /**
     * 全新空白会话出现时刷新 OpenCode Go 模型目录与用量。
     * 只刷新数据，不改变当前会话的 provider 或 Key；同一空白会话只刷新一次。
     */
    function watchOpencodeGoSessions(services) {
      let disposed = false
      let scheduled = false
      let seen = new Set()
      let pollTimer = null
      const active = new Map()
      const blankSummary = () => {
        const summary = mainSummary(services)
        return summary !== null && summary.blank === true ? summary : null
      }
      const intendedModelOf = (sessionId) => {
        let intended = null
        if (cfg.features.defaultModel === true && cfg.defaultModel.provider !== '' && cfg.defaultModel.model !== '') {
          intended = { provider: cfg.defaultModel.provider, model: cfg.defaultModel.model }
        } else if (typeof services.readCurrentModel === 'function') {
          intended = services.readCurrentModel(sessionId)
        }
        return intended !== null && intended !== undefined && typeof intended.model === 'string' && intended.model !== '' ? intended : null
      }
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
      const defaultModelPending = (sessionId) => {
        if (cfg.features.defaultModel !== true || cfg.defaultModel.provider === '' || cfg.defaultModel.model === '') return false
        const pending = defaultModelState?.applied
        return pending !== null && pending !== undefined && typeof pending.has === 'function' && !pending.has(sessionId)
      }
      const startRefresh = (sessionId) => {
        if (disposed || active.has(sessionId)) return
        const token = { cancelled: false }
        active.set(sessionId, token)
        const run = async () => {
          const deadline = Date.now() + 5000
          let loadFailures = 0
          try {
            while (!disposed && !token.cancelled) {
              const summary = blankSummary()
              if (summary === null || String(summary.id) !== sessionId) return
              if (defaultModelPending(sessionId) && Date.now() < deadline) {
                await sleep(40)
                continue
              }
              const intended = intendedModelOf(sessionId)
              if (intended === null) {
                if (Date.now() >= deadline) return
                await sleep(40)
                continue
              }
              if (loadFailures >= 3) return
              const state = await opencodeGoLoad(true, intended.model)
              if (disposed || token.cancelled) return
              if (!state || state.configured !== true || !Array.isArray(state.models) || state.models.length === 0) {
                loadFailures += 1
                await sleep(120)
                continue
              }
              if (typeof refreshCatalogCache === 'function') void refreshCatalogCache()
              return
            }
          } catch {
            // 刷新失败不影响会话输入。
          } finally {
            if (active.get(sessionId) === token) active.delete(sessionId)
          }
        }
        void run()
      }
      const check = () => {
        if (disposed || scheduled) return
        scheduled = true
        const run = () => {
          scheduled = false
          if (disposed) return
          const summary = blankSummary()
          if (summary === null) return
          const id = summary.id === null || summary.id === undefined ? '' : String(summary.id)
          if (id === '' || seen.has(id)) return
          seen.add(id)
          if (seen.size > 200) seen = new Set([id])
          startRefresh(id)
        }
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run)
        else Promise.resolve().then(run)
      }
      const store = services?.sessions?.list
      let unsubscribe = null
      if (store !== null && store !== undefined && typeof store.subscribe === 'function') {
        try {
          unsubscribe = store.subscribe(check)
        } catch {
          unsubscribe = null
        }
      }
      const poll = () => {
        if (disposed) return
        check()
        pollTimer = setTimeout(poll, 400)
      }
      poll()
      return () => {
        disposed = true
        if (pollTimer !== null) {
          clearTimeout(pollTimer)
          pollTimer = null
        }
        for (const token of active.values()) token.cancelled = true
        active.clear()
        if (typeof unsubscribe === 'function') {
          try { unsubscribe() } catch {}
        }
      }
    }

    // ---------- settings section ----------

    const T = {
      labelPrimary: 'var(--dsw-alias-label-primary)',
      labelSecondary: 'var(--dsw-alias-label-secondary)',
      labelTertiary: 'var(--dsw-alias-label-tertiary)',
      borderL1: 'var(--dsw-alias-border-l1)',
      borderL2: 'var(--dsw-alias-border-l2)',
      layer1: 'var(--dsw-alias-bg-layer-1)',
      layer2: 'var(--dsw-alias-bg-layer-2)',
      brand: 'var(--dsw-alias-brand-primary)',
      hover: 'var(--dsw-alias-interactive-bg-hover)',
    }

    const styles = {
      section: { display: 'flex', flexDirection: 'column', gap: '16px', maxWidth: '100%' },
      header: { display: 'flex', flexDirection: 'column', gap: '6px' },
      title: { margin: 0, fontSize: '14px', lineHeight: '20px', fontWeight: 500, color: T.labelPrimary },
      intro: { margin: 0, fontSize: '13px', lineHeight: '20px', color: T.labelTertiary },
      card: {
        display: 'flex',
        flexDirection: 'column',
        gap: '12px',
        padding: '14px 16px',
        border: `1px solid ${T.borderL2}`,
        borderRadius: '10px',
        background: T.layer1,
      },
      cardHead: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '16px' },
      cardBody: { display: 'flex', alignItems: 'flex-start', gap: '10px', minWidth: 0 },
      cardActions: { display: 'flex', alignItems: 'center', gap: '8px', flex: '0 0 auto' },
      cardIcon: {
        flex: '0 0 auto',
        display: 'grid',
        placeItems: 'center',
        width: '30px',
        height: '30px',
        borderRadius: '8px',
        background: 'rgba(86,134,254,0.12)',
      },
      titleRow: { display: 'flex', alignItems: 'center', gap: '8px' },
      cardText: { display: 'flex', flexDirection: 'column', gap: '3px', minWidth: 0 },
      cardTitle: { fontSize: '14px', fontWeight: 500, color: T.labelPrimary },
      cardDesc: { fontSize: '12px', lineHeight: '18px', color: T.labelTertiary },
      configButton: (open) => ({
        flex: '0 0 auto',
        display: 'grid',
        placeItems: 'center',
        width: '28px',
        height: '28px',
        marginTop: '1px',
        padding: 0,
        border: `1px solid ${open ? T.brand : T.borderL2}`,
        borderRadius: '7px',
        background: open ? 'rgba(86,134,254,0.12)' : 'transparent',
        color: open ? T.brand : T.labelSecondary,
        cursor: 'pointer',
        transition: 'color 120ms ease, border-color 120ms ease, background 120ms ease',
      }),
      switch: (on) => ({
        flex: '0 0 auto',
        position: 'relative',
        width: '38px',
        height: '22px',
        marginTop: '2px',
        padding: 0,
        border: 'none',
        borderRadius: '999px',
        cursor: 'pointer',
        background: on ? T.brand : T.borderL2,
        transition: 'background 120ms ease',
      }),
      knob: (on) => ({
        position: 'absolute',
        top: '2px',
        left: on ? '18px' : '2px',
        width: '18px',
        height: '18px',
        borderRadius: '50%',
        background: '#fff',
        boxShadow: '0 1px 2px rgba(0,0,0,0.28)',
        transition: 'left 120ms ease',
      }),
      config: {
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        paddingTop: '12px',
        borderTop: `1px solid ${T.borderL1}`,
      },
      keyRow: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '16px', minHeight: '30px' },
      keyName: { display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 },
      keyChip: {
        flex: '0 0 auto',
        padding: '2px 8px',
        border: `1px solid ${T.borderL2}`,
        borderRadius: '6px',
        background: T.layer2,
        fontSize: '12px',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        color: T.labelSecondary,
      },
      keyHint: { fontSize: '12px', color: T.labelTertiary },
      select: {
        flex: '0 0 auto',
        minWidth: '104px',
        padding: '5px 8px',
        border: `1px solid ${T.borderL2}`,
        borderRadius: '6px',
        background: T.layer2,
        color: T.labelPrimary,
        fontSize: '12px',
        cursor: 'pointer',
      },
      number: {
        flex: '0 0 auto',
        width: '84px',
        padding: '5px 8px',
        border: `1px solid ${T.borderL2}`,
        borderRadius: '6px',
        background: T.layer2,
        color: T.labelPrimary,
        fontSize: '12px',
      },
      text: {
        flex: '0 0 auto',
        width: '220px',
        maxWidth: '62%',
        padding: '5px 8px',
        border: `1px solid ${T.borderL2}`,
        borderRadius: '6px',
        background: T.layer2,
        color: T.labelPrimary,
        fontSize: '12px',
      },
      footer: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '16px' },
      note: { margin: 0, fontSize: '12px', color: T.labelTertiary },
      versionBadge: { marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: '6px', minWidth: 0 },
      versionText: { fontSize: '11.5px', lineHeight: '16px', color: T.labelTertiary, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
      versionButton: {
        padding: '1px 7px',
        border: `1px solid ${T.borderL2}`,
        borderRadius: '6px',
        background: 'transparent',
        color: T.labelSecondary,
        fontSize: '11px',
        lineHeight: '16px',
        cursor: 'pointer',
        flex: 'none',
      },
      reset: {
        padding: '5px 12px',
        border: `1px solid ${T.borderL2}`,
        borderRadius: '6px',
        background: 'transparent',
        color: T.labelSecondary,
        fontSize: '12px',
        cursor: 'pointer',
      },
    }

    /**
     * 功能图标几何数据：与 assets/icons/<名称>.svg 逐字一致，由 scripts/icons/verify.mjs 校验。
     * 每条记录是一个 SVG 图元，属性按 SVG 原文写成字符串后原样交给 React。
     */
    const FEATURE_ICONS = {
      provider: [
        { tag: 'path', d: 'M11.06 3.94Q12 3 12.94 3.94L20.06 11.06Q21 12 20.06 12.94L12.94 20.06Q12 21 11.06 20.06L3.94 12.94Q3 12 3.94 11.06Z' },
        { tag: 'circle', cx: '8.9', cy: '8.9', r: '1.1', fill: '#5686FE', stroke: 'none' },
      ],
      keys: [
        { tag: 'rect', x: '2.9', y: '6.5', width: '18.2', height: '11', rx: '2.8' },
        { tag: 'circle', cx: '6.6', cy: '9', r: '0.95', fill: '#5686FE', stroke: 'none' },
        { tag: 'circle', cx: '9.8', cy: '9', r: '0.95', fill: '#5686FE', stroke: 'none' },
        { tag: 'circle', cx: '13', cy: '9', r: '0.95', fill: '#5686FE', stroke: 'none' },
        { tag: 'circle', cx: '16.2', cy: '9', r: '0.95', fill: '#5686FE', stroke: 'none' },
        { tag: 'rect', x: '15', y: '12.1', width: '3.4', height: '3.4', rx: '1.1', fill: '#5686FE', stroke: 'none' },
        { tag: 'path', d: 'M6.6 13.9h6.4' },
      ],
      sidebar: [
        { tag: 'rect', x: '2.9', y: '3.6', width: '18.2', height: '16.8', rx: '2.6' },
        { tag: 'path', d: 'M8.9 4.5V19.5' },
        { tag: 'rect', x: '4.7', y: '6.7', width: '2.4', height: '2.4', rx: '0.8', fill: '#5686FE', stroke: 'none' },
        { tag: 'rect', x: '4.7', y: '10.8', width: '2.4', height: '2.4', rx: '0.8', fill: '#5686FE', stroke: 'none' },
        { tag: 'rect', x: '4.7', y: '14.9', width: '2.4', height: '2.4', rx: '0.8', fill: '#5686FE', stroke: 'none' },
      ],
      sessions: [
        { tag: 'rect', x: '3', y: '4.4', width: '18', height: '6.2', rx: '3.1' },
        { tag: 'circle', cx: '6.8', cy: '7.5', r: '1.2', fill: '#5686FE', stroke: 'none' },
        { tag: 'path', d: 'M9.8 7.5h7.7' },
        { tag: 'circle', cx: '6.8', cy: '12.5', r: '1.2', fill: '#5686FE', stroke: 'none' },
        { tag: 'path', d: 'M9.8 12.5h9.2' },
        { tag: 'circle', cx: '6.8', cy: '17.4', r: '1.2', fill: '#5686FE', stroke: 'none' },
        { tag: 'path', d: 'M9.8 17.4h6.7' },
      ],
      model: [
        { tag: 'rect', x: '2.9', y: '9', width: '18.2', height: '10.6', rx: '2.5' },
        { tag: 'path', d: 'M5.9 13h4.8' },
        { tag: 'path', d: 'M14.6 14.6l1.9 2 3.4-3.8' },
        { tag: 'path', d: 'M18.6 2.4Q19.6 4.1 21.3 5.1Q19.6 6.1 18.6 7.8Q17.6 6.1 15.9 5.1Q17.6 4.1 18.6 2.4Z', fill: '#5686FE', stroke: 'none' },
      ],
      balance: [
        { tag: 'path', d: 'M8 5.07A8 8 0 1 0 16 5.07' },
        { tag: 'circle', cx: '12', cy: '12', r: '1.5', fill: '#5686FE', stroke: 'none' },
      ],
      machine: [
        { tag: 'rect', x: '2.9', y: '4.2', width: '18.2', height: '12.2', rx: '2.6' },
        { tag: 'path', d: 'M8.4 20.2h7.2' },
        { tag: 'path', d: 'M12 16.4v3.8' },
        { tag: 'circle', cx: '17.4', cy: '8.2', r: '1', fill: '#5686FE', stroke: 'none' },
      ],
      queue: [
        { tag: 'rect', x: '2.9', y: '4.6', width: '18.2', height: '14.8', rx: '3' },
        { tag: 'path', d: 'M6.6 9.6h7.4' },
        { tag: 'path', d: 'M6.6 14.4h5.2' },
        { tag: 'path', d: 'm15.4 11.2 2 2 2-2' },
      ],
      lan: [
        { tag: 'circle', cx: '12', cy: '4.8', r: '2.1' },
        { tag: 'circle', cx: '4.9', cy: '19', r: '2.1', fill: '#5686FE', stroke: 'none' },
        { tag: 'circle', cx: '19.1', cy: '19', r: '2.1', fill: '#5686FE', stroke: 'none' },
        { tag: 'path', d: 'M10.9 6.7 6 17.1' },
        { tag: 'path', d: 'M13.1 6.7 18 17.1' },
        { tag: 'path', d: 'M7 19h10' },
      ],
      frp: [
        { tag: 'rect', x: '2.9', y: '5.2', width: '18.2', height: '13.6', rx: '3' },
        { tag: 'path', d: 'M6.4 12h8.6' },
        { tag: 'path', d: 'm11.8 8.6 3.4 3.4-3.4 3.4' },
        { tag: 'circle', cx: '17.4', cy: '12', r: '1.2', fill: '#5686FE', stroke: 'none' },
      ],
      memo: [
        { tag: 'rect', x: '4.2', y: '3.2', width: '15.6', height: '17.6', rx: '2.8' },
        { tag: 'path', d: 'M8.2 8.3h7.6' },
        { tag: 'path', d: 'M8.2 12h5.4' },
        { tag: 'path', d: 'm8.6 16.4 1.4 1.4 2.6-3' },
      ],
      flavor: [
        { tag: 'rect', x: '2.9', y: '2.9', width: '18.2', height: '18.2', rx: '5' },
        { tag: 'path', d: 'M6.4 16.5V7.9L16.8 16.5V7.9' },
        { tag: 'path', d: 'M18.15 4.25Q18.75 5.15 19.65 5.75Q18.75 6.35 18.15 7.25Q17.55 6.35 16.65 5.75Q17.55 5.15 18.15 4.25Z', fill: '#5686FE', stroke: 'none' },
      ],
    }

    /**
     * 按名称渲染功能图标：24 格画布缩放到 size，描边与填充固定为品牌蓝 #5686FE。
     */
    function FeatureIcon(props) {
      const shapes = FEATURE_ICONS[props.name]
      if (!shapes) return null
      const size = props.size ?? 19
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: '#5686FE',
          strokeWidth: 1.8,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
          focusable: 'false',
        },
        shapes.map(({ tag, ...attrs }, index) => h(tag, { ...attrs, key: index })),
      )
    }

    /** 配置卡片上的齿轮：展开或收起该项的详细配置。 */
    const GEAR_SHAPES = [
      { tag: 'circle', cx: '12', cy: '12', r: '2.8' },
      {
        tag: 'path',
        d: 'M19 12c0-.4 0-.7-.1-1l2-1.4-2-3.4-2.3.9a7.2 7.2 0 0 0-1.7-1L14.6 3h-4l-.4 2.6a7.2 7.2 0 0 0-1.7 1l-2.3-.9-2 3.4 2 1.4a7.6 7.6 0 0 0 0 2l-2 1.4 2 3.4 2.3-.9a7.2 7.2 0 0 0 1.7 1l.4 2.6h4l.4-2.6a7.2 7.2 0 0 0 1.7-1l2.3.9 2-3.4-2-1.4c.1-.3.1-.6.1-1Z',
      },
    ]

    function GearIcon(props) {
      const size = props.size ?? 15
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.7,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
          focusable: 'false',
        },
        GEAR_SHAPES.map(({ tag, ...attrs }, index) => h(tag, { ...attrs, key: index })),
      )
    }

    function Toggle(props) {
      return h(
        'button',
        {
          type: 'button',
          role: 'switch',
          'aria-checked': props.checked,
          'aria-label': props.title,
          title: props.title,
          style: styles.switch(props.checked),
          onClick: () => props.onChange(!props.checked),
        },
        h('span', { style: styles.knob(props.checked), 'aria-hidden': 'true' }),
      )
    }

    function FeatureCard(props) {
      const hasConfig = props.children !== null && props.children !== undefined
      const expanded = props.expanded === true
      const showGear = props.checked && hasConfig
      return h(
        'div',
        {
          style: styles.card,
          className: 'nlf-settings-card',
          ...(typeof props.anchor === 'string' && props.anchor !== '' ? { 'data-nlf-config-card': props.anchor } : {}),
        },
        h(
          'div',
          { style: styles.cardHead, className: 'nlf-settings-card-head' },
          h(
            'div',
            { style: styles.cardBody, className: 'nlf-settings-card-body' },
            props.icon ? h('span', { style: styles.cardIcon }, h(FeatureIcon, { name: props.icon, size: 19 })) : null,
            h(
              'div',
              { style: styles.cardText },
              h('span', { style: styles.cardTitle }, props.title),
              h('span', { style: styles.cardDesc }, props.description),
            ),
          ),
          h(
            'div',
            { style: styles.cardActions, className: 'nlf-settings-card-actions' },
            showGear
              ? h(
                  'button',
                  {
                    type: 'button',
                    style: styles.configButton(expanded),
                    'aria-expanded': expanded,
                    'aria-label': t(expanded ? 'config.collapse' : 'config.expand'),
                    title: t(expanded ? 'config.collapse' : 'config.expand'),
                    onClick: () => props.onToggleConfig(),
                  },
                  h(GearIcon, { size: 15 }),
                )
              : null,
            h(Toggle, { checked: props.checked, title: props.title, onChange: props.onChange }),
          ),
        ),
        showGear && expanded ? h('div', { style: styles.config }, props.children) : null,
      )
    }

    function KeyRow(props) {
      return h(
        'div',
        { style: styles.keyRow, className: 'nlf-settings-row' },
        h(
          'span',
          { style: styles.keyName, className: 'nlf-settings-label' },
          h('span', { style: styles.keyChip }, props.keys),
          h('span', { style: styles.keyHint }, props.hint),
        ),
        h(
          'select',
          {
            style: styles.select,
            className: 'nlf-settings-input',
            value: props.value,
            onChange: (event) => props.onChange(event.target.value),
          },
          h('option', { value: 'newline' }, t('key.newline')),
          h('option', { value: 'queue' }, t('key.queue')),
          h('option', { value: 'steer' }, t('key.steer')),
        ),
      )
    }

    function NumberRow(props) {
      return h(
        'div',
        { style: styles.keyRow, className: 'nlf-settings-row' },
        h('span', { style: styles.keyName, className: 'nlf-settings-label' }, h('span', { style: styles.keyHint }, props.label)),
        h('input', {
          style: styles.number,
          className: 'nlf-settings-input',
          type: 'number',
          min: props.min,
          max: props.max,
          value: props.value,
          onChange: (event) => props.onChange(event.target.value === '' ? props.min : Number(event.target.value)),
        }),
      )
    }

    function ToggleRow(props) {
      return h(
        'div',
        { style: styles.keyRow },
        h('span', { style: styles.keyName }, h('span', { style: styles.keyHint, title: props.description }, props.label)),
        h(Toggle, { checked: props.checked, title: props.label, onChange: props.onChange }),
      )
    }

    function TextRow(props) {
      return h(
        'div',
        { style: styles.keyRow, className: 'nlf-settings-row' },
        h('span', { style: styles.keyName, className: 'nlf-settings-label' }, h('span', { style: styles.keyHint }, props.label)),
        h('input', {
          style: styles.text,
          className: 'nlf-settings-input',
          type: 'text',
          value: props.value,
          placeholder: props.placeholder,
          maxLength: props.maxLength,
          onChange: (event) => props.onChange(event.target.value),
        }),
      )
    }

    /**
     * 一段可原地修改的模型侧指令：文本框始终显示当前生效的文本——没自定义时直接显示内置文本。
     * 清空即回到内置；`label` 与 `hint` 说明这一段用在哪里。
     */
    function MemoPromptBox(props) {
      const custom = typeof props.value === 'string' && props.value.trim() !== ''
      const shown = custom ? props.value : props.fallback
      return h(
        'div',
        { style: styles.config },
        props.label !== undefined ? h('p', { style: styles.note }, props.label) : null,
        props.hint !== undefined ? h('p', { style: styles.note }, props.hint) : null,
        h('textarea', {
          style: {
            width: '100%',
            minHeight: 156,
            boxSizing: 'border-box',
            resize: 'vertical',
            padding: '6px 8px',
            border: '1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.3))',
            borderRadius: 6,
            background: 'transparent',
            color: 'var(--dsw-alias-label-primary)',
            font: 'inherit',
            fontSize: 12,
            lineHeight: '18px',
          },
          rows: 7,
          value: shown,
          maxLength: 4000,
          onChange: (event) => props.onChange(event.target.value),
        }),
        custom
          ? h(
            'div',
            { style: { display: 'flex', gap: 8, alignItems: 'center', marginTop: 4 } },
            h('button', { type: 'button', style: styles.reset, onClick: () => props.onChange('') }, t('memo.resetPrompt')),
          )
          : null,
      )
    }

    function MemoDoubleClickRow(props) {
      return h(
        'div',
        { style: styles.keyRow, className: 'nlf-settings-row' },
        h('span', { style: styles.keyName, className: 'nlf-settings-label' }, h('span', { style: styles.keyHint }, t('memo.directHead'))),
        h(
          'select',
          { style: styles.select, className: 'nlf-settings-input', value: props.value, onChange: (event) => props.onChange(event.target.value) },
          h('option', { value: 'append' }, t('memo.direct.append')),
          h('option', { value: 'menu' }, t('memo.direct.menu')),
          h('option', { value: 'copy' }, t('memo.direct.copy')),
          h('option', { value: 'none' }, t('memo.direct.none')),
        ),
      )
    }

    /** 插件配置页里的实时预览：与侧栏左下角使用同一份 machineView 与同一组 CSS 类。 */
    function MachinePreview(props) {
      const view = machineView(props.config, props.info, t)
      if (props.info === null || props.info === undefined) {
        return h('div', { className: 'nlf-machine-preview' }, h('p', { style: styles.note }, t('machineBadge.unavailable')))
      }
      if (view.empty) {
        return h('div', { className: 'nlf-machine-preview' }, h('p', { style: styles.note }, t('machineBadge.previewEmpty')))
      }
      const tokenNode = (token, index, tokens) =>
        h(
          'span',
          {
            key: token.key,
            className: machineTokenClass(token),
            'data-machine-item': token.key,
            'data-level': token.level === 'normal' ? undefined : token.level,
          },
          machineTokenSeparator(tokens, index) + token.text,
        )
      const body = view.single
        ? h('span', { className: 'nlf-machine-single' }, view.all.map((token, index) => tokenNode(token, index, view.all)))
        : [
            view.head.length > 0
              ? h('span', { key: 'head', className: 'nlf-machine-head' }, view.head.map((token, index) => tokenNode(token, index, view.head)))
              : null,
            view.details.length > 0
              ? h(
                  'span',
                  {
                    key: 'details',
                    className: 'nlf-machine-details',
                    style: { maxHeight: String(view.detailLines * MACHINE_DETAIL_LINE_HEIGHT) + 'px' },
                  },
                  view.details.map((token, index) => tokenNode(token, index, view.details)),
                )
              : null,
          ]
      return h(
        'div',
        { className: 'nlf-machine-preview' },
        h(
          'div',
          {
            className: 'nlf-machine nlf-machine-preview-row',
            'data-max-lines': String(view.maxLines),
            'aria-label': view.aria,
            style: {
              padding: '6px 10px',
              minHeight: '0',
              background: T.layer2,
              border: `1px solid ${T.borderL2}`,
              borderRadius: '8px',
            },
          },
          h(FeatureIcon, { name: 'machine', size: 16 }),
          h('span', { className: 'nlf-machine-text' }, body),
        ),
      )
    }

    function MachineItemToggle(props) {
      return h(
        'label',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            minWidth: 0,
            fontSize: '12px',
            color: T.labelSecondary,
            cursor: 'pointer',
          },
        },
        h('input', {
          type: 'checkbox',
          checked: props.checked,
          onChange: (event) => props.onChange(event.target.checked),
          style: { margin: 0, accentColor: T.brand, flex: 'none' },
        }),
        h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, props.label),
      )
    }

    function MachineThresholdRow(props) {
      const inputStyle = { ...styles.number, width: '68px' }
      return h(
        'div',
        {
          className: 'nlf-machine-threshold-row',
          style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', minHeight: '30px', flexWrap: 'wrap' },
        },
        h('span', { style: { fontSize: '12px', color: T.labelTertiary, minWidth: '72px' } }, props.label),
        h(
          'span',
          { style: { display: 'flex', alignItems: 'center', gap: '6px', flex: '0 0 auto' } },
          h('input', {
            type: 'number',
            min: 1,
            max: 99,
            value: props.warn,
            'aria-label': props.label + ' ' + t('machineBadge.warnLevel'),
            title: t('machineBadge.warnLevel'),
            style: inputStyle,
            onChange: (event) => props.onWarn(event.target.value === '' ? 1 : Number(event.target.value)),
          }),
          h('span', { style: { fontSize: '12px', color: T.labelTertiary } }, '/'),
          h('input', {
            type: 'number',
            min: 2,
            max: 100,
            value: props.danger,
            'aria-label': props.label + ' ' + t('machineBadge.dangerLevel'),
            title: t('machineBadge.dangerLevel'),
            style: inputStyle,
            onChange: (event) => props.onDanger(event.target.value === '' ? 2 : Number(event.target.value)),
          }),
        ),
      )
    }

    /** 「本机标识」卡片展开后的配置：显示名、显示项、行数、阈值、实时预览与检测到的本机信息。 */
    function MachineSettings(props) {
      const config = props.config
      const info = useMachineInfo()
      const machine = config.machine !== null && config.machine !== undefined ? config.machine : DEFAULTS.machine
      const items = machine.items !== null && machine.items !== undefined ? machine.items : DEFAULTS.machine.items
      const thresholds = machine.thresholds !== null && machine.thresholds !== undefined ? machine.thresholds : DEFAULTS.machine.thresholds
      const maxLines = machine.maxLines !== undefined ? machine.maxLines : DEFAULTS.machine.maxLines
      const setMachine = (patch) => save({ ...config, machine: { ...machine, ...patch } })
      const setItem = (key, value) => setMachine({ items: { ...items, [key]: value } })
      const setThreshold = (metric, level, value) =>
        setMachine({ thresholds: { ...thresholds, [metric]: { ...thresholds[metric], [level]: value } } })
      const metaRow = (key, value) =>
        value === '' || value === undefined || value === null
          ? null
          : h(
              'div',
              { style: styles.keyRow },
              h('span', { style: styles.keyName }, h('span', { style: styles.keyChip }, t(key))),
              h('span', { style: styles.keyHint }, value),
            )
      return h(
        'div',
        { style: styles.config },
        h(TextRow, {
          label: t('machineBadge.label'),
          value: machine.label,
          placeholder: info !== null && info !== undefined && typeof info.hostname === 'string' ? info.hostname : '',
          maxLength: 32,
          onChange: (value) => setMachine({ label: value }),
        }),
        h('p', { style: styles.note }, t('machineBadge.labelHint')),
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
          h('span', { style: { fontSize: '12px', color: T.labelSecondary } }, t('machineBadge.items')),
          h(
            'div',
            {
              className: 'nlf-machine-items',
              style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '6px 12px' },
            },
            MACHINE_ITEM_KEYS.map((key) =>
              h(MachineItemToggle, {
                key,
                label: t('machineBadge.item.' + key),
                checked: items[key] === true,
                onChange: (value) => setItem(key, value),
              }),
            ),
          ),
        ),
        h(NumberRow, {
          label: t('machineBadge.maxLines'),
          min: 1,
          max: 6,
          value: maxLines,
          onChange: (value) => setMachine({ maxLines: value }),
        }),
        h('p', { style: styles.note }, t('machineBadge.maxLinesHint')),
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
          h('span', { style: { fontSize: '12px', color: T.labelSecondary } }, t('machineBadge.thresholds')),
          MACHINE_METRIC_KEYS.map((metric) =>
            h(MachineThresholdRow, {
              key: metric,
              label: t('machineBadge.' + metric),
              warn: thresholds[metric] !== null && thresholds[metric] !== undefined ? thresholds[metric].warn : DEFAULTS.machine.thresholds[metric].warn,
              danger: thresholds[metric] !== null && thresholds[metric] !== undefined ? thresholds[metric].danger : DEFAULTS.machine.thresholds[metric].danger,
              onWarn: (value) => setThreshold(metric, 'warn', value),
              onDanger: (value) => setThreshold(metric, 'danger', value),
            }),
          ),
          h('p', { style: styles.note }, t('machineBadge.thresholdHint')),
        ),
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: '6px', paddingTop: '8px', borderTop: `1px solid ${T.borderL1}` } },
          h('span', { style: { fontSize: '12px', color: T.labelSecondary } }, t('machineBadge.preview')),
          h(MachinePreview, { config, info }),
          h('p', { style: styles.note }, t('machineBadge.previewHint')),
        ),
        info === null || info === undefined
          ? h('p', { style: styles.note }, t('machineBadge.unavailable'))
          : metaRow('machineBadge.hostname', info.hostname),
        info === null || info === undefined ? null : metaRow('machineBadge.ip', info.ip),
        info === null || info === undefined ? null : metaRow('machineBadge.profile', info.profile),
        info === null || info === undefined ? null : metaRow('machineBadge.user', info.username),
        info === null || info === undefined
          ? null
          : metaRow('machineBadge.platform', typeof info.platform === 'string' && info.platform !== '' && typeof info.arch === 'string' && info.arch !== '' ? info.platform + ' / ' + info.arch : info.platform),
        info === null || info === undefined ? null : metaRow('machineBadge.version', info.version),
      )
    }

    function DefaultModelPicker(props) {
      const config = props.config
      const catalog = useModelCatalog()
      const opencodeGo = useOpencodeGoState()
      try {
        return renderDefaultModelPicker(config, catalog, opencodeGo)
      } catch (error) {
        // 目录或配置异常时只降级这一块，不牵连整页设置。
        try {
          console.error('[nevstop-lab-flavor] default model picker failed:', error)
        } catch {
          // 控制台不可用时忽略。
        }
        return h('p', { style: styles.note }, t('defaultModel.unavailable'))
      }
    }

    function renderDefaultModelPicker(config, catalog, opencodeGo) {
      const groups = catalog !== null && catalog !== undefined && Array.isArray(catalog.groups) ? catalog.groups : []
      const current = config !== null && config !== undefined && config.defaultModel !== null && config.defaultModel !== undefined
        ? config.defaultModel
        : { provider: '', model: '' }
      const provider = groups.find((group) => group !== null && group !== undefined && group.id === current.provider) || null
      const models = provider !== null && Array.isArray(provider.models) ? provider.models : []
      const setModel = (patch) => save({ ...config, defaultModel: { ...current, ...patch } })
      const onProvider = (value) => {
        const next = groups.find((group) => group !== null && group !== undefined && group.id === value) || null
        const first = next !== null && Array.isArray(next.models) && next.models.length > 0 && next.models[0] !== null && typeof next.models[0].id === 'string' ? next.models[0].id : ''
        setModel({ provider: value, model: first })
      }
      let hint = ''
      if (catalog === null || catalog === undefined) hint = groups.length === 0 ? t('defaultModel.unavailable') : ''
      else if (current.provider === '' || current.model === '') hint = t('defaultModel.pickFirst')
      else if (provider === null) hint = t('defaultModel.missing')
      else if (!models.some((model) => model !== null && model.id === current.model)) hint = t('defaultModel.missing')
      else hint = t('defaultModel.applied', { provider: provider.name || provider.id, model: current.model })
      return h(
        'div',
        { style: styles.config },
        catalog === null || catalog === undefined
          ? h('p', { style: styles.note }, t('defaultModel.loading'))
          : h(
              'div',
              { style: styles.keyRow },
              h('span', { style: styles.keyName }, h('span', { style: styles.keyHint }, t('defaultModel.provider'))),
              h(
                'select',
                { style: styles.select, value: current.provider, onChange: (event) => onProvider(event.target.value) },
                h('option', { value: '' }, t('defaultModel.none')),
                groups.map((group) => h('option', { key: group.id, value: group.id }, group.name || group.id)),
              ),
            ),
        catalog !== null && catalog !== undefined
          ? h(
              'div',
              { style: styles.keyRow },
              h('span', { style: styles.keyName }, h('span', { style: styles.keyHint }, t('defaultModel.model'))),
              h(
                'select',
                {
                  style: styles.select,
                  value: current.model,
                  disabled: provider === null,
                  onChange: (event) => setModel({ model: event.target.value }),
                },
                h('option', { value: '' }, t('defaultModel.none')),
                models.map((model) => h('option', { key: model.id, value: model.id }, modelDisplayName(provider.id, model, opencodeGo))),
              ),
            )
          : null,
        hint === '' ? null : h('p', { style: styles.note }, hint),
      )
    }

    const SETTINGS_RESPONSIVE_CSS = `
.nlf-ogk-weight-input{appearance:textfield;-moz-appearance:textfield;text-align:right}
.nlf-ogk-weight-input::-webkit-inner-spin-button,.nlf-ogk-weight-input::-webkit-outer-spin-button{-webkit-appearance:none;margin:0}
.nlf-ogk-row{display:flex;flex-direction:column;gap:8px;min-width:0;padding:10px 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px}
.nlf-ogk-main{display:flex;align-items:center;gap:8px;min-width:0}
.nlf-ogk-actions{display:flex;align-items:center;flex-wrap:wrap;gap:8px;min-width:0;padding-left:30px}
.nlf-ogk-save{margin-left:auto}
.nlf-ogk-head{display:flex;flex-direction:column;gap:4px;min-width:0}
.nlf-ogk-headline{display:flex;align-items:center;flex-wrap:wrap;gap:8px;min-width:0}
.nlf-ogk-refresh{margin-left:auto}
.nlf-ogk-policy{display:flex;align-items:center;flex-wrap:wrap;gap:8px;min-height:30px;min-width:0}
.nlf-ogk-policy-label{flex:1 1 200px;min-width:0}
.nlf-ogk-status{line-height:18px;overflow-wrap:anywhere}
@media (max-width:640px){
  .nlf-settings-card{padding:12px!important}
  .nlf-settings-card-head{gap:10px!important}
  .nlf-settings-card-actions{gap:6px!important}
  .nlf-settings-row{flex-direction:column!important;align-items:stretch!important;justify-content:flex-start!important;gap:6px!important;min-height:0!important}
  .nlf-settings-label{width:100%!important;flex:0 0 auto!important;min-width:0!important}
  .nlf-settings-input{width:100%!important;max-width:none!important;box-sizing:border-box!important;flex:0 0 auto!important}
  .nlf-ogk-row{padding:10px}
  .nlf-ogk-actions{padding-left:0}
  .nlf-ogk-policy{align-items:flex-start}
  .nlf-ogk-policy-label{flex-basis:100%}
}
`

    const PLUGIN_PACKAGE = 'dsh-nevstop-lab-flavor'
    const PLUGIN_REPO = 'NEVSTOP-LAB/dsh-nevstop-lab-flavor'
    const PLUGIN_GIT_SPEC = 'git+https://github.com/NEVSTOP-LAB/dsh-nevstop-lab-flavor.git'

    /** 宿主插件管理接口；未注入时更新检查只显示版本与检查结果。 */
    let pluginManagerApi = null
    /** 宿主插件页导航与面板切换；frp 状态行点击后用来打开插件详情页的设置标签。 */
    let pluginNavigationApi = null
    let layoutApi = null

    /** 解析 `v1.2.3` 形式的版本；无法解析时返回 null。 */
    function parseSemver(value) {
      const text = typeof value === 'string' ? value.trim() : ''
      const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(text)
      return match === null ? null : [Number(match[1]), Number(match[2]), Number(match[3])]
    }

    function compareSemver(left, right) {
      if (left === null) return -1
      if (right === null) return 1
      for (let index = 0; index < 3; index += 1) {
        if (left[index] !== right[index]) return left[index] < right[index] ? -1 : 1
      }
      return 0
    }

    /**
     * 宿主插件管理接口把每次调用包成 `{ ok, value }`；成功取 `value`，失败按 `error.message` 抛出。
     */
    function unwrapRemoteResult(answer) {
      if (answer === null || typeof answer !== 'object' || !('ok' in answer)) return answer
      if (answer.ok === true) return answer.value
      const error = answer.error
      const message = error !== null && typeof error === 'object' && typeof error.message === 'string' ? error.message.trim() : ''
      throw new Error(message === '' ? t('update.failed') : message)
    }

    /** 版本与更新：压在插件配置页表头一行——显示当前版本，旁边一个检查/更新按钮。 */
    /** GitHub 上按版本号挑最新的一项：tags 用 `name`，releases 用 `tag_name` 并跳过草稿。 */
    function newestVersionName(items, pick) {
      const names = Array.isArray(items)
        ? items.map((item) => (item !== null && item !== undefined ? pick(item) : '')).filter((name) => typeof name === 'string' && parseSemver(name) !== null)
        : []
      names.sort((left, right) => compareSemver(parseSemver(right), parseSemver(left)))
      return names.length > 0 ? names[0] : ''
    }

    function VersionBadge({ config, save }) {
      const machine = useMachineInfo()
      const hostVersion = machine !== null && machine !== undefined && typeof machine.pluginVersion === 'string'
        ? machine.pluginVersion.trim().replace(/^v/, '')
        : ''
      const [managerVersion, setManagerVersion] = React.useState('')
      const current = hostVersion !== '' ? hostVersion : managerVersion
      const [latestTag, setLatestTag] = React.useState('')
      const [latestRelease, setLatestRelease] = React.useState('')
      const [installedTag, setInstalledTag] = React.useState('')
      const [status, setStatus] = React.useState('idle')
      const [detail, setDetail] = React.useState('')

      /** 上次手动检查记下的两个最新版本；没有检查过时为空。只在本地读配置，不触发任何查询。 */
      const saved = config !== null && config !== undefined && config.update !== null && config.update !== undefined ? config.update : {}
      const knownTag = latestTag !== '' ? latestTag : (typeof saved.latest === 'string' ? saved.latest.trim() : '')
      const knownRelease = latestRelease !== '' ? latestRelease : (typeof saved.release === 'string' ? saved.release.trim() : '')
      const newerThan = (tag) => current !== '' && tag !== '' && compareSemver(parseSemver(tag), parseSemver(current)) > 0
      const tagNewer = newerThan(knownTag)
      const releaseNewer = newerThan(knownRelease)
      const sameVersion = knownTag !== '' && knownRelease !== '' && compareSemver(parseSemver(knownTag), parseSemver(knownRelease)) === 0

      React.useEffect(() => {
        let alive = true
        const read = async () => {
          const api = pluginManagerApi
          if (api === null || api === undefined || typeof api.listBundles !== 'function') return
          try {
            const bundles = unwrapRemoteResult(await api.listBundles())
            if (!alive || !Array.isArray(bundles)) return
            const hit = bundles.find((item) => item !== null && item !== undefined && item.name === PLUGIN_PACKAGE)
            if (hit !== undefined && typeof hit.version === 'string' && hit.version !== '') setManagerVersion(hit.version)
          } catch {
            // 清单不可用时由 Host 读取的本地插件版本兜底。
          }
        }
        void read()
        return () => { alive = false }
      }, [])

      const remember = (tag, release) => {
        if (config === null || config === undefined || typeof save !== 'function') return
        save({ ...config, update: { ...(config.update !== null && config.update !== undefined ? config.update : {}), latest: tag, release } })
      }

      const check = async () => {
        setStatus('checking')
        setDetail('')
        // 两个来源各自读写：GitHub 限流或某一路失败时，另一路的结果照常显示。
        const read = async (path, pick) => {
          try {
            const response = await fetch('https://api.github.com/repos/' + PLUGIN_REPO + path, {
              headers: { accept: 'application/vnd.github+json' },
            })
            if (!response.ok) return { name: '', reason: 'HTTP ' + String(response.status) }
            return { name: newestVersionName(await response.json(), pick), reason: '' }
          } catch (error) {
            return { name: '', reason: error !== null && error !== undefined && typeof error.message === 'string' ? error.message : String(error) }
          }
        }
        const [tagRead, releaseRead] = await Promise.all([
          read('/tags?per_page=100', (item) => item.name),
          read('/releases?per_page=60', (item) => (item.draft === true ? '' : item.tag_name)),
        ])
        if (tagRead.name === '' && releaseRead.name === '') {
          setStatus('failed')
          setDetail(releaseRead.reason !== '' ? releaseRead.reason : tagRead.reason !== '' ? tagRead.reason : t('update.noTag'))
          return
        }
        setLatestTag(tagRead.name)
        setLatestRelease(releaseRead.name)
        remember(tagRead.name, releaseRead.name)
        const ahead = (tagRead.name !== '' && compareSemver(parseSemver(tagRead.name), parseSemver(current)) > 0)
          || (releaseRead.name !== '' && compareSemver(parseSemver(releaseRead.name), parseSemver(current)) > 0)
        setStatus(ahead ? 'newer' : 'current')
      }

      const apply = async (target) => {
        const api = pluginManagerApi
        const canUpdate = api !== null && api !== undefined && typeof api.updateBundle === 'function'
        const canInstall = api !== null && api !== undefined && typeof api.installBundle === 'function'
        if (!canUpdate && !canInstall) {
          setStatus('failed')
          setDetail(t('update.manual'))
          return
        }
        if (target === '') {
          setStatus('failed')
          setDetail(t('update.noTag'))
          return
        }
        setStatus('updating')
        setDetail('')
        const outcomeOf = (answer) => answer !== null && typeof answer === 'object' && answer.result !== null && typeof answer.result === 'object' ? answer.result : answer
        const outcomeFailure = (outcome) => {
          if (outcome === null || typeof outcome !== 'object' || (outcome.application !== 'failed' && outcome.application !== 'cancelled')) return null
          const error = outcome.error !== null && typeof outcome.error === 'object' ? outcome.error : {}
          return {
            code: typeof error.code === 'string' ? error.code : '',
            diagnostic: typeof error.diagnostic === 'string' ? error.diagnostic.trim() : '',
          }
        }
        const install = async (spec) => {
          const outcome = outcomeOf(unwrapRemoteResult(await api.installBundle(spec, { enabled: true })))
          const failure = outcomeFailure(outcome)
          if (failure !== null) throw new Error(failure.diagnostic !== '' ? failure.diagnostic : failure.code !== '' ? failure.code : t('update.failed'))
        }
        try {
          if (canUpdate) {
            const version = String(target).replace(/^v/i, '')
            if (parseSemver(version) === null) {
              setStatus('failed')
              setDetail(t('update.noTag'))
              return
            }
            const refResponse = await fetch('https://api.github.com/repos/' + PLUGIN_REPO + '/commits/' + encodeURIComponent(target), {
              headers: { accept: 'application/vnd.github+json' },
            })
            if (!refResponse.ok) throw new Error('HTTP ' + String(refResponse.status))
            const refData = await refResponse.json()
            const sha = refData !== null && refData !== undefined && typeof refData.sha === 'string' ? refData.sha.trim().toLowerCase() : ''
            if (!/^[0-9a-f]{40}$/.test(sha)) {
              setStatus('failed')
              setDetail(t('update.noCommit'))
              return
            }
            const spec = PLUGIN_GIT_SPEC + '#' + sha
            const answer = unwrapRemoteResult(await api.updateBundle(PLUGIN_PACKAGE, version, { spec }))
            const failure = outcomeFailure(outcomeOf(answer))
            if (failure !== null) {
              const repin = failure.code === 'invalid-spec' && (
                failure.diagnostic.includes('neither from a registry')
                || failure.diagnostic.includes('pinned to a full commit')
                || failure.diagnostic.includes('is not in the repository directory')
              )
              if (repin && canInstall) {
                try {
                  await install(spec)
                } catch (fallbackError) {
                  const message = fallbackError !== null && fallbackError !== undefined && typeof fallbackError.message === 'string' && fallbackError.message !== ''
                    ? fallbackError.message
                    : t('update.failed')
                  setStatus('failed')
                  setDetail(message + ' · ' + t('update.repin', { spec }))
                  return
                }
              } else {
                setStatus('failed')
                setDetail(repin ? t('update.repin', { spec }) : failure.diagnostic !== '' ? failure.diagnostic : failure.code !== '' ? failure.code : t('update.failed'))
                return
              }
            }
          } else {
            await install(PLUGIN_GIT_SPEC + '#' + target)
          }
          setInstalledTag(target)
          setStatus('installed')
          setDetail(target)
        } catch (error) {
          setStatus('failed')
          setDetail(error !== null && error !== undefined && typeof error.message === 'string' ? error.message : String(error))
        }
      }

      // 可更新时给两个入口：release（稳定）与 tag（补丁可能只打 tag 不发 release）；两者同号时只给一个。
      const options = []
      if (sameVersion) {
        if (tagNewer || releaseNewer) options.push({ tag: knownTag, label: t('update.applyVersion', { tag: knownTag }) })
      } else {
        if (releaseNewer) options.push({ tag: knownRelease, label: t('update.applyRelease', { tag: knownRelease }) })
        if (tagNewer) options.push({ tag: knownTag, label: t('update.applyTag', { tag: knownTag }) })
      }
      const newerParts = []
      if (sameVersion) {
        if (tagNewer || releaseNewer) newerParts.push(knownTag)
      } else {
        if (releaseNewer) newerParts.push(t('update.partRelease', { tag: knownRelease }))
        if (tagNewer) newerParts.push(t('update.partTag', { tag: knownTag }))
      }
      const available = newerParts.join('、')
      const base = current === '' ? t('update.unknown') : 'v' + current
      const label = status === 'checking' ? base + ' · ' + t('update.checking')
        : status === 'updating' ? base + ' · ' + t('update.updating')
          : status === 'current' ? base + ' · ' + t('update.upToDate')
            : status === 'installed' ? t('update.installed', { tag: installedTag })
              : status === 'failed' ? base + ' · ' + t('update.failed')
                : available !== '' ? base + ' · ' + t('update.available', { tag: available })
                  : base
      const busy = status === 'checking' || status === 'updating'
      const showOptions = status !== 'installed' && !busy && options.length > 0
      return h(
        'span',
        { style: styles.versionBadge },
        h('span', { style: styles.versionText, title: detail === '' ? label : label + '\n' + detail }, label),
        h('button', {
          type: 'button',
          style: styles.versionButton,
          disabled: busy,
          onClick: () => { void check() },
        }, t('update.check')),
        showOptions
          ? options.map((option, index) => h('button', {
            key: 'update-option-' + index,
            type: 'button',
            style: styles.versionButton,
            onClick: () => { void apply(option.tag) },
          }, option.label))
          : null,
      )
    }
    function opencodeGoRingColor(percent) {
      if (percent >= 40) return '#67c58a'
      if (percent >= 10) return '#f2b84b'
      return '#ef6464'
    }

    function OpencodeGoUsageRing({ usage, size = 22 }) {
      const ready = usage !== null && usage !== undefined && usage.state === 'ready' && usage.rolling && usage.weekly && usage.monthly
      const raw = ready
        ? [
            Number(usage.rolling.remainingPercent) || 0,
            Number(usage.weekly.remainingPercent) || 0,
            Number(usage.monthly.remainingPercent) || 0,
          ]
        : []
      const real = ready ? opencodeGoRealRemaining(raw[0], raw[1], raw[2]) : null
      const windows = real === null ? [] : [real.rolling, real.weekly, real.monthly]
      let title = t('opencodeGo.ringUnavailable')
      if (ready) {
        title = t('opencodeGo.ringTitle', {
          rolling: Math.floor(Number(windows[0]) || 0),
          weekly: Math.floor(Number(windows[1]) || 0),
          monthly: Math.floor(Number(windows[2]) || 0),
        })
        if (usage.stale === true) title += t('ring.stale')
      } else if (usage !== null && usage !== undefined && typeof usage.error === 'string' && usage.error !== '') {
        const key = 'opencodeGo.error.' + usage.error
        const reason = t(key)
        title = t('opencodeGo.usageError', { error: reason === key ? t('opencodeGo.error.failed') : reason })
      }
      const radii = [8.4, 5.9, 3.4]
      return h(
        'span',
        { title, 'aria-label': title, style: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: size + 'px', height: size + 'px', flex: '0 0 auto' } },
        h('svg', { width: size, height: size, viewBox: '0 0 22 22', 'aria-hidden': true, children: radii.map((radius, index) => {
          const circumference = 2 * Math.PI * radius
          const remaining = ready ? Math.max(0, Math.min(100, Number(windows[index]) || 0)) : null
          return h(
            'g',
            { key: 'ring-' + index },
            h('circle', { cx: 11, cy: 11, r: radius, fill: 'none', stroke: 'var(--dsw-alias-border-l3,#555)', strokeWidth: 1.7 }),
            h('circle', {
              cx: 11, cy: 11, r: radius, fill: 'none',
              stroke: remaining === null ? 'var(--dsw-alias-border-l2,#555)' : opencodeGoRingColor(remaining),
              strokeWidth: 1.7,
              strokeOpacity: remaining === null ? 0.65 : 1,
              strokeLinecap: 'round',
              strokeDasharray: remaining === null ? '1 3' : circumference,
              strokeDashoffset: remaining === null ? 0 : circumference * (1 - remaining / 100),
              transform: 'rotate(-90 11 11)',
            }),
          )
        }) }),
      )
    }

    function OpencodeGoRefresh() {
      const state = useOpencodeGoState()
      const config = useConfig()
      const [busy, setBusy] = React.useState(false)
      const [rowBusy, setRowBusy] = React.useState('')
      const [inputs, setInputs] = React.useState({})
      const [names, setNames] = React.useState({})
      const [weights, setWeights] = React.useState({})
      const [tiers, setTiers] = React.useState({})
      const [drafts, setDrafts] = React.useState([])
      const [messages, setMessages] = React.useState({})
      const [thresholdRolling, setThresholdRolling] = React.useState(String(state.thresholds?.rolling ?? 10))
      const [thresholdWeekly, setThresholdWeekly] = React.useState(String(state.thresholds?.weekly ?? 10))
      const [paceMonthly, setPaceMonthly] = React.useState(String(state.paceWeights?.monthly ?? 70))
      const [paceWeekly, setPaceWeekly] = React.useState(String(state.paceWeights?.weekly ?? 30))
      const [minRemaining, setMinRemaining] = React.useState(String(state.minRemainingUsd ?? 1))
      const [policyBusy, setPolicyBusy] = React.useState(false)
      const [policyMessage, setPolicyMessage] = React.useState('')
      const nextDraft = React.useRef(0)
      const autoTried = React.useRef(false)
      const working = busy || state.refreshing === true || state.status === 'refreshing'
      const subscriptions = Array.isArray(state.subscriptions) ? state.subscriptions : []
      const defaultModel = config?.defaultModel
      const modelHint = config?.features?.defaultModel === true && defaultModel && isOpencodeGoRoute(defaultModel.provider, state) && typeof defaultModel.model === 'string' && defaultModel.model !== ''
        ? defaultModel.model
        : undefined
      const weightNumber = (raw) => {
        const text = String(raw ?? '').trim()
        if (text === '') return null
        const value = Number(text)
        return Number.isFinite(value) && value >= 0 && value <= 10 ? Math.round(value * 100) / 100 : null
      }
      const policyNumber = (raw, min, max) => {
        const text = String(raw ?? '').trim()
        if (text === '') return null
        const value = Number(text)
        return Number.isFinite(value) && value >= min && value <= max ? Math.round(value * 100) / 100 : null
      }
      const afterRefresh = (next) => {
        if (next?.configured === true && Array.isArray(next.models) && next.models.length > 0) return refreshCatalogCache()
        return undefined
      }
      const run = () => {
        if (working || state.configured !== true) return
        setBusy(true)
        opencodeGoLoad(true, modelHint)
          .then(afterRefresh)
          .catch(() => {})
          .finally(() => setBusy(false))
      }
      React.useEffect(() => {
        if (autoTried.current) return
        const needsUsage = subscriptions.some((sub) => sub.configured === true && (sub.usage === null || sub.usage === undefined))
        if (state.configured === true && needsUsage && !working) {
          autoTried.current = true
          void opencodeGoLoad(true, modelHint).then(afterRefresh).catch(() => {})
        }
      }, [state, working, subscriptions])
      React.useEffect(() => {
        setThresholdRolling(String(state.thresholds?.rolling ?? 10))
        setThresholdWeekly(String(state.thresholds?.weekly ?? 10))
        setPaceMonthly(String(state.paceWeights?.monthly ?? 70))
        setPaceWeekly(String(state.paceWeights?.weekly ?? 30))
        setMinRemaining(String(state.minRemainingUsd ?? 1))
      }, [state.thresholds?.rolling, state.thresholds?.weekly, state.paceWeights?.monthly, state.paceWeights?.weekly, state.minRemainingUsd])
      const setMessage = (id, message) => {
        setMessages((previous) => {
          const next = { ...previous }
          if (message) next[id] = message
          else delete next[id]
          return next
        })
      }
      const saveRow = (id, isDraft) => {
        if (rowBusy !== '' || working) return
        const draft = isDraft ? drafts.find((row) => row.id === id) : null
        const sub = isDraft ? null : subscriptions.find((row) => row.id === id) ?? null
        const nameValue = isDraft ? (draft?.name ?? '').trim() : (names[id] ?? sub?.label ?? '').trim()
        const value = isDraft ? (draft?.value ?? '').trim() : (inputs[id] ?? '').trim()
        const weightRaw = isDraft ? (draft?.weight ?? '1') : (weights[id] ?? String(opencodeGoWeightOf(sub)))
        const nextWeight = weightNumber(weightRaw)
        const nextTier = isDraft ? (draft?.tier ?? OPENCODE_GO_DEFAULT_TIER) : (tiers[id] ?? opencodeGoTierOf(sub))
        if (nameValue === '') {
          setMessage(id, t('opencodeGo.keyError.invalid-name'))
          return
        }
        if (nextWeight === null) {
          setMessage(id, t('opencodeGo.keyError.invalid-weight'))
          return
        }
        if (isDraft && value === '') {
          setMessage(id, t('opencodeGo.keyError.invalid-key'))
          return
        }
        if (!isDraft && value === '' && sub !== null && nameValue === sub.label && nextWeight === opencodeGoWeightOf(sub) && nextTier === opencodeGoTierOf(sub)) {
          setMessage(id, t('opencodeGo.keyError.invalid-key'))
          return
        }
        setRowBusy(id)
        setMessage(id, t('opencodeGo.keySaving'))
        const payload = isDraft
          ? { action: 'save', label: nameValue, key: value, weight: nextWeight, tier: nextTier }
          : { action: 'save', id, label: nameValue, weight: nextWeight, tier: nextTier, ...(value === '' ? {} : { key: value }) }
        opencodeGoAction(payload, modelHint).then((result) => {
          setRowBusy('')
          if (!result.ok) {
            const key = 'opencodeGo.keyError.' + (result.error || 'failed')
            const reason = t(key)
            setMessage(id, reason === key ? t('opencodeGo.keyError.failed') : reason)
            return
          }
          if (isDraft) {
            setDrafts((previous) => previous.filter((draft) => draft.id !== id))
            setMessage(id, '')
          } else {
            setInputs((previous) => ({ ...previous, [id]: '' }))
            setNames((previous) => {
              const next = { ...previous }
              delete next[id]
              return next
            })
            setWeights((previous) => {
              const next = { ...previous }
              delete next[id]
              return next
            })
            setTiers((previous) => {
              const next = { ...previous }
              delete next[id]
              return next
            })
            setMessage(id, t('opencodeGo.keySaved'))
          }
          if (result.state?.configured === true && Array.isArray(result.state.models) && result.state.models.length > 0) void refreshCatalogCache()
        })
      }
      const removeRow = (id) => {
        if (rowBusy !== '' || working) return
        setRowBusy(id)
        opencodeGoAction({ action: 'remove', id }, modelHint).then((result) => {
          setRowBusy('')
          if (!result.ok) {
            const key = 'opencodeGo.keyError.' + (result.error || 'failed')
            const reason = t(key)
            setMessage(id, reason === key ? t('opencodeGo.keyError.failed') : reason)
            return
          }
          setInputs((previous) => {
            const next = { ...previous }
            delete next[id]
            return next
          })
          setNames((previous) => {
            const next = { ...previous }
            delete next[id]
            return next
          })
          setWeights((previous) => {
            const next = { ...previous }
            delete next[id]
            return next
          })
          setTiers((previous) => {
            const next = { ...previous }
            delete next[id]
            return next
          })
          setMessage(id, '')
        })
      }
      const addDraft = () => {
        nextDraft.current += 1
        const id = 'draft-' + nextDraft.current
        const usedRoutes = new Set(subscriptions.map((sub) => sub.route))
        setDrafts((previous) => {
          const usedNames = new Set(previous.map((draft) => String(draft.name || '').trim()))
          let index = 2
          while (usedRoutes.has('opencode-go-' + index) || usedNames.has('OpenCode Go ' + index)) index += 1
          return [...previous, { id, name: 'OpenCode Go ' + index, value: '', weight: '1', tier: OPENCODE_GO_DEFAULT_TIER }]
        })
      }
      const savePolicy = () => {
        if (policyBusy || working) return
        const rolling = policyNumber(thresholdRolling, 0, 100)
        const weekly = policyNumber(thresholdWeekly, 0, 100)
        const monthly = policyNumber(paceMonthly, 0, 100)
        const weekPace = policyNumber(paceWeekly, 0, 100)
        const minAmount = policyNumber(minRemaining, 0, OPENCODE_GO_MAX_MIN_USD)
        if (rolling === null || weekly === null || monthly === null || weekPace === null || minAmount === null || monthly + weekPace <= 0) {
          setPolicyMessage(t('opencodeGo.keyError.invalid-policy'))
          return
        }
        setPolicyMessage('')
        setPolicyBusy(true)
        opencodeGoAction({ action: 'policy', rolling, weekly, paceMonthly: monthly, paceWeekly: weekPace, minRemainingUsd: minAmount }, modelHint)
          .then((result) => {
            if (!result.ok) {
              const key = 'opencodeGo.keyError.' + (result.error || 'failed')
              const reason = t(key)
              setPolicyMessage(reason === key ? t('opencodeGo.keyError.failed') : reason)
            }
          })
          .catch(() => setPolicyMessage(t('opencodeGo.keyError.failed')))
          .finally(() => setPolicyBusy(false))
      }
      let status
      if (state.configured !== true) status = t('opencodeGo.unconfigured')
      else if (working) status = t('opencodeGo.refreshing')
      else if (state.status === 'ready') status = t('opencodeGo.ready', { count: state.models.length })
      else if (state.status === 'partial') status = t('opencodeGo.partial', { count: state.models.length })
      else if (state.status === 'error') status = t('opencodeGo.error')
      else status = t('opencodeGo.idle')
      if (state.configured === true && !working && state.error) {
        const key = 'opencodeGo.error.' + state.error
        const reason = t(key)
        status += ' · ' + (reason === key ? t('opencodeGo.error.failed') : reason)
      }
      if (state.configured === true && !working && state.selection && typeof state.selection.route === 'string') {
        const key = state.selection.fallback === true
          ? (state.selection.reason === 'usage-unavailable' ? 'opencodeGo.fallbackUsage' : 'opencodeGo.fallback')
          : 'opencodeGo.selected'
        status += ' · ' + t(key, { route: state.selection.route })
      } else if (state.configured === true && !working && !state.selection) {
        status += ' · ' + t('opencodeGo.noSelection')
      }
      if (state.configured === true && !working && state.status === 'ready' && typeof state.fetchedAt === 'number') {
        let time = ''
        try { time = new Date(state.fetchedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) } catch {}
        if (time !== '') status += ' · ' + t('opencodeGo.updated', { time })
      }
      const rows = []
      for (const sub of subscriptions) {
        const inputValue = inputs[sub.id] ?? ''
        const nameValue = names[sub.id] ?? sub.label
        const weightValue = weights[sub.id] ?? String(opencodeGoWeightOf(sub))
        const weightParsed = weightNumber(weightValue)
        const weightChanged = weightParsed === null || weightParsed !== opencodeGoWeightOf(sub)
        const tierValue = tiers[sub.id] ?? opencodeGoTierOf(sub)
        const tierChanged = tierValue !== opencodeGoTierOf(sub)
        const placeholder = sub.configured === true
          ? t('opencodeGo.keyConfigured', { masked: sub.masked || '••••' })
          : t('opencodeGo.keyPlaceholder')
        const disabled = rowBusy !== '' || working
        rows.push(h(
          'div',
          { key: sub.id, className: 'nlf-ogk-row' },
          h(
            'div',
            { className: 'nlf-ogk-main' },
            h(OpencodeGoUsageRing, { usage: sub.usage }),
            h('input', {
              type: 'text',
              autoComplete: 'off',
              spellCheck: false,
              className: 'nlf-ogk-name',
              'aria-label': t('opencodeGo.keyName'),
              title: t('opencodeGo.keyName'),
              style: { ...styles.text, flex: '0 1 150px', width: '150px', maxWidth: '45%', minWidth: '96px' },
              value: nameValue,
              placeholder: t('opencodeGo.keyNamePlaceholder'),
              maxLength: 80,
              disabled,
              onChange: (event) => setNames((previous) => ({ ...previous, [sub.id]: event.target.value })),
              onKeyDown: (event) => { if (event.key === 'Enter') saveRow(sub.id, false) },
            }),
            h('input', {
              type: 'password',
              autoComplete: 'off',
              spellCheck: false,
              className: 'nlf-ogk-secret',
              style: { ...styles.text, flex: '1 1 160px', width: 'auto', maxWidth: 'none', minWidth: 0 },
              value: inputValue,
              placeholder,
              disabled,
              onChange: (event) => setInputs((previous) => ({ ...previous, [sub.id]: event.target.value })),
              onKeyDown: (event) => { if (event.key === 'Enter') saveRow(sub.id, false) },
            }),
          ),
          h(
            'div',
            { className: 'nlf-ogk-actions' },
            h('label', {
              className: 'nlf-ogk-tier',
              title: t('opencodeGo.keyTierHint'),
              style: { display: 'inline-flex', alignItems: 'center', gap: '3px', flex: '0 0 auto', fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)', whiteSpace: 'nowrap' },
            },
              h('span', { children: t('opencodeGo.keyTierShort') }),
              h('select', {
                className: 'nlf-ogk-tier-select',
                'aria-label': t('opencodeGo.keyTier'),
                title: t('opencodeGo.keyTierHint'),
                style: { ...styles.text, flex: '0 0 82px', width: '82px', maxWidth: '82px', minWidth: '82px', boxSizing: 'border-box', padding: '5px 4px' },
                value: tierValue,
                disabled,
                onChange: (event) => setTiers((previous) => ({ ...previous, [sub.id]: event.target.value })),
              }, OPENCODE_GO_TIERS.map((tier) => h('option', { key: tier, value: tier }, t('opencodeGo.tier.' + tier)))),
            ),
            h('label', {
              className: 'nlf-ogk-weight',
              title: t('opencodeGo.keyWeightHint'),
              style: { display: 'inline-flex', alignItems: 'center', gap: '3px', flex: '0 0 auto', fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)', whiteSpace: 'nowrap' },
            },
              h('span', { children: t('opencodeGo.keyWeightShort') }),
              h('input', {
                type: 'number', min: 0, max: 10, step: 0.1, inputMode: 'decimal',
                className: 'nlf-ogk-weight-input',
                'aria-label': t('opencodeGo.keyWeight'),
                title: t('opencodeGo.keyWeightHint'),
                style: { ...styles.text, flex: '0 0 58px', width: '58px', maxWidth: '58px', minWidth: '58px', boxSizing: 'border-box', padding: '5px 6px', textAlign: 'right' },
                value: weightValue,
                disabled,
                onChange: (event) => setWeights((previous) => ({ ...previous, [sub.id]: event.target.value })),
                onKeyDown: (event) => { if (event.key === 'Enter') saveRow(sub.id, false) },
              }),
            ),
            h('button', {
              type: 'button',
              className: 'nlf-ogk-btn nlf-ogk-save',
              style: styles.versionButton,
              disabled: disabled || nameValue.trim() === '' || (inputValue.trim() === '' && nameValue.trim() === sub.label && !weightChanged && !tierChanged),
              onClick: () => saveRow(sub.id, false),
            }, rowBusy === sub.id ? t('opencodeGo.keySaving') : t('opencodeGo.saveKey')),
            sub.locked === true ? null : h('button', {
              type: 'button',
              className: 'nlf-ogk-btn nlf-ogk-remove',
              style: styles.versionButton,
              disabled,
              onClick: () => removeRow(sub.id),
            }, t('opencodeGo.removeKey')),
          ),
        ))
        if (messages[sub.id]) rows.push(h('p', { key: sub.id + '-message', style: styles.note }, messages[sub.id]))
      }
      for (const draft of drafts) {
        const disabled = rowBusy !== '' || working
        const draftWeight = draft.weight ?? '1'
        const draftTier = draft.tier ?? OPENCODE_GO_DEFAULT_TIER
        rows.push(h(
          'div',
          { key: draft.id, className: 'nlf-ogk-row' },
          h(
            'div',
            { className: 'nlf-ogk-main' },
            h(OpencodeGoUsageRing, { usage: null }),
            h('input', {
              type: 'text',
              autoComplete: 'off',
              spellCheck: false,
              className: 'nlf-ogk-name',
              'aria-label': t('opencodeGo.keyName'),
              title: t('opencodeGo.keyName'),
              style: { ...styles.text, flex: '0 1 150px', width: '150px', maxWidth: '45%', minWidth: '96px' },
              value: draft.name,
              placeholder: t('opencodeGo.keyNamePlaceholder'),
              maxLength: 80,
              disabled,
              onChange: (event) => setDrafts((previous) => previous.map((row) => row.id === draft.id ? { ...row, name: event.target.value } : row)),
              onKeyDown: (event) => { if (event.key === 'Enter') saveRow(draft.id, true) },
            }),
            h('input', {
              type: 'password',
              autoComplete: 'off',
              spellCheck: false,
              className: 'nlf-ogk-secret',
              style: { ...styles.text, flex: '1 1 160px', width: 'auto', maxWidth: 'none', minWidth: 0 },
              value: draft.value,
              placeholder: t('opencodeGo.newKeyPlaceholder'),
              disabled,
              onChange: (event) => setDrafts((previous) => previous.map((row) => row.id === draft.id ? { ...row, value: event.target.value } : row)),
              onKeyDown: (event) => { if (event.key === 'Enter') saveRow(draft.id, true) },
            }),
          ),
          h(
            'div',
            { className: 'nlf-ogk-actions' },
            h('label', {
              className: 'nlf-ogk-tier',
              title: t('opencodeGo.keyTierHint'),
              style: { display: 'inline-flex', alignItems: 'center', gap: '3px', flex: '0 0 auto', fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)', whiteSpace: 'nowrap' },
            },
              h('span', { children: t('opencodeGo.keyTierShort') }),
              h('select', {
                className: 'nlf-ogk-tier-select',
                'aria-label': t('opencodeGo.keyTier'),
                title: t('opencodeGo.keyTierHint'),
                style: { ...styles.text, flex: '0 0 82px', width: '82px', maxWidth: '82px', minWidth: '82px', boxSizing: 'border-box', padding: '5px 4px' },
                value: draftTier,
                disabled,
                onChange: (event) => setDrafts((previous) => previous.map((row) => row.id === draft.id ? { ...row, tier: event.target.value } : row)),
              }, OPENCODE_GO_TIERS.map((tier) => h('option', { key: tier, value: tier }, t('opencodeGo.tier.' + tier)))),
            ),
            h('label', {
              className: 'nlf-ogk-weight',
              title: t('opencodeGo.keyWeightHint'),
              style: { display: 'inline-flex', alignItems: 'center', gap: '3px', flex: '0 0 auto', fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)', whiteSpace: 'nowrap' },
            },
              h('span', { children: t('opencodeGo.keyWeightShort') }),
              h('input', {
                type: 'number', min: 0, max: 10, step: 0.1, inputMode: 'decimal',
                className: 'nlf-ogk-weight-input',
                'aria-label': t('opencodeGo.keyWeight'),
                title: t('opencodeGo.keyWeightHint'),
                style: { ...styles.text, flex: '0 0 58px', width: '58px', maxWidth: '58px', minWidth: '58px', boxSizing: 'border-box', padding: '5px 6px', textAlign: 'right' },
                value: draftWeight,
                disabled,
                onChange: (event) => setDrafts((previous) => previous.map((row) => row.id === draft.id ? { ...row, weight: event.target.value } : row)),
                onKeyDown: (event) => { if (event.key === 'Enter') saveRow(draft.id, true) },
              }),
            ),
            h('button', {
              type: 'button',
              className: 'nlf-ogk-btn nlf-ogk-save',
              style: styles.versionButton,
              disabled: disabled || draft.name.trim() === '' || draft.value.trim() === '',
              onClick: () => saveRow(draft.id, true),
            }, rowBusy === draft.id ? t('opencodeGo.keySaving') : t('opencodeGo.saveKey')),
            h('button', {
              type: 'button',
              className: 'nlf-ogk-btn nlf-ogk-remove',
              style: styles.versionButton,
              disabled,
              onClick: () => setDrafts((previous) => previous.filter((row) => row.id !== draft.id)),
            }, t('opencodeGo.removeKey')),
          ),
        ))
        if (messages[draft.id]) rows.push(h('p', { key: draft.id + '-message', style: styles.note }, messages[draft.id]))
      }
      return h(
        'div',
        { style: styles.config },
        h(
          'div',
          { className: 'nlf-ogk-head' },
          h(
            'div',
            { className: 'nlf-ogk-headline' },
            h('span', { style: styles.keyChip }, 'Go'),
            h('span', { style: styles.keyHint, title: t('opencodeGo.hint') }, t('opencodeGo.title')),
            h('button', {
              type: 'button',
              className: 'nlf-ogk-refresh',
              style: styles.versionButton,
              disabled: working || state.configured !== true,
              onClick: run,
            }, working ? t('opencodeGo.refreshing') : t('opencodeGo.refresh')),
          ),
          h('span', { className: 'nlf-ogk-status', style: styles.note }, status),
        ),
        h('p', { style: styles.note }, t('opencodeGo.hint')),
        h(
          'div',
          { style: styles.keyRow },
          h('span', { style: styles.keyHint }, t('opencodeGo.keysTitle')),
          h('button', { type: 'button', style: styles.versionButton, disabled: rowBusy !== '' || working, onClick: addDraft }, t('opencodeGo.addKey')),
        ),
        ...rows,
        (subscriptions.length > 0 || drafts.length > 0) ? h('p', { style: styles.note }, t('opencodeGo.weightHint')) : null,
        state.configured !== true ? h('p', { style: styles.note }, t('opencodeGo.noKey')) : null,
        h('p', { style: { ...styles.note, marginBottom: 0 } }, t('opencodeGo.policyTitle')),
        h(
          'div',
          { className: 'nlf-ogk-policy' },
          h('span', { className: 'nlf-ogk-policy-label', style: styles.keyHint }, t('opencodeGo.thresholds')),
          h('input', {
            type: 'number', min: 0, max: 100, step: 1,
            'aria-label': t('opencodeGo.thresholds') + ' 5h',
            style: { ...styles.text, flex: '0 0 72px', width: '72px', maxWidth: '72px' },
            value: thresholdRolling,
            disabled: rowBusy !== '' || working || policyBusy,
            onChange: (event) => setThresholdRolling(event.target.value),
          }),
          h('input', {
            type: 'number', min: 0, max: 100, step: 1,
            'aria-label': t('opencodeGo.thresholds') + ' week',
            style: { ...styles.text, flex: '0 0 72px', width: '72px', maxWidth: '72px' },
            value: thresholdWeekly,
            disabled: rowBusy !== '' || working || policyBusy,
            onChange: (event) => setThresholdWeekly(event.target.value),
          }),
        ),
        h(
          'div',
          { className: 'nlf-ogk-policy' },
          h('span', { className: 'nlf-ogk-policy-label', style: styles.keyHint }, t('opencodeGo.paceLabel')),
          h('input', {
            type: 'number', min: 0, max: 100, step: 1, inputMode: 'decimal',
            className: 'nlf-ogk-policy-input',
            'aria-label': t('opencodeGo.paceLabel') + ' month',
            style: { ...styles.text, flex: '0 0 64px', width: '64px', maxWidth: '64px' },
            value: paceMonthly,
            disabled: rowBusy !== '' || working || policyBusy,
            onChange: (event) => setPaceMonthly(event.target.value),
          }),
          h('input', {
            type: 'number', min: 0, max: 100, step: 1, inputMode: 'decimal',
            className: 'nlf-ogk-policy-input',
            'aria-label': t('opencodeGo.paceLabel') + ' week',
            style: { ...styles.text, flex: '0 0 64px', width: '64px', maxWidth: '64px' },
            value: paceWeekly,
            disabled: rowBusy !== '' || working || policyBusy,
            onChange: (event) => setPaceWeekly(event.target.value),
          }),
        ),
        h(
          'div',
          { className: 'nlf-ogk-policy' },
          h('span', { className: 'nlf-ogk-policy-label', style: styles.keyHint }, t('opencodeGo.minRemainingLabel')),
          h('input', {
            type: 'number', min: 0, max: OPENCODE_GO_MAX_MIN_USD, step: 0.01, inputMode: 'decimal',
            className: 'nlf-ogk-policy-input',
            'aria-label': t('opencodeGo.minRemainingLabel'),
            style: { ...styles.text, flex: '0 0 86px', width: '86px', maxWidth: '86px' },
            value: minRemaining,
            disabled: rowBusy !== '' || working || policyBusy,
            onChange: (event) => setMinRemaining(event.target.value),
          }),
          h('button', {
            type: 'button',
            style: styles.versionButton,
            disabled: rowBusy !== '' || working || policyBusy,
            onClick: savePolicy,
          }, policyBusy ? t('opencodeGo.keySaving') : t('opencodeGo.savePolicy')),
        ),
        policyMessage === '' ? null : h('p', { style: { ...styles.note, color: 'var(--dsw-alias-state-error-primary,#ef6464)' }, role: 'alert' }, policyMessage),
        h('p', { style: styles.note }, t('opencodeGo.policyHint')),
      )
    }

    function LanAccessInfo(props) {
      const { config, save } = props
      const configuredPort = config?.lanAccess?.port ?? DEFAULTS.lanAccess.port
      const [portText, setPortText] = React.useState(String(configuredPort))
      const [applying, setApplying] = React.useState(false)
      const [portError, setPortError] = React.useState('')
      const [refreshTick, setRefreshTick] = React.useState(0)
      const [state, setState] = React.useState({ loading: true, data: null })
      React.useEffect(() => {
        setPortText(String(configuredPort))
      }, [configuredPort])
      React.useEffect(() => {
        let alive = true
        const load = () => {
          fetch(LAN_STATUS_URL, { cache: 'no-store' })
            .then((response) => response.json())
            .then((data) => {
              if (alive) setState({ loading: false, data: data !== null && typeof data === 'object' ? data : null })
            })
            .catch(() => {
              if (alive) setState({ loading: false, data: null })
            })
        }
        load()
        const timer = setTimeout(load, 800)
        return () => {
          alive = false
          clearTimeout(timer)
        }
      }, [configuredPort, refreshTick])
      const applyPort = async () => {
        const raw = portText.trim()
        const value = Number(raw)
        if (raw === '' || !Number.isInteger(value) || value < 0 || value > 65535) {
          setPortError(t('lanAccess.portInvalid'))
          return
        }
        setPortError('')
        setApplying(true)
        let ok = false
        try {
          ok = await save({ ...config, lanAccess: { ...(config.lanAccess || {}), port: value } })
        } catch {
          ok = false
        }
        if (ok === false) {
          setApplying(false)
          setPortError(t('lanAccess.applyFailed'))
          return
        }
        try {
          const response = await fetch(LAN_RESTART_URL, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{}',
          })
          if (!response.ok) throw new Error('restart failed')
        } catch {
          setPortError(t('lanAccess.applyFailed'))
        }
        setApplying(false)
        setRefreshTick((tick) => tick + 1)
      }
      const portRow = h(
        'div',
        { style: styles.keyRow, className: 'nlf-settings-row' },
        h('span', { style: styles.keyName, className: 'nlf-settings-label' }, h('span', { style: styles.keyHint }, t('lanAccess.port'))),
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
          h('input', {
            type: 'number',
            min: 0,
            max: 65535,
            step: 1,
            className: 'nlf-settings-input',
            'aria-label': t('lanAccess.port'),
            value: portText,
            disabled: applying,
            style: styles.number,
            onChange: (event) => setPortText(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                void applyPort()
              }
            },
          }),
          h(
            'button',
            { type: 'button', style: styles.versionButton, disabled: applying, onClick: () => { void applyPort() } },
            applying ? t('lanAccess.applying') : t('lanAccess.apply'),
          ),
        ),
      )
      const portHint = h('p', { style: styles.note }, t('lanAccess.portHint'))
      const portErrorNote = portError === ''
        ? null
        : h('p', { style: { ...styles.note, color: 'var(--dsw-alias-state-error-primary,#ef6464)' }, role: 'alert' }, portError)
      if (state.loading) {
        return h('div', { style: { display: 'grid', gap: '6px' } }, portRow, portHint, portErrorNote, h('p', { style: styles.note }, t('lanAccess.loading')))
      }
      const data = state.data
      let statusBlock
      if (data === null || data.ok !== true) {
        statusBlock = h('p', { style: styles.note }, t('lanAccess.failed'))
      } else if (data.enabled !== true) {
        statusBlock = h('p', { style: styles.note }, t('lanAccess.disabled'))
      } else {
        const urls = Array.isArray(data.urls)
          ? data.urls.filter((item) => item !== null && typeof item === 'object' && typeof item.url === 'string')
          : []
        const listenErrors = Array.isArray(data.errors)
          ? data.errors.filter((item) => typeof item === 'string' && item !== '')
          : []
        statusBlock = h(
          React.Fragment,
          null,
          h('p', { style: { ...styles.keyHint, margin: 0 } }, t('lanAccess.urls')),
          urls.length === 0
            ? h('p', { style: styles.note }, t('lanAccess.noAddress'))
            : h(
                'div',
                { style: { display: 'grid', gap: '4px' } },
                urls.map((item) => h('code', { key: item.url, style: { ...styles.text, wordBreak: 'break-all', fontSize: '12px' } }, item.url)),
              ),
          h('p', { style: styles.note }, t('lanAccess.hostnameHint')),
          listenErrors.length === 0
            ? null
            : h('p', { style: { ...styles.note, color: 'var(--dsw-alias-state-error-primary,#ef6464)' }, role: 'alert' }, t('lanAccess.errors') + listenErrors.join(', ')),
          h('p', { style: { ...styles.note, color: 'var(--dsw-alias-state-warning-primary,#d6a43a)' } }, t('lanAccess.warn')),
        )
      }
      return h('div', { style: { display: 'grid', gap: '6px' } }, portRow, portHint, portErrorNote, statusBlock)
    }

    function PluginConfigSection() {
      const config = useConfig()
      const [openConfig, setOpenConfig] = React.useState(null)
      React.useEffect(() => {
        const openCard = (key) => {
          if (typeof key !== 'string' || key === '') return
          setOpenConfig(key)
          const scroll = () => {
            try {
              const card = document.querySelector('[data-nlf-config-card="' + key + '"]')
              if (card !== null && typeof card.scrollIntoView === 'function') card.scrollIntoView({ block: 'nearest' })
            } catch {
              // 滚动定位失败不影响配置卡片展开。
            }
          }
          if (typeof requestAnimationFrame === 'function') requestAnimationFrame(scroll)
          else setTimeout(scroll, 0)
        }
        configCardListeners.add(openCard)
        const pending = consumePendingConfigCard()
        if (pending !== null) openCard(pending)
        return () => { configCardListeners.delete(openCard) }
      }, [])
      const setFeature = (key, value) => {
        save({ ...config, features: { ...config.features, [key]: value } })
        if (!value) setOpenConfig((current) => (current === key ? null : current))
      }
      const toggleConfig = (key) => setOpenConfig((current) => (current === key ? null : key))
      const setKey = (key, value) => save({ ...config, composerKeys: { ...config.composerKeys, [key]: value } })
      const setActive = (key, value) => save({ ...config, activeSessions: { ...config.activeSessions, [key]: value } })
      const setDashboard = (key, value) => save({ ...config, dashboard: { ...config.dashboard, [key]: value } })
      const setMemo = (key, value) => save({ ...config, memo: { ...config.memo, [key]: value } })
      return h(
        'section',
        { style: styles.section, className: 'nlf-config-page', 'aria-label': t('pluginConfig.title') },
        h('style', { key: 'nlf-settings-responsive' }, SETTINGS_RESPONSIVE_CSS),
        h(
          'div',
          { style: styles.header, className: 'nlf-config-head' },
          h(
            'div',
            { style: styles.titleRow, className: 'nlf-config-title-row' },
            h('h4', { style: styles.title }, t('pluginConfig.title')),
            h(VersionBadge, { key: 'version', config, save }),
          ),
          h('p', { style: styles.intro }, t('intro')),
        ),
        h(
          FeatureCard,
          {
            icon: 'provider',
            title: t('providerLabel.title'),
            description: t('providerLabel.desc'),
            checked: config.features.providerLabel,
            onChange: (value) => setFeature('providerLabel', value),
            expanded: openConfig === 'providerLabel',
            onToggleConfig: () => toggleConfig('providerLabel'),
          },
          h(
            'div',
            { style: styles.keyRow },
            h(
              'span',
              { style: styles.keyName },
              h('span', { style: styles.keyChip }, t('example')),
              h('span', { style: styles.keyHint }, 'DeepSeek · flash / opencode-go · flash'),
            ),
          ),
          h(OpencodeGoRefresh),
        ),
        h(
          FeatureCard,
          {
            icon: 'keys',
            title: t('composerKeys.title'),
            description: t('composerKeys.desc'),
            checked: config.features.composerKeys,
            onChange: (value) => setFeature('composerKeys', value),
            expanded: openConfig === 'composerKeys',
            onToggleConfig: () => toggleConfig('composerKeys'),
          },
          h(KeyRow, {
            keys: 'Enter',
            hint: t('key.hint.enter'),
            value: config.composerKeys.enter,
            onChange: (value) => setKey('enter', value),
          }),
          h(KeyRow, {
            keys: 'Ctrl / Cmd + Enter',
            hint: t('key.hint.ctrlEnter'),
            value: config.composerKeys.ctrlEnter,
            onChange: (value) => setKey('ctrlEnter', value),
          }),
          h(KeyRow, {
            keys: 'Shift + Enter',
            hint: t('key.hint.shiftEnter'),
            value: config.composerKeys.shiftEnter,
            onChange: (value) => setKey('shiftEnter', value),
          }),
          h(KeyRow, {
            keys: 'Alt + Enter',
            hint: t('key.hint.altEnter'),
            value: config.composerKeys.altEnter,
            onChange: (value) => setKey('altEnter', value),
          }),
        ),
        h(
          FeatureCard,
          {
            icon: 'sidebar',
            title: t('sidebarPanels.title'),
            description: t('sidebarPanels.desc'),
            checked: config.features.sidebarPanels,
            onChange: (value) => setFeature('sidebarPanels', value),
          },
        ),
        h(
          FeatureCard,
          {
            icon: 'sessions',
            title: t('activeSessions.title'),
            description: t('activeSessions.desc'),
            checked: config.features.activeSessions,
            onChange: (value) => setFeature('activeSessions', value),
            expanded: openConfig === 'activeSessions',
            onToggleConfig: () => toggleConfig('activeSessions'),
          },
          h(NumberRow, {
            label: t('activeSessions.window'),
            min: 1,
            max: 168,
            value: config.activeSessions.windowHours,
            onChange: (value) => setActive('windowHours', value),
          }),
          h(NumberRow, {
            label: t('activeSessions.fallback'),
            min: 1,
            max: 50,
            value: config.activeSessions.fallbackCount,
            onChange: (value) => setActive('fallbackCount', value),
          }),
          h(NumberRow, {
            label: t('dashboard.rows'),
            min: 1,
            max: 4,
            value: config.dashboard.rows,
            onChange: (value) => setDashboard('rows', value),
          }),
          h(NumberRow, {
            label: t('dashboard.columns'),
            min: 1,
            max: 4,
            value: config.dashboard.columns,
            onChange: (value) => setDashboard('columns', value),
          }),
          h(NumberRow, {
            label: t('dashboard.scale'),
            min: 50,
            max: 100,
            value: config.dashboard.scale,
            onChange: (value) => setDashboard('scale', value),
          }),
          h('p', { style: styles.note }, t('dashboard.note')),
          h(ToggleRow, {
            label: t('busyCompat.title'),
            description: t('busyCompat.desc'),
            checked: config.features.busyWorkspaceCompat,
            onChange: (value) => setFeature('busyWorkspaceCompat', value),
          }),
          h('p', { style: styles.note }, t('busyCompat.desc')),
        ),
        h(
          FeatureCard,
          {
            icon: 'model',
            title: t('defaultModel.title'),
            description: t('defaultModel.desc'),
            checked: config.features.defaultModel,
            onChange: (value) => setFeature('defaultModel', value),
            expanded: openConfig === 'defaultModel',
            onToggleConfig: () => toggleConfig('defaultModel'),
          },
          h(DefaultModelPicker, { config }),
        ),
        h(
          FeatureCard,
          {
            icon: 'balance',
            title: t('balanceChip.title'),
            description: t('balanceChip.desc'),
            checked: config.features.balanceChip,
            onChange: (value) => setFeature('balanceChip', value),
          },
        ),
        h(
          FeatureCard,
          {
            icon: 'machine',
            title: t('machineBadge.title'),
            description: t('machineBadge.desc'),
            checked: config.features.machineBadge,
            onChange: (value) => setFeature('machineBadge', value),
            expanded: openConfig === 'machineBadge',
            onToggleConfig: () => toggleConfig('machineBadge'),
          },
          h(MachineSettings, { config }),
        ),
        h(
          FeatureCard,
          {
            icon: 'lan',
            title: t('lanAccess.title'),
            description: t('lanAccess.desc'),
            checked: config.features.lanAccess,
            onChange: (value) => setFeature('lanAccess', value),
            expanded: openConfig === 'lanAccess',
            onToggleConfig: () => toggleConfig('lanAccess'),
          },
          h(LanAccessInfo, { config, save }),
        ),
        h(
          FeatureCard,
          {
            icon: 'frp',
            title: t('frpAccess.title'),
            description: t('frpAccess.desc'),
            checked: config.features.frpAccess,
            onChange: (value) => setFeature('frpAccess', value),
            expanded: openConfig === 'frpAccess',
            onToggleConfig: () => toggleConfig('frpAccess'),
            anchor: 'frpAccess',
          },
          h(FrpAccessInfo, { config, save }),
        ),
        h(
          FeatureCard,
          {
            icon: 'queue',
            title: t('queueDock.title'),
            description: t('queueDock.desc'),
            checked: config.features.queueDock,
            onChange: (value) => setFeature('queueDock', value),
          },
        ),
        h(
          FeatureCard,
          {
            icon: 'memo',
            title: t('memo.title'),
            description: t('memo.desc'),
            checked: config.features.memo,
            onChange: (value) => setFeature('memo', value),
            expanded: openConfig === 'memo',
            onToggleConfig: () => toggleConfig('memo'),
          },
          h(ToggleRow, {
            label: t('memo.injectLabel'),
            description: t('memo.injectDesc'),
            checked: config.memo.injectPrompt,
            onChange: (value) => setMemo('injectPrompt', value),
          }),
          h(MemoPromptBox, {
            label: t('memo.reviewPromptLabel'),
            hint: t('memo.reviewPromptHint'),
            value: config.memo.reviewPrompt,
            onChange: (value) => setMemo('reviewPrompt', value),
            fallback: memoDefaults.review,
          }),
          h(ToggleRow, {
            label: t('memo.calloutsLabel'),
            description: t('memo.calloutsDesc'),
            checked: config.memo.autoCallouts,
            onChange: (value) => setMemo('autoCallouts', value),
          }),
          h(ToggleRow, {
            label: t('memo.extractLabel'),
            description: t('memo.extractDesc'),
            checked: config.memo.autoExtract,
            onChange: (value) => setMemo('autoExtract', value),
          }),
          h(MemoModelPicker, { config }),
          h(MemoPromptBox, {
            label: t('memo.extractPromptLabel'),
            hint: t('memo.extractPromptHint'),
            value: config.memo.extractPrompt,
            onChange: (value) => setMemo('extractPrompt', value),
            fallback: memoDefaults.prompt,
          }),
          h(ToggleRow, {
            label: t('memo.autoCloseLabel'),
            description: t('memo.autoCloseDesc'),
            checked: config.memo.autoCloseDone,
            onChange: (value) => setMemo('autoCloseDone', value),
          }),
          h(MemoDoubleClickRow, { value: config.memo.doubleClick, onChange: (value) => setMemo('doubleClick', value) }),
        ),
        h(
          'div',
          { style: styles.footer },
          h('p', { style: styles.note }, t('note')),
          h(
            'button',
            { type: 'button', style: styles.reset, onClick: () => save(DEFAULTS) },
            t('reset'),
          ),
        ),
      )
    }

    /**
     * 配置区错误边界：任何子组件在渲染或 effect 中抛错时，只让这一块显示提示，
     * 不会把整个配置区拖成白屏；同时把错误摘要显示出来并打到控制台，便于反馈。
     */
    class SettingsErrorBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { failed: false, message: '' }
      }

      static getDerivedStateFromError(error) {
        const message = error !== null && error !== undefined && typeof error.message === 'string' ? error.message : String(error)
        return { failed: true, message }
      }

      componentDidCatch(error, info) {
        try {
          console.error('[nevstop-lab-flavor] settings section failed:', error, info !== null && info !== undefined ? info.componentStack : '')
        } catch {
          // 控制台不可用时忽略。
        }
      }

      render() {
        if (this.state.failed) {
          return h(
            'section',
            { style: styles.section },
            h('p', { style: styles.note }, t('settingsFailed')),
            h('p', { style: styles.note, title: this.state.message }, this.state.message),
          )
        }
        return this.props.children
      }
    }

    function PluginConfigSectionSafe(props) {
      return h(SettingsErrorBoundary, null, h(PluginConfigSection, props))
    }

    function FrpAccessInfo(props) {
      const { config, save } = props
      const cfg = (config && config.frpAccess) || DEFAULTS.frpAccess
      const initialForm = {
        serverAddr: cfg.serverAddr || '',
        serverPort: String(cfg.serverPort || 443),
        publicHost: cfg.publicHost || '',
        name: cfg.name || '',
        serverName: cfg.serverName || '',
        caFile: cfg.caFile || '',
        certFile: cfg.certFile || '',
        keyFile: cfg.keyFile || '',
        frpcPath: cfg.frpcPath || '',
      }
      const [form, setForm] = React.useState(initialForm)
      const [username, setUsername] = React.useState('')
      const [password, setPassword] = React.useState('')
      const [token, setToken] = React.useState('')
      const [busy, setBusy] = React.useState('')
      const [message, setMessage] = React.useState({ text: '', error: false })
      const [state, setState] = React.useState({ loading: true, data: null })
      const usernameTouched = React.useRef(false)
      const aliveRef = React.useRef(true)

      React.useEffect(() => {
        aliveRef.current = true
        return () => { aliveRef.current = false }
      }, [])

      const refresh = React.useCallback(() => {
        fetch(FRP_STATUS_URL, { cache: 'no-store', headers: { accept: 'application/json' } })
          .then((response) => response.json())
          .then((data) => {
            if (!aliveRef.current) return
            const value = data !== null && typeof data === 'object' ? data : null
            setState({ loading: false, data: value })
            if (value && !usernameTouched.current && typeof value.username === 'string') {
              setUsername(value.username)
            }
          })
          .catch(() => {
            if (aliveRef.current) setState({ loading: false, data: null })
          })
      }, [])

      React.useEffect(() => {
        refresh()
        const timer = setInterval(refresh, 4000)
        return () => clearInterval(timer)
      }, [refresh])

      React.useEffect(() => {
        setForm({
          serverAddr: cfg.serverAddr || '',
          serverPort: String(cfg.serverPort || 443),
          publicHost: cfg.publicHost || '',
          name: cfg.name || '',
          serverName: cfg.serverName || '',
          caFile: cfg.caFile || '',
          certFile: cfg.certFile || '',
          keyFile: cfg.keyFile || '',
          frpcPath: cfg.frpcPath || '',
        })
      }, [cfg.serverAddr, cfg.serverPort, cfg.publicHost, cfg.name, cfg.serverName, cfg.caFile, cfg.certFile, cfg.keyFile, cfg.frpcPath])

      const setField = (key, value) => {
        setForm((current) => ({ ...current, [key]: value }))
        setMessage({ text: '', error: false })
      }
      const normalizeFrpName = (value) => {
        let name = String(value || '').trim().toLowerCase().replace(/^\/+|\/+$/g, '')
        if (name.startsWith('dsh/')) name = name.slice(4)
        return name
      }
      const validateFrpName = (name) => name !== '' && name.length <= 64 && !name.includes('/') && !name.includes('..') && /^[a-z0-9][a-z0-9_-]*$/.test(name)

      const apply = async () => {
        setMessage({ text: '', error: false })
        const port = Number(form.serverPort)
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
          setMessage({ text: t('frpAccess.portInvalid'), error: true })
          return
        }
        const name = normalizeFrpName(form.name)
        if (!validateFrpName(name)) {
          setMessage({ text: t('frpAccess.nameInvalid'), error: true })
          return
        }
        if (password !== '' && password.length < 8) {
          setMessage({ text: t('frpAccess.passwordInvalid'), error: true })
          return
        }
        setBusy('save')
        let saved = false
        try {
          saved = await save({
            ...config,
            frpAccess: {
              ...(config.frpAccess || {}),
              serverAddr: form.serverAddr.trim().toLowerCase(),
              serverPort: port,
              publicHost: form.publicHost.trim().toLowerCase(),
              name,
              serverName: form.serverName.trim().toLowerCase(),
              caFile: form.caFile.trim(),
              certFile: form.certFile.trim(),
              keyFile: form.keyFile.trim(),
              frpcPath: form.frpcPath.trim(),
            },
          })
        } catch {
          saved = false
        }
        if (!saved) {
          setBusy('')
          setMessage({ text: t('frpAccess.saveFailed'), error: true })
          return
        }
        try {
          const response = await fetch(FRP_CREDENTIALS_URL, {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ username: username.trim(), password, token }),
          })
          const body = await response.json().catch(() => null)
          if (!response.ok || body === null || body.ok !== true) {
            const detail = body && typeof body.error === 'string' ? ' (' + body.error + ')' : ''
            setMessage({ text: t('frpAccess.saveFailed') + detail, error: true })
            setBusy('')
            refresh()
            return
          }
          setPassword('')
          setToken('')
          if (typeof body.username === 'string') {
            usernameTouched.current = true
            setUsername(body.username)
          }
          setState({ loading: false, data: body })
          setMessage({ text: t('frpAccess.saved'), error: false })
        } catch {
          setMessage({ text: t('frpAccess.saveFailed'), error: true })
        }
        setBusy('')
      }

      const reconnect = async () => {
        setBusy('restart')
        setMessage({ text: '', error: false })
        try {
          const response = await fetch(FRP_RESTART_URL, {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: '{}',
          })
          const body = await response.json().catch(() => null)
          if (!response.ok || body === null || body.ok !== true) throw new Error('restart failed')
          setState({ loading: false, data: body })
        } catch {
          setMessage({ text: t('frpAccess.restartFailed'), error: true })
        }
        setBusy('')
      }

      const inputStyle = {
        width: '100%',
        maxWidth: '420px',
        boxSizing: 'border-box',
        padding: '6px 9px',
        border: `1px solid ${T.borderL2}`,
        borderRadius: '6px',
        background: T.layer2,
        color: T.labelPrimary,
        fontSize: '12px',
      }
      const row = (label, input, hint) => h(
        'div',
        { style: { display: 'grid', gap: '4px', minWidth: 0 } },
        h('label', { style: { ...styles.keyHint, color: T.labelSecondary } }, label),
        input,
        hint ? h('p', { style: { ...styles.note, margin: 0 } }, hint) : null,
      )
      const groupTitle = (text) => h('p', { style: { ...styles.keyHint, margin: '6px 0 0', color: T.labelSecondary, fontWeight: 600 } }, text)
      const data = state.data
      const query = { usernameConfigured: data && data.loginConfigured === true, tokenConfigured: data && data.tokenConfigured === true }
      const passwordPlaceholder = query.usernameConfigured ? t('frpAccess.passwordConfigured') : t('frpAccess.passwordMissing')
      const tokenPlaceholder = query.tokenConfigured ? t('frpAccess.tokenConfigured') : t('frpAccess.tokenMissing')

      const connectionRows = [
        row(t('frpAccess.serverAddr'), h('input', {
          type: 'text', className: 'nlf-settings-input', style: inputStyle, value: form.serverAddr,
          placeholder: 'frp.example.com', spellCheck: false, autoCapitalize: 'off', autoCorrect: 'off',
          disabled: busy !== '', 'aria-label': t('frpAccess.serverAddr'),
          onChange: (event) => setField('serverAddr', event.target.value),
        }), t('frpAccess.serverAddrHint')),
        row(t('frpAccess.serverPort'), h('input', {
          type: 'number', min: 1, max: 65535, step: 1, className: 'nlf-settings-input', style: { ...inputStyle, maxWidth: '140px' }, value: form.serverPort,
          disabled: busy !== '', 'aria-label': t('frpAccess.serverPort'),
          onChange: (event) => setField('serverPort', event.target.value),
        })),
        row(t('frpAccess.publicHost'), h('input', {
          type: 'text', className: 'nlf-settings-input', style: inputStyle, value: form.publicHost,
          placeholder: 'www.example.com', spellCheck: false, autoCapitalize: 'off', autoCorrect: 'off',
          disabled: busy !== '', 'aria-label': t('frpAccess.publicHost'),
          onChange: (event) => setField('publicHost', event.target.value),
        }), t('frpAccess.publicHostHint')),
        row(t('frpAccess.name'), h('div', {
          style: { display: 'flex', alignItems: 'center', gap: '6px', maxWidth: '420px' },
        },
          h('span', { style: { ...styles.keyHint, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' } }, '/dsh/'),
          h('input', {
            type: 'text', className: 'nlf-settings-input', style: { ...inputStyle, maxWidth: 'none', flex: '1 1 auto', minWidth: 0 }, value: form.name,
            placeholder: 'office', spellCheck: false, autoCapitalize: 'off', autoCorrect: 'off',
            disabled: busy !== '', 'aria-label': t('frpAccess.name'),
            onChange: (event) => setField('name', event.target.value),
          }),
          h('span', { style: { ...styles.keyHint, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' } }, '/'),
        ), t('frpAccess.nameHint')),
      ]
      const credentialRows = [
        row(t('frpAccess.username'), h('input', {
          type: 'text', className: 'nlf-settings-input', style: inputStyle, value: username,
          autoComplete: 'username', spellCheck: false, autoCapitalize: 'off', autoCorrect: 'off',
          disabled: busy !== '', 'aria-label': t('frpAccess.username'),
          onChange: (event) => {
            usernameTouched.current = true
            setUsername(event.target.value)
            setMessage({ text: '', error: false })
          },
        })),
        row(t('frpAccess.password'), h('input', {
          type: 'password', className: 'nlf-settings-input', style: inputStyle, value: password,
          placeholder: passwordPlaceholder, autoComplete: 'new-password',
          disabled: busy !== '', 'aria-label': t('frpAccess.password'),
          onChange: (event) => { setPassword(event.target.value); setMessage({ text: '', error: false }) },
        })),
        row(t('frpAccess.token'), h('input', {
          type: 'password', className: 'nlf-settings-input', style: inputStyle, value: token,
          placeholder: tokenPlaceholder, autoComplete: 'off',
          disabled: busy !== '', 'aria-label': t('frpAccess.token'),
          onChange: (event) => { setToken(event.target.value); setMessage({ text: '', error: false }) },
        })),
      ]
      const certRows = [
        row(t('frpAccess.caFile'), h('input', {
          type: 'text', className: 'nlf-settings-input', style: inputStyle, value: form.caFile,
          placeholder: '/path/to/ca.pem', spellCheck: false,
          disabled: busy !== '', 'aria-label': t('frpAccess.caFile'),
          onChange: (event) => setField('caFile', event.target.value),
        })),
        row(t('frpAccess.serverName'), h('input', {
          type: 'text', className: 'nlf-settings-input', style: inputStyle, value: form.serverName,
          placeholder: 'frp.example.com', spellCheck: false,
          disabled: busy !== '', 'aria-label': t('frpAccess.serverName'),
          onChange: (event) => setField('serverName', event.target.value),
        }), t('frpAccess.serverNameHint')),
        row(t('frpAccess.certFile'), h('input', {
          type: 'text', className: 'nlf-settings-input', style: inputStyle, value: form.certFile,
          placeholder: '/path/to/client.crt', spellCheck: false,
          disabled: busy !== '', 'aria-label': t('frpAccess.certFile'),
          onChange: (event) => setField('certFile', event.target.value),
        })),
        row(t('frpAccess.keyFile'), h('input', {
          type: 'text', className: 'nlf-settings-input', style: inputStyle, value: form.keyFile,
          placeholder: '/path/to/client.key', spellCheck: false,
          disabled: busy !== '', 'aria-label': t('frpAccess.keyFile'),
          onChange: (event) => setField('keyFile', event.target.value),
        })),
        row(t('frpAccess.frpcPath'), h('input', {
          type: 'text', className: 'nlf-settings-input', style: inputStyle, value: form.frpcPath,
          placeholder: t('frpAccess.frpcPathHint'), spellCheck: false,
          disabled: busy !== '', 'aria-label': t('frpAccess.frpcPath'),
          onChange: (event) => setField('frpcPath', event.target.value),
        }), t('frpAccess.frpcPathHint')),
      ]

      let statusBlock
      if (state.loading) {
        statusBlock = h('p', { style: styles.note }, t('frpAccess.loading'))
      } else if (data === null || data.ok !== true) {
        statusBlock = h('p', { style: styles.note }, t('frpAccess.failed'))
      } else if (data.enabled !== true) {
        statusBlock = h('p', { style: styles.note }, t('frpAccess.disabled'))
      } else {
        const stateKey = typeof data.state === 'string' ? data.state : 'waiting'
        const stateColor = stateKey === 'connected'
          ? 'var(--dsw-alias-state-success-primary,#67c58a)'
          : (stateKey === 'error' ? 'var(--dsw-alias-state-error-primary,#ef6464)' : T.labelSecondary)
        const missing = Array.isArray(data.missing) ? data.missing.filter((item) => typeof item === 'string') : []
        const missingText = missing.map((code) => {
          const key = 'frpAccess.missing.' + code
          const value = t(key)
          return value === key ? code : value
        }).join(', ')
        const publicUrl = typeof data.publicUrl === 'string' ? data.publicUrl : ''
        const errorText = data.lastError === '' || data.lastError === undefined || data.lastError === null
          ? ''
          : String(data.lastError) + (typeof data.errorDetail === 'string' && data.errorDetail !== '' ? ' — ' + data.errorDetail : '')
        statusBlock = h(
          React.Fragment,
          null,
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
            h('span', { style: { fontSize: '12px', color: T.labelSecondary } }, t('frpAccess.statusTitle')),
            h('span', {
              style: {
                padding: '2px 8px',
                borderRadius: '999px',
                border: `1px solid ${T.borderL2}`,
                background: T.layer2,
                color: stateColor,
                fontSize: '12px',
              },
            }, t('frpAccess.state.' + stateKey)),
          ),
          publicUrl === ''
            ? null
            : h(
                'div',
                { style: { display: 'grid', gap: '2px' } },
                h('span', { style: styles.keyHint }, t('frpAccess.urlLabel')),
                h('a', {
                  href: publicUrl,
                  target: '_blank',
                  rel: 'noreferrer',
                  style: { fontSize: '12px', wordBreak: 'break-all', color: T.brand },
                }, publicUrl),
              ),
          missing.length > 0
            ? h('p', { style: { ...styles.note, color: 'var(--dsw-alias-state-warning-primary,#d6a43a)' } }, t('frpAccess.missing').replace('{items}', missingText))
            : null,
          errorText === ''
            ? null
            : h('p', { style: { ...styles.note, color: 'var(--dsw-alias-state-error-primary,#ef6464)' }, role: 'alert' }, t('frpAccess.lastError').replace('{error}', errorText)),
          h('p', { style: styles.note }, [
            t('frpAccess.frpcVersion').replace('{version}', typeof data.frpcVersion === 'string' ? data.frpcVersion : '—'),
            data.localPort ? ' · ' + t('frpAccess.localPort').replace('{port}', String(data.localPort)) : '',
          ].join('')),
          h('p', { style: styles.note }, t('frpAccess.securityNote')),
        )
      }

      return h(
        'div',
        { style: { display: 'grid', gap: '8px' } },
        groupTitle(t('frpAccess.statusTitle')),
        statusBlock,
        groupTitle(t('frpAccess.credentialsTitle')),
        ...credentialRows,
        ...connectionRows,
        groupTitle(t('frpAccess.certTitle')),
        h('p', { style: { ...styles.note, margin: 0 } }, t('frpAccess.certHint')),
        ...certRows,
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginTop: '4px' } },
          h(
            'button',
            { type: 'button', style: styles.versionButton, disabled: busy !== '', onClick: () => { void apply() } },
            busy === 'save' ? t('frpAccess.saving') : t('frpAccess.save'),
          ),
          h(
            'button',
            {
              type: 'button',
              style: styles.versionButton,
              disabled: busy !== '' || data === null || data.enabled !== true,
              onClick: () => { void reconnect() },
            },
            busy === 'restart' ? t('frpAccess.restarting') : t('frpAccess.restart'),
          ),
        ),
        message.text === ''
          ? null
          : h('p', {
              style: { ...styles.note, color: message.error ? 'var(--dsw-alias-state-error-primary,#ef6464)' : 'var(--dsw-alias-state-success-primary,#67c58a)' },
              role: message.error ? 'alert' : 'status',
            }, message.text),
      )
    }

    // ---------- balance ring (imported from dsh-balance-chip, MIT) ----------
    function balanceChipPlugin(require, isEnabled) {
  const react = require('react')
  const { jsx: h, jsxs } = require('react/jsx-runtime')
  const { Tooltip } = require('@deepseek-ai/dsh-client-ui-primitives')
  const { createPortal } = require('react-dom')
  const NS = 'dsh-nevstop-lab-flavor-balance'
  const CSS = '.dbc_root{position:relative;display:flex;align-items:center}.dbc_trigger{appearance:none;display:grid;place-items:center;width:28px;height:28px;padding:0;border:0;border-radius:50%;background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer}.dbc_trigger:hover{background:var(--dsw-alias-interactive-bg-hover)}.dbc_trigger:focus-visible,.dbc_refresh:focus-visible{outline:2px solid var(--dsw-focus-ring-color,#60a5fa);outline-offset:2px}.dbc_ring{width:20px;height:20px;overflow:visible}.dbc_track{stroke:var(--dsw-alias-border-l3,#555)}.dbc_fill{transition:stroke-dashoffset .25s,stroke .25s;transform:rotate(-90deg);transform-origin:center}.dbc_panel{position:absolute;bottom:calc(100% + 9px);right:0;z-index:1000;width:min(360px,calc(100vw - 32px));box-sizing:border-box;padding:16px;border:1px solid var(--dsw-alias-border-l3,#454545);border-radius:14px;background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-base,#303033));color:var(--dsw-alias-label-primary,#eee);box-shadow:0 8px 32px #0004;font-family:var(--dsw-font-family);font-size:12px;line-height:20px}.dbc_heading{display:flex;justify-content:space-between;align-items:center;gap:12px;font-weight:600}.dbc_provider{color:var(--dsw-alias-label-secondary,#bbb);overflow-wrap:anywhere;margin:4px 0 12px}.dbc_amount{font-size:26px;line-height:34px;font-weight:600;font-variant-numeric:tabular-nums;margin:3px 0 10px}.dbc_row{display:flex;justify-content:space-between;gap:12px;font-variant-numeric:tabular-nums}.dbc_foot{color:var(--dsw-alias-label-tertiary,#999);font-size:11px;margin-top:12px}.dbc_refresh{border:0;border-radius:6px;padding:3px 7px;background:var(--dsw-alias-interactive-bg-hover,#444);color:inherit;cursor:pointer;font:inherit}.dbc_refresh:disabled{opacity:.5;cursor:wait}.dbc_tip{font-size:12px;white-space:pre-line}.dbc_status{color:var(--dsw-alias-label-secondary,#bbb)}.dbc_cfg{border-top:1px solid var(--dsw-alias-border-l3,#454545);margin-top:12px;padding-top:10px;display:grid;gap:8px}.dbc_input{width:96px;box-sizing:border-box;border:1px solid var(--dsw-alias-border-l3,#454545);border-radius:6px;background:transparent;color:inherit;font:inherit;padding:3px 6px}.dbc_input:focus-visible{outline:2px solid var(--dsw-focus-ring-color,#60a5fa);outline-offset:1px}.dbc_cfgbtns{display:flex;gap:8px;align-items:center;justify-content:flex-end}.dbc_btn{border:0;border-radius:6px;padding:3px 8px;background:var(--dsw-alias-interactive-bg-hover,#444);color:inherit;cursor:pointer;font:inherit}.dbc_actions{display:flex;align-items:center;gap:6px}.dbc_gear{appearance:none;display:grid;place-items:center;width:22px;height:22px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,#bbb);cursor:pointer}.dbc_gear:hover{background:var(--dsw-alias-interactive-bg-hover,#444)}.dbc_gear:focus-visible{outline:2px solid var(--dsw-focus-ring-color,#60a5fa);outline-offset:2px}.dbc_gear[aria-expanded="true"]{background:var(--dsw-alias-interactive-bg-hover,#444);color:var(--dsw-alias-label-primary,#eee)}.dbc_hero{display:flex;align-items:center;gap:14px;margin:2px 0 12px}.dbc_ringLg{width:clamp(52px,34%,88px);height:auto;aspect-ratio:1;flex:0 1 auto;min-width:0}.dbc_legend{display:grid;gap:6px;flex:1;min-width:0}.dbc_legendRow{display:flex;align-items:center;gap:6px;font-size:12px;font-variant-numeric:tabular-nums;min-width:0}.dbc_swatch{width:7px;height:7px;border-radius:50%;flex:none}.dbc_legendLabel{color:var(--dsw-alias-label-secondary,#bbb);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.dbc_legendValue{font-weight:600;margin-left:auto;flex:none}.dbc_legendReset{color:var(--dsw-alias-label-tertiary,#999);font-size:11px;white-space:nowrap;flex:none}.dbc_heroStats{display:flex;flex-direction:column;justify-content:center;gap:2px;flex:1;min-width:0}.dbc_heroStats .dbc_amount{margin:0}.dbc_heroRows{display:grid;gap:2px;margin-top:4px}'
  function styles() {
    const GO_CSS = [
      '.dbc_go{margin:2px 0 12px;padding-top:10px;border-top:1px solid var(--dsw-alias-border-l3,#454545);display:grid;gap:6px}',
      '.dbc_goTitle{font-weight:600;color:var(--dsw-alias-label-secondary,#bbb)}',
      '.dbc_goGrid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px 12px;font-variant-numeric:tabular-nums}',
      '.dbc_priceCell{display:flex;justify-content:space-between;gap:8px;min-width:0}',
      '.dbc_priceLabel{color:var(--dsw-alias-label-tertiary,#999)}',
      '.dbc_priceValue{font-weight:600;white-space:nowrap}',
      '.dbc_goFree{font-weight:600;color:var(--dsw-alias-state-success-primary,#67c58a)}',
      '.dbc_goAllowance{color:var(--dsw-alias-label-secondary,#bbb);font-size:12px}',
    ].join('')
    if (typeof document === 'undefined') return () => {}
    const previous = document.querySelector('style[data-plugin-css="' + NS + '"]')
    const tag = document.createElement('style')
    tag.dataset.pluginCss = NS
    tag.textContent = CSS + GO_CSS
    previous?.remove()
    document.head.appendChild(tag)
    return () => tag.remove()
  }
  function formatAmount(raw) {
    const value = Number(raw)
    if (!Number.isFinite(value)) return '—'
    // Truncate decimal text before converting: 0.29 * 100 can be 28.999999999999996.
    const decimal = String(raw).trim().match(/^(-?)(\d+)(?:\.(\d*))?$/)
    const truncated = decimal ? Number(decimal[1] + decimal[2] + '.' + (decimal[3] ?? '').slice(0, 2)) : Math.trunc(value * 100) / 100
    return truncated.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  }
  function formatRate(value) {
    if (value === null || value === undefined) return '—'
    const number = Number(value)
    if (!Number.isFinite(number) || number < 0) return '—'
    return '$' + String(Number(number.toFixed(6)))
  }
  function formatAllowance(value) {
    const number = Number(value)
    if (!Number.isFinite(number) || number <= 0) return ''
    return '$' + String(Number(number.toFixed(2)))
  }
  // Reference amounts live on the host; the panel edits them.
  const CONFIG_PATH = pluginRoute('__dsh-nevstop-lab-flavor/balance-config')
  const REFERENCE_KEYS = { CNY: 'referenceCny', USD: 'referenceUsd' }
  const REFERENCE_DEFAULTS = { referenceCny: 50, referenceUsd: 10 }
  function referenceOf(config, currency) {
    const key = REFERENCE_KEYS[currency]
    if (!key) return null
    const value = Number(config?.[key])
    return Number.isFinite(value) && value > 0 ? value : REFERENCE_DEFAULTS[key]
  }
  // Three concentric rings, each covering 100% of the reference (300% in total).
  const RINGS = [8.4, 5.6, 2.8]
  const RING_OPACITY = [1, 0.72, 0.5]
  function ringFractions(value, reference) {
    if (!Number.isFinite(value) || !Number.isFinite(reference) || reference <= 0) return null
    const ratio = Math.max(0, value / reference)
    return RINGS.map((_, index) => Math.max(0, Math.min(1, ratio - index)))
  }
  // Inner rings only appear once they hold something; an empty one stays hidden.
  function ringVisible(index, fill) {
    return index === 0 || (fill !== null && fill > 0)
  }
  // Usage percentages are floored so the number and the ring agree, and 99.x% never looks like 100%.
  function usagePercent(row) {
    const value = Number(row.total)
    return Number.isFinite(value) ? Math.max(0, Math.min(100, Math.floor(value))) : 0
  }
  function usageFractions(wallets) {
    return wallets.map(row => usagePercent(row) / 100)
  }
  // Ring colour tiers by the displayed percentage: ≥40% green, ≥10% yellow, <10% red.
  const RING_COLORS = { green: '#67c58a', yellow: '#f2b84b', red: '#ef6464' }
  function ringHealth(percent) {
    return percent >= 40 ? RING_COLORS.green : percent >= 10 ? RING_COLORS.yellow : RING_COLORS.red
  }
  function resetText(iso) {
    const date = new Date(iso)
    if (Number.isNaN(date.getTime())) return ''
    const sameDay = date.toDateString() === new Date().toDateString()
    return sameDay
      ? date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
      : date.toLocaleString(undefined, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
  }
  function money(row) { return ({ CNY: '¥ ', USD: '$ ', CREDIT: '' }[row.currency] ?? row.currency + ' ') + formatAmount(row.total) + (row.currency === 'CREDIT' ? t('ring.creditUnit') : '') }
  function decorate(wallets) { return (Array.isArray(wallets) ? wallets : []).map(row => ({ currency: row.currency, total: String(row.balance) })).filter(row => row.total.trim() !== '' && Number.isFinite(Number(row.total))) }
  function clockText(at) { return new Date(at).toLocaleTimeString() }
  function createBalanceStore(ctx) {
      const IDLE = { state: 'idle' }
      let snapshot = { status: 'starting', attempt: null, remote: false, waiting: true, read: IDLE }
      let revision = 0
      let reading = null
      const listeners = new Set()
      /** When this store began looking for the account namespace. */
      const lookedAt = Date.now()
      /** How long "still looking" is reported as an attempt rather than an absence. */
      const REACHABLE_WINDOW_MS = 20_000

      const publish = (next) => {
        snapshot = next
        for (const listener of listeners) listener()
      }

      /** Update only the connection half of the snapshot. */
      const publishConnection = (patch) => {
        publish({ ...snapshot, ...patch })
      }

      /** Optional services must be resolved individually through Cordis's public lookup. */
      const accountServices = () => {
        const remote = ctx.get('remote')
        const api = ctx.get('remote.account')
        return typeof remote?.$stream === 'function'
          && typeof api?.getBalance === 'function'
          && typeof api?.watch === 'function'
          ? { remote, api }
          : null
      }

      const clientMetadata = () => ({
        version: '0.2.0-rc.2',
        locale: ctx.locale.getSnapshot().active,
        timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60,
      })

      /** Read the wallet summary once; concurrent callers share the in-flight read. */
      const read = () => {
        if (reading !== null) return reading
        if (snapshot.status !== 'credential-stored') return Promise.resolve()
        const services = accountServices()
        if (services === null) {
          publish({ ...snapshot, read: { state: 'failed', reason: 'no-account-service' } })
          return Promise.resolve()
        }
        const generation = revision
        const keeping = snapshot.read.state === 'ready' ? snapshot.read : { state: 'reading' }
        publish({ ...snapshot, read: keeping })
        const request = (async () => {
          const failed = (reason) => publish({ ...snapshot, read: snapshot.read.state === 'ready' ? { ...snapshot.read, stale: true, failure: reason } : { state: 'failed', reason } })
          try {
            const result = await services.api.getBalance(clientMetadata())
            if (generation !== revision) return
            if (result === null || typeof result !== 'object' || result.ok !== true) {
              failed('remote')
              return
            }
            // A null value means the host has no signed-in wallet to report.
            if (result.value === null) {
              publish({ ...snapshot, read: { state: 'signed-out', at: Date.now() } })
              return
            }
            const value = result.value ?? {}
            publish({
              ...snapshot,
              read: {
                state: 'ready',
                wallets: decorate(value.value),
                bonusWallets: decorate(value.bonusWallets),
                at: Date.now(),
              },
            })
          } catch {
            if (generation === revision) failed('threw')
          }
        })()
        reading = request
        const settle = () => { if (reading === request) reading = null }
        request.then(settle, settle)
        return request
      }

      /** Account frames: 0.2.2-rc.3 wraps them as { type, state }; older 0.2.x releases send the state itself. */
      const accountState = (update) => {
        const value = update !== null && typeof update === 'object' ? update : {}
        const nested = value.state !== null && typeof value.state === 'object' ? value.state : null
        return nested !== null ? nested : value
      }

      /** Fold one account-state frame in and re-read whenever the credential can have changed. */
      const applyState = (update) => {
        const view = accountState(update)
        const status = typeof view?.status === 'string' ? view.status : 'unknown'
        const previous = snapshot
        const signedInBefore = previous.status === 'credential-stored'
        const signedIn = status === 'credential-stored'
        if (!signedIn) { revision++; reading = null }
        publish({
          status,
          attempt: view?.attempt ?? null,
          remote: true,
          read: signedIn && signedInBefore ? previous.read : IDLE,
        })
        if (signedIn) void read()
      }

      /**
       * Own the account stream for this store's lifetime, waiting for the
       * namespace to appear and reconnecting if a stream instance ends.
       *
       * @returns disposer that stops the provider loop and the active stream.
       */
      const start = () => {
        let disposed = false
        let retryTimer = null
        let attempt = 0
        let everConnected = false
        let activeStream = null

        /** The retry cadence: quick while the page is still composing, then gentle. */
        const retryDelay = () => Math.min(500 * 2 ** Math.min(attempt, 5), 15_000)

        /** True while "no account API yet" should read as an attempt, not an absence. */
        const stillTrying = () => !everConnected && Date.now() - lookedAt < REACHABLE_WINDOW_MS

        const run = () => {
          if (disposed) return
          const services = accountServices()
          if (services === null) {
            publishConnection({ remote: false, waiting: stillTrying() })
            attempt += 1
            retryTimer = setTimeout(run, retryDelay())
            return
          }
          attempt = 0
          everConnected = true
          publishConnection({ remote: true, waiting: false })

          let stream = null
          const receive = async () => {
            try {
              for await (const frame of stream) {
                if (disposed) return
                applyState(frame.value)
                frame.accept()
              }
            } catch {
              /* the reconnect below owns the recovery */
            }
            if (activeStream === stream) activeStream = null
            if (disposed) return
            // The stream is over (or its opener threw). Wait, then take a fresh
            // one: a host-side reconnect must not leave a dead chip.
            publishConnection({ remote: false, waiting: true })
            if (retryTimer !== null) clearTimeout(retryTimer)
            retryTimer = setTimeout(run, retryDelay())
          }

          try {
            // The opener is invoked by the stream, so a throwing `watch()` lands
            // in `receive`'s catch instead of escaping the owning effect.
            stream = services.remote.$stream({
              name: NS,
              open: (signal) => services.api.watch(signal),
              ended: () => new Error('dsh-nevstop-lab-flavor: account stream ended'),
            })
            activeStream = stream
            void receive()
          } catch {
            publishConnection({ remote: false, waiting: true })
            retryTimer = setTimeout(run, retryDelay())
          }
        }

        run()

        // Safety net for a composition whose account stream stays silent.
        const poll = setInterval(() => {
          if (snapshot.status === 'credential-stored') void read()
        }, 60_000)

        return () => {
          disposed = true
          revision++
          clearInterval(poll)
          if (retryTimer !== null) clearTimeout(retryTimer)
          const stream = activeStream
          activeStream = null
          return stream?.dispose()
        }
      }

      return {
        subscribe(listener) {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        getSnapshot() {
          return snapshot
        },
        start,
        reread: read,
      }
    }

  // Handwritten strict JSON codecs for the installed Harness 0.2 Typert factory contract.
function parseProvider(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(value)) throw new TypeError('Invalid provider')
  return value
}
function parseView(value) {
  const states = ['ready', 'unsupported', 'unconfigured', 'permission', 'malformed', 'failed', 'timeout']
  if (!value || !states.includes(value.state) || !Number.isFinite(value.at) || !Array.isArray(value.wallets)) throw new TypeError('Invalid balance view')
  const wallets = value.wallets.map(row => {
    if (!row || typeof row.currency !== 'string' || !/^[A-Z]{3,12}$/.test(row.currency) || typeof row.total !== 'string' || row.total.trim() === '' || !Number.isFinite(Number(row.total))) throw new TypeError('Invalid wallet')
    const result = { currency: row.currency, total: row.total }
    for (const key of ['paid', 'bonus']) if (row[key] !== undefined) {
      if (typeof row[key] !== 'string' || row[key].trim() === '' || !Number.isFinite(Number(row[key]))) throw new TypeError('Invalid wallet breakdown')
      result[key] = row[key]
    }
    for (const key of ['label', 'resetAt']) if (row[key] !== undefined) {
      if (typeof row[key] !== 'string' || row[key].trim() === '') throw new TypeError('Invalid wallet label')
      result[key] = row[key]
    }
    return result
  })
  if (value.state === 'ready' && wallets.length === 0) throw new TypeError('Empty balance')
  const result = { state: value.state, wallets, at: value.at }
  if (value.kind !== undefined) {
    if (!['balance', 'key-limit', 'quota-units', 'usage-percent'].includes(value.kind)) throw new TypeError('Invalid balance kind')
    result.kind = value.kind
  }
  return result
}
function contribution() {
  return { package: 'dsh-nevstop-lab-flavor', descriptors: [{
    id: 'dsh-nevstop-lab-flavor#balanceRing/get', service: 'balanceRing', namespace: 'balanceRing', method: 'get',
    invocation: { kind: 'direct' },
    parameters: [{ name: 'provider', wire: 'provider', source: 'json', codec: { mode: 'strict', typeSymbol: 'dsh-nevstop-lab-flavor#Provider', create: () => ({ parse: parseProvider }) } }],
    result: { mode: 'strict', typeSymbol: 'dsh-nevstop-lab-flavor#View', create: () => ({ parse: parseView }), decode: parseView, encode: parseView },
  }] }
}

  /** Per-composer model subscription; a previous provider's reply never wins a model switch. */
  function createProviderStore(ctx, sessionId, account) {
    let snapshot = { provider: null, model: null, state: 'connecting', wallets: [], refreshing: false }
    let revision = 0, reading = null, selectionKey = null, unsubscribeDirectory = null, directory = null, stopAccount = null
    let disposed = false, retry = null, poll = null
    const listeners = new Set()
    const publish = next => { snapshot = next; for (const fn of listeners) fn() }
    const read = () => {
      if (disposed || !snapshot.provider) return Promise.resolve()
      if (reading) return reading
      if (snapshot.provider === 'deepseek-account') return account.getSnapshot().status === 'credential-stored' ? account.reread() : Promise.resolve()
      const api = ctx.get('remote.balanceRing')
      if (!api?.get) { publish({ ...snapshot, state: 'connecting' }); return Promise.resolve() }
      const generation = revision
      const provider = snapshot.provider
      publish({ ...snapshot, refreshing: true })
      const operation = (async () => {
        try {
          const result = await api.get(provider)
          if (disposed || generation !== revision) return
          const view = result?.ok === true ? parseView(result.value) : { state: 'failed', wallets: [], at: Date.now() }
          // Preserve only this provider's last successful value; label a failed refresh explicitly.
          publish(view.state !== 'ready' && snapshot.wallets.length ? { ...snapshot, refreshing: false, stale: true, failure: view.state } : { ...snapshot, ...view, refreshing: false, stale: false, failure: null })
        } catch {
          if (!disposed && generation === revision) publish({ ...snapshot, state: snapshot.wallets.length ? 'ready' : 'failed', stale: snapshot.wallets.length > 0, failure: 'failed', refreshing: false })
        }
      })()
      reading = operation
      operation.finally(() => { if (reading === operation) reading = null })
      return operation
    }
    const accountChanged = () => {
      if (disposed || snapshot.provider !== 'deepseek-account') return
      const current = account.getSnapshot()
      const readState = current.read
      // 'unknown' means no state frame arrived yet (or the host renamed the field): keep waiting instead of claiming signed out.
      const state = !current.remote
        ? (current.waiting ? 'connecting' : 'unavailable')
        : current.status === 'signed-out'
          ? 'signed-out'
          : current.status !== 'credential-stored'
            ? 'connecting'
            : readState.state === 'ready' && readState.wallets.length
              ? 'ready'
              : readState.state === 'signed-out'
                ? 'signed-out'
                : readState.state === 'failed' || readState.state === 'ready'
                  ? 'failed'
                  : 'loading'
      const wallets = state === 'ready' ? readState.wallets.map(row => ({ ...row, paid: row.total, bonus: readState.bonusWallets.find(b => b.currency === row.currency)?.total ?? '0', total: String(Number(row.total) + Number(readState.bonusWallets.find(b => b.currency === row.currency)?.total ?? 0)) })) : []
      publish({ ...snapshot, state, wallets, kind: 'balance', at: readState.at, refreshing: false, stale: readState.stale === true, failure: readState.stale === true ? 'failed' : null })
    }
    function changed() {
      const current = directory.store.getSnapshot()
      const selected = current.current
      if (!selected?.provider || !selected?.model) return
      const key = JSON.stringify([selected.provider, selected.model])
      if (key === selectionKey) return
      selectionKey = key
      revision++
      reading = null
      stopAccount?.(); stopAccount = null
      publish({ provider: selected.provider, model: selected.model, state: 'loading', wallets: [], refreshing: false })
      if (selected.provider === 'deepseek-account') {
        stopAccount = account.subscribe(accountChanged)
        accountChanged()
        if (account.getSnapshot().status === 'credential-stored') void account.reread()
      } else void read()
    }
    function connect() {
      if (disposed) return
      if (snapshot.state === 'connecting' && ctx.get('remote.balanceRing')?.get) void read()
      const resolver = ctx.get('modelDirectories')
      if (!directory && resolver?.directoryFor) {
        try {
          directory = resolver.directoryFor(sessionId)
          unsubscribeDirectory = directory.store.subscribe(changed)
          changed()
          void directory.load().catch(() => {})
        } catch { directory = null }
      }
      retry = setTimeout(connect, directory && ctx.get('remote.balanceRing') ? 15000 : 1000)
    }
    return {
      subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
      getSnapshot: () => snapshot,
      reread: read,
      start() {
        disposed = false
        connect()
        poll = setInterval(() => { if (typeof document === 'undefined' || !document.hidden) void read() }, 60000)
        return () => { disposed = true; revision++; clearTimeout(retry); clearInterval(poll); unsubscribeDirectory?.(); stopAccount?.(); unsubscribeDirectory = null; stopAccount = null; directory = null; selectionKey = null; reading = null }
      },
    }
  }
  const statusText = state => ({ connecting: t('ring.status.connecting'), loading: t('ring.status.loading'), unsupported: t('ring.status.unsupported'), unconfigured: t('ring.status.unconfigured'), permission: t('ring.status.permission'), malformed: t('ring.status.malformed'), failed: t('ring.status.failed'), timeout: t('ring.status.timeout'), unavailable: t('ring.status.unavailable'), 'signed-out': t('ring.status.signedOut') }[state] ?? t('ring.status.default'))
  // Same geometry as the DSH settings icon, inlined so the panel never depends on the icon export.
  function GearIcon({ size = 14 }) {
    return jsxs('svg', { width: size, height: size, viewBox: '0 0 14 14', fill: 'none', 'aria-hidden': true, children: [
      h('path', { d: 'M12.1192 4.91016C11.9392 4.52714 11.7007 4.1292 11.4483 3.78809C11.385 3.70258 11.3517 3.68409 11.2462 3.67383C10.7419 3.6248 10.2318 3.69454 9.72662 3.64551C9.29108 3.60318 8.93739 3.40341 8.67682 3.05176C8.38762 2.66127 8.19217 2.20926 7.90338 1.81934C7.83985 1.73359 7.80848 1.71542 7.70221 1.70508C7.24758 1.6609 6.7511 1.66104 6.29791 1.70508C6.19164 1.71542 6.16027 1.73359 6.09674 1.81934C5.80775 2.20954 5.61248 2.66131 5.3233 3.05176C5.06273 3.40341 4.70904 3.60318 4.2735 3.64551C3.76831 3.69454 3.25825 3.6248 2.75397 3.67383C2.6484 3.68409 2.61509 3.70258 2.55182 3.78809C2.30019 4.12814 2.06125 4.52646 1.88092 4.91016C1.83256 5.01309 1.83242 5.04912 1.88092 5.15235C2.07954 5.57482 2.37449 5.94529 2.5733 6.36817C2.76971 6.78606 2.76964 7.21293 2.5733 7.63086C2.37462 8.05374 2.07947 8.42453 1.88092 8.84668C1.83235 8.95004 1.83257 8.98695 1.88092 9.08985C2.06098 9.47285 2.2994 9.87079 2.55182 10.2119C2.61509 10.2974 2.6484 10.3159 2.75397 10.3262C3.25879 10.3753 3.76834 10.3055 4.2735 10.3545C4.70904 10.3968 5.06273 10.5966 5.3233 10.9482C5.6125 11.3387 5.80795 11.7907 6.09674 12.1807C6.16027 12.2664 6.19164 12.2846 6.29791 12.2949C6.7511 12.339 7.24758 12.3391 7.70221 12.2949C7.80848 12.2846 7.83985 12.2664 7.90338 12.1807C8.19237 11.7905 8.38764 11.3387 8.67682 10.9482C8.93739 10.5966 9.29108 10.3968 9.72662 10.3545C10.2318 10.3055 10.7419 10.3752 11.2462 10.3262C11.3517 10.3159 11.385 10.2974 11.4483 10.2119C11.7007 9.87079 11.9391 9.47285 12.1192 9.08985C12.1675 8.98695 12.1678 8.95004 12.1192 8.84668C11.9205 8.42428 11.6255 8.05377 11.4268 7.63086C11.2305 7.21293 11.2304 6.78606 11.4268 6.36817C11.6256 5.94531 11.9207 5.5746 12.1192 5.15235C12.1677 5.04912 12.1676 5.01309 12.1192 4.91016ZM13.2051 5.66309C13.0064 6.08573 12.7114 6.45579 12.5128 6.87793C12.4642 6.98123 12.4645 7.01829 12.5128 7.1211C12.7112 7.54328 13.0064 7.91405 13.2051 8.33692C13.4015 8.75487 13.4015 9.18169 13.2051 9.59961C12.9911 10.0551 12.7109 10.5221 12.4122 10.9258C12.1522 11.277 11.7974 11.4782 11.3624 11.5205C10.8573 11.5696 10.3477 11.4999 9.84283 11.5488C9.73621 11.5592 9.70429 11.5772 9.64069 11.6631C9.35229 12.0526 9.15705 12.5044 8.86823 12.8945C8.60854 13.2452 8.25275 13.447 7.81842 13.4893C7.28749 13.5409 6.71096 13.5407 6.1817 13.4893C5.74737 13.447 5.39158 13.2452 5.1319 12.8945C4.84312 12.5045 4.64808 12.0529 4.35944 11.6631C4.29583 11.5772 4.26392 11.5592 4.15729 11.5488C3.65283 11.5 3.14295 11.5696 2.63776 11.5205C2.20274 11.4782 1.84796 11.277 1.58795 10.9258C1.28834 10.5209 1.00864 10.0543 0.794982 9.59961C0.598644 9.18169 0.598598 8.75487 0.794982 8.33692C0.993688 7.91405 1.28889 7.54328 1.48737 7.1211C1.53567 7.01829 1.53593 6.98123 1.48737 6.87793C1.28887 6.45603 0.993667 6.08569 0.794982 5.66309C0.598535 5.24516 0.59869 4.81829 0.794982 4.40039C1.00898 3.94492 1.28922 3.47791 1.58795 3.07422C1.84796 2.723 2.20274 2.5218 2.63776 2.47949C3.14295 2.43038 3.65283 2.50003 4.15729 2.45117C4.26391 2.44081 4.29583 2.4228 4.35944 2.33692C4.64783 1.94742 4.84308 1.49557 5.1319 1.10547C5.39158 0.754835 5.74737 0.553005 6.1817 0.510744C6.71263 0.459147 7.28917 0.459309 7.81842 0.510744C8.25275 0.553005 8.60854 0.754835 8.86823 1.10547C9.157 1.49551 9.35204 1.94708 9.64069 2.33692C9.70429 2.4228 9.73621 2.44081 9.84283 2.45117C10.3477 2.50007 10.8573 2.43039 11.3624 2.47949C11.7974 2.5218 12.1522 2.723 12.4122 3.07422C12.7118 3.47909 12.9915 3.94567 13.2051 4.40039C13.4014 4.81829 13.4016 5.24516 13.2051 5.66309Z', fill: 'currentColor' }),
      h('path', { d: 'M7.9317 7C7.9317 6.48569 7.51438 6.06836 7.00006 6.06836C6.48575 6.06836 6.06842 6.48569 6.06842 7C6.06842 7.51432 6.48575 7.93164 7.00006 7.93164C7.51438 7.93164 7.9317 7.51432 7.9317 7ZM9.13092 7C9.13092 8.17706 8.17712 9.13086 7.00006 9.13086C5.823 9.13086 4.8692 8.17706 4.8692 7C4.8692 5.82294 5.823 4.86914 7.00006 4.86914C8.17712 4.86914 9.13092 5.82294 9.13092 7Z', fill: 'currentColor' }),
    ] })
  }
  function BalanceRing({ store }) {
    const snapshot = react.useSyncExternalStore(store.subscribe, store.getSnapshot)
    const opencodeGo = useOpencodeGoState()
    const [open, setOpen] = react.useState(false)
    const rootRef = react.useRef(null)
    const panelRef = react.useRef(null)
    const [position, setPosition] = react.useState(null)
    react.useLayoutEffect(() => {
      if (!open || typeof window === 'undefined') return
      const place = () => {
        const rect = rootRef.current?.getBoundingClientRect()
        if (!rect) return
        const width = Math.min(360, window.innerWidth - 32)
        const height = panelRef.current?.offsetHeight ?? 240
        setPosition({ position: 'fixed', bottom: 'auto', right: 'auto', left: Math.max(16, Math.min(rect.right - width, window.innerWidth - width - 16)), top: Math.max(16, Math.min(rect.top - height - 9, window.innerHeight - height - 16)), maxHeight: window.innerHeight - 32, overflowY: 'auto' })
      }
      place()
      window.addEventListener('resize', place)
      window.addEventListener('scroll', place, true)
      const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place)
      if (panelRef.current) observer?.observe(panelRef.current)
      return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); observer?.disconnect() }
    }, [open])
    react.useEffect(() => {
      if (!open || typeof document === 'undefined') return
      const outside = event => { if (!rootRef.current?.contains(event.target) && !panelRef.current?.contains(event.target)) setOpen(false) }
      const escape = event => { if (event.key === 'Escape') { setOpen(false); rootRef.current?.querySelector('button')?.focus() } }
      document.addEventListener('pointerdown', outside)
      document.addEventListener('keydown', escape)
      return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape) }
    }, [open])
    const [showConfig, setShowConfig] = react.useState(false)
    const [config, setConfig] = react.useState(null)
    react.useEffect(() => {
      let alive = true
      fetch(CONFIG_PATH).then(response => response.json()).then(body => { if (alive && body?.ok) setConfig(body.config) }).catch(() => {})
      return () => { alive = false }
    }, [])
    const cnyInput = react.useRef(null)
    const usdInput = react.useRef(null)
    react.useEffect(() => {
      if (!showConfig || !config) return
      if (cnyInput.current) cnyInput.current.value = String(config.referenceCny)
      if (usdInput.current) usdInput.current.value = String(config.referenceUsd)
    }, [showConfig, config])
    const primary = snapshot.wallets[0]
    // Usage rings, outer to inner: rolling (shortest), weekly, monthly (longest).
    const usageMode = snapshot.kind === 'usage-percent'
    const usageWallets = usageMode ? snapshot.wallets.slice(0, RINGS.length) : []
    const amount = primary ? money(primary) : statusText(snapshot.state)
    // Monetary reference is a display scale, not a claim about the account's maximum.
    const reference = primary && !usageMode ? referenceOf(config, primary.currency) : null
    const value = primary ? Number(primary.total) : null
    const fractions = usageMode
      ? usageFractions(usageWallets)
      : reference === null || value === null ? null : ringFractions(value, reference)
    const percent = reference === null || value === null ? null : Math.round(Math.max(0, value / reference) * 100)
    const color = snapshot.stale || !primary || reference === null ? 'var(--dsw-alias-label-tertiary,#999)' : ringHealth(percent)
    // A stale ring keeps its last good colours; only the labels say the value is old.
    const usageColor = row => ringHealth(usagePercent(row))
    const goModel = usageMode ? opencodeGoModelInfo(snapshot.provider, snapshot.model, opencodeGo) : null
    const goPriceCells = []
    if (goModel !== null && goModel.free !== true && goModel.price) {
      goPriceCells.push(
        [t('ring.priceInput'), goModel.price.input],
        [t('ring.priceOutput'), goModel.price.output],
        [t('ring.priceCacheRead'), goModel.price.cacheRead],
        [t('ring.priceCacheWrite'), goModel.price.cacheWrite],
      )
    }
    const goPlans = []
    if (goModel !== null && goModel.allowances) {
      if (goModel.allowances.go) goPlans.push('Go ' + formatAllowance(goModel.allowances.go))
      if (goModel.allowances.goPlus) goPlans.push('Go Plus ' + formatAllowance(goModel.allowances.goPlus))
      if (goModel.allowances.goTeams) goPlans.push('Go Teams ' + formatAllowance(goModel.allowances.goTeams))
    }
    const goInfo = usageMode ? jsxs('div', { className: 'dbc_go', children: [
      h('div', { className: 'dbc_goTitle', children: t('ring.goPrice') }),
      goModel === null
        ? h('div', { className: 'dbc_status', children: t('ring.goPriceUnavailable') })
        : goModel.free === true
          ? h('div', { className: 'dbc_goFree', children: t('ring.goFree') })
          : jsxs('div', { className: 'dbc_goGrid', children: goPriceCells.map(([label, value]) => jsxs('div', { key: label, className: 'dbc_priceCell', children: [
              h('span', { className: 'dbc_priceLabel', children: label }),
              h('span', { className: 'dbc_priceValue', children: formatRate(value) }),
            ] })) }),
      goModel !== null && goModel.free !== true && h('div', { className: 'dbc_foot', children: t('ring.goPriceUnit') }),
      goModel !== null && goModel.hasMultipliers === true && h('div', { className: 'dbc_foot', children: t('ring.goPriceMultiplier') }),
      goModel !== null && goModel.allowances && goPlans.length > 0
        ? h('div', { className: 'dbc_goAllowance', children: t('ring.goAllowance', { plans: goPlans.join(' · ') }) })
        : goModel !== null && goModel.free === true
          ? h('div', { className: 'dbc_goAllowance', children: t('ring.goFreeAllowance') })
          : null,
    ] }) : null
    const title = usageMode ? t('ring.title.go') : snapshot.kind === 'key-limit' ? t('ring.title.keyLimit') : snapshot.kind === 'quota-units' ? t('ring.title.quotaUnits') : t('ring.title.balance')
    const label = usageMode
      ? (snapshot.provider ?? t('ring.provider.current')) + ' · ' + title + ' · ' + usageWallets.map(row => (row.label ?? '') + ' ' + usagePercent(row) + '%').join(' · ') + (snapshot.stale ? t('ring.stale') : '')
      : (snapshot.provider ?? t('ring.provider.current')) + ' · ' + title + ' · ' + amount + (percent === null ? '' : ' · ' + percent + '%') + (snapshot.stale ? t('ring.stale') : '')
    const [saveState, setSaveState] = react.useState(null)
    const readAmount = (input, key) => {
      const raw = input?.value?.trim() ?? ''
      const value = Number(raw)
      return raw !== '' && Number.isFinite(value) && value > 0 ? value : REFERENCE_DEFAULTS[key]
    }
    const saveReference = () => {
      const next = { referenceCny: readAmount(cnyInput.current, 'referenceCny'), referenceUsd: readAmount(usdInput.current, 'referenceUsd') }
      setSaveState('saving')
      fetch(CONFIG_PATH, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(next) })
        .then(response => response.json())
        .then(body => { if (body?.ok) { setConfig(body.config); setSaveState('saved') } else setSaveState('failed') })
        .catch(() => setSaveState('failed'))
    }
    const resetReference = () => {
      if (cnyInput.current) cnyInput.current.value = String(REFERENCE_DEFAULTS.referenceCny)
      if (usdInput.current) usdInput.current.value = String(REFERENCE_DEFAULTS.referenceUsd)
      saveReference()
    }
    const toggleConfig = () => {
      if (!showConfig && !config) {
        fetch(CONFIG_PATH).then(response => response.json()).then(body => { if (body?.ok) setConfig(body.config) }).catch(() => {})
      }
      setShowConfig(previous => !previous)
    }
    const renderRings = (className, strokeWidth) => jsxs('svg', { className: 'dbc_ring' + (className ? ' ' + className : ''), viewBox: '0 0 20 20', 'aria-hidden': true, children: RINGS.flatMap((radius, index) => {
      const circumference = 2 * Math.PI * radius
      const fill = fractions === null ? null : fractions[index]
      // Usage mode draws one ring per window; balance mode hides rings that hold nothing.
      const visible = usageMode ? index < usageWallets.length : ringVisible(index, fill)
      if (!visible) return []
      const stroke = usageMode ? usageColor(usageWallets[index]) : color
      return [
        h('circle', { key: 'track-' + index, className: 'dbc_track', cx: 10, cy: 10, r: radius, fill: 'none', strokeWidth }),
        h('circle', { key: 'fill-' + index, className: 'dbc_fill', cx: 10, cy: 10, r: radius, fill: 'none', strokeWidth, stroke, strokeOpacity: usageMode ? 1 : RING_OPACITY[index], strokeLinecap: 'round', strokeDasharray: fill === null ? '1 4' : circumference, strokeDashoffset: fill === null ? 0 : circumference * (1 - fill) }),
      ]
    }) })
    const trigger = h('button', {
      type: 'button', className: 'dbc_trigger', 'aria-label': label, 'aria-haspopup': 'dialog', 'aria-expanded': open,
      onClick: () => { setOpen(previous => !previous); if (!open) void store.reread() },
      children: renderRings('', 1.6),
    })
    const rows = []
    if (!usageMode) {
      for (const [index, row] of snapshot.wallets.entries()) {
        // The hero owns the first wallet's headline amount and breakdown; later wallets keep their own rows.
        if (index === 0) continue
        rows.push(h('div', { className: 'dbc_amount', children: money(row) }, row.currency + '-total'))
        for (const key of ['paid', 'bonus']) if (row[key] !== undefined) rows.push(jsxs('div', { className: 'dbc_row', children: [h('span', { children: key === 'paid' ? t('ring.paid') : t('ring.bonus') }), h('span', { children: money({ ...row, total: row[key] }) })] }, row.currency + '-' + key))
      }
    }
    // The enlarged ring heads both modes: usage windows sit beside it, or the account's headline amount does.
    const usageHero = usageMode && jsxs('div', { className: 'dbc_hero', children: [
      renderRings('dbc_ringLg', 1.1),
      h('div', { className: 'dbc_legend', children: usageWallets.map(row => jsxs('div', { className: 'dbc_legendRow', children: [
        h('span', { className: 'dbc_swatch', style: { background: usageColor(row) } }),
        h('span', { className: 'dbc_legendLabel', children: row.label ?? t('ring.window') }),
        h('span', { className: 'dbc_legendValue', children: usagePercent(row) + '%' }),
        row.resetAt ? h('span', { className: 'dbc_legendReset', children: t('ring.resetAt', { time: resetText(row.resetAt) }) }) : null,
      ] }, 'legend-' + (row.label ?? row.currency))) }),
    ] })
    const balanceHero = !usageMode && primary && jsxs('div', { className: 'dbc_hero', children: [
      renderRings('dbc_ringLg', 1.1),
      jsxs('div', { className: 'dbc_heroStats', children: [
        h('div', { className: 'dbc_amount', children: money(primary) }),
        h('div', { className: 'dbc_status', children: [primary.currency, percent === null ? '' : percent + '%'].filter(Boolean).join(' · ') }),
        jsxs('div', { className: 'dbc_heroRows', children: [
          primary.paid !== undefined ? jsxs('div', { className: 'dbc_row', children: [h('span', { children: t('ring.paid') }), h('span', { children: money({ ...primary, total: primary.paid }) })] }, primary.currency + '-paid') : null,
          primary.bonus !== undefined ? jsxs('div', { className: 'dbc_row', children: [h('span', { children: t('ring.bonus') }), h('span', { children: money({ ...primary, total: primary.bonus }) })] }, primary.currency + '-bonus') : null,
        ] }),
      ] }),
    ] })
    const hero = usageHero || balanceHero || null
    return jsxs('div', { className: 'dbc_root', ref: rootRef, children: [
      h(Tooltip, { label: h('div', { className: 'dbc_tip', children: label }), side: 'top', align: 'end', portal: true, disabled: open, delayMs: 200, children: trigger }),
      open && createPortal(jsxs('div', { className: 'dbc_panel', style: position ?? { visibility: 'hidden', position: 'fixed' }, ref: panelRef, role: 'dialog', 'aria-label': title, children: [
        jsxs('div', { className: 'dbc_heading', children: [
          h('span', { children: title }),
          jsxs('div', { className: 'dbc_actions', children: [
            !usageMode && h('button', { className: 'dbc_gear', type: 'button', 'aria-expanded': showConfig, 'aria-label': t('ring.reference'), title: t('ring.reference'), onClick: toggleConfig, children: h(GearIcon, { size: 14 }) }),
            h('button', { className: 'dbc_refresh', type: 'button', disabled: snapshot.refreshing, onClick: () => { void store.reread() }, children: snapshot.refreshing ? t('ring.refreshing') : t('ring.refresh') }),
          ] }),
        ] }),
        h('div', { className: 'dbc_provider', children: (snapshot.provider ?? t('ring.provider.reading')) + (snapshot.model ? ' / ' + snapshot.model : '') }),
        hero,
        goInfo,
        ...rows,
        !primary && h('div', { className: 'dbc_status', children: statusText(snapshot.state) }),
        snapshot.stale && h('div', { className: 'dbc_status', children: t('ring.showingLast', { status: statusText(snapshot.failure) }) }),
        h('div', { className: 'dbc_foot', children: (snapshot.at ? t('ring.updated', { time: clockText(snapshot.at) }) + ' · ' : '') + t('ring.autoRefresh') }),
        !usageMode && showConfig && jsxs('div', { className: 'dbc_cfg', children: [
          jsxs('div', { className: 'dbc_row', children: [h('span', { children: t('ring.referenceCny') }), h('input', { className: 'dbc_input', type: 'number', min: '0', step: 'any', ref: cnyInput, defaultValue: String(REFERENCE_DEFAULTS.referenceCny) })] }),
          jsxs('div', { className: 'dbc_row', children: [h('span', { children: t('ring.referenceUsd') }), h('input', { className: 'dbc_input', type: 'number', min: '0', step: 'any', ref: usdInput, defaultValue: String(REFERENCE_DEFAULTS.referenceUsd) })] }),
          jsxs('div', { className: 'dbc_cfgbtns', children: [
            h('span', { className: 'dbc_status', children: saveState === 'saving' ? t('ring.saving') : saveState === 'saved' ? t('ring.saved') : saveState === 'failed' ? t('ring.saveFailed') : '' }),
            h('button', { className: 'dbc_btn', type: 'button', onClick: resetReference, children: t('reset') }),
            h('button', { className: 'dbc_btn', type: 'button', onClick: saveReference, children: t('ring.save') }),
          ] }),
        ] }),
        usageMode && h('div', { className: 'dbc_foot', children: t('ring.usageSource') }),
        !usageMode && reference !== null && h('div', { className: 'dbc_foot', children: t('ring.referenceFoot', { unit: primary.currency === 'CNY' ? '¥ ' : '$ ', per: String(Number(reference.toFixed(2))), total: String(Number((reference * RINGS.length).toFixed(2))), rings: RINGS.length }) }),
      ] }), document.body),
    ] })
  }
  return {
    name: NS, inject: ['slots', 'locale'], createProviderStore, createBalanceStore, formatAmount,
    apply(ctx) {
      ctx.effect(styles, 'balance-ring: styles')
      // Mount one namespace for the plugin, shared by all composers.
      ctx.inject(['remote'], async scope => { await scope.get('remote').$mount(contribution()) })
      const account = createBalanceStore(ctx)
      ctx.effect(() => account.start(), 'balance-ring: account')
      ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
        name: 'conversation.input.right', id: NS, order: 10,
        inject(sessionId) {
          return { context: ctx, sessionId, account }
        },
      }, function MountedRing({ context, sessionId, account }) {
      if (typeof isEnabled === 'function' && !isEnabled()) return null
        // 预览 composer 不启动余额 store/轮询；主 composer 仍正常。
        const preview = react.useContext(DashboardPreviewContext)
        // Slot props may be recomputed on UI updates. The mounted component owns one stable store.
        const store = react.useMemo(() => preview ? null : createProviderStore(context, sessionId, account), [context, sessionId, account, preview])
        react.useEffect(() => {
          if (preview === true || store === null) return undefined
          return store.start()
        }, [store, preview])
        if (preview === true || store === null) return null
        return h(BalanceRing, { store })
      }))
    },
    }
  }

    // ---------- OpenCode Go 手动 Key 选择器 ----------

    const OGK_STYLE_ID = 'dsh-nevstop-lab-flavor-opencode-go-key-style'
    const OGK_CSS = [
      '.ogk_root{position:relative;display:flex;align-items:center;font:inherit;font-size:12px;line-height:16px}',
      '.ogk_trigger{appearance:none;display:inline-flex;align-items:center;gap:5px;height:28px;max-width:212px;padding:0 8px;border:0;border-radius:14px;background:transparent;color:var(--dsw-alias-label-secondary,#bbb);cursor:pointer;font:inherit;font-size:12px;line-height:16px;white-space:nowrap}',
      '.ogk_trigger:hover,.ogk_trigger[aria-expanded="true"]{background:var(--dsw-alias-interactive-bg-hover,#333)}',
      '.ogk_trigger:focus-visible{outline:2px solid var(--dsw-focus-ring-color,#60a5fa);outline-offset:2px}',
      '.ogk_keyIcon{display:block;width:14px;height:14px;flex:none}',
      '.ogk_label{max-width:112px;overflow:hidden;text-overflow:ellipsis}',
      '.ogk_caret{font-size:9px;opacity:.7;flex:none}',
      '.ogk_menu{position:absolute;bottom:calc(100% + 9px);right:0;z-index:1000;min-width:250px;max-width:min(380px,calc(100vw - 32px));box-sizing:border-box;padding:6px;border:1px solid var(--dsw-alias-border-l3,#454545);border-radius:12px;background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-base,#303033));color:var(--dsw-alias-label-primary,#eee);box-shadow:0 8px 32px #0004;font-family:var(--dsw-font-family);font-size:12px;line-height:18px}',
      '.ogk_head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:2px 4px 6px 8px}',
      '.ogk_titleWrap{display:flex;align-items:center;gap:5px;min-width:0}',
      '.ogk_titleIcon{display:block;width:12px;height:12px;flex:none;color:var(--dsw-alias-label-tertiary,#999)}',
      '.ogk_title{color:var(--dsw-alias-label-tertiary,#999);font-size:11px;line-height:18px}',
      '.ogk_auto{appearance:none;flex:none;border:1px solid var(--dsw-alias-border-l3,#555);border-radius:6px;padding:2px 7px;background:var(--dsw-alias-interactive-bg-hover,#3a3a3a);color:var(--dsw-alias-label-primary,#eee);cursor:pointer;font:inherit;font-size:11px;line-height:16px;white-space:nowrap}',
      '.ogk_auto:hover{background:var(--dsw-alias-interactive-bg-hover,#444);border-color:var(--dsw-alias-border-l2,#666)}',
      '.ogk_auto:focus-visible{outline:2px solid var(--dsw-focus-ring-color,#60a5fa);outline-offset:1px}',
      '.ogk_auto:disabled{opacity:.55;cursor:default}',
      '.ogk_item{appearance:none;display:flex;align-items:center;gap:9px;width:100%;box-sizing:border-box;padding:6px 8px;border:0;border-radius:8px;background:transparent;color:inherit;text-align:left;font:inherit;cursor:pointer}',
      '.ogk_item:hover,.ogk_item[aria-checked="true"]{background:var(--dsw-alias-interactive-bg-hover,#444)}',
      '.ogk_item:disabled{opacity:.55;cursor:default}',
      '.ogk_check{width:12px;flex:none;color:var(--dsw-alias-brand-primary,#4d6bfe);font-weight:600;font-size:11px;line-height:16px;text-align:center}',
      '.ogk_itemRing{display:inline-flex;flex:none;align-self:center}',
      '.ogk_itemBody{display:grid;gap:2px;min-width:0;flex:1;align-content:center}',
      '.ogk_itemNameRow{display:flex;align-items:center;gap:5px;min-width:0;line-height:18px}',
      '.ogk_itemName{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500;line-height:18px}',
      '.ogk_itemPeriod{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;color:var(--dsw-alias-label-tertiary,#999);font-size:11px;line-height:16px;font-variant-numeric:tabular-nums;white-space:nowrap}',
      '.ogk_itemPace{color:var(--dsw-alias-label-secondary,#bbb);font-size:11px;line-height:16px;font-variant-numeric:tabular-nums;white-space:nowrap}',
      '.ogk_foot{padding:6px 8px 2px;color:var(--dsw-alias-label-tertiary,#999);font-size:11px}',
      '.ogk_error{padding:4px 8px 2px;color:var(--dsw-alias-state-error-primary,#ef6464);font-size:11px}',
      '@media (max-width:767px){.ogk_trigger{width:28px;max-width:28px;padding:0;gap:0;justify-content:center}.ogk_label,.ogk_caret{display:none}.ogk_trigger .ogk_keyIcon{width:16px;height:16px}.ogk_menu{min-width:min(260px,calc(100vw - 24px));max-width:min(380px,calc(100vw - 24px))}.ogk_item{gap:8px;padding:6px}.ogk_itemPace{font-size:10px}}',
    ].join('')

    function ensureOpencodeGoKeyStyles() {
      if (typeof document === 'undefined' || document.head === null) return () => {}
      let tag = document.getElementById(OGK_STYLE_ID)
      if (tag === null) {
        tag = document.createElement('style')
        tag.id = OGK_STYLE_ID
        document.head.appendChild(tag)
      }
      tag.textContent = OGK_CSS
      return () => {
        if (tag !== null && tag.parentNode !== null) tag.remove()
      }
    }

    function useOpencodeGoCurrentModel(context, sessionId) {
      const [current, setCurrent] = React.useState(null)
      React.useEffect(() => {
        let disposed = false
        let unsubscribe = null
        let directory = null
        let retry = null
        const read = () => {
          if (disposed) return
          try {
            const next = directory?.store?.getSnapshot?.().current
            setCurrent(next !== null && next !== undefined && typeof next.provider === 'string' && typeof next.model === 'string'
              ? { provider: next.provider, model: next.model }
              : null)
          } catch {
            setCurrent(null)
          }
        }
        const connect = () => {
          if (disposed) return
          if (directory === null) {
            try {
              const resolver = context?.get?.('modelDirectories')
              if (resolver !== null && resolver !== undefined && typeof resolver.directoryFor === 'function') {
                directory = resolver.directoryFor(sessionId)
                if (directory !== null && directory !== undefined) {
                  if (directory.store !== null && directory.store !== undefined && typeof directory.store.subscribe === 'function') {
                    unsubscribe = directory.store.subscribe(read)
                  }
                  read()
                  const loading = directory.load?.()
                  if (loading !== null && loading !== undefined && typeof loading.catch === 'function') loading.catch(() => {})
                } else {
                  directory = null
                }
              }
            } catch {
              directory = null
            }
          }
          if (directory === null) retry = setTimeout(connect, 1000)
        }
        connect()
        return () => {
          disposed = true
          if (retry !== null) clearTimeout(retry)
          try {
            if (typeof unsubscribe === 'function') unsubscribe()
          } catch {
            // 目录订阅已释放。
          }
        }
      }, [context, sessionId])
      return current
    }

    function OpenCodeGoKeyPicker({ context, sessionId }) {
      const state = useOpencodeGoState()
      const current = useOpencodeGoCurrentModel(context, sessionId)
      const [open, setOpen] = React.useState(false)
      const [busy, setBusy] = React.useState('')
      const [failure, setFailure] = React.useState('')
      const rootRef = React.useRef(null)
      const panelRef = React.useRef(null)
      const [position, setPosition] = React.useState(null)
      const currentRoute = current !== null && isOpencodeGoRoute(current.provider, state) ? current.provider : ''

      React.useEffect(() => {
        if (currentRoute !== '') return
        setOpen(false)
        setFailure('')
      }, [currentRoute])

      React.useLayoutEffect(() => {
        if (!open || typeof window === 'undefined') return
        const place = () => {
          const rect = rootRef.current?.getBoundingClientRect()
          if (!rect) return
          const width = Math.min(380, window.innerWidth - 32)
          const height = panelRef.current?.offsetHeight ?? 220
          setPosition({ position: 'fixed', bottom: 'auto', right: 'auto', left: Math.max(16, Math.min(rect.right - width, window.innerWidth - width - 16)), top: Math.max(16, Math.min(rect.top - height - 9, window.innerHeight - height - 16)), maxHeight: window.innerHeight - 32, overflowY: 'auto' })
        }
        place()
        window.addEventListener('resize', place)
        window.addEventListener('scroll', place, true)
        const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place)
        if (panelRef.current) observer?.observe(panelRef.current)
        return () => {
          window.removeEventListener('resize', place)
          window.removeEventListener('scroll', place, true)
          observer?.disconnect()
        }
      }, [open])

      React.useEffect(() => {
        if (!open || typeof document === 'undefined') return
        const outside = (event) => {
          if (!rootRef.current?.contains(event.target) && !panelRef.current?.contains(event.target)) setOpen(false)
        }
        const escape = (event) => {
          if (event.key === 'Escape') {
            setOpen(false)
            rootRef.current?.querySelector('button')?.focus()
          }
        }
        document.addEventListener('pointerdown', outside)
        document.addEventListener('keydown', escape)
        return () => {
          document.removeEventListener('pointerdown', outside)
          document.removeEventListener('keydown', escape)
        }
      }, [open])

      const subscriptions = Array.isArray(state.subscriptions)
        ? state.subscriptions.filter((sub) => sub !== null && typeof sub === 'object' && sub.configured === true && typeof sub.route === 'string')
        : []
      if (currentRoute === '' || subscriptions.length === 0) return null
      const activeSub = opencodeGoSubscriptionInfo(currentRoute, state)
      const activeLabel = activeSub !== null && typeof activeSub.label === 'string' && activeSub.label.trim() !== '' ? activeSub.label.trim() : currentRoute
      const periodText = (sub) => {
        const value = sub?.usage?.monthly?.resetAt
        if (typeof value !== 'string' || value === '') return ''
        const date = new Date(value)
        if (Number.isNaN(date.getTime())) return ''
        return t('opencodeGo.keyPeriod', { time: date.toLocaleString(undefined, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) })
      }
      const formatScore = (value) => String(Math.round(value * 10) / 10).replace(/\.0$/, '')
      const formatWeight = (value) => String(Math.round(value * 100) / 100)
      const formatMoney = (value) => '$' + Number(value).toFixed(2)
      const pacePolicy = opencodeGoPolicyOf(state)
      const paceText = (sub, nowMs) => {
        const usage = sub?.usage
        if (usage === null || usage === undefined || usage.state !== 'ready') return ''
        const pace = opencodeGoSubscriptionPace(sub, state, nowMs, current?.model)
        return t('opencodeGo.keyPace', {
          weight: formatWeight(pace.weight),
          monthlyUsed: formatScore(pace.used.monthly),
          monthlyTarget: formatScore(pace.target.monthly),
          weeklyUsed: formatScore(pace.used.weekly),
          weeklyTarget: formatScore(pace.target.weekly),
          score: formatOpencodeGoComposite(pace.score),
        })
      }
      const blockedTitle = (sub, nowMs) => {
        const usage = sub?.usage
        if (usage === null || usage === undefined || usage.state !== 'ready') return ''
        const pace = opencodeGoSubscriptionPace(sub, state, nowMs, current?.model)
        if (pace.amounts.pass !== false) return ''
        return t('opencodeGo.keyAmountBlocked', { threshold: formatMoney(pace.amounts.threshold) })
      }
      const keyIcon = (className) => h('svg', {
        className,
        viewBox: '0 0 24 24',
        width: 14,
        height: 14,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 2,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        children: [
          h('path', { d: 'M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z' }),
          h('circle', { cx: 16.5, cy: 7.5, r: 0.75, fill: 'currentColor', stroke: 'none' }),
        ],
      })
      const choose = (sub) => {
        if (busy !== '' || sub === null || sub === undefined) return
        if (sub.route === currentRoute) {
          setOpen(false)
          return
        }
        if (typeof selectSessionModel !== 'function' || current === null || typeof current.model !== 'string' || current.model === '') {
          setFailure(t('opencodeGo.keySwitchFailed'))
          return
        }
        setBusy(sub.route)
        setFailure('')
        Promise.resolve(selectSessionModel({ sessionId, provider: sub.route, model: current.model }))
          .then((result) => {
            setBusy('')
            if (result !== null && result !== undefined && result.ok === false) {
              setFailure(t('opencodeGo.keySwitchFailed'))
              return
            }
            setOpen(false)
            void opencodeGoLoad(false, current.model)
          })
          .catch(() => {
            setBusy('')
            setFailure(t('opencodeGo.keySwitchFailed'))
          })
      }
      const autoSelect = () => {
        if (busy !== '') return
        if (typeof selectSessionModel !== 'function' || current === null || typeof current.model !== 'string' || current.model === '') {
          setFailure(t('opencodeGo.autoSelectFailed'))
          return
        }
        setBusy('auto')
        setFailure('')
        Promise.resolve(opencodeGoLoad(true, current.model))
          .then((loaded) => {
            const route = loaded !== null && loaded !== undefined && loaded.selection !== null && loaded.selection !== undefined && typeof loaded.selection.route === 'string' ? loaded.selection.route : ''
            if (route === '') {
              setBusy('')
              setFailure(t('opencodeGo.autoSelectUnavailable'))
              return undefined
            }
            if (route === currentRoute) {
              setBusy('')
              setOpen(false)
              return undefined
            }
            return Promise.resolve(selectSessionModel({ sessionId, provider: route, model: current.model }))
              .then((result) => {
                setBusy('')
                if (result !== null && result !== undefined && result.ok === false) {
                  setFailure(t('opencodeGo.autoSelectFailed'))
                  return
                }
                setOpen(false)
              })
              .catch(() => {
                setBusy('')
                setFailure(t('opencodeGo.autoSelectFailed'))
              })
          })
          .catch(() => {
            setBusy('')
            setFailure(t('opencodeGo.autoSelectFailed'))
          })
      }
      const toggle = () => {
        if (open) {
          setOpen(false)
          return
        }
        setFailure('')
        setOpen(true)
        void opencodeGoLoad(true, current?.model).catch(() => {})
      }
      const trigger = h('button', {
        type: 'button',
        className: 'ogk_trigger',
        'aria-haspopup': 'menu',
        'aria-expanded': open,
        'aria-label': t('opencodeGo.keyPickerLabel', { name: activeLabel }),
        title: t('opencodeGo.keyPickerTitle'),
        onClick: toggle,
        children: [
          keyIcon('ogk_keyIcon'),
          h('span', { className: 'ogk_label', children: activeLabel }),
          h('span', { className: 'ogk_caret', 'aria-hidden': 'true', children: '▾' }),
        ],
      })
      const menu = open ? require('react-dom').createPortal(h('div', {
        className: 'ogk_menu',
        style: position ?? { visibility: 'hidden', position: 'fixed' },
        ref: panelRef,
        role: 'menu',
        'aria-label': t('opencodeGo.keyPickerTitle'),
        children: [
          h('div', { className: 'ogk_head', children: [
            h('div', { className: 'ogk_titleWrap', children: [
              keyIcon('ogk_titleIcon'),
              h('div', { className: 'ogk_title', children: t('opencodeGo.keyPickerTitle') }),
            ] }),
            h('button', {
              type: 'button',
              className: 'ogk_auto',
              'aria-label': t('opencodeGo.autoSelectLabel'),
              title: t('opencodeGo.autoSelectLabel'),
              disabled: busy !== '',
              onClick: autoSelect,
              children: busy === 'auto' ? t('opencodeGo.autoSelecting') : t('opencodeGo.autoSelect'),
            }),
          ] }),
          ...subscriptions.map((sub) => {
            const selected = sub.route === currentRoute
            const switching = busy === sub.route
            const nowMs = Date.now()
            const paceLine = switching ? '' : paceText(sub, nowMs)
            const blocked = switching ? '' : blockedTitle(sub, nowMs)
            const periodLine = switching ? '' : periodText(sub)
            return h('button', {
              key: sub.route,
              type: 'button',
              role: 'menuitemradio',
              'aria-checked': selected ? 'true' : 'false',
              className: 'ogk_item' + (blocked === '' ? '' : ' ogk_itemBlocked'),
              title: blocked === '' ? undefined : blocked,
              'aria-description': blocked === '' ? undefined : blocked,
              disabled: busy !== '',
              onClick: () => choose(sub),
              children: [
                h('span', { className: 'ogk_itemRing' }, h(OpencodeGoUsageRing, { usage: sub.usage, size: 40 })),
                h('span', { className: 'ogk_itemBody', children: [
                  h('span', { className: 'ogk_itemNameRow', children: [
                    h('span', { className: 'ogk_check', 'aria-hidden': 'true', children: selected ? '✓' : '' }),
                    h('span', { className: 'ogk_itemName', children: sub.label }),
                    periodLine === ''
                      ? null
                      : h('span', { className: 'ogk_itemPeriod', title: t('opencodeGo.keyPeriodTitle'), children: periodLine }),
                  ] }),
                  switching
                    ? h('span', { className: 'ogk_itemPace', children: t('opencodeGo.keySwitching') })
                    : paceLine === ''
                    ? null
                    : h('span', {
                        className: 'ogk_itemPace',
                        title: t('opencodeGo.keyPaceTitle', { monthlyPace: pacePolicy.paceWeights.monthly, weeklyPace: pacePolicy.paceWeights.weekly }),
                        children: paceLine,
                      }),
                ] }),
              ],
            })
          }),
          failure === '' ? null : h('div', { className: 'ogk_error', role: 'alert', children: failure }),
          h('div', { className: 'ogk_foot', children: t('opencodeGo.keyPickerHint') }),
        ],
      }), document.body) : null
      return h('div', { className: 'ogk_root', ref: rootRef, children: [trigger, menu] })
    }

    function MountedOpenCodeGoKeyPicker({ context, sessionId }) {
      const preview = React.useContext(DashboardPreviewContext)
      if (preview === true) return null
      return h(OpenCodeGoKeyPicker, { context, sessionId })
    }

    // ---------- 备忘录面板 ----------

    const MEMO_URL = pluginRoute('__dsh-nevstop-lab-flavor/memo')
    const MEMO_KIND = 'memo'
    const MEMO_TYPE_ID = 'dsh-nevstop-lab-flavor/memo'
    /** 客户端构建标记：显示在设置抽屉底部，用来确认页面加载的是刷新后的包。 */
    const MEMO_BUILD = '2026-11-30.3'
    const MEMO_POLL_MS = 2000
    const memoStores = new Map()
    const memoInputs = new Map()

    const MEMO_CSS = [
      '.nlf-memo{display:flex;flex-direction:column;gap:8px;height:100%;min-height:0;padding:10px 12px 10px;box-sizing:border-box;font:inherit;font-size:13px;line-height:19px;color:var(--dsw-alias-label-primary)}',
      '.nlf-memo-scroll{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;display:flex;flex-direction:column;gap:10px;padding-right:2px;scrollbar-width:thin;scrollbar-color:var(--dsw-alias-border-l2, rgba(127,127,127,.45)) transparent}',
      '.nlf-memo-scroll::-webkit-scrollbar{width:8px}',
      '.nlf-memo-scroll::-webkit-scrollbar-thumb{background:var(--dsw-alias-border-l2, rgba(127,127,127,.45));border-radius:4px}',
      '.nlf-memo-scroll::-webkit-scrollbar-track{background:transparent}',
      '.nlf-memo-list{display:flex;flex-direction:column;gap:14px}',
      '.nlf-memo-groups{display:flex;flex-direction:column}',
      '.nlf-memo-status,.nlf-memo-empty{padding:6px 2px;color:var(--dsw-alias-label-tertiary)}',
      '.nlf-memo-hint{padding:2px;color:var(--dsw-alias-label-tertiary);font-size:12px}',
      '.nlf-memo-build{margin:0;padding:0 2px 2px;color:var(--dsw-alias-label-tertiary);font-size:10px;line-height:14px;opacity:.7}',
      '.nlf-memo-group{display:flex;flex-direction:column;gap:2px;padding:8px 8px 6px;border:1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.28));border-radius:10px;background:var(--dsw-alias-bg-layer-1, transparent)}',
      '.nlf-memo-toolbar{display:flex;align-items:center;gap:4px;padding:0 2px 6px;border-bottom:1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.28))}',
      '.nlf-memo-tool{display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 8px;border:1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.28));border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;line-height:16px;cursor:pointer;white-space:nowrap}',
      '.nlf-memo-tool:hover{background:var(--dsw-alias-fill-hover, rgba(127,127,127,.12));color:var(--dsw-alias-label-primary)}',
      '.nlf-memo-tool:disabled{opacity:.5;cursor:default}',
      '.nlf-memo-spacer{flex:1}',
      '.nlf-memo-drawer{display:flex;flex-direction:column;gap:8px;max-height:45%;overflow-y:auto;padding:8px;border:1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.28));border-radius:8px;background:var(--dsw-alias-bg-layer-1, transparent)}',
      '.nlf-memo-head{display:flex;flex-direction:row;align-items:center;gap:8px;min-width:0;padding:0 0 6px;margin-bottom:2px;border-bottom:1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.28));cursor:pointer}',
      '.nlf-memo-head:hover .nlf-memo-prompt{color:var(--dsw-alias-label-primary)}',
      '.nlf-memo-turn{flex:none;padding:1px 8px;border-radius:999px;border:1px solid color-mix(in oklab, var(--dsw-alias-brand-primary) 35%, transparent);background:color-mix(in oklab, var(--dsw-alias-brand-primary) 14%, transparent);color:var(--dsw-alias-brand-primary);font-size:11px;line-height:17px;font-weight:600;white-space:nowrap}',
      '.nlf-memo-jump{cursor:pointer;font-family:inherit;appearance:none;-webkit-appearance:none;transition:background-color .15s ease,border-color .15s ease}',
      '.nlf-memo-jump:hover{background:color-mix(in oklab, var(--dsw-alias-brand-primary) 24%, transparent);border-color:color-mix(in oklab, var(--dsw-alias-brand-primary) 60%, transparent)}',
      '.nlf-memo-jump:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '@keyframes nlf-memo-flash{from{background-color:color-mix(in oklab, var(--dsw-alias-brand-primary) 20%, transparent)}to{background-color:transparent}}',
      '.nlf-memo-flash{animation:nlf-memo-flash 1.5s ease-out}',
      '.nlf-memo-prompt{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary)}',
      '.nlf-memo-done{flex:none;color:var(--dsw-alias-state-success-primary);font-size:11px;line-height:16px}',
      '.nlf-memo-group-done .nlf-memo-head{border-bottom-color:transparent}',
      '.nlf-memo-groups>.nlf-memo-group+.nlf-memo-group{margin-top:14px}',
      '.nlf-memo-group-folded{padding:1px 8px}',
      '.nlf-memo-group-folded>.nlf-memo-head{padding-bottom:0;margin-bottom:0}',
      '.nlf-memo-groups>.nlf-memo-group-folded+.nlf-memo-group{margin-top:2px}',
      '.nlf-memo-done-summary{position:relative;border-style:dashed;background:color-mix(in oklab, var(--dsw-alias-label-primary) 7%, var(--dsw-alias-bg-layer-1, transparent))}',
      '.nlf-memo-done-summary .nlf-memo-turn{max-width:100%;overflow:hidden;text-overflow:ellipsis;border-style:dashed;background:transparent}',
      // 收起时在下方露出两层错位的卡片边，示意这里叠了多轮；层数与真实轮数无关，越靠外越淡。
      '.nlf-memo-groups>.nlf-memo-group-folded.nlf-memo-done-summary{margin-bottom:14px}',
      '.nlf-memo-groups>.nlf-memo-group-folded.nlf-memo-done-summary::after,.nlf-memo-groups>.nlf-memo-group-folded.nlf-memo-done-summary::before{content:"";position:absolute;height:6px;border:1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.45));border-top:0;border-radius:0 0 9px 9px;background:color-mix(in oklab, var(--dsw-alias-label-primary) 5%, var(--dsw-alias-bg-layer-1, transparent));pointer-events:none}',
      '.nlf-memo-groups>.nlf-memo-group-folded.nlf-memo-done-summary::after{left:6px;right:6px;bottom:-6px}',
      '.nlf-memo-groups>.nlf-memo-group-folded.nlf-memo-done-summary::before{left:16px;right:16px;bottom:-12px;background:color-mix(in oklab, var(--dsw-alias-label-primary) 3.5%, var(--dsw-alias-bg-layer-1, transparent))}',
      // 展开后：竖线紧接汇总行下沿，把被折起的各轮包成一叠。
      '.nlf-memo-summary-body{display:flex;flex-direction:column;gap:2px;padding:2px 0 0 16px;border-left:1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.4))}',
      '.nlf-memo-summary-body>.nlf-memo-group{margin:0;padding:1px 8px;border-width:1px}',
      '.nlf-memo-summary-body>.nlf-memo-group>.nlf-memo-head{padding-bottom:0;margin-bottom:0}',
      '.nlf-memo-item{display:flex;align-items:flex-start;gap:8px;padding:4px 6px;border-radius:var(--dsw-radius-md);box-sizing:border-box}',
      '.nlf-memo-item:hover{background:var(--dsw-alias-fill-hover, rgba(127,127,127,.10))}',
      '.nlf-memo-check{flex:none;width:16px;height:16px;margin-top:2px;padding:0;display:inline-flex;align-items:center;justify-content:center;border:1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.45));border-radius:4px;background:transparent;color:var(--dsw-alias-label-on-accent, #fff);cursor:pointer}',
      '.nlf-memo-check.done{background:var(--dsw-alias-bg-accent, #5686FE);border-color:var(--dsw-alias-bg-accent, #5686FE)}',
      '.nlf-memo-check:disabled{cursor:default;opacity:.75}',
      '.nlf-memo-text{flex:1;min-width:0;overflow-wrap:anywhere;user-select:text}',
      '.nlf-memo-text.done{color:var(--dsw-alias-label-tertiary);text-decoration:line-through;display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.nlf-memo-plain{display:block;overflow:hidden;text-overflow:ellipsis}',
      '.nlf-memo-callout-tag{font-weight:600;color:var(--nlf-callout-accent, var(--dsw-alias-brand-primary))}',
      '.nlf-memo-closed-tag{flex:none;font-weight:600;line-height:20px;white-space:nowrap;color:var(--dsw-alias-label-tertiary)}',
      '.nlf-memo-md{display:flex;flex-direction:column;gap:2px}',
      '.nlf-memo-md p{margin:0}',
      '.nlf-memo-md ul,.nlf-memo-md ol{margin:2px 0;padding-left:18px;display:flex;flex-direction:column;gap:1px}',
      '.nlf-memo-code{padding:0 3px;border-radius:4px;background:var(--dsw-alias-fill-subtle, rgba(127,127,127,.16));font-family:ui-monospace, SFMono-Regular, Consolas, monospace;font-size:12px}',
      '.nlf-memo-link{color:var(--dsw-alias-label-link, #5686FE);text-decoration:underline;text-underline-offset:2px}',
      '.nlf-memo-quote{margin:0;padding:2px 0 2px 8px;border-left:2px solid var(--dsw-alias-border-l1, rgba(127,127,127,.3));color:var(--dsw-alias-label-secondary)}',
      '.nlf-memo-callout{margin:2px 0;padding:8px 10px;border:1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.28));border-left:3px solid var(--nlf-callout-accent, var(--dsw-alias-brand-primary, #5686FE));border-radius:8px;background:var(--dsw-alias-bg-layer-1, transparent);background:color-mix(in oklab, var(--nlf-callout-accent, var(--dsw-alias-brand-primary, #5686FE)) 7%, var(--dsw-alias-bg-layer-1, transparent));color:var(--dsw-alias-label-primary);display:flex;flex-direction:column;gap:2px}',
      '.nlf-memo-callout p{margin:0}',
      '.nlf-memo-callout-title{font-weight:600;line-height:20px;color:var(--nlf-callout-accent, var(--dsw-alias-brand-primary, #5686FE))}',
      '.callout-note{--nlf-callout-accent:var(--dsw-alias-brand-primary)}',
      '.callout-tip{--nlf-callout-accent:var(--dsw-alias-state-success-primary)}',
      '.callout-important{--nlf-callout-accent:color-mix(in oklab, var(--dsw-alias-brand-primary) 45%, var(--dsw-alias-state-error-primary))}',
      '.callout-warning{--nlf-callout-accent:var(--dsw-alias-state-warn-primary)}',
      '.callout-caution{--nlf-callout-accent:var(--dsw-alias-state-error-primary)}',
      '.nlf-memo-children{display:flex;flex-direction:column;gap:2px;margin-left:18px;border-left:1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.22));padding-left:6px}',
      '.nlf-memo-node{display:flex;flex-direction:column}',
      '.nlf-memo-fold{flex:none;width:12px;height:16px;margin-top:2px;padding:0;display:inline-flex;align-items:center;justify-content:center;border:0;background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer}',
      '.nlf-memo-fold::before{content:"";width:0;height:0;border-left:4px solid currentColor;border-top:3px solid transparent;border-bottom:3px solid transparent;transform:rotate(90deg);transition:transform 120ms ease}',
      '.nlf-memo-fold[aria-expanded="false"]::before{transform:rotate(0deg)}',
      '.nlf-memo-fold:hover{color:var(--dsw-alias-label-primary)}',
      '.nlf-memo-fold:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '.nlf-memo-fold-gap{flex:none;width:12px}',
      '.nlf-memo-item-done{padding-top:0;padding-bottom:0;line-height:16px}',
      '.nlf-memo-item-done .nlf-memo-goto,.nlf-memo-item-done .nlf-memo-more{height:16px;line-height:16px;margin-top:0;font-size:12px}',
      '.nlf-memo-item-done .nlf-memo-closed-tag,.nlf-memo-item-done .nlf-memo-count{line-height:16px}',
      '.nlf-memo-count{flex:none;margin-top:2px;padding:0 5px;border-radius:999px;background:var(--dsw-alias-fill-subtle, rgba(127,127,127,.16));color:var(--dsw-alias-label-tertiary);font-size:10px;line-height:16px}',
      '.nlf-memo-more{flex:none;width:20px;height:20px;margin-top:1px;padding:0;border:0;border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:13px;line-height:18px;cursor:pointer;opacity:.45}',
      '.nlf-memo-item:hover .nlf-memo-more,.nlf-memo-more:focus-visible{opacity:1}',
      '.nlf-memo-goto{flex:none;width:20px;height:20px;margin-top:1px;padding:0;border:0;border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:13px;line-height:18px;cursor:pointer;opacity:.45}',
      '.nlf-memo-item:hover .nlf-memo-goto,.nlf-memo-goto:focus-visible{opacity:1;color:var(--dsw-alias-brand-primary)}',
      '::highlight(nlf-memo-quote){background-color:color-mix(in oklab, var(--dsw-alias-brand-primary) 32%, transparent)}',
      '.nlf-memo-cell{display:flex;flex-direction:column}',
      '.nlf-memo-actions{display:flex;flex-wrap:wrap;gap:6px;padding:4px 6px 6px 30px}',
      '.nlf-memo-action{padding:2px 8px;border:1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.28));border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;cursor:pointer}',
      '.nlf-memo-action:hover{background:var(--dsw-alias-fill-hover, rgba(127,127,127,.12))}',
      '.nlf-memo-header{display:inline-flex;align-items:center;gap:5px;height:24px;padding:0 8px;border:0;border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;cursor:pointer;white-space:nowrap}',
      '.nlf-memo-header:hover{background:var(--dsw-alias-fill-hover, rgba(127,127,127,.12))}',
    ].join('')

    function memoEmptySnapshot() {
      return {
        status: 'idle',
        groups: [],
        counts: { total: 0, unfinished: 0, done: false },
        review: { missing: false, turn: 0 },
        error: '',
        store: { ok: true, reason: '', recovered: false },
      }
    }

    /** 上一轮收尾是否漏掉了复核：面板顶部的提醒用。 */
    function memoReviewOf(raw) {
      const source = raw !== null && raw !== undefined && typeof raw === 'object' ? raw : {}
      return {
        missing: source.missing === true,
        turn: Number.isFinite(Number(source.turn)) ? Number(source.turn) : 0,
      }
    }

    /** 宿主返回的存储状态：区分「没有数据」与「读取失败 / 已用备份」。 */
    function memoStoreState(raw) {
      const source = raw !== null && raw !== undefined && typeof raw === 'object' ? raw : {}
      return {
        ok: source.ok !== false,
        reason: typeof source.reason === 'string' ? source.reason : '',
        recovered: source.recovered === true,
      }
    }

    const MEMO_MAX_DEPTH = 5

    /** 递归归一化一个节点；字符串按叶子处理。 */
    function normalizeMemoNode(raw, depth) {
      if (typeof raw === 'string') {
        const value = raw.trim()
        return value === '' ? null : { id: '', text: value, done: false, children: [] }
      }
      if (raw === null || typeof raw !== 'object' || typeof raw.text !== 'string' || raw.text.trim() === '') return null
      const children = []
      if (depth < MEMO_MAX_DEPTH && Array.isArray(raw.children)) {
        for (const child of raw.children) {
          const node = normalizeMemoNode(child, depth + 1)
          if (node !== null) children.push(node)
        }
      }
      const node = {
        id: String(raw.id ?? ''),
        text: raw.text,
        done: children.length > 0 ? children.every((child) => child.done === true) : raw.done === true,
        children,
      }
      if (typeof raw.callout === 'string' && MEMO_CALLOUT_LABEL[raw.callout.toUpperCase()] !== undefined) {
        node.callout = raw.callout.toUpperCase()
      }
      // 原文定位：条目菜单与行尾按钮按它回找聊天原文。
      if (typeof raw.quote === 'string' && raw.quote.trim() !== '') node.quote = raw.quote
      // 关闭来源：区分用户勾选、Agent 判定与宿主规则；旧数据没有该字段。
      if (typeof raw.closeReason === 'string' && raw.closeReason !== '') node.closeReason = raw.closeReason
      return node
    }

    function normalizeMemoDoc(raw) {
      const src = raw !== null && typeof raw === 'object' ? raw : {}
      const groups = Array.isArray(src.groups) ? src.groups : []
      const result = []
      for (const group of groups) {
        if (group === null || typeof group !== 'object') continue
        const items = []
        for (const item of Array.isArray(group.items) ? group.items : []) {
          const node = normalizeMemoNode(item, 0)
          if (node !== null) items.push(node)
        }
        if (items.length === 0) continue
        const entry = { turn: typeof group.turn === 'number' ? group.turn : 0, prompt: typeof group.prompt === 'string' ? group.prompt : '', items }
        if (group.newTurn === true) entry.newTurn = true
        result.push(entry)
      }
      return result
    }

    function memoCountOf(raw, groups) {
      if (raw !== null && typeof raw === 'object' && Number.isFinite(Number(raw.total))) {
        const total = Number(raw.total)
        const unfinished = Number.isFinite(Number(raw.unfinished)) ? Number(raw.unfinished) : 0
        return { total, unfinished, done: total > 0 && unfinished === 0 }
      }
      let total = 0
      let unfinished = 0
      for (const group of groups) {
        for (const item of group.items) {
          const leaves = item.children.length > 0 ? item.children : [item]
          for (const leaf of leaves) {
            total += 1
            if (leaf.done !== true) unfinished += 1
          }
        }
      }
      return { total, unfinished, done: total > 0 && unfinished === 0 }
    }

    /** 把整棵子树设为同一个完成状态；面板勾选同时记下来源，取消时清空。 */
    function memoSetSubtreeDone(node, done) {
      const children = node.children.map((child) => memoSetSubtreeDone(child, done))
      const next = { ...node, children, done }
      if (children.length === 0) {
        if (done) next.closeReason = 'user'
        else delete next.closeReason
      }
      return next
    }

    /** 整棵子树的叶子是否全部完成。 */
    function memoAllLeavesDone(node) {
      if (node.children.length === 0) return node.done === true
      return node.children.every(memoAllLeavesDone)
    }

    /** 在树里勾选一个节点：叶子翻转，有子节点则整组切换；沿途重算祖先。 */
    function memoToggleNodes(nodes, nodeId) {
      let changed = false
      const next = nodes.map((node) => {
        if (!changed && node.id === nodeId) {
          changed = true
          if (node.children.length === 0) {
            const done = node.done !== true
            const next = { ...node, done }
            if (done) next.closeReason = 'user'
            else delete next.closeReason
            return next
          }
          return memoSetSubtreeDone(node, !memoAllLeavesDone(node))
        }
        if (node.children.length === 0) return node
        const children = memoToggleNodes(node.children, nodeId)
        if (children === node.children) return node
        changed = true
        return { ...node, children, done: children.every((child) => child.done === true) }
      })
      return changed ? next : nodes
    }

    /** 本地翻转一份分组数据：勾选后沿途父项按推导值重算。 */
    function memoToggleGroups(groups, nodeId) {
      return groups.map((group) => {
        const items = memoToggleNodes(group.items, nodeId)
        return items === group.items ? group : { ...group, items }
      })
    }

    function memoStoreFor(sessionId) {
      let store = memoStores.get(sessionId)
      if (store === undefined) {
        store = createMemoStore(sessionId)
        memoStores.set(sessionId, store)
      }
      return store
    }

    function createMemoStore(sessionId) {
      const subscribers = new Set()
      let snapshot = memoEmptySnapshot()
      let timer = null
      let pending = false
      const publish = (next) => {
        snapshot = next
        for (const listener of [...subscribers]) {
          try {
            listener(snapshot)
          } catch {
            // 订阅者异常不影响其它订阅者。
          }
        }
      }
      const applyBody = (body) => {
        const groups = normalizeMemoDoc(body.doc)
        publish({
          status: 'ready',
          groups,
          counts: memoCountOf(body.counts, groups),
          review: memoReviewOf(body.review),
          error: '',
          store: memoStoreState(body.store),
        })
      }
      const load = () => {
        if (pending) return
        pending = true
        fetch(MEMO_URL + '?session=' + encodeURIComponent(sessionId), { headers: { accept: 'application/json' } })
          .then((response) => response.json())
          .then((body) => {
            if (body === null || body === undefined || body.ok !== true) throw new Error('memo read failed')
            applyBody(body)
          })
          .catch(() => {
            if (snapshot.status !== 'ready') publish({ ...snapshot, status: 'error', error: 'read' })
          })
          .finally(() => {
            pending = false
          })
      }
      const start = () => {
        if (timer === null) timer = setInterval(load, MEMO_POLL_MS)
        load()
      }
      const stop = () => {
        if (timer !== null) {
          clearInterval(timer)
          timer = null
        }
      }
      const post = (payload) =>
        fetch(MEMO_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) })
          .then(async (response) => {
            const status = response.status
            let body = null
            try {
              body = await response.json()
            } catch {
              body = null
            }
            if (!response.ok || body === null || body === undefined || body.ok !== true) return { ok: false, status }
            applyBody(body)
            return { ok: true, status }
          })
          .catch(() => ({ ok: false, status: 0 }))
      return {
        getSnapshot: () => snapshot,
        subscribe(listener) {
          subscribers.add(listener)
          listener(snapshot)
          if (subscribers.size === 1) start()
          return () => {
            subscribers.delete(listener)
            if (subscribers.size === 0) stop()
          }
        },
        refresh: load,
        toggle(nodeId) {
          const payload = { op: 'toggle', session: sessionId, nodeId }
          // 先本地翻转再写宿主：点击立刻有反馈，写入失败时回滚并由面板提示原因。
          const previous = snapshot
          const nextGroups = memoToggleGroups(snapshot.groups, nodeId)
          publish({ status: 'ready', groups: nextGroups, counts: memoCountOf(null, nextGroups), error: '', store: snapshot.store })
          return post(payload).then((result) => {
            if (!result.ok) publish(previous)
            return result
          })
        },
      }
    }

    function useMemoSnapshot(store) {
      const [snapshot, setSnapshot] = React.useState(() => store.getSnapshot())
      React.useEffect(() => store.subscribe(setSnapshot), [store])
      return snapshot
    }

    function memoNoopInputHook() {
      return ''
    }

    function memoAppendToDraft(sessionId, text) {
      const entry = memoInputs.get(sessionId)
      if (entry === undefined || entry.actions === null || entry.actions === undefined) return false
      const actions = entry.actions
      const draft = typeof entry.getDraft === 'function' ? entry.getDraft() : ''
      try {
        if (typeof actions.captureInsertion === 'function' && typeof actions.insertText === 'function') {
          const span = actions.captureInsertion()
          const prefix = typeof draft === 'string' && draft.trim() !== '' ? '\n' : ''
          if (actions.insertText(prefix + text, span)) return true
        }
        if (typeof actions.setDraft === 'function') {
          actions.setDraft((typeof draft === 'string' && draft.trim() !== '' ? draft + '\n' : '') + text)
          return true
        }
      } catch {
        return false
      }
      return false
    }

    function memoCopyText(text) {
      try {
        if (navigator.clipboard !== null && navigator.clipboard !== undefined && typeof navigator.clipboard.writeText === 'function') {
          return navigator.clipboard.writeText(text).catch(() => false)
        }
      } catch {
        return Promise.resolve(false)
      }
      return Promise.resolve(false)
    }

    function MemoCheckGlyph() {
      return h(
        'svg',
        { width: 10, height: 10, viewBox: '0 0 10 10', 'aria-hidden': 'true' },
        h('path', { d: 'm1.5 5.3 2.4 2.4 4.6-5.2', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' }),
      )
    }

    function MemoGuideIcon(props) {
      return h(FeatureIcon, { name: 'memo', size: props !== null && props !== undefined && props.size ? props.size : 20 })
    }

    const MEMO_CALLOUTS = ['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION']
    const MEMO_CALLOUT_LABEL = {
      NOTE: 'memo.callout.note',
      TIP: 'memo.callout.tip',
      IMPORTANT: 'memo.callout.important',
      WARNING: 'memo.callout.warning',
      CAUTION: 'memo.callout.caution',
    }
    const MEMO_CALLOUT_HEAD = /^\s{0,3}>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i
    const MEMO_QUOTE_LINE = /^\s{0,3}>\s?/
    const MEMO_UL_LINE = /^\s{0,3}[-*]\s+/
    const MEMO_OL_LINE = /^\s{0,3}\d+[.)]\s+/
    const MEMO_INLINE = /(\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\(https?:\/\/[^)\s]+\))/g

    /** 行内 Markdown：粗体、行内代码、链接；其余原样显示。 */
    function memoInline(text, keyPrefix) {
      const source = String(text)
      const nodes = []
      let index = 0
      let match
      MEMO_INLINE.lastIndex = 0
      while ((match = MEMO_INLINE.exec(source)) !== null) {
        if (match.index > index) nodes.push(source.slice(index, match.index))
        const token = match[0]
        const key = keyPrefix + ':' + match.index
        if (token.startsWith('**')) {
          nodes.push(h('strong', { key }, token.slice(2, -2)))
        } else if (token.startsWith('`')) {
          nodes.push(h('code', { key, className: 'nlf-memo-code' }, token.slice(1, -1)))
        } else {
          const split = token.indexOf('](')
          const label = token.slice(1, split)
          const url = token.slice(split + 2, -1)
          nodes.push(h('a', { key, className: 'nlf-memo-link', href: url, target: '_blank', rel: 'noreferrer noopener' }, label))
        }
        index = match.index + token.length
      }
      if (index < source.length) nodes.push(source.slice(index))
      return nodes.length > 0 ? nodes : [source]
    }

    /** 块级解析：段落、无序/有序列表、引用与 callout。只产出 React 元素，不解析 HTML。 */
    function memoBlocks(text) {
      const lines = String(text).split(/\r?\n/)
      const blocks = []
      let index = 0
      while (index < lines.length) {
        const line = lines[index]
        const head = MEMO_CALLOUT_HEAD.exec(line)
        if (head !== null) {
          const body = []
          if (head[2].trim() !== '') body.push(head[2].trim())
          index += 1
          while (index < lines.length && MEMO_QUOTE_LINE.test(lines[index])) {
            body.push(lines[index].replace(MEMO_QUOTE_LINE, '').trim())
            index += 1
          }
          blocks.push({ type: 'callout', kind: head[1].toUpperCase(), lines: body })
          continue
        }
        if (line.trim() === '') {
          index += 1
          continue
        }
        if (MEMO_QUOTE_LINE.test(line)) {
          const body = []
          while (index < lines.length && MEMO_QUOTE_LINE.test(lines[index])) {
            body.push(lines[index].replace(MEMO_QUOTE_LINE, '').trim())
            index += 1
          }
          blocks.push({ type: 'quote', lines: body })
          continue
        }
        if (MEMO_UL_LINE.test(line) || MEMO_OL_LINE.test(line)) {
          const ordered = MEMO_OL_LINE.test(line)
          const marker = ordered ? MEMO_OL_LINE : MEMO_UL_LINE
          const items = []
          while (index < lines.length && marker.test(lines[index])) {
            items.push(lines[index].replace(marker, ''))
            index += 1
          }
          blocks.push({ type: ordered ? 'ol' : 'ul', items })
          continue
        }
        const paragraph = [line.trim()]
        index += 1
        while (index < lines.length) {
          const next = lines[index]
          if (next.trim() === '' || MEMO_CALLOUT_HEAD.test(next) || MEMO_QUOTE_LINE.test(next) || MEMO_UL_LINE.test(next) || MEMO_OL_LINE.test(next)) break
          paragraph.push(next.trim())
          index += 1
        }
        blocks.push({ type: 'p', text: paragraph.join(' ') })
      }
      return blocks
    }

    /** 去掉 Markdown 记号，用于 title 与计数等纯文本场合。 */
    function memoPlain(text) {
      return String(text)
        .replace(/^\[(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/i, '')
        .replace(/\[([^\]]+)\]\(https?:\/\/[^)\s]+\)/g, '$1')
        .replace(/[*`>]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
    }

    /** 渲染一条条目的 Markdown；显式 callout 或正文里的 callout 块都按类型着色。 */
    function MemoMarkdown(props) {
      const text = typeof props.text === 'string' ? props.text : ''
      let callout = props.callout
      let body = text
      if (callout === undefined) {
        const legacy = /^\[(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*([\s\S]*)$/i.exec(text)
        if (legacy !== null) {
          callout = legacy[1].toUpperCase()
          body = legacy[2]
        }
      }
      const renderLines = (lines, prefix) => lines.map((line, lineIndex) => (line.trim() === '' ? null : h('p', { key: prefix + lineIndex }, memoInline(line, prefix + lineIndex))))
      const nodes = []
      memoBlocks(body).forEach((block, blockIndex) => {
        const key = 'b' + blockIndex
        if (block.type === 'callout') {
          nodes.push(h('div', { key, className: 'nlf-memo-callout callout-' + block.kind.toLowerCase() },
            h('div', { className: 'nlf-memo-callout-title' }, t(MEMO_CALLOUT_LABEL[block.kind])),
            renderLines(block.lines, key + ':'),
          ))
          return
        }
        if (block.type === 'quote') {
          nodes.push(h('blockquote', { key, className: 'nlf-memo-quote' }, renderLines(block.lines, key + ':')))
          return
        }
        if (block.type === 'ul' || block.type === 'ol') {
          nodes.push(h(block.type === 'ul' ? 'ul' : 'ol', { key, className: 'nlf-memo-list' },
            block.items.map((item, itemIndex) => h('li', { key: 'i' + itemIndex }, memoInline(item, key + ':' + itemIndex))),
          ))
          return
        }
        nodes.push(h('p', { key }, memoInline(block.text, key)))
      })
      if (callout !== undefined) {
        return h('div', { className: 'nlf-memo-callout callout-' + callout.toLowerCase() },
          h('div', { className: 'nlf-memo-callout-title' }, t(MEMO_CALLOUT_LABEL[callout])),
          nodes,
        )
      }
      return h('div', { className: 'nlf-memo-md' }, nodes)
    }

    /** 关闭来源的短标签与完整说明；没有记录（旧数据）时返回 null。 */
    function memoClosedOf(reason) {
      if (reason === 'user') return { tag: t('memo.closed.user'), tip: t('memo.closed.userTip') }
      if (reason === 'agent-done') return { tag: t('memo.closed.agent'), tip: t('memo.closed.agentDone') }
      if (reason === 'agent-obsolete') return { tag: t('memo.closed.agent'), tip: t('memo.closed.agentObsolete') }
      if (reason === 'agent-duplicate') return { tag: t('memo.closed.agent'), tip: t('memo.closed.agentDuplicate') }
      if (reason === 'rule-superseded') return { tag: t('memo.closed.rule'), tip: t('memo.closed.ruleSuperseded') }
      if (reason === 'rule-deduped') return { tag: t('memo.closed.rule'), tip: t('memo.closed.ruleDeduped') }
      if (reason === 'rule-confirmed') return { tag: t('memo.closed.rule'), tip: t('memo.closed.ruleConfirmed') }
      if (reason === 'rule-semantic') return { tag: t('memo.closed.rule'), tip: t('memo.closed.ruleSemantic') }
      return null
    }

    function MemoRow(props) {
      const done = props.done === true
      const actions = props.actions
      const plain = memoPlain(props.text)
      const closed = done ? memoClosedOf(props.closeReason) : null
      const calloutLabel = props.callout !== undefined && MEMO_CALLOUT_LABEL[props.callout] !== undefined
        ? '[' + t(MEMO_CALLOUT_LABEL[props.callout]) + '] '
        : ''
      const runDoubleClick = () => {
        const mode = cfg !== null && cfg !== undefined && cfg.memo !== null && cfg.memo !== undefined ? cfg.memo.doubleClick : 'append'
        if (mode === 'menu') props.onMenu()
        else if (mode === 'copy') actions.copy(props.text)
        else if (mode === 'append') actions.append(props.text)
      }
      return h(
        'div',
        { className: 'nlf-memo-cell' },
        h(
          'div',
          {
            className: 'nlf-memo-item' + (done ? ' nlf-memo-item-done' : ''),
            title: closed === null ? plain : plain + ' · ' + closed.tip,
            onDoubleClick: runDoubleClick,
            onContextMenu: (event) => {
              event.preventDefault()
              props.onMenu()
            },
          },
          props.foldable === true
            ? h('button', {
              type: 'button',
              className: 'nlf-memo-fold',
              'aria-expanded': props.open === true,
              'aria-label': t(props.open === true ? 'memo.foldClose' : 'memo.foldOpen'),
              title: t(props.open === true ? 'memo.foldClose' : 'memo.foldOpen'),
              onClick: (event) => {
                event.stopPropagation()
                if (typeof props.onFold === 'function') props.onFold()
              },
            })
            : h('span', { className: 'nlf-memo-fold-gap', 'aria-hidden': 'true' }),
          h('button', {
            type: 'button',
            role: 'checkbox',
            'aria-checked': done,
            className: 'nlf-memo-check' + (done ? ' done' : ''),
            title: t(done ? 'memo.menu.uncomplete' : 'memo.menu.complete'),
            onClick: (event) => {
              event.stopPropagation()
              if (typeof props.onToggle === 'function') props.onToggle()
            },
          }, done ? h(MemoCheckGlyph, null) : null),
          h('div', { className: 'nlf-memo-text' + (done ? ' done' : '') },
            done
              ? h('span', { className: 'nlf-memo-plain' },
                  calloutLabel !== ''
                    ? h('span', { className: 'nlf-memo-callout-tag callout-' + String(props.callout).toLowerCase() }, calloutLabel)
                    : null,
                  plain,
                )
              : h(MemoMarkdown, { text: props.text, callout: props.callout }),
          ),
          closed !== null
            ? h('span', { className: 'nlf-memo-closed-tag', title: closed.tip }, '[' + closed.tag + ']')
            : null,
          props.foldedOpen > 0
            ? h('span', {
              className: 'nlf-memo-count',
              title: t('memo.foldedOpen', { count: props.foldedOpen }),
            }, String(props.foldedOpen))
            : null,
          props.onJump !== undefined
            ? h('button', {
              type: 'button',
              className: 'nlf-memo-goto',
              'aria-label': t('memo.menu.jump'),
              title: t('memo.menu.jump'),
              onClick: (event) => {
                event.stopPropagation()
                props.onJump()
              },
            }, '↗')
            : null,
          h('button', {
            type: 'button',
            className: 'nlf-memo-more',
            'aria-label': t('memo.menu.more'),
            title: t('memo.menu.more'),
            onClick: (event) => {
              event.stopPropagation()
              props.onMenu()
            },
          }, '⋯'),
        ),
        props.menuOpen === true
          ? h(
              'div',
              { className: 'nlf-memo-actions' },
              props.onJump !== undefined
                ? h('button', { type: 'button', className: 'nlf-memo-action', onClick: () => { props.onMenuClose(); props.onJump() } }, t('memo.menu.jump'))
                : null,
              h('button', { type: 'button', className: 'nlf-memo-action', onClick: () => { props.onMenuClose(); actions.append(props.text) } }, t('memo.menu.append')),
              h('button', { type: 'button', className: 'nlf-memo-action', onClick: () => { props.onMenuClose(); actions.copy(props.text) } }, t('memo.menu.copy')),
              h('button', {
                type: 'button',
                className: 'nlf-memo-action',
                onClick: () => {
                  props.onMenuClose()
                  if (typeof props.onToggle === 'function') props.onToggle()
                },
              }, t(done ? 'memo.menu.uncomplete' : 'memo.menu.complete')),
            )
          : null,
      )
    }

    /** 该轮在 Chat 里已渲染的行。 */
    function memoTurnRows(turn) {
      return Array.from(document.querySelectorAll('[data-chat-turn="' + turn + '"]'))
    }

    /** 已载入轮次里最靠前的轮号；一屏都没有时返回 null。 */
    function memoOldestLoadedTurn() {
      let oldest = null
      for (const row of document.querySelectorAll('[data-chat-turn]')) {
        const value = Number(row.getAttribute('data-chat-turn'))
        if (!Number.isSafeInteger(value)) continue
        if (oldest === null || value < oldest) oldest = value
      }
      return oldest
    }

    /** 让 Chat 载入一段更早的历史：优先走会话作用域服务，退回点 Chat 的「加载更早」。 */
    async function memoLoadOlderPage(sessionId) {
      if (memoSessions !== null && typeof memoSessions.scope === 'function') {
        try {
          const scope = memoSessions.scope(sessionId)
          const conversation = scope !== null && scope !== undefined ? scope.conversation : null
          if (conversation !== null && conversation !== undefined && typeof conversation.loadOlder === 'function') {
            await conversation.loadOlder()
            return 'service'
          }
        } catch {
          // 会话未保留、或该作用域没有 conversation 时退回按钮点击。
        }
      }
      const column = document.querySelector('[data-chat-flow]')
      const button = column === null ? null : column.querySelector(':scope > div > button[type="button"]')
      if (button === null || button.disabled === true) return false
      button.click()
      return 'button'
    }

    /**
     * 把 Chat 历史定位到第 N 轮：滚动到该轮第一个可见行并短暂高亮。
     *
     * 该轮还没载入时按会话作用域的 `loadOlder()` 逐页往前翻；翻到历史尽头仍没有才回调。
     * 该轮的行若被折叠隐藏，退到它前面最近的可见兄弟，至少把视口带到那个位置。
     */
    async function memoJumpToTurn(sessionId, turn, onMissing) {
      const highlight = (element) => {
        try {
          element.classList.add('nlf-memo-flash')
          window.setTimeout(() => element.classList.remove('nlf-memo-flash'), 1600)
        } catch {
          // 高亮失败不影响定位。
        }
      }
      const land = (row) => {
        row.scrollIntoView({ block: 'start' })
        highlight(row)
      }
      const visibleOf = (rows) => rows.find((row) => !row.hasAttribute('hidden'))
      const substituteOf = (rows) => {
        for (const row of rows) {
          let node = row.previousElementSibling
          while (node !== null && node.hasAttribute('hidden')) node = node.previousElementSibling
          if (node !== null) return node
        }
        return null
      }
      const initial = visibleOf(memoTurnRows(turn))
      if (initial !== undefined) {
        land(initial)
        return true
      }
      let oldest = memoOldestLoadedTurn()
      let empty = 0
      let pages = 0
      let viaService = false
      for (let attempt = 0; attempt < 24; attempt += 1) {
        const loaded = await memoLoadOlderPage(sessionId)
        if (loaded === false) break
        pages += 1
        if (loaded === 'service') viaService = true
        await new Promise((resolve) => window.setTimeout(resolve, 180))
        const hit = visibleOf(memoTurnRows(turn))
        if (hit !== undefined) {
          land(hit)
          return true
        }
        const next = memoOldestLoadedTurn()
        if (next === null) {
          empty += 1
          if (empty >= 3) break
          continue
        }
        // 每翻一页最靠前的轮号都会变小；不变说明已经到历史开头。
        if (oldest !== null && next >= oldest) break
        oldest = next
      }
      const late = visibleOf(memoTurnRows(turn))
      if (late !== undefined) {
        land(late)
        return true
      }
      const substitute = substituteOf(memoTurnRows(turn))
      if (substitute !== null) {
        substitute.scrollIntoView({ block: 'start' })
        highlight(substitute)
        return true
      }
      if (typeof onMissing === 'function') {
        const earliest = memoOldestLoadedTurn()
        const parts = [
          '已翻 ' + pages + ' 页',
          earliest === null ? 'Chat 里没有轮次' : 'Chat 里最早是第 ' + earliest + ' 轮',
          memoSessions === null ? '会话服务不可用' : viaService ? '已用会话服务翻页' : '只能点按钮翻页',
        ]
        onMissing(parts.join('；'))
      }
      return false
    }

    /** 与宿主侧一致的原位检索键：去掉行首列表/引用标记、Markdown 记号与空白，保留标点。 */
    function memoQuoteKey(value) {
      return String(value === null || value === undefined ? '' : value)
        .replace(/[\u200b-\u200d\ufeff]/g, '')
        .replace(/^\s{0,3}(?:>\s*)*(?:(?:[-*+]|\d{1,2}[.)])\s+)?(?:\[[ xX]\]\s+)?/gm, '')
        .replace(/\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/gi, '')
        .replace(/[*_~`#|]/g, '')
        .replace(/\s+/g, '')
        .toLowerCase()
    }

    /** 收集元素内可读文本节点，跳过隐藏、装饰与控件。 */
    function memoQuoteTextNodes(root) {
      const nodes = []
      if (typeof document.createTreeWalker !== 'function') return nodes
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          if (typeof node.nodeValue !== 'string' || node.nodeValue.trim() === '') return NodeFilter.FILTER_REJECT
          const parent = node.parentElement
          if (parent === null) return NodeFilter.FILTER_REJECT
          if (parent.closest('script,style,noscript,button,[hidden],[aria-hidden="true"]')) return NodeFilter.FILTER_REJECT
          return NodeFilter.FILTER_ACCEPT
        },
      })
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) nodes.push(node)
      return nodes
    }

    /** 在一组聊天行里按检索键找原文；命中时返回覆盖原文的 Range。 */
    function memoFindQuoteRange(rows, key) {
      if (key.length < 2) return null
      for (const row of rows) {
        if (row.hasAttribute('hidden')) continue
        const nodes = memoQuoteTextNodes(row)
        if (nodes.length === 0) continue
        let text = ''
        const spans = []
        for (const node of nodes) {
          const start = text.length
          text += node.nodeValue
          spans.push({ node, start, end: text.length })
        }
        let norm = ''
        const offsets = []
        for (let index = 0; index < text.length; index += 1) {
          const ch = text[index]
          if (ch === '\u200b' || ch === '\u200c' || ch === '\u200d' || ch === '\ufeff') continue
          if (/^[*_~`#|]$/.test(ch)) continue
          if (/\s/.test(ch)) continue
          norm += ch.toLowerCase()
          offsets.push(index)
        }
        const at = norm.indexOf(key)
        if (at < 0) continue
        const startOffset = offsets[at]
        const endOffset = offsets[at + key.length - 1] + 1
        const ownerOf = (offset) => spans.find((span) => offset >= span.start && offset < span.end)
        const first = ownerOf(startOffset)
        const last = ownerOf(endOffset - 1)
        if (first === undefined || last === undefined) continue
        const range = document.createRange()
        range.setStart(first.node, startOffset - first.start)
        range.setEnd(last.node, endOffset - last.start)
        return range
      }
      return null
    }

    /** 短暂标出命中区间：优先 CSS Custom Highlight，退回到块级元素的闪烁。 */
    function memoFlashRange(range) {
      try {
        if (typeof window.Highlight === 'function' && window.CSS !== undefined && window.CSS.highlights !== undefined) {
          window.CSS.highlights.set('nlf-memo-quote', new window.Highlight(range))
          window.setTimeout(() => {
            try {
              window.CSS.highlights.delete('nlf-memo-quote')
            } catch {
              // 清理失败不影响定位。
            }
          }, 2600)
          return
        }
      } catch {
        // 嵌入环境不支持 Highlight 时改用闪烁。
      }
      const parent = range.startContainer.parentElement
      if (parent === null) return
      try {
        parent.classList.add('nlf-memo-flash')
        window.setTimeout(() => parent.classList.remove('nlf-memo-flash'), 1600)
      } catch {
        // 闪烁失败不影响定位。
      }
    }

    /** 滚动到命中位置并标出来。 */
    function memoLandRange(range) {
      const parent = range.startContainer.parentElement
      if (parent !== null) parent.scrollIntoView({ block: 'center' })
      memoFlashRange(range)
    }

    /**
     * 跳到条目对应的聊天原文：先等该轮载入，再在该轮的聊天行里按原文检索并高亮。
     * 找不到原文时退回轮次定位（仍把视口带到该轮），由调用方提示「没定位到原文」。
     * @param options - `onFallback` 原文没定位到、`onMissing` 连该轮都找不到时调用。
     */
    async function memoJumpToQuote(sessionId, turn, quote, options) {
      const handlers = options !== null && options !== undefined ? options : {}
      // 先按原文定位找；正文作为第二选择（条目被更全的写法替换后 quote 可能落后）。
      const keys = []
      for (const value of [quote, handlers.text]) {
        const key = memoQuoteKey(value)
        if (key.length >= 4 && !keys.includes(key)) keys.push(key)
      }
      if (turn <= 0) {
        if (typeof handlers.onMissing === 'function') handlers.onMissing('')
        return false
      }
      // 摘录太短时无法可靠匹配：只把视口带到该轮。
      if (keys.length === 0) {
        const landed = await memoJumpToTurn(sessionId, turn, (diagnostics) => {
          if (typeof handlers.onMissing === 'function') handlers.onMissing(diagnostics)
        })
        if (landed && typeof handlers.onFallback === 'function') handlers.onFallback()
        return false
      }
      const findIn = (rows) => {
        for (const key of keys) {
          const hit = memoFindQuoteRange(rows, key)
          if (hit !== null) return hit
        }
        return null
      }
      let rows = memoTurnRows(turn)
      let pages = 0
      while (rows.length === 0 && pages < 24) {
        const loaded = await memoLoadOlderPage(sessionId)
        if (loaded === false) break
        pages += 1
        await new Promise((resolve) => window.setTimeout(resolve, 180))
        rows = memoTurnRows(turn)
      }
      const hit = findIn(rows)
      if (hit !== null) {
        memoLandRange(hit)
        return true
      }
      // 该轮的行已渲染但原文被折叠隐藏时，再在整个聊天区里找一次；
      // 该轮整体未载入时不做全页搜索，避免跳到别的轮次里相同的句子。
      if (rows.length > 0) {
        const anywhere = findIn(Array.from(document.querySelectorAll('[data-chat-turn]')))
        if (anywhere !== null) {
          memoLandRange(anywhere)
          return true
        }
      }
      const landed = await memoJumpToTurn(sessionId, turn, (diagnostics) => {
        if (typeof handlers.onMissing === 'function') handlers.onMissing(diagnostics)
      })
      if (landed && typeof handlers.onFallback === 'function') handlers.onFallback()
      return false
    }

    /** 子树里未完成的叶子数。 */
    function memoUnfinishedLeaves(node) {
      let unfinished = 0
      const walk = (item) => {
        if (item.children.length === 0) {
          if (item.done !== true) unfinished += 1
          return
        }
        item.children.forEach(walk)
      }
      walk(node)
      return unfinished
    }

    /**
     * 一条条目连同它的子树：有子任务时可单独折叠，整棵子树勾完后自动收起。
     *
     * 手动切换后保持用户选择，直到完成状态再次翻转；工具栏的批量操作按模式响应一次。
     */
    function MemoNode(props) {
      const node = props.node
      const hasChildren = node.children.length > 0
      const done = node.done === true
      const [open, setOpen] = React.useState(!done)
      const previous = React.useRef(done)
      React.useEffect(() => {
        if (previous.current !== done) {
          setOpen(!done)
          previous.current = done
        }
      }, [done])
      const bulk = props.bulk
      // 记下已响应的版本：子树重新挂载时不为更早的批量动作再收起一次。
      const seen = React.useRef(bulk === undefined || bulk === null ? 0 : bulk.version)
      React.useEffect(() => {
        if (bulk === undefined || bulk === null || bulk.version === 0) return
        if (bulk.version === seen.current) return
        seen.current = bulk.version
        if (bulk.mode === 'expand') setOpen(true)
        else if (bulk.mode === 'collapse') setOpen(false)
        else if (bulk.mode === 'collapseDone' && done) setOpen(false)
      }, [bulk, done])
      const folded = hasChildren && !open
      return h(
        'div',
        { className: 'nlf-memo-node' + (folded ? ' nlf-memo-node-folded' : '') },
        h(MemoRow, {
          text: node.text,
          callout: node.callout,
          done: node.done,
          closeReason: node.closeReason,
          menuOpen: props.menuKey === node.id,
          actions: props.actions,
          foldable: hasChildren,
          open,
          foldedOpen: folded ? memoUnfinishedLeaves(node) : 0,
          onFold: () => setOpen((value) => !value),
          onMenu: () => props.onMenu(node.id),
          onMenuClose: props.onMenuClose,
          onToggle: () => props.actions.toggle(node.id),
          onJump: props.jumpable ? () => props.onJumpQuote(props.turn, node) : undefined,
        }),
        hasChildren && open
          ? h('div', { className: 'nlf-memo-children' }, node.children.map((child) => h(MemoNode, { ...props, key: child.id, node: child })))
          : null,
      )
    }

    /** 一组条目里的叶子；完成判定与汇总计数都按叶子算。 */
    function memoLeavesOf(items) {
      const leaves = []
      const collect = (node) => {
        if (node.children.length > 0) node.children.forEach(collect)
        else leaves.push(node)
      }
      items.forEach(collect)
      return leaves
    }

    function MemoGroup(props) {
      const group = props.group
      // 压缩后轮次缺失的条目单独成组：编号只是排序占位，组头写「(新一轮)」，也不提供跳转。
      const synthetic = group.newTurn === true
      // 原文跳转依赖真实轮次：合成组没有聊天落点，不提供入口。
      const jumpable = !synthetic && group.turn > 0 && typeof props.onJumpQuote === 'function'
      const label = synthetic ? t('memo.newTurn') : (group.turn > 0 ? t('memo.turn', { turn: group.turn }) : t('memo.untitledTurn'))
      const leaves = memoLeavesOf(group.items)
      const allDone = leaves.length > 0 && leaves.every((leaf) => leaf.done === true)
      // 全部处理完的轮次默认收起；状态翻转时同步展开/收起，手动切换后保持用户选择。
      const [open, setOpen] = React.useState(!allDone)
      const previous = React.useRef(allDone)
      React.useEffect(() => {
        if (previous.current !== allDone) {
          setOpen(!allDone)
          previous.current = allDone
        }
      }, [allDone])
      // 工具栏的批量操作：每次动作换一个 version，分组按模式响应一次。
      const bulk = props.bulk
      React.useEffect(() => {
        if (bulk === undefined || bulk === null || bulk.version === 0) return
        if (bulk.mode === 'expand') setOpen(true)
        else if (bulk.mode === 'collapse') setOpen(false)
        else if (bulk.mode === 'collapseDone' && allDone) setOpen(false)
      }, [bulk, allDone])
      const renderNode = (node) => h(MemoNode, {
        key: node.id,
        node,
        bulk: props.bulk,
        turn: group.turn,
        jumpable,
        menuKey: props.menuKey,
        actions: props.actions,
        onMenu: props.onMenu,
        onMenuClose: props.onMenuClose,
        onJumpQuote: props.onJumpQuote,
      })
      return h(
        'section',
        {
          className: 'nlf-memo-group' + (allDone ? ' nlf-memo-group-done' : '') + (allDone && !open ? ' nlf-memo-group-folded' : ''),
          'data-memo-done': allDone ? '1' : '0',
        },
        h(
          'header',
          {
            className: 'nlf-memo-head',
            role: 'button',
            tabIndex: 0,
            title: t(open ? 'memo.collapse' : 'memo.expand'),
            onClick: () => setOpen((value) => !value),
            onKeyDown: (event) => {
              if (event.key !== 'Enter' && event.key !== ' ') return
              event.preventDefault()
              setOpen((value) => !value)
            },
          },
          group.turn > 0 && !synthetic
            ? h(
              'button',
              {
                type: 'button',
                className: 'nlf-memo-turn nlf-memo-jump',
                title: t('memo.jump', { turn: group.turn }),
                'aria-label': t('memo.jump', { turn: group.turn }),
                onClick: (event) => {
                  event.stopPropagation()
                  if (typeof props.onJump === 'function') props.onJump(group.turn)
                },
                onKeyDown: (event) => event.stopPropagation(),
              },
              label,
            )
            : h('span', { className: 'nlf-memo-turn' }, label),
          h('span', { className: 'nlf-memo-prompt' }, group.prompt),
          allDone ? h('span', { className: 'nlf-memo-done', 'aria-hidden': 'true' }, '✓') : null,
        ),
        open ? group.items.map(renderNode) : null,
      )
    }

    /** 提取模型选择：供应商与模型都用下拉，空值表示跟随默认模型。 */
    function MemoModelPicker(props) {
      const config = props.config
      const catalog = useModelCatalog()
      const opencodeGo = useOpencodeGoState()
      const allGroups = catalog !== null && catalog !== undefined && Array.isArray(catalog.groups) ? catalog.groups : []
      const groups = opencodeGoPickerGroups(allGroups, opencodeGo)
      const memo = config.memo
      const savedProvider = allGroups.find((group) => group !== null && group !== undefined && group.id === memo.extractProvider) || null
      const isOpenRoute = memo.extractProvider !== '' && isOpencodeGoRoute(memo.extractProvider, opencodeGo)
      const provider = memo.extractProvider === ''
        ? null
        : isOpenRoute
          ? (groups.find((group) => group.id === 'opencode-go') || savedProvider)
          : (groups.find((group) => group !== null && group !== undefined && group.id === memo.extractProvider) || savedProvider)
      const models = provider !== null && Array.isArray(provider.models) ? provider.models : []
      const unavailableProvider = memo.extractProvider !== '' && !isOpenRoute && savedProvider !== null && !groups.some((group) => group.id === savedProvider.id)
      const providerOptions = [...groups]
      if (unavailableProvider) providerOptions.push({ id: savedProvider.id, name: savedProvider.name || savedProvider.id, models: [] })
      const setMemo = (patch) => save({ ...config, memo: { ...config.memo, ...patch } })
      const onProvider = (value) => {
        if (value === '') {
          setMemo({ extractProvider: '', extractModel: '' })
          return
        }
        const next = groups.find((group) => group !== null && group !== undefined && group.id === value) || null
        const first = next !== null && Array.isArray(next.models) && next.models.length > 0 && next.models[0] !== null && typeof next.models[0].id === 'string' ? next.models[0].id : ''
        setMemo({ extractProvider: value, extractModel: first })
      }
      const following = memo.extractProvider === ''
      let hint
      if (catalog === null || catalog === undefined) hint = t('defaultModel.loading')
      else if (following) hint = t('memo.extractModelHint', { provider: config.defaultModel.provider || '—', model: config.defaultModel.model || '—' })
      else if (unavailableProvider) hint = t('defaultModel.openOnly', { provider: memo.extractProvider })
      else if (provider === null || !models.some((model) => model !== null && model.id === memo.extractModel)) hint = t('defaultModel.missing')
      else hint = t('memo.extractUsing', { provider: provider.name || provider.id, model: memo.extractModel })
      return h(
        'div',
        { style: styles.config },
        h(
          'div',
          { style: styles.keyRow, className: 'nlf-settings-row' },
          h('span', { style: styles.keyName, className: 'nlf-settings-label' }, h('span', { style: styles.keyHint }, t('memo.extractProvider'))),
          h(
            'select',
            { style: styles.select, className: 'nlf-settings-input', value: memo.extractProvider, onChange: (event) => onProvider(event.target.value) },
            h('option', { value: '' }, t('memo.followDefault')),
            providerOptions.map((group) => h('option', { key: group.id, value: group.id }, group.name || group.id)),
          ),
        ),
        h(
          'div',
          { style: styles.keyRow, className: 'nlf-settings-row' },
          h('span', { style: styles.keyName, className: 'nlf-settings-label' }, h('span', { style: styles.keyHint }, t('memo.extractModel'))),
          h(
            'select',
            {
              style: styles.select,
              className: 'nlf-settings-input',
              value: memo.extractModel,
              disabled: provider === null || unavailableProvider,
              onChange: (event) => setMemo({ extractModel: event.target.value }),
            },
            h('option', { value: '' }, t('memo.followDefault')),
            models.map((model) => h('option', { key: model.id, value: model.id }, modelDisplayName(provider.id, model, opencodeGo))),
          ),
        ),
        hint === '' ? null : h('p', { style: styles.note }, hint),
      )
    }

    /** 面板内内联设置抽屉：与插件配置页的备忘录卡片同一套分项配置，常用开关就近改。 */
    function MemoSettingsDrawer() {
      const config = useConfig()
      const setMemo = (key, value) => save({ ...config, memo: { ...config.memo, [key]: value } })
      return h(
        'div',
        { className: 'nlf-memo-drawer' },
        h(ToggleRow, {
          label: t('memo.injectLabel'),
          description: t('memo.injectDesc'),
          checked: config.memo.injectPrompt,
          onChange: (value) => setMemo('injectPrompt', value),
        }),
        h(MemoPromptBox, {
          label: t('memo.reviewPromptLabel'),
          hint: t('memo.reviewPromptHint'),
          value: config.memo.reviewPrompt,
          onChange: (value) => setMemo('reviewPrompt', value),
          fallback: memoDefaults.review,
        }),
        h(ToggleRow, {
          label: t('memo.extractLabel'),
          description: t('memo.extractDesc'),
          checked: config.memo.autoExtract,
          onChange: (value) => setMemo('autoExtract', value),
        }),
        h(ToggleRow, {
          label: t('memo.semanticLabel'),
          description: t('memo.semanticDesc'),
          checked: config.memo.semanticDedupe,
          onChange: (value) => setMemo('semanticDedupe', value),
        }),
        h(ToggleRow, {
          label: t('memo.calloutsLabel'),
          description: t('memo.calloutsDesc'),
          checked: config.memo.autoCallouts,
          onChange: (value) => setMemo('autoCallouts', value),
        }),
        h(MemoModelPicker, { config }),
        h(MemoPromptBox, {
          label: t('memo.extractPromptLabel'),
          hint: t('memo.extractPromptHint'),
          value: config.memo.extractPrompt,
          onChange: (value) => setMemo('extractPrompt', value),
          fallback: memoDefaults.prompt,
        }),
        h(ToggleRow, {
          label: t('memo.autoCloseLabel'),
          description: t('memo.autoCloseDesc'),
          checked: config.memo.autoCloseDone,
          onChange: (value) => setMemo('autoCloseDone', value),
        }),
        h(MemoDoubleClickRow, { value: config.memo.doubleClick, onChange: (value) => setMemo('doubleClick', value) }),
        h('p', { style: styles.note, className: 'nlf-memo-hint' }, t('memo.masterHint')),
        h('p', { className: 'nlf-memo-build' }, '备忘面板 ' + MEMO_BUILD),
      )
    }

    function MemoPanel(props) {
      const sessionId = props.sessionId
      const store = memoStoreFor(sessionId)
      const snapshot = useMemoSnapshot(store)
      const useInput = typeof props.useInput === 'function' ? props.useInput : memoNoopInputHook
      const draft = useInput((state) => state.draft)
      const draftRef = React.useRef(draft)
      draftRef.current = typeof draft === 'string' ? draft : ''
      const [menuKey, setMenuKey] = React.useState(null)
      const [notice, setNotice] = React.useState('')
      const [bulk, setBulk] = React.useState({ mode: '', version: 0 })
      const [drawer, setDrawer] = React.useState(false)
      // 已完成轮次的汇总行：默认收起，点开后还原各轮的单独标题。
      const [doneOpen, setDoneOpen] = React.useState(false)
      const noticeTimer = React.useRef(null)
      React.useEffect(() => {
        memoInputs.set(sessionId, {
          actions: props.inputActions !== undefined ? props.inputActions : null,
          getDraft: () => draftRef.current,
        })
        return () => {
          memoInputs.delete(sessionId)
          if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current)
        }
      }, [sessionId, props.inputActions])
      const showNotice = React.useCallback((text, duration) => {
        setNotice(text)
        if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current)
        noticeTimer.current = window.setTimeout(() => setNotice(''), typeof duration === 'number' ? duration : 2600)
      }, [])
      const jump = React.useCallback((turn) => {
        void memoJumpToTurn(sessionId, turn, (diagnostics) => {
          // 失败时把现场信息带出来：翻了几页、最早载入的轮次、会话作用域是否可用。
          window.console.info('[memo] jump failed', turn, diagnostics)
          showNotice(t('memo.jumpMissing', { turn }) + '（' + diagnostics + '）', 9000)
        })
      }, [sessionId, showNotice])
      const jumpQuote = React.useCallback((turn, node) => {
        const source = node !== null && node !== undefined ? node : {}
        const quote = typeof source.quote === 'string' && source.quote !== '' ? source.quote : (typeof source.text === 'string' ? source.text : '')
        void memoJumpToQuote(sessionId, turn, quote, {
          text: typeof source.text === 'string' ? source.text : '',
          onFallback: () => showNotice(t('memo.jumpQuoteMiss', { turn }), 6000),
          onMissing: (diagnostics) => {
            window.console.info('[memo] quote jump failed', turn, diagnostics)
            showNotice(t('memo.jumpMissing', { turn }) + (diagnostics === '' ? '' : '（' + diagnostics + '）'), 9000)
          },
        })
      }, [sessionId, showNotice])
      const actions = React.useMemo(() => ({
        append(text) {
          if (memoAppendToDraft(sessionId, text)) showNotice(t('memo.added'))
          else showNotice(t('memo.noInputApi'))
        },
        copy(text) {
          void memoCopyText(text).then((ok) => showNotice(ok === false ? t('memo.copyFailed') : t('memo.copied')))
        },
        // 一键复核：把复核指令写进输入框，由用户决定何时发送。
        review() {
          if (memoAppendToDraft(sessionId, t('memo.reviewText'))) showNotice(t('memo.reviewAdded'))
          else showNotice(t('memo.noInputApi'))
        },
        toggle(nodeId) {
          void store.toggle(nodeId).then((result) => {
            if (!result.ok) {
              showNotice(t('memo.writeFailed', { status: result.status }))
              return
            }
            // 勾完最后一条时收起面板；设置在面板抽屉与插件配置页里都能关掉。
            if (cfg.memo.autoCloseDone === false) return
            const counts = store.getSnapshot().counts
            if (counts.total > 0 && counts.unfinished === 0) closeMemoPanel()
          })
        },
      }), [sessionId, store, showNotice])
      const groups = snapshot.groups
      const counts = snapshot.counts !== null && snapshot.counts !== undefined ? snapshot.counts : { total: 0, unfinished: 0, done: false }
      const review = snapshot.review !== null && snapshot.review !== undefined ? snapshot.review : { missing: false, turn: 0 }
      // 连续已完成的轮次并成一行汇总：从第一组起，到第一组还有未完成条目的轮次为止，少于两轮不汇总。
      const groupLeaves = groups.map((group) => memoLeavesOf(group.items))
      let donePrefix = 0
      while (
        donePrefix < groupLeaves.length &&
        groupLeaves[donePrefix].length > 0 &&
        groupLeaves[donePrefix].every((leaf) => leaf.done === true)
      ) donePrefix += 1
      const summary = donePrefix >= 2
        ? { turns: donePrefix, items: groupLeaves.slice(0, donePrefix).reduce((sum, leaves) => sum + leaves.length, 0) }
        : null
      const storeState = snapshot.store !== null && snapshot.store !== undefined ? snapshot.store : { ok: true, reason: '', recovered: false }
      const runBulk = (mode) => setBulk((current) => ({ mode, version: current.version + 1 }))
      // 打开面板时把视口停在第一个未全部完成的轮次；只滚一次，之后的操作不改变阅读位置。
      const scrollRef = React.useRef(null)
      const scrolled = React.useRef(false)
      React.useEffect(() => {
        if (scrolled.current || snapshot.status !== 'ready') return
        const container = scrollRef.current
        if (container === null) return
        scrolled.current = true
        const target = container.querySelector('[data-memo-done="0"]')
        if (target === null) return
        const offset = target.getBoundingClientRect().top - container.getBoundingClientRect().top
        container.scrollTop += offset
      }, [snapshot.status, groups])
      // 工具栏的批量操作也作用于汇总行：展开全部展开它，收起与收起已完成都收起它。
      const seenSummaryBulk = React.useRef(0)
      React.useEffect(() => {
        if (bulk.version === 0 || bulk.version === seenSummaryBulk.current) return
        seenSummaryBulk.current = bulk.version
        setDoneOpen(bulk.mode === 'expand')
      }, [bulk])
      // 汇总行展开后，被折起的那几轮用一根长竖线包起来，看起来是一整叠。
      const renderGroup = (group, index) => h(MemoGroup, {
        key: 'g' + group.turn + '-' + index,
        group,
        actions,
        bulk,
        menuKey,
        onMenu: (key) => setMenuKey((current) => (current === key ? null : key)),
        onMenuClose: () => setMenuKey(null),
        onJump: jump,
        onJumpQuote: jumpQuote,
      })
      return h(
        'div',
        { className: 'nlf-memo' },
        h(
          'div',
          { className: 'nlf-memo-toolbar' },
          h('button', { type: 'button', className: 'nlf-memo-tool', onClick: () => runBulk('expand') }, t('memo.expandAll')),
          h('button', { type: 'button', className: 'nlf-memo-tool', onClick: () => runBulk('collapse') }, t('memo.collapseAll')),
          h('button', { type: 'button', className: 'nlf-memo-tool', onClick: () => runBulk('collapseDone') }, t('memo.collapseDone')),
          h('button', {
            type: 'button',
            className: 'nlf-memo-tool',
            onClick: () => {
              store.refresh()
              showNotice(t('memo.refreshing'))
            },
          }, t('memo.refresh')),
          h('button', {
            type: 'button',
            className: 'nlf-memo-tool',
            title: t('memo.reviewTip'),
            onClick: () => actions.review(),
          }, t('memo.review')),
          h('span', { className: 'nlf-memo-spacer' }),
          h('button', {
            type: 'button',
            className: 'nlf-memo-tool',
            'aria-expanded': drawer,
            title: t('memo.settings'),
            onClick: () => setDrawer((value) => !value),
          }, '⚙ ' + t('memo.settings')),
        ),
        drawer ? h(MemoSettingsDrawer, null) : null,
        h(
          'div',
          { className: 'nlf-memo-scroll', ref: scrollRef },
          snapshot.status === 'error' && groups.length === 0 ? h('div', { className: 'nlf-memo-status' }, t('memo.error')) : null,
          (snapshot.status === 'loading' || snapshot.status === 'idle') && groups.length === 0 ? h('div', { className: 'nlf-memo-status' }, t('memo.loading')) : null,
          // 主文件坏了但备份可读：把恢复提示放在内容上方，条目仍可查看。
          storeState.ok === false && storeState.recovered ? h('div', { className: 'nlf-memo-status' }, t('memo.storeRecovered')) : null,
          snapshot.status === 'ready' && groups.length === 0
            ? h('div', { className: 'nlf-memo-empty' }, t(storeState.ok === false ? 'memo.storeUnreadable' : 'memo.empty'))
            : null,
          h(
            'div',
            { className: 'nlf-memo-groups' },
            summary === null
              ? null
              : h(
                'section',
                {
                  className: 'nlf-memo-group nlf-memo-group-done nlf-memo-done-summary' + (doneOpen ? '' : ' nlf-memo-group-folded'),
                  'data-memo-summary': '1',
                },
                h(
                  'header',
                  {
                    className: 'nlf-memo-head',
                    role: 'button',
                    tabIndex: 0,
                    'aria-expanded': doneOpen,
                    title: t(doneOpen ? 'memo.doneSummaryCollapse' : 'memo.doneSummaryExpand'),
                    onClick: () => setDoneOpen((value) => !value),
                    onKeyDown: (event) => {
                      if (event.key !== 'Enter' && event.key !== ' ') return
                      event.preventDefault()
                      setDoneOpen((value) => !value)
                    },
                  },
                  h('span', { className: 'nlf-memo-turn' }, t('memo.doneSummaryPill', { turns: summary.turns, items: summary.items })),
                  h('span', { className: 'nlf-memo-spacer' }),
                  h('span', { className: 'nlf-memo-done', 'aria-hidden': 'true' }, '✓'),
                ),
              ),
            summary !== null && doneOpen
              ? h('div', { className: 'nlf-memo-summary-body' }, groups.slice(0, donePrefix).map(renderGroup))
              : null,
            groups.map((group, index) => (index < donePrefix ? null : renderGroup(group, index))),
          ),
          // 上一轮收尾没有复核：放在列表最底部，出现或消失不会把上面的条目顶动。
          review.missing && counts.unfinished > 0
            ? h('div', { className: 'nlf-memo-hint' }, t('memo.reviewMissing', { turn: review.turn, count: counts.unfinished }))
            : null,
          notice !== '' ? h('div', { className: 'nlf-memo-hint' }, notice) : null,
        ),
      )
    }

    class MemoBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { failed: false }
      }
      static getDerivedStateFromError() {
        return { failed: true }
      }
      componentDidCatch() {}
      render() {
        if (this.state.failed) return h('div', { className: 'nlf-memo-status' }, t('memo.renderError'))
        return this.props.children
      }
    }

    function MemoSafePanel(props) {
      return h(MemoBoundary, null, h(MemoPanel, props))
    }

    function MemoHeaderButton(props) {
      const store = memoStoreFor(props.sessionId)
      const snapshot = useMemoSnapshot(store)
      const counts = snapshot.counts
      // 功能开着就常驻标题栏：没有条目时只显示「备忘」，读到数量后再换成计数。
      const total = counts === null || counts === undefined ? 0 : counts.total
      const label = total <= 0
        ? t('memo.badgeEmpty')
        : counts.done
          ? t('memo.badgeDone')
          : t('memo.badge', { unfinished: counts.unfinished, total: counts.total })
      return h(
        'button',
        {
          type: 'button',
          className: 'nlf-memo-header',
          title: total <= 0 ? t('memo.badgeEmptyTitle') : t('memo.badgeTitle', { unfinished: counts.unfinished, total: counts.total }),
          onClick: props.open,
          onMouseDown: (event) => event.preventDefault(),
        },
        h(FeatureIcon, { name: 'memo', size: 15 }),
        h('span', null, label),
      )
    }

    function openMemoTab(sidebar, sessionId) {
      try {
        if (sidebar === null || sidebar === undefined) return
        // 同一个按钮是开关：面板已展开且当前就是备忘录时再点一次关闭，否则打开。
        const expanded = typeof sidebar.isExpanded === 'function' ? sidebar.isExpanded() : false
        const active = typeof sidebar.active === 'function' ? sidebar.active() : undefined
        if (expanded === true && active !== null && active !== undefined && active.kind === MEMO_KIND) {
          if (typeof sidebar.close === 'function') sidebar.close(active.id)
          else if (typeof sidebar.hide === 'function') sidebar.hide(active.id)
          return
        }
        if (typeof sidebar.openTabIn === 'function') sidebar.openTabIn(sessionId, MEMO_KIND)
        else if (typeof sidebar.openTab === 'function') sidebar.openTab(MEMO_KIND)
      } catch {
        // 侧栏不可用时保持原状。
      }
    }

    /**
     * 收起当前面板：只在当前标签就是备忘录时关，用户正看着别的面板时不打断。
     * @returns 是否真的发出了关闭。
     */
    function closeMemoPanel() {
      try {
        const sidebar = memoSidebar
        if (sidebar === null || sidebar === undefined) return false
        if (typeof sidebar.isExpanded === 'function' && sidebar.isExpanded() !== true) return false
        const active = typeof sidebar.active === 'function' ? sidebar.active() : undefined
        if (active === null || active === undefined || active.kind !== MEMO_KIND) return false
        if (typeof sidebar.close === 'function') sidebar.close(active.id)
        else if (typeof sidebar.hide === 'function') sidebar.hide(active.id)
        else return false
        return true
      } catch {
        return false
      }
    }

    const MEMO_STYLE_ID = 'nlf-memo-styles'

    /** 把面板与标题栏按钮的样式挂到 document.head，随功能启停；面板未打开时按钮样式同样生效。 */
    function mountMemoStyles() {
      if (typeof document === 'undefined') return () => {}
      let style = document.getElementById(MEMO_STYLE_ID)
      if (style === null) {
        style = document.createElement('style')
        style.id = MEMO_STYLE_ID
        document.head.appendChild(style)
      }
      style.textContent = MEMO_CSS
      return () => {
        const current = document.getElementById(MEMO_STYLE_ID)
        if (current !== null) current.remove()
      }
    }

    /** 按开关挂载/卸载备忘录的全部界面注册。
     * 标签页类型、body、标题栏按钮、快捷键与条目菜单都在这里注册，返回的释放函数逐一撤销。
     */
    function installMemo(ctx) {
      const disposers = []
      const release = (dispose) => {
        if (typeof dispose === 'function') disposers.push(dispose)
      }
      release(mountMemoStyles())
      // 跳到指定轮次需要给 Chat 翻历史：会话作用域上的 conversation.loadOlder() 是正式入口。
      release(ctx.inject(['sessions'], (scope) => {
        const sessions = scope.get('sessions')
        memoSessions = sessions !== null && sessions !== undefined ? sessions : null
        scope.effect(() => () => {
          memoSessions = null
        }, 'nevstop-lab-flavor: memo sessions')
      }))
      // 侧栏服务可能在插件 apply 之后才就绪：等它就位再注册，避免一次性探测落空后永久缺席。
      release(ctx.inject(['sidebarRight', 'sidebarRightTabs'], (scope) => {
        const tabs = scope.get('sidebarRightTabs')
        const sidebar = scope.get('sidebarRight')
        const slots = scope.get('slots')
        if (tabs === null || tabs === undefined || sidebar === null || sidebar === undefined || slots === null || slots === undefined) return
        memoSidebar = sidebar
        scope.effect(() => () => {
          memoSidebar = null
        }, 'nevstop-lab-flavor: memo sidebar')
        release(tabs.register({
          id: MEMO_TYPE_ID,
          kind: MEMO_KIND,
          priority: 'extension',
          title: () => t('memo.tabTitle'),
          guide: [{ id: 'memo', order: 60, title: () => t('memo.tabTitle'), description: () => t('memo.tabDesc'), icon: MemoGuideIcon }],
        }))
        release(slots.inject('sidebar.right.pane.tab', () => slots.register({
          name: 'sidebar.right.pane.tab',
          key: MEMO_TYPE_ID,
          locale: LOCALE_NS,
          inject: (sessionId) => ({ sessionId }),
        }, MemoSafePanel)))
        release(slots.inject('conversation.session.header.actions', () => slots.register({
          name: 'conversation.session.header.actions',
          id: 'nevstop-lab-flavor.memo',
          order: 20,
          locale: LOCALE_NS,
          inject: (sessionId) => ({ sessionId, open: () => openMemoTab(sidebar, sessionId) }),
        }, MemoHeaderButton)))
        release(ctx.inject(['shortcuts'], (shortcutScope) => {
          const shortcuts = shortcutScope.get('shortcuts')
          if (shortcuts === null || shortcuts === undefined || typeof shortcuts.register !== 'function') return
          release(shortcuts.register({
            id: 'memo.open',
            label: () => t('memo.shortcut'),
            aliases: ['memo', 'memo panel'],
            defaults: {
              'web:windows': { code: 'KeyM', modifiers: ['control', 'alt'] },
              'desktop:windows': { code: 'KeyM', modifiers: ['control', 'alt'] },
              'web:linux': { code: 'KeyM', modifiers: ['control', 'alt'] },
              'desktop:linux': { code: 'KeyM', modifiers: ['control', 'alt'] },
              'web:macos': { code: 'KeyM', modifiers: ['meta', 'alt'] },
              'desktop:macos': { code: 'KeyM', modifiers: ['meta', 'alt'] },
            },
            regions: ['page', 'editable', 'terminal'],
            modals: [],
            resolve: ({ target: element }) => {
              try {
                const target = typeof sidebar.commandTarget === 'function' ? sidebar.commandTarget(element) : undefined
                if (target === undefined || target === null) return { status: 'blocked', reason: t('memo.noSession') }
                return { status: 'handled', run: () => { sidebar.openTabFromTarget(MEMO_KIND, target) } }
              } catch {
                return { status: 'blocked', reason: t('memo.noSession') }
              }
            },
          }))
        }))
      }))
      return () => {
        for (let index = disposers.length - 1; index >= 0; index -= 1) {
          try {
            disposers[index]()
          } catch {
            // 单项释放失败不影响其余注册。
          }
        }
      }
    }

    /** 开关切换时挂载或卸载；配置变化与初始加载都会走到这里。 */
    function installMemoSwitcher(ctx) {
      let dispose = null
      const sync = () => {
        const want = cfg.features.memo === true
        if (want && dispose === null) {
          try {
            dispose = installMemo(ctx)
          } catch {
            dispose = null
          }
        } else if (!want && dispose !== null) {
          try {
            dispose()
          } catch {
            // 卸载失败时保持现状，下次切换再试。
          }
          dispose = null
        }
      }
      listeners.add(sync)
      sync()
      return () => {
        listeners.delete(sync)
        if (dispose !== null) {
          try {
            dispose()
          } catch {
            // 插件卸载路径不抛错。
          }
          dispose = null
        }
      }
    }

    function apply(ctx) {
      load()
      void opencodeGoLoad(false)
      t = ctx.locale.bind(LOCALE_NS)
      ctx.effect(() => ctx.locale.register(LOCALE_NS, DICT), 'nevstop-lab-flavor: locale dictionaries')
      ctx.effect(
        () => {
          window.addEventListener('keydown', onKeyDown, true)
          return () => window.removeEventListener('keydown', onKeyDown, true)
        },
        'nevstop-lab-flavor: composer key capture',
      )
      ctx.effect(() => watchPlaceholders(), 'nevstop-lab-flavor: placeholder hint')
      ctx.effect(() => watchSidebarPanels(), 'nevstop-lab-flavor: sidebar panel icons')
      ctx.effect(() => watchSendButton(), 'nevstop-lab-flavor: composer send button')
      // 新会话默认模型依赖会话列表与 remote.session。
      // 必须在声明了 remote.session 的 scope 里取方法引用：Cordis 的 Service 代理
      // 在未 inject 该路径的上下文中访问 remote.session 会直接抛错。
      ctx.inject(['sessions', 'remote', 'remote.session'], (scope) => {
        let fetchCatalog = null
        let selectModel = null
        try {
          const remote = scope.get('remote')
          const session = remote !== null && remote !== undefined ? remote.session : undefined
          if (session !== null && session !== undefined) {
            const rawModelCatalog = session.modelCatalog
            const rawSelectModel = session.selectModel
            if (typeof rawModelCatalog === 'function') fetchCatalog = () => rawModelCatalog()
            if (typeof rawSelectModel === 'function') {
              selectModel = (request) => rawSelectModel(request)
              selectSessionModel = selectModel
            }
          }
        } catch {
          // 注入不可用时该功能静默跳过，插件其余功能照常。
          selectSessionModel = null
        }
        runtime = { modelCatalog: fetchCatalog }
        scope.effect(() => () => { selectSessionModel = null }, 'nevstop-lab-flavor: default model reference')
        scope.effect(
          () => watchDefaultModel({ sessions: scope.get('sessions'), selectModel }),
          'nevstop-lab-flavor: new-session default model',
        )
        scope.effect(
          () => watchOpencodeGoSessions({
            sessions: scope.get('sessions'),
            readCurrentModel: (sessionId) => {
              try {
                const resolver = ctx.get('modelDirectories')
                const directory = resolver !== null && resolver !== undefined && typeof resolver.directoryFor === 'function'
                  ? resolver.directoryFor(sessionId)
                  : null
                const current = directory?.store?.getSnapshot?.().current
                return current !== null && current !== undefined ? current : null
              } catch {
                return null
              }
            },
          }),
          'nevstop-lab-flavor: opencode-go new-session refresh',
        )
      })
      // 0.3.x 的模型目录改由 remote.models.catalog() 提供；0.2.x 继续走 remote.session.modelCatalog()。
      ctx.inject(['remote', 'remote.models'], (scope) => {
        let fetchCatalog = null
        try {
          const remote = scope.get('remote')
          const models = remote !== null && remote !== undefined ? remote.models : undefined
          const rawCatalog = models !== null && models !== undefined ? models.catalog : undefined
          if (typeof rawCatalog === 'function') {
            fetchCatalog = () => rawCatalog()
          }
        } catch {
          fetchCatalog = null
        }
        remoteModelsCatalog = fetchCatalog
        scope.effect(
          () => () => { if (remoteModelsCatalog === fetchCatalog) remoteModelsCatalog = null },
          'nevstop-lab-flavor: model catalog reference',
        )
      })
      // 版本与更新依赖宿主的插件管理接口：listBundles 读当前版本，installBundle 执行升级。
      ctx.inject(['remote', 'remote.pluginManager'], (scope) => {
        try {
          const remote = scope.get('remote')
          const manager = remote !== null && remote !== undefined ? remote.pluginManager : undefined
          pluginManagerApi = manager !== null && manager !== undefined ? manager : null
        } catch {
          pluginManagerApi = null
        }
        scope.effect(() => () => { pluginManagerApi = null }, 'nevstop-lab-flavor: plugin manager reference')
      })
      // 插件页导航：frp 状态行点击后打开本插件详情页；旧版宿主没有该服务时回退到插件面板。
      ctx.inject(['pluginNavigation'], (scope) => {
        try {
          const navigation = scope.get('pluginNavigation')
          pluginNavigationApi = navigation !== null && navigation !== undefined && typeof navigation.openBundle === 'function'
            ? navigation
            : null
        } catch {
          pluginNavigationApi = null
        }
        scope.effect(() => () => { pluginNavigationApi = null }, 'nevstop-lab-flavor: plugin navigation reference')
      })
      ctx.inject(['layout'], (scope) => {
        try {
          const layout = scope.get('layout')
          layoutApi = layout !== null && layout !== undefined && typeof layout.selectPanel === 'function' ? layout : null
        } catch {
          layoutApi = null
        }
        scope.effect(() => () => { layoutApi = null }, 'nevstop-lab-flavor: layout reference')
      })
      // 活跃会话区依赖侧栏的会话与工作区服务；服务不在时不注册，插件其余功能照常工作。
      ctx.inject(['sessions', 'workspaces', 'uiWorkspace'], (scope) => {
        const activeServices = {
          sessions: scope.get('sessions'),
          workspaces: scope.get('workspaces'),
          uiWorkspace: scope.get('uiWorkspace'),
          getMenus: () => ctx.get('contextMenus'),
        }
        scope.effect(() => watchActiveSessions(activeServices), 'nevstop-lab-flavor: active sessions')
      })
      // 主 composer 的 editor 绑定自愈：Dashboard 格子与主输入框共用同一会话的 editor。
      // 在声明了 conversation 的 scope 里取方法引用，避免渲染期访问 Service 代理受限。
      ctx.inject(['conversation'], (scope) => {
        try {
          const conversation = scope.get('conversation')
          const input = conversation !== null && conversation !== undefined ? conversation.input : undefined
          if (input === null || input === undefined || typeof input.shell !== 'function') return
          composerEditorOf = (sessionId) => {
            const shell = input.shell(sessionId)
            const editor = shell !== null && shell !== undefined ? shell.editor : null
            return editor !== null && editor !== undefined
              && typeof editor.getRootElement === 'function' && typeof editor.setRootElement === 'function'
              ? editor
              : null
          }
        } catch {
          // 宿主未暴露该面时自愈静默跳过，Dashboard 其余功能照常。
        }
      })
      // 用户点进主输入框时先修一次绑定，避免第一段文字只进了 DOM、没进草稿状态。
      ctx.effect(() => {
        const onFocusIn = (event) => {
          const target = event.target
          if (target === null || target === undefined || typeof target.closest !== 'function') return
          const input = target.closest('[data-composer-input="true"]')
          if (input === null) return
          if (input.closest('[data-slot="main.conversation"]') === null) return
          if (input.closest('.nlf-dash-cell') !== null) return
          rebindMainComposer()
        }
        document.addEventListener('focusin', onFocusIn, true)
        return () => document.removeEventListener('focusin', onFocusIn, true)
      }, 'nevstop-lab-flavor: main composer binding')
      // Dashboard 页面挂在常驻的 shell.overlay 上，再 portal 到主对话列；格子复用原生 conversation.content。
      ctx.effect(() => {
        dashboardStyleEnsure()
        return () => {
          const style = document.getElementById(DASHBOARD_STYLE_ID)
          if (style !== null) style.remove()
        }
      }, 'nevstop-lab-flavor: dashboard styles')
      installDashboardSlots(ctx)
      // 常驻无渲染组件：借槽位标准属性读取内置 sessionStatus，供活跃行写出 busy-workspace 契约。
      ctx.slots.inject?.('shell.overlay', () =>
        ctx.slots.register(
          { name: 'shell.overlay', id: 'nevstop-lab-flavor.session-status' },
          ActiveStatusSource,
        ),
      )
      // slot 里的文案随 locale 版本自动重渲染；这里把直接改 DOM 的两处也跟着刷新。
      // 语言切换时 React 可能尚未提交新文案，下一帧再同步一次，避免标题/占位提示停在旧语言。
      ctx.effect(
        () => {
          syncPlaceholders()
          syncSidebarPanels()
          return ctx.locale.subscribe(() => {
            const refresh = () => {
              syncPlaceholders()
              syncSidebarPanels()
              syncFrpRow()
              active.signature = ''
              syncActiveSessions()
            }
            refresh()
            requestAnimationFrame(refresh)
          })
        },
        'nevstop-lab-flavor: locale switch refresh',
      )
      const balanceChip = balanceChipPlugin(require, () => cfg.features.balanceChip)
      balanceChip.apply(ctx)
      ctx.effect(() => ensureOpencodeGoKeyStyles(), 'nevstop-lab-flavor: opencode-go key picker styles')
      ctx.slots.inject?.('conversation.input.right', () =>
        ctx.slots.register(
          {
            name: 'conversation.input.right',
            id: 'dsh-nevstop-lab-flavor-opencode-go-key',
            order: 11,
            inject(sessionId) { return { context: ctx, sessionId } },
          },
          MountedOpenCodeGoKeyPicker,
        ),
      )
      ctx.slots.inject?.('conversation.input.model.label', () =>
        ctx.slots.register({ name: 'conversation.input.model.label', priority: 0 }, ProviderModelLabel),
      )
      // 插件配置整块挂在插件详情页（Plugins → dsh-nevstop-lab-flavor）；设置页不再注册 NEVSTOP-LAB 标签。
      ctx.slots.inject?.('plugins.bundle.config', () =>
        ctx.slots.register(
          { name: 'plugins.bundle.config', key: PLUGIN_PACKAGE },
          PluginConfigSectionSafe,
        ),
      )
      // 本机标识：数据来自 Host 的 /machine 路由；侧栏底部独占一行，标签页标题带同一前缀。
      ctx.effect(() => {
        loadMachineInfo()
        return () => {}
      }, 'nevstop-lab-flavor: machine info')
      ctx.effect(() => watchMachineRow(), 'nevstop-lab-flavor: machine row')
      // frp 状态行：侧栏底部、本机标识下方；点击进入插件详情页并展开 frp 配置卡片。
      const openFrpConfigPage = () => {
        requestConfigCard('frpAccess')
        let opened = false
        try {
          if (pluginNavigationApi !== null) {
            pluginNavigationApi.openBundle(PLUGIN_PACKAGE)
            opened = true
          }
        } catch {
          opened = false
        }
        if (!opened) {
          try {
            if (layoutApi !== null) layoutApi.selectPanel('plugins')
          } catch {
            // 宿主未提供插件页导航时保留待展开的配置项。
          }
        }
      }
      ctx.effect(() => watchFrpStatusRow(openFrpConfigPage), 'nevstop-lab-flavor: frp status row')
      ctx.effect(() => watchQueueDock(), 'nevstop-lab-flavor: queue dock')
      // 备忘录：按开关挂载右侧栏标签页、标题栏按钮、快捷键与条目菜单。
      const disposeMemoFeature = installMemoSwitcher(ctx)
      ctx.effect(() => () => disposeMemoFeature(), 'nevstop-lab-flavor: memo lifecycle')
    }

    return { inject: ['slots', 'locale'], apply }
  },
})
