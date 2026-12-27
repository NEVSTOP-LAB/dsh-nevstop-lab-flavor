/**
 * 插件配置的形状、默认值与归一化。
 *
 * 单独成模块：校验脚本要读默认值，但不能连带加载 DSH 运行时依赖（余额服务、协议包）。
 */
export const KEY_BEHAVIORS = ['newline', 'queue', 'steer']

export const DOUBLE_CLICK_ACTIONS = ['append', 'menu', 'copy', 'none']

export const MACHINE_ITEM_KEYS = ['hostname', 'ip', 'version', 'profile', 'cpu', 'memory', 'disk']

export const MACHINE_METRIC_KEYS = ['cpu', 'memory', 'disk']

export const DEFAULTS = {
  features: {
    providerLabel: true,
    composerKeys: true,
    sidebarPanels: true,
    balanceChip: true,
    activeSessions: true,
    busyWorkspaceCompat: true,
    defaultModel: true,
    machineBadge: true,
    queueDock: true,
    // 内网访问：安装后默认开启，在局域网 IPv4 的独立端口（默认 8787）上提供带围栏的直通代理。
    lanAccess: true,
    // 备忘录默认关闭：新装不注册工具、不注入提示词、不出现面板；老安装由 readConfig 的迁移保持开启。
    memo: false,
  },
  composerKeys: {
    enter: 'newline',
    ctrlEnter: 'queue',
    shiftEnter: 'newline',
    altEnter: 'steer',
  },
  activeSessions: {
    windowHours: 12,
    fallbackCount: 5,
  },
  lanAccess: {
    port: 8787,
  },
  dashboard: {
    rows: 2,
    columns: 2,
    scale: 90,
  },
  defaultModel: {
    provider: '',
    model: '',
    reasoningEffort: '',
  },
  memo: {
    injectPrompt: true,
    reviewPrompt: '',
    autoCallouts: true,
    autoExtract: true,
    semanticDedupe: true,
    extractProvider: '',
    extractModel: '',
    extractPrompt: '',
    autoCloseDone: true,
    doubleClick: 'menu',
  },
  machine: {
    label: '',
    items: {
      hostname: true,
      ip: false,
      version: true,
      profile: true,
      cpu: true,
      memory: true,
      disk: false,
    },
    thresholds: {
      cpu: { warn: 60, danger: 85 },
      memory: { warn: 60, danger: 85 },
      disk: { warn: 80, danger: 90 },
    },
    maxLines: 2,
  },
  update: {
    latest: '',
    release: '',
  },
}

export function bool(value, fallback) {
  return typeof value === 'boolean' ? value : fallback
}

function behavior(value, fallback) {
  return KEY_BEHAVIORS.includes(value) ? value : fallback
}

function count(value, fallback, min, max) {
  if (value === null || value === undefined || value === '') return fallback
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.round(number)))
}

/** 端口：0 表示随机挑选可用端口；非法或越界值回落到默认端口。 */
function portNumber(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(number) || !Number.isInteger(number) || number < 0 || number > 65535) return fallback
  return number
}

export function text(value, fallback) {
  return typeof value === 'string' ? value.trim() : fallback
}

function doubleClick(value, fallback) {
  return DOUBLE_CLICK_ACTIONS.includes(value) ? value : fallback
}

function machineThreshold(value, fallback) {
  const raw = value !== null && typeof value === 'object' ? value : {}
  const danger = count(raw.danger, fallback.danger, 2, 100)
  const warn = Math.min(count(raw.warn, fallback.warn, 1, 99), danger - 1)
  return { warn, danger }
}

