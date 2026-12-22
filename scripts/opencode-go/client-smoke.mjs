#!/usr/bin/env node
/**
 * Client smoke: evaluate the OpenCode Go client helpers from lib/client.js in a controlled scope.
 * Covers free-label formatting, settings key rows (ring before the key input), and new-session routing.
 */
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../../lib/client.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const packageVersion = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version
const failures = []
const check = (value, message) => { if (!value) failures.push(message) }

function sliceBetween(startMarker, endMarker) {
  const start = source.indexOf(startMarker)
  if (start < 0) throw new Error('marker not found: ' + startMarker)
  const end = source.indexOf(endMarker, start + startMarker.length)
  if (end < 0) throw new Error('end marker not found: ' + endMarker)
  return source.slice(start, end)
}

function scopeWith(target) {
  return new Proxy(target, {
    has: (value, name) => typeof name === 'string',
    get: (value, name) => {
      if (name === Symbol.unscopables) return undefined
      if (typeof name !== 'string') return undefined
      if (name in target) return Reflect.get(target, name)
      if (name in globalThis) return Reflect.get(globalThis, name)
      throw new ReferenceError(name + ' is not defined')
    },
  })
}

function evaluate(sourceText, scope, exportExpression) {
  return new Function('__scope__', 'with (__scope__) {\n' + sourceText + '\nreturn (' + exportExpression + ')\n}')(scope)
}

function collectText(node, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out
  if (typeof node === 'string' || typeof node === 'number') {
    out.push(String(node))
    return out
  }
  if (Array.isArray(node)) {
    for (const item of node) collectText(item, out)
    return out
  }
  if (typeof node === 'object') {
    if (node.props) {
      for (const [key, value] of Object.entries(node.props)) {
        if (key !== 'children' && typeof value === 'string') out.push(value)
      }
      collectText(node.props.children, out)
    }
  }
  return out
}

function childrenOf(node) {
  return Array.isArray(node?.props?.children) ? node.props.children : [node?.props?.children]
}

const h = (type, props, ...children) => {
  const next = { ...(props || {}) }
  if (children.length > 0) next.children = children.length === 1 ? children[0] : children
  return { type, props: next }
}

try {
  // ---------- store helpers and free labels ----------
  const storage = new Map()
  const fakeLocalStorage = {
    getItem: (key) => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, value) => { storage.set(key, String(value)) },
    removeItem: (key) => { storage.delete(key) },
  }
  globalThis.localStorage = fakeLocalStorage
  const helperScopeTarget = {
    OPENCODE_GO_URL: '/__dsh-nevstop-lab-flavor/opencode-go',
    OPENCODE_GO_REFRESH_URL: '/__dsh-nevstop-lab-flavor/opencode-go/refresh',
    OPENCODE_GO_KEYS_URL: '/__dsh-nevstop-lab-flavor/opencode-go/keys',
    React: { useState: (value) => [value, () => {}], useEffect: () => {} },
    fetch: async () => ({ json: async () => ({ ok: true }) }),
    localStorage: fakeLocalStorage,
  }
  const helperScope = scopeWith(helperScopeTarget)
  const storeBlock = sliceBetween(
    '    const OPENCODE_GO_CACHE_KEY =',
    '    // ---------- active-session dashboard',
  )
  const warmStorage = new Map()
  const warmLocalStorage = {
    getItem: (key) => (warmStorage.has(key) ? warmStorage.get(key) : null),
    setItem: (key, value) => { warmStorage.set(key, String(value)) },
    removeItem: (key) => { warmStorage.delete(key) },
  }
  warmLocalStorage.setItem('dsh-nevstop-lab-flavor:opencode-go-state', JSON.stringify({
    version: 1,
    state: {
      configured: true, status: 'ready', models: [{ id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', free: false }],
      subscriptions: [{ id: 'default', route: 'opencode-go', label: 'OpenCode Go', locked: true, configured: true, weight: 0.5, usage: null }],
      selection: null, thresholds: { rolling: 10, weekly: 10 }, fetchedAt: 1, appliedAt: 2, error: null,
    },
  }))
  const warmScopeTarget = { ...helperScopeTarget, localStorage: warmLocalStorage }
  const warmScope = scopeWith(warmScopeTarget)
  let warmHydrated = null
  globalThis.localStorage = warmLocalStorage
  try {
    warmHydrated = evaluate(storeBlock, warmScope, '{ opencodeGoStore }')
  } catch (error) {
    failures.push('已有缓存初始化失败: ' + (error && error.message ? error.message : String(error)))
  } finally {
    globalThis.localStorage = fakeLocalStorage
  }
  check(warmHydrated?.opencodeGoStore?.state?.subscriptions?.[0]?.weight === 0.5, '已有浏览器缓存时客户端初始化成功并恢复加权系数')
  const helpers = evaluate(
    storeBlock,
    helperScope,
    '{ normalizeOpencodeGoState, applyOpencodeGoState, isOpencodeGoRoute, opencodeGoModelInfo, opencodeGoSubscriptionInfo, modelDisplayName, opencodeGoAction, opencodeGoStore, opencodeGoWeightOf, opencodeGoSubscriptionScore }',
  )
  const state = helpers.normalizeOpencodeGoState({
    configured: true,
    status: 'ready',
    models: [
      { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', free: false },
      { id: 'beam-contributor', name: 'Beam Contributor', free: true },
    ],
    subscriptions: [
      { id: 'default', route: 'opencode-go', label: 'OpenCode Go', locked: true, configured: true, usage: null },
      { id: 'key-2', route: 'opencode-go-2', label: 'OpenCode Go 2', locked: false, configured: true, usage: null },
    ],
    selection: { route: 'opencode-go-2', subscriptionId: 'key-2', fallback: false },
    thresholds: { rolling: 10, weekly: 10 },
    fetchedAt: 1,
    appliedAt: 2,
    error: null,
  })
  check(state.subscriptions.length === 2 && state.selection.route === 'opencode-go-2' && state.thresholds.rolling === 10, 'normalize 保留订阅、推荐路由与门槛')
  check(helpers.isOpencodeGoRoute('opencode-go', state) && helpers.isOpencodeGoRoute('opencode-go-2', state) && !helpers.isOpencodeGoRoute('deepseek-account', state), '识别默认与额外 opencode-go 路由')
  check(helpers.opencodeGoSubscriptionInfo('opencode-go-2', state)?.label === 'OpenCode Go 2', '按路由取得 Key 名称供手动选择器显示')
  check(!source.includes('ring.goKeyName') && !source.includes('dbc_goKey') && !source.includes('goKeyName'), '余额卡片不再显示 OpenCode Go Key 名称')
  check(helpers.opencodeGoModelInfo('opencode-go-2', 'beam-contributor', state)?.free === true, '额外路由也能查到免费模型元数据')
  check(helpers.modelDisplayName('opencode-go-2', { id: 'beam-contributor', name: 'Beam Contributor' }, state) === 'Beam Contributor (free)', '免费模型末尾追加 (free)')
  check(helpers.modelDisplayName('opencode-go', { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' }, state) === 'DeepSeek V4.1 Flash', '付费模型不加免费后缀')
  check(helpers.modelDisplayName('deepseek-account', { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' }, state) === 'DeepSeek V4.1 Flash', '其他 provider 不加免费后缀')
  const fixedNow = Date.parse('2026-12-20T00:00:00.000Z')
  const scoreSub = {
    id: 'score-a', route: 'opencode-go', label: 'Score A', configured: true,
    usage: {
      state: 'ready', stale: false, at: fixedNow,
      rolling: { remainingPercent: 60, status: 'ok', resetAt: new Date(fixedNow + 3600 * 1000).toISOString() },
      weekly: { remainingPercent: 50, status: 'ok', resetAt: new Date(fixedNow + 24 * 3600 * 1000).toISOString() },
      monthly: { remainingPercent: 40, status: 'ok', resetAt: new Date(fixedNow + 24 * 3600 * 1000).toISOString() },
    },
  }
  const scoreA = helpers.opencodeGoSubscriptionScore(scoreSub, fixedNow)
  check(Math.abs(scoreA.balanceScore - (0.15 * 60 + 0.25 * 50 + 0.6 * 40)) < 1e-9, '客户端余额分与 Host 同权重（60/25/15）')
  check(Math.abs(scoreA.expiryScore - (0.15 * 100 * (1 - 1 / 5) + 0.25 * 100 * (1 - 1 / 7) + 0.6 * 100 * (1 - 1 / 30))) < 1e-9, '客户端到期分按 30/7/5 小时标称时长归一')
  check(Math.abs(scoreA.score - (0.8 * scoreA.balanceScore + 0.2 * scoreA.expiryScore)) < 1e-9, '客户端综合分 = 80% 余额分 + 20% 到期分')
  const weightedScoreA = helpers.opencodeGoSubscriptionScore({ ...scoreSub, weight: 0.5 }, fixedNow)
  check(weightedScoreA.weight === 0.5 && Math.abs(weightedScoreA.score - 0.5 * scoreA.score) < 1e-9, '客户端综合分乘以 Key 加权系数')
  check(Math.abs(weightedScoreA.balanceScore - scoreA.balanceScore) < 1e-9 && Math.abs(weightedScoreA.expiryScore - scoreA.expiryScore) < 1e-9, '加权系数不改变余额分与到期分')
  check(helpers.opencodeGoWeightOf({}) === 1 && helpers.opencodeGoWeightOf({ weight: 'bad' }) === 1 && helpers.opencodeGoWeightOf({ weight: -1 }) === 0 && helpers.opencodeGoWeightOf({ weight: 99 }) === 10, '加权系数缺省为 1 并限制在 0–10')
  const noResetScore = helpers.opencodeGoSubscriptionScore({ ...scoreSub, usage: { ...scoreSub.usage, rolling: { remainingPercent: 60, status: 'ok' }, weekly: { remainingPercent: 50, status: 'ok', resetAt: 'not-a-date' }, monthly: { remainingPercent: 40, status: 'ok', resetAt: null } } }, fixedNow)
  check(noResetScore.expiryScore === 0 && Math.abs(noResetScore.score - 0.8 * noResetScore.balanceScore) < 1e-9, '缺失或无效 resetAt 的窗口到期紧迫度为 0')
  const rollingUsage = {
    state: 'ready', stale: false, at: 123,
    rolling: { remainingPercent: 88 }, weekly: { remainingPercent: 77 }, monthly: { remainingPercent: 66 },
  }
  helpers.applyOpencodeGoState({
    ...state,
    subscriptions: state.subscriptions.map((sub, index) => ({ ...sub, usage: index === 0 ? rollingUsage : null })),
  })
  const storedCache = fakeLocalStorage.getItem('dsh-nevstop-lab-flavor:opencode-go-state')
  check(typeof storedCache === 'string' && storedCache.includes('"remainingPercent":88'), '成功用量写入浏览器状态缓存')
  const recovered = helpers.normalizeOpencodeGoState({
    ...state,
    subscriptions: state.subscriptions.map((sub) => ({ ...sub, usage: { state: 'permission', at: 124 } })),
  })
  check(recovered.subscriptions[0].usage?.state === 'ready' && recovered.subscriptions[0].usage?.stale === true && recovered.subscriptions[0].usage?.rolling.remainingPercent === 88, '新查询失败时用上次成功用量回填圆环并标 stale')
  check(recovered.subscriptions[1].usage?.state === 'permission', '从未成功过的 Key 保留失败状态，不伪造圆环数据')
  let actionRequest = null
  helperScopeTarget.fetch = async (url, init) => {
    actionRequest = { url, init }
    return { json: async () => ({ ok: true, state: { ...state, selection: { route: 'opencode-go', subscriptionId: 'default', fallback: false } } }) }
  }
  const actionResult = await helpers.opencodeGoAction({ action: 'save', id: 'key-2', key: 'secret-value' })
  check(actionRequest?.url === '/__dsh-nevstop-lab-flavor/opencode-go/keys' && actionRequest.init.method === 'POST', 'Key 管理动作调用 keys POST 路由')
  check(JSON.parse(actionRequest.init.body).key === 'secret-value' && actionResult.ok === true && actionResult.state.selection.route === 'opencode-go', 'Key 管理响应写回 store')

  // ---------- settings key rows with ring first ----------
  let hookIndex = 0
  const componentTarget = {
    React: {
      useState: (initial) => [hookIndex++ === 0 ? false : typeof initial === 'function' ? initial() : initial, () => {}],
      useEffect: () => {},
      useRef: (initial) => ({ current: initial }),
    },
    h,
    t: (key, vars) => key + (vars === undefined ? '' : ' ' + JSON.stringify(vars)),
    styles: {
      config: {}, keyRow: {}, keyName: {}, keyChip: {}, keyHint: {}, note: {}, versionButton: {},
      text: { width: '220px' },
    },
    opencodeGoLoad: async () => state,
    opencodeGoAction: async () => ({ ok: true, state }),
    refreshCatalogCache: async () => {},
    useOpencodeGoState: () => state,
    opencodeGoWeightOf: helpers.opencodeGoWeightOf,
  }
  componentTarget.OpencodeGoUsageRing = undefined
  const componentScope = scopeWith(componentTarget)
  const componentSource = sliceBetween('    function opencodeGoRingColor(percent) {', '    function SettingsSection() {')
  const { OpencodeGoUsageRing, OpencodeGoRefresh } = evaluate(componentSource, componentScope, '{ OpencodeGoUsageRing, OpencodeGoRefresh }')
  componentTarget.OpencodeGoUsageRing = OpencodeGoUsageRing
  const ringUsage = {
    state: 'ready', stale: false, at: 1,
    rolling: { remainingPercent: 95 }, weekly: { remainingPercent: 80 }, monthly: { remainingPercent: 60, resetAt: '2027-01-15T03:40:30.000Z' },
  }
  const ring = OpencodeGoUsageRing({ usage: ringUsage })
  check(ring.type === 'span' && ring.props.title.includes('opencodeGo.ringTitle') && ring.props.title.includes('"rolling":95') && ring.props.title.includes('"monthly":60'), '三环提示显示 5 小时/周/月剩余')
  const ringChildren = childrenOf(ring)
  check(ringChildren.length === 1 && childrenOf(ringChildren[0]).length === 3, '三环渲染三个同心圆组')
  check(OpencodeGoUsageRing({ usage: null }).props.title.startsWith('opencodeGo.ringUnavailable'), '无用量时显示等待查询提示')

  const subscriptions = [
    {
      id: 'default', label: 'OpenCode Go', route: 'opencode-go', locked: true, configured: true, masked: 'oc_sk_…one',
      usage: ringUsage,
    },
    {
      id: 'key-2', label: 'OpenCode Go 2', route: 'opencode-go-2', locked: false, configured: true, masked: 'oc_sk_…two',
      weight: 0.5,
      usage: { ...ringUsage, rolling: { remainingPercent: 70 }, monthly: { ...ringUsage.monthly, remainingPercent: 90 } },
    },
  ]
  state.subscriptions = subscriptions
  hookIndex = 0
  const settingsTree = OpencodeGoRefresh()
  const rows = []
  const walk = (node) => {
    if (node === null || node === undefined || typeof node !== 'object') return
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (node.type === 'div' && node.props?.className === 'nlf-settings-row' && childrenOf(node).some((child) => child?.type === 'input' && child.props?.type === 'password')) rows.push(node)
    childrenOf(node).forEach(walk)
  }
  walk(settingsTree)
  check(rows.length === 2, '设置页为每个已保存 Key 渲染一行')
  for (const [index, row] of rows.entries()) {
    const rowChildren = childrenOf(row)
    check(rowChildren[0]?.type === OpencodeGoUsageRing, '第 ' + (index + 1) + ' 行最前是该 Key 的余额圆环')
    check(rowChildren[1]?.type === 'input' && rowChildren[1].props.type === 'text' && rowChildren[1].props.value === subscriptions[index].label, '圆环后是预填默认名的可编辑 Key 名称输入框')
    check(rowChildren[2]?.type === 'input' && rowChildren[2].props.type === 'password', '名称输入框后是密钥输入框')
    check(rowChildren[2].props.placeholder.includes(subscriptions[index].masked) || rowChildren[2].props.placeholder.includes('opencodeGo.keyPlaceholder'), '密钥输入框占位显示脱敏 Key 或填写提示')
    check(rowChildren[3]?.type === 'label' && rowChildren[3].props?.className === 'nlf-ogk-weight' && childrenOf(rowChildren[3])[1]?.type === 'input' && childrenOf(rowChildren[3])[1].props.type === 'number', '密钥输入框后是加权系数输入框')
    check(childrenOf(rowChildren[3])[1]?.props.value === String(index === 0 ? 1 : 0.5), '加权系数输入框显示该 Key 的系数，默认 1')
    check(rowChildren.some((child) => child?.type === 'button' && child.props.children === 'opencodeGo.saveKey'), '每行有保存按钮')
  }
  const settingsText = collectText(settingsTree).join(' ')
  check(settingsText.includes('opencodeGo.keysTitle') && settingsText.includes('opencodeGo.addKey'), '设置页显示 Key 列表标题与添加按钮')
  check(settingsText.includes('opencodeGo.selected'), '设置页显示当前推荐路由')
  const buttonsIn = (row) => childrenOf(row).filter((child) => child?.type === 'button')
  check(buttonsIn(rows[0]).length === 1 && buttonsIn(rows[1]).length === 2, '默认 Key 行不可删除，额外 Key 行有删除按钮')

  // ---------- new-session routing ----------
  const watchTarget = {
    cfg: { features: { defaultModel: true }, defaultModel: { provider: '', model: '' } },
    currentSummary: { id: 'sess-1', blank: true },
    mainSummary: () => watchTarget.currentSummary,
    listState: null,
    loadCalls: 0,
    catalogRefreshes: 0,
    selectCalls: [],
    listener: null,
    isOpencodeGoRoute: helpers.isOpencodeGoRoute,
    opencodeGoStore: { state: null },
    loadState: {
      configured: true,
      models: [{ id: 'deepseek-v4.1-flash' }, { id: 'beam-contributor' }],
      selection: { route: 'opencode-go-2', subscriptionId: 'key-2', fallback: false },
    },
    opencodeGoLoad: async () => { watchTarget.loadCalls += 1; return watchTarget.loadState },
    refreshCatalogCache: async () => { watchTarget.catalogRefreshes += 1 },
    selectSessionModel: async (request) => { watchTarget.selectCalls.push(request); return { ok: true } },
    opencodeGoManualSessions: new Set(),
    requestAnimationFrame: undefined,
    setTimeout,
    clearTimeout,
  }
  const watchScope = scopeWith(watchTarget)
  const watchSource = sliceBetween('    function watchOpencodeGoSessions(services) {', '    // ---------- settings section ----------')
  const watch = evaluate(watchSource, watchScope, 'watchOpencodeGoSessions')
  watchTarget.opencodeGoStore.state = watchTarget.loadState
  const services = {
    sessions: {
      list: {
        getSnapshot: () => ({ ids: ['sess-1'], byId: { 'sess-1': watchTarget.currentSummary } }),
        subscribe: (listener) => { watchTarget.listener = listener; return () => { watchTarget.listener = null } },
      },
    },
    readCurrentModel: () => ({ provider: 'opencode-go', model: 'deepseek-v4.1-flash' }),
  }
  const cleanup = watch(services)
  watchTarget.currentSummary = { id: 'sess-1', blank: true }
  await new Promise((resolve) => setTimeout(resolve, 30))
  check(watchTarget.loadCalls === 1 && watchTarget.catalogRefreshes === 1, '新空白会话触发一次刷新与目录重读')
  check(watchTarget.selectCalls.length === 1 && watchTarget.selectCalls[0].sessionId === 'sess-1' && watchTarget.selectCalls[0].provider === 'opencode-go-2' && watchTarget.selectCalls[0].model === 'deepseek-v4.1-flash', '新会话切到推荐路由并保留模型')
  watchTarget.listener?.()
  await new Promise((resolve) => setTimeout(resolve, 20))
  check(watchTarget.loadCalls === 1 && watchTarget.selectCalls.length === 1, '同一空白会话不重复刷新或切路由')
  watchTarget.currentSummary = { id: 'sess-1', blank: false }
  watchTarget.listener?.()
  watchTarget.currentSummary = { id: 'sess-2', blank: true }
  watchTarget.listener?.()
  await new Promise((resolve) => setTimeout(resolve, 30))
  check(watchTarget.selectCalls.length === 2 && watchTarget.selectCalls[1].sessionId === 'sess-2' && watchTarget.selectCalls[1].provider === 'opencode-go-2', '下一个新会话重新选择推荐路由')
  watchTarget.opencodeGoManualSessions.add('sess-manual')
  watchTarget.currentSummary = { id: 'sess-manual', blank: true }
  watchTarget.listener?.()
  await new Promise((resolve) => setTimeout(resolve, 30))
  check(watchTarget.selectCalls.length === 2, '手动切换过的空白会话不被自动选路覆盖')
  cleanup()
  watchTarget.currentSummary = { id: 'sess-3', blank: true }
  watchTarget.listener?.()
  await new Promise((resolve) => setTimeout(resolve, 20))
  check(watchTarget.selectCalls.length === 2, '卸载后不再触发新会话选路')

  // ---------- version badge from host-read local package.json ----------
  const badgeTarget = {
    React: {
      useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
      useEffect: () => {},
    },
    h,
    t: (key, vars) => key + (vars === undefined ? '' : ' ' + JSON.stringify(vars)),
    styles: { versionBadge: {}, versionText: {}, versionButton: {} },
    useMachineInfo: () => ({ hostname: 'test-host', pluginVersion: packageVersion }),
    pluginManagerApi: null,
    parseSemver: () => null,
    compareSemver: () => 0,
    newestVersionName: () => '',
    unwrapRemoteResult: (value) => value,
    PLUGIN_PACKAGE: 'dsh-nevstop-lab-flavor',
    PLUGIN_REPO: 'NEVSTOP-LAB/dsh-nevstop-lab-flavor',
    PLUGIN_GIT_SPEC: 'git+https://github.com/NEVSTOP-LAB/dsh-nevstop-lab-flavor.git',
  }
  const badgeScope = scopeWith(badgeTarget)
  const badgeSource = sliceBetween('    function VersionBadge({ config, save }) {', '    function opencodeGoRingColor(percent) {')
  const VersionBadge = evaluate(badgeSource, badgeScope, 'VersionBadge')
  const badgeText = collectText(VersionBadge({ config: { update: {} }, save: () => {} })).join(' ')
  check(badgeText.includes('v' + packageVersion) && badgeText.includes('update.check'), '插件管理接口缺失时版本行从 Host 本地包版本显示 v' + packageVersion)
  check(!badgeText.includes('update.unknown'), '有本地包版本时不显示版本未知')

  // ---------- independent OpenCode Go key picker ----------
  const manualSessions = new Set()
  const pickerStates = []
  const pickerRefs = []
  let pickerStateIndex = 0
  let pickerRefIndex = 0
  const pickerTarget = {
    React: {
      useState: (initial) => {
        const index = pickerStateIndex++
        if (!(index in pickerStates)) pickerStates[index] = typeof initial === 'function' ? initial() : initial
        return [pickerStates[index], (next) => { pickerStates[index] = typeof next === 'function' ? next(pickerStates[index]) : next }]
      },
      useRef: (initial) => {
        const index = pickerRefIndex++
        if (!(index in pickerRefs)) pickerRefs[index] = { current: initial }
        return pickerRefs[index]
      },
      useEffect: () => {},
      useLayoutEffect: () => {},
    },
    h,
    jsxs: h,
    t: (key, vars) => key + (vars === undefined ? '' : ' ' + JSON.stringify(vars)),
    useOpencodeGoState: () => ({ ...state, subscriptions }),
    useOpencodeGoCurrentModel: () => pickerTarget.currentModel,
    isOpencodeGoRoute: helpers.isOpencodeGoRoute,
    opencodeGoSubscriptionInfo: helpers.opencodeGoSubscriptionInfo,
    opencodeGoLoad: async () => ({ ...state, subscriptions }),
    selectSessionModel: async (request) => { pickerTarget.selectCalls.push(request); return { ok: true } },
    opencodeGoManualSessions: manualSessions,
    opencodeGoSubscriptionScore: helpers.opencodeGoSubscriptionScore,
    require: (name) => (name === 'react-dom' ? { createPortal: (node) => node } : {}),
    document: { body: {}, addEventListener() {}, removeEventListener() {} },
    pickerState: null,
    currentModel: { provider: 'deepseek-account', model: 'deepseek-v4.1-flash' },
    selectCalls: [],
  }
  const pickerScope = scopeWith(pickerTarget)
  const pickerSource = sliceBetween('    function OpenCodeGoKeyPicker({ context, sessionId }) {', '    function MountedOpenCodeGoKeyPicker({ context, sessionId }) {')
  const OpenCodeGoKeyPicker = evaluate(pickerSource, pickerScope, 'OpenCodeGoKeyPicker')
  const renderPicker = () => {
    pickerStateIndex = 0
    pickerRefIndex = 0
    return OpenCodeGoKeyPicker({ context: {}, sessionId: 'sess-1' })
  }
  const findByClass = (node, className) => {
    if (node === null || node === undefined) return null
    if (Array.isArray(node)) {
      for (const item of node) {
        const hit = findByClass(item, className)
        if (hit) return hit
      }
      return null
    }
    if (typeof node !== 'object') return null
    if (node.props?.className === className) return node
    return findByClass(node.props?.children, className)
  }
  check(renderPicker() === null, '非 OpenCode Go 路由不显示 Key 选择器')
  pickerTarget.currentModel = { provider: 'opencode-go', model: 'deepseek-v4.1-flash' }
  pickerStates.length = 0
  const pickerRoot = renderPicker()
  const pickerTrigger = pickerRoot?.props?.children?.[0]
  check(pickerRoot?.props?.className === 'ogk_root' && pickerTrigger?.props?.className === 'ogk_trigger', 'OpenCode Go 路由显示独立 Key 选择器')
  check(pickerTrigger?.props?.['aria-label']?.includes('OpenCode Go') && childrenOf(pickerTrigger).some((child) => child?.props?.children === 'OpenCode Go'), '选择器按钮显示当前 Key 名称')
  pickerTrigger.props.onClick()
  const openMenu = renderPicker()?.props?.children?.[1]
  const menuButtons = childrenOf(openMenu).filter((child) => child?.props?.role === 'menuitemradio')
  check(menuButtons.length === 2 && menuButtons[0]?.props?.['aria-checked'] === 'true' && menuButtons[1]?.props?.['aria-checked'] === 'false', '选择器菜单列出所有已配置 Key 并标记当前项')
  check(collectText(menuButtons[1]).join(' ').includes('opencodeGo.keyUsage'), '选择器菜单显示每个 Key 的三档余量')
  const nameRow = findByClass(menuButtons[0], 'ogk_itemNameRow')
  const periodNode = findByClass(menuButtons[0], 'ogk_itemPeriod')
  check(childrenOf(nameRow)[0]?.props?.className === 'ogk_itemName' && childrenOf(nameRow)[1]?.props?.className === 'ogk_itemPeriod', 'Key 名称右侧紧跟订阅周期日期')
  check(periodNode !== null && periodNode !== undefined && periodNode.props.title === 'opencodeGo.keyPeriodTitle' && collectText(periodNode).join(' ').includes('opencodeGo.keyPeriod'), '订阅周期显示月度额度重置日期')
  const scoresNode = childrenOf(menuButtons[0]).flatMap(function walk(node) { return Array.isArray(node?.props?.children) ? [node, ...node.props.children.flatMap(walk)] : [node] }).find((node) => node?.props?.className === 'ogk_itemScores')
  check(scoresNode !== null && scoresNode !== undefined && collectText(scoresNode).join(' ').includes('opencodeGo.keyScores'), '选择器菜单显示余额分、到期分与综合分')
  check(collectText(scoresNode ?? {}).join(' ').includes('"weight":"1"'), '选择器评分行显示加权系数')
  check(typeof scoresNode?.props?.title === 'string' && scoresNode.props.title === 'opencodeGo.keyScoresTitle', '分数行悬停说明指向权重说明文案')
  const unavailableSubscriptions = [{ ...subscriptions[0], usage: { ...ringUsage, state: 'permission', error: 'permission' } }, { ...subscriptions[1], usage: { ...ringUsage, state: 'permission', error: 'permission' } }]
  pickerTarget.useOpencodeGoState = () => ({ ...state, subscriptions: unavailableSubscriptions })
  pickerStates[0] = true
  const unavailableMenu = renderPicker()?.props?.children?.[1]
  const unavailableButtons = childrenOf(unavailableMenu).filter((child) => child?.props?.role === 'menuitemradio')
  const unavailableScoreNodes = unavailableButtons.flatMap((button) => childrenOf(button).flatMap(function walk(node) { return Array.isArray(node?.props?.children) ? [node, ...node.props.children.flatMap(walk)] : [node] })).filter((node) => node?.props?.className === 'ogk_itemScores')
  check(unavailableScoreNodes.length === 0, '用量不可用的 Key 不显示虚构分数')
  pickerTarget.useOpencodeGoState = () => ({ ...state, subscriptions })
  menuButtons[1].props.onClick()
  await Promise.resolve()
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
  check(pickerTarget.selectCalls.length === 1 && pickerTarget.selectCalls[0].sessionId === 'sess-1' && pickerTarget.selectCalls[0].provider === 'opencode-go-2' && pickerTarget.selectCalls[0].model === 'deepseek-v4.1-flash', '手动切换只改变 provider 路由并保留当前模型')
  check(manualSessions.has('sess-1'), '手动切换后标记会话防止自动选路覆盖')
  // 自动选择：强制刷新后按最新推荐路由切换，并清除手动标记
  pickerTarget.currentModel = { provider: 'opencode-go-2', model: 'deepseek-v4.1-flash' }
  pickerTarget.loadArgs = []
  pickerTarget.opencodeGoLoad = async (force) => {
    pickerTarget.loadArgs.push(force)
    return {
      ...state,
      subscriptions,
      selection: force === true ? { route: 'opencode-go', subscriptionId: 'default', fallback: false } : state.selection,
    }
  }
  pickerStates[0] = false
  const autoRoot = renderPicker()
  autoRoot?.props?.children?.[0]?.props?.onClick()
  const autoMenu = renderPicker()?.props?.children?.[1]
  const autoButton = findByClass(autoMenu, 'ogk_auto')
  check(autoButton?.type === 'button' && collectText(autoButton).join(' ').includes('opencodeGo.autoSelect') && autoButton.props.disabled === false, '选择器菜单标题旁显示自动选择按钮')
  pickerTarget.loadArgs.length = 0
  autoButton.props.onClick()
  await Promise.resolve()
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
  check(pickerTarget.loadArgs.includes(true), '自动选择先强制刷新推荐结果')
  check(pickerTarget.selectCalls.length === 2 && pickerTarget.selectCalls[1].sessionId === 'sess-1' && pickerTarget.selectCalls[1].provider === 'opencode-go' && pickerTarget.selectCalls[1].model === 'deepseek-v4.1-flash', '自动选择切到推荐路由并保留当前模型')
  check(!manualSessions.has('sess-1') && pickerStates[0] === false, '自动选择成功后清除手动标记并关闭菜单')
  // 无推荐结果时给出失败提示并保留原状态与手动标记
  manualSessions.add('sess-1')
  pickerStates[0] = true
  pickerTarget.opencodeGoLoad = async () => ({ ...state, subscriptions, selection: null })
  pickerTarget.currentModel = { provider: 'opencode-go-2', model: 'deepseek-v4.1-flash' }
  const failedAutoMenu = renderPicker()?.props?.children?.[1]
  const failedAutoButton = findByClass(failedAutoMenu, 'ogk_auto')
  failedAutoButton.props.onClick()
  await Promise.resolve()
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
  const failedMenu = renderPicker()?.props?.children?.[1]
  const failedAlert = findByClass(failedMenu, 'ogk_error')
  check(failedAlert?.props?.children === 'opencodeGo.autoSelectUnavailable' && manualSessions.has('sess-1'), '无推荐结果时自动选择给出提示并保留原 Key 与手动标记')
  pickerTarget.currentModel = { provider: 'deepseek-account', model: 'deepseek-v4.1-flash' }
  pickerStates[0] = false
  check(renderPicker() === null, '切到其他供应商模型后立即隐藏 Key 选择器')

  // ---------- settings provider dropdowns only offer opencode-go ----------
  const catalog = {
    groups: [
      { id: 'deepseek-api', name: 'DeepSeek API', models: [{ id: 'deepseek-v4.1-flash', name: 'DeepSeek-V4.1-Flash' }] },
      { id: 'opencode-go', name: 'opencode-go', models: [{ id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash 1214' }] },
      { id: 'opencode-go-2', name: 'opencode-go-2', models: [{ id: 'glm-5.3', name: 'GLM-5.3' }] },
      { id: 'deepseek-account', name: 'DeepSeek 账号', models: [{ id: 'deepseek-v4.1-flash', name: 'DeepSeek-V4.1-Flash' }] },
    ],
  }
  const pickersTarget = {
    React: { useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}], useEffect: () => {} },
    h,
    t: (key, vars) => key + (vars === undefined ? '' : ' ' + JSON.stringify(vars)),
    styles: { config: {}, keyRow: {}, keyName: {}, keyHint: {}, select: {}, note: {} },
    isOpencodeGoRoute: helpers.isOpencodeGoRoute,
    modelDisplayName: helpers.modelDisplayName,
    save: (next) => { pickersTarget.saved = next },
    saved: null,
    useModelCatalog: () => pickersTarget.catalog,
    useOpencodeGoState: () => ({ ...state, subscriptions }),
    catalog,
  }
  const pickersScope = scopeWith(pickersTarget)
  const pickerHelpers = evaluate(
    sliceBetween('    function opencodeGoPickerGroups(groups, opencodeGoState) {', '    // ---------- active-session dashboard'),
    pickersScope,
    '{ opencodeGoPickerGroups }',
  )
  pickersTarget.opencodeGoPickerGroups = pickerHelpers.opencodeGoPickerGroups
  const defaultPickerScope = scopeWith(pickersTarget)
  const renderDefaultModelPicker = evaluate(
    sliceBetween('    function renderDefaultModelPicker(config, catalog, opencodeGo) {', '    const SETTINGS_RESPONSIVE_CSS ='),
    defaultPickerScope,
    'renderDefaultModelPicker',
  )
  const memoPickerScope = scopeWith(pickersTarget)
  const MemoModelPicker = evaluate(
    sliceBetween('    function MemoModelPicker(props) {', '    /** 面板底部的内联设置抽屉'),
    memoPickerScope,
    'MemoModelPicker',
  )
  const optionTexts = (node, value) => {
    const found = []
    const walk = (current) => {
      if (current === null || current === undefined || typeof current !== 'object') return
      if (Array.isArray(current)) { current.forEach(walk); return }
      if (current.type === 'select' && current.props?.value === value) {
        const collect = (child) => {
          if (Array.isArray(child)) { child.forEach(collect); return }
          if (child?.type === 'option') found.push(child.props)
        }
        collect(current.props?.children)
      }
      childrenOf(current).forEach(walk)
    }
    walk(node)
    return found
  }
  const defaultTree = renderDefaultModelPicker({ defaultModel: { provider: 'opencode-go-2', model: 'glm-5.3' } }, catalog, { state: 'ready' })
  const defaultProviders = optionTexts(defaultTree, 'opencode-go-2')
  check(defaultProviders.length === 2 && defaultProviders[0].value === '' && defaultProviders[1].value === 'opencode-go' && defaultProviders[1].children === 'opencode-go', '新会话默认模型供应商下拉只列未选择与 opencode-go')
  check(collectText(defaultTree).join(' ').includes('opencodeGo.keyScores') === false && !collectText(defaultTree).join(' ').includes('DeepSeek API'), '默认模型下拉不显示其他 provider')
  const legacyDefault = renderDefaultModelPicker({ defaultModel: { provider: 'deepseek-api', model: 'deepseek-v4.1-flash' } }, catalog, { state: 'ready' })
  const legacyProviders = optionTexts(legacyDefault, 'deepseek-api')
  check(legacyProviders.some((option) => option.value === 'deepseek-api') && collectText(legacyDefault).join(' ').includes('defaultModel.openOnly'), '已保存的其他供应商原值保留显示并提示改选 opencode-go')
  const memoTree = MemoModelPicker({ config: { memo: { extractProvider: 'opencode-go', extractModel: 'glm-5.3' }, defaultModel: { provider: 'opencode-go', model: 'deepseek-v4.1-flash' } } })
  const memoProviders = optionTexts(memoTree, 'opencode-go')
  check(memoProviders.length === 2 && memoProviders[0].value === '' && memoProviders[1].value === 'opencode-go', '备忘录提取供应商下拉只列跟随默认模型与 opencode-go')
  check(collectText(memoTree).join(' ').includes('glm-5.3') || optionTexts(memoTree, 'glm-5.3').length > 0, '额外路由的模型合并进 opencode-go 模型下拉')
  const legacyMemo = MemoModelPicker({ config: { memo: { extractProvider: 'deepseek-account', extractModel: 'deepseek-v4.1-flash' }, defaultModel: { provider: '', model: '' } } })
  check(optionTexts(legacyMemo, 'deepseek-account').some((option) => option.value === 'deepseek-account') && collectText(legacyMemo).join(' ').includes('defaultModel.openOnly'), '备忘录旧的其他供应商原值保留并提示改选')
} catch (error) {
  failures.push('smoke threw: ' + (error && error.stack ? error.stack : String(error)))
}

if (failures.length > 0) {
  console.error('opencode-go client smoke failed:\n- ' + failures.join('\n- '))
  process.exit(1)
}
console.log('opencode-go client smoke: ok')