/** Coerce any stored value into a complete, valid config. */
export function normalizeConfig(raw) {
  const src = raw !== null && typeof raw === 'object' ? raw : {}
  const features = src.features !== null && typeof src.features === 'object' ? src.features : {}
  const keys = src.composerKeys !== null && typeof src.composerKeys === 'object' ? src.composerKeys : {}
  const active = src.activeSessions !== null && typeof src.activeSessions === 'object' ? src.activeSessions : {}
  const dashboard = src.dashboard !== null && typeof src.dashboard === 'object' ? src.dashboard : {}
  const lanAccess = src.lanAccess !== null && typeof src.lanAccess === 'object' ? src.lanAccess : {}
  const fixModel = src.defaultModel !== null && typeof src.defaultModel === 'object' ? src.defaultModel : {}
  const memo = src.memo !== null && typeof src.memo === 'object' ? src.memo : {}
  const machine = src.machine !== null && typeof src.machine === 'object' ? src.machine : {}
  const update = src.update !== null && typeof src.update === 'object' ? src.update : {}
  const machineItems = machine.items !== null && typeof machine.items === 'object' ? machine.items : {}
  const machineThresholds = machine.thresholds !== null && typeof machine.thresholds === 'object' ? machine.thresholds : {}
  return {
    features: {
      providerLabel: bool(features.providerLabel, DEFAULTS.features.providerLabel),
      composerKeys: bool(features.composerKeys, DEFAULTS.features.composerKeys),
      sidebarPanels: bool(features.sidebarPanels, DEFAULTS.features.sidebarPanels),
      balanceChip: bool(features.balanceChip, DEFAULTS.features.balanceChip),
      activeSessions: bool(features.activeSessions, DEFAULTS.features.activeSessions),
      busyWorkspaceCompat: bool(features.busyWorkspaceCompat, DEFAULTS.features.busyWorkspaceCompat),
      defaultModel: bool(features.defaultModel, DEFAULTS.features.defaultModel),
      machineBadge: bool(features.machineBadge, DEFAULTS.features.machineBadge),
      queueDock: bool(features.queueDock, DEFAULTS.features.queueDock),
      lanAccess: bool(features.lanAccess, DEFAULTS.features.lanAccess),
      memo: bool(features.memo, DEFAULTS.features.memo),
    },
    composerKeys: {
      enter: behavior(keys.enter, DEFAULTS.composerKeys.enter),
      ctrlEnter: behavior(keys.ctrlEnter, DEFAULTS.composerKeys.ctrlEnter),
      shiftEnter: behavior(keys.shiftEnter, DEFAULTS.composerKeys.shiftEnter),
      altEnter: behavior(keys.altEnter, DEFAULTS.composerKeys.altEnter),
    },
    activeSessions: {
      windowHours: count(active.windowHours, DEFAULTS.activeSessions.windowHours, 1, 168),
      fallbackCount: count(active.fallbackCount, DEFAULTS.activeSessions.fallbackCount, 1, 50),
    },
    dashboard: {
      rows: count(dashboard.rows, DEFAULTS.dashboard.rows, 1, 4),
      columns: count(dashboard.columns, DEFAULTS.dashboard.columns, 1, 4),
      scale: count(dashboard.scale, DEFAULTS.dashboard.scale, 50, 100),
    },
    lanAccess: {
      port: portNumber(lanAccess.port, DEFAULTS.lanAccess.port),
    },
    defaultModel: {
      provider: text(fixModel.provider, DEFAULTS.defaultModel.provider),
      model: text(fixModel.model, DEFAULTS.defaultModel.model),
      reasoningEffort: text(fixModel.reasoningEffort, DEFAULTS.defaultModel.reasoningEffort),
    },
    memo: {
      injectPrompt: bool(memo.injectPrompt, DEFAULTS.memo.injectPrompt),
      reviewPrompt: typeof memo.reviewPrompt === 'string' ? memo.reviewPrompt : DEFAULTS.memo.reviewPrompt,
      autoCallouts: bool(memo.autoCallouts, DEFAULTS.memo.autoCallouts),
      autoExtract: bool(memo.autoExtract, DEFAULTS.memo.autoExtract),
      semanticDedupe: bool(memo.semanticDedupe, DEFAULTS.memo.semanticDedupe),
      extractProvider: text(memo.extractProvider, DEFAULTS.memo.extractProvider),
      extractModel: text(memo.extractModel, DEFAULTS.memo.extractModel),
      extractPrompt: typeof memo.extractPrompt === 'string' ? memo.extractPrompt : DEFAULTS.memo.extractPrompt,
      autoCloseDone: bool(memo.autoCloseDone, DEFAULTS.memo.autoCloseDone),
      doubleClick: doubleClick(memo.doubleClick, DEFAULTS.memo.doubleClick),
    },
    machine: {
      label: text(machine.label, DEFAULTS.machine.label),
      items: Object.fromEntries(
        MACHINE_ITEM_KEYS.map((key) => [key, bool(machineItems[key], DEFAULTS.machine.items[key])]),
      ),
      thresholds: Object.fromEntries(
        MACHINE_METRIC_KEYS.map((key) => [
          key,
          machineThreshold(machineThresholds[key], DEFAULTS.machine.thresholds[key]),
        ]),
      ),
      maxLines: count(machine.maxLines, DEFAULTS.machine.maxLines, 1, 6),
    },
    update: {
      latest: text(update.latest, DEFAULTS.update.latest),
      release: text(update.release, DEFAULTS.update.release),
    },
  }
}
