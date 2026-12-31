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
  check(warmHydrated?.opencodeGoStore?.state?.subscriptions?.[0]?.weight === 0.5 && warmHydrated?.opencodeGoStore?.state?.subscriptions?.[0]?.tier === 'go', '已有浏览器缓存时客户端初始化成功并恢复权重系数并补默认档位')
  const helpers = evaluate(
    storeBlock,
    helperScope,
    '{ normalizeOpencodeGoState, applyOpencodeGoState, isOpencodeGoRoute, opencodeGoModelInfo, opencodeGoSubscriptionInfo, modelDisplayName, opencodeGoAction, opencodeGoStore, opencodeGoWeightOf, opencodeGoTierOf, opencodeGoPolicyOf, opencodeGoProgressOf, opencodeGoRealRemaining, opencodeGoExhaustionPenalty, opencodeGoSubscriptionPace, formatOpencodeGoComposite, OPENCODE_GO_TIERS, OPENCODE_GO_EXHAUSTION_PENALTY }',
  )
  const state = helpers.normalizeOpencodeGoState({
    configured: true,
    status: 'ready',
    models: [
      { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', free: false, allowances: { go: 100, goPlus: 200, goTeams: 105 } },
      { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', free: false, allowances: { go: 15, goPlus: 60, goTeams: 20 } },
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
  check(state.paceWeights.monthly === 70 && state.paceWeights.weekly === 30 && state.minRemainingUsd === 1 && state.subscriptions.every((sub) => sub.tier === 'go'), 'normalize 补齐默认策略与 Key 档位')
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
      rolling: { remainingPercent: 60, status: 'ok', resetAt: '2026-12-20T02:00:00.000Z' },
      weekly: { remainingPercent: 50, status: 'ok', resetAt: '2026-12-23T00:00:00.000Z' },
      monthly: { remainingPercent: 40, status: 'ok', resetAt: '2026-12-30T00:00:00.000Z' },
    },
  }
  const paceState = { ...state, models: state.models, subscriptions: state.subscriptions.map((sub) => ({ ...sub, weight: 1 })) }
  const scoreA = helpers.opencodeGoSubscriptionPace(scoreSub, paceState, fixedNow, 'deepseek-v4.1-flash')
  check(Math.abs(scoreA.target.monthly - (2 / 3) * 100) < 1e-9 && Math.abs(scoreA.target.weekly - (4 / 7) * 100) < 1e-9, '客户端应耗 = 相对进度 × 100 × 权重归一因子')
  check(Math.abs(scoreA.deficit.monthly - (2 / 3 * 100 - 60)) < 1e-9 && Math.abs(scoreA.penalty.monthly - 10 * Math.log(0.4)) < 1e-9 && Math.abs(scoreA.penalty.weekly - 10 * Math.log(0.5)) < 1e-9 && Math.abs(scoreA.adjusted.monthly - (scoreA.deficit.monthly + scoreA.penalty.monthly)) < 1e-9 && Math.abs(scoreA.score - (0.7 * scoreA.adjusted.monthly + 0.3 * scoreA.adjusted.weekly)) < 1e-9, '客户端 linear deficit、耗尽惩罚与 70% 月 + 30% 周有效落后度同公式')
  check(helpers.OPENCODE_GO_EXHAUSTION_PENALTY === 10 && helpers.opencodeGoExhaustionPenalty(100) === 0 && helpers.opencodeGoExhaustionPenalty(0) === -Infinity && helpers.opencodeGoExhaustionPenalty(null) === 0, '客户端耗尽惩罚 = 10 × ln(真实剩余比例)，满余量为 0、耗尽为负无穷')
  check(Math.abs(scoreA.ratio - 0.9) < 1e-9, '客户端比例 = 月已用 ÷ 月应耗')
  check(scoreA.amounts.mode === 'paid' && scoreA.amounts.allowance === 100 && Math.abs(scoreA.amounts.remaining.monthly - 40) < 1e-9 && Math.abs(scoreA.amounts.remaining.weekly - 25) < 1e-9 && Math.abs(scoreA.amounts.remaining.rolling - 12) < 1e-9 && scoreA.amounts.pass === true, '客户端按模型月额度与 20%/50%/100% 换算剩余金额')
  const constrainedSub = {
    ...scoreSub,
    usage: {
      ...scoreSub.usage,
      rolling: { ...scoreSub.usage.rolling, remainingPercent: 99 },
      weekly: { ...scoreSub.usage.weekly, remainingPercent: 99 },
      monthly: { ...scoreSub.usage.monthly, remainingPercent: 1 },
    },
  }
  const constrainedPace = helpers.opencodeGoSubscriptionPace(constrainedSub, paceState, fixedNow, 'deepseek-v4.1-flash')
  check(Math.abs(constrainedPace.realRemaining.rolling - 5) < 1e-9 && Math.abs(constrainedPace.realRemaining.weekly - 2) < 1e-9 && constrainedPace.realRemaining.monthly === 1, '客户端 5 小时/周真实剩余被月总额度封顶')
  check(Math.abs(constrainedPace.used.weekly - 98) < 1e-9 && Math.abs(constrainedPace.used.monthly - 99) < 1e-9, '客户端流速行改用真实已用百分比')
  const constrainedExpected = 0.7 * ((2 / 3) * 100 - 99 + 10 * Math.log(0.01)) + 0.3 * ((4 / 7) * 100 - 98 + 10 * Math.log(0.02))
  check(Math.abs(constrainedPace.score - constrainedExpected) < 1e-9 && constrainedPace.score < -50, '月额度接近耗尽时耗尽惩罚让综合分快速下降，周原始高剩余不再抬高综合分')
  const exhaustedMonth = helpers.opencodeGoSubscriptionPace({ ...scoreSub, usage: { ...scoreSub.usage, monthly: { ...scoreSub.usage.monthly, remainingPercent: 0 } } }, paceState, fixedNow, 'deepseek-v4.1-flash')
  check(exhaustedMonth.exhausted === true && exhaustedMonth.penalty.monthly === -Infinity && exhaustedMonth.adjusted.monthly === -Infinity && exhaustedMonth.score === -Infinity, '月额度完全耗尽时综合分为负无穷')
  check(helpers.formatOpencodeGoComposite(exhaustedMonth.score) === '-∞' && helpers.formatOpencodeGoComposite(1.234) === '+1.23' && helpers.formatOpencodeGoComposite(-2.346) === '-2.35', '综合分负无穷显示为 -∞，有限数保留两位符号格式')
  const exhaustedWeek = helpers.opencodeGoSubscriptionPace({ ...scoreSub, usage: { ...scoreSub.usage, weekly: { ...scoreSub.usage.weekly, remainingPercent: 0 } } }, paceState, fixedNow, 'deepseek-v4.1-flash')
  check(exhaustedWeek.exhausted === true && exhaustedWeek.penalty.weekly === -Infinity && exhaustedWeek.score === -Infinity, '周额度完全耗尽时综合分同样为负无穷')
  const exhaustionCurve = [90, 80, 20, 10, 5, 1, 0].map((remaining) => helpers.opencodeGoSubscriptionPace({ ...scoreSub, usage: { ...scoreSub.usage, monthly: { ...scoreSub.usage.monthly, remainingPercent: remaining }, weekly: { ...scoreSub.usage.weekly, remainingPercent: remaining } } }, paceState, fixedNow).score)
  check(exhaustionCurve.every((value, index) => index === 0 || value < exhaustionCurve[index - 1]) && exhaustionCurve[exhaustionCurve.length - 1] === -Infinity, '余量下降时综合分单调下降，趋近耗尽时加速下降，耗尽为负无穷')
  const scaledPace = helpers.opencodeGoSubscriptionPace({ ...scoreSub, usage: { ...scoreSub.usage, rolling: { ...scoreSub.usage.rolling, remainingPercent: 60 }, weekly: { ...scoreSub.usage.weekly, remainingPercent: 60 }, monthly: { ...scoreSub.usage.monthly, remainingPercent: 40 } } }, paceState, fixedNow)
  check(Math.abs(scaledPace.realRemaining.weekly - 60) < 1e-9 && scaledPace.realRemaining.monthly === 40, '客户端按额度占比折算，不把周百分比与月百分比直接取最小')
  const weightedPaceState = { ...paceState, subscriptions: [{ ...scoreSub, weight: 2 }, { ...state.subscriptions[1], weight: 1 }] }
  const weightedA = helpers.opencodeGoSubscriptionPace({ ...scoreSub, weight: 2 }, weightedPaceState, fixedNow, 'deepseek-v4.1-flash')
  check(weightedA.tier === 'go' && Math.abs(weightedA.target.monthly - (2 / 3) * 100 * (2 / 1.5)) < 1e-9, '客户端权重按正权重均值归一，权重 2 对权重 1 时目标更高')
  const singlePace = helpers.opencodeGoSubscriptionPace({ ...scoreSub, weight: 9 }, { ...paceState, subscriptions: [{ ...scoreSub, weight: 9 }] }, fixedNow)
  check(Math.abs(singlePace.target.monthly - (2 / 3) * 100) < 1e-9, '客户端单个 Key 不被自身权重加速')
  check(helpers.opencodeGoWeightOf({}) === 1 && helpers.opencodeGoWeightOf({ weight: 'bad' }) === 1 && helpers.opencodeGoWeightOf({ weight: -1 }) === 0 && helpers.opencodeGoWeightOf({ weight: 99 }) === 10, '权重系数缺省为 1 并限制在 0–10')
  check(helpers.opencodeGoTierOf({ tier: 'go-plus' }) === 'go-plus' && helpers.opencodeGoTierOf({ tier: 'bad' }) === 'go' && helpers.OPENCODE_GO_TIERS.length === 3, '客户端识别三档套餐并默认 Go')
  const proPace = helpers.opencodeGoSubscriptionPace(scoreSub, paceState, fixedNow, 'deepseek-v4-pro')
  check(proPace.amounts.allowance === 15 && Math.abs(proPace.amounts.remaining.monthly - 6) < 1e-9 && proPace.amounts.pass === true, '客户端按所选模型与 Go 档位换算金额')
  const lowPaceSub = { ...scoreSub, usage: { ...scoreSub.usage, monthly: { ...scoreSub.usage.monthly, remainingPercent: 2 } } }
  const lowProPace = helpers.opencodeGoSubscriptionPace(lowPaceSub, paceState, fixedNow, 'deepseek-v4-pro')
  check(lowProPace.amounts.remaining.monthly === 0.3 && lowProPace.amounts.pass === false, '客户端任一窗口低于 $1 门槛时标记不通过')
  const plusState = { ...paceState, subscriptions: paceState.subscriptions.map((sub) => sub.route === scoreSub.route ? { ...sub, tier: 'go-plus' } : sub) }
  const lowPlusPace = helpers.opencodeGoSubscriptionPace({ ...lowPaceSub, tier: 'go-plus' }, plusState, fixedNow, 'deepseek-v4-pro')
  check(lowPlusPace.amounts.allowance === 60 && lowPlusPace.amounts.remaining.monthly === 1.2 && lowPlusPace.amounts.pass === true, '客户端切换 Go Plus 档位后按更高月额度换算')
  const freePace = helpers.opencodeGoSubscriptionPace(lowPaceSub, paceState, fixedNow, 'beam-contributor')
  check(freePace.amounts.mode === 'free' && freePace.amounts.pass === true, '客户端免费模型不受金额门槛限制')
  const unknownPace = helpers.opencodeGoSubscriptionPace(lowPaceSub, paceState, fixedNow, 'missing-model')
  check(unknownPace.amounts.mode === 'unknown' && unknownPace.amounts.pass === true, '客户端无法换算金额时标记未知并放行')
  const noResetPace = helpers.opencodeGoSubscriptionPace({ ...scoreSub, usage: { ...scoreSub.usage, weekly: { remainingPercent: 50, status: 'ok', resetAt: 'not-a-date' }, monthly: { remainingPercent: 40, status: 'ok', resetAt: null } } }, paceState, fixedNow)
  check(noResetPace.progress.weekly === 0 && noResetPace.progress.monthly === 0 && noResetPace.target.monthly === 0 && noResetPace.deficit.monthly === -60, '客户端缺失或无效 resetAt 的窗口进度按 0')
  const policyCheck = helpers.opencodeGoPolicyOf({ thresholds: { rolling: 150, weekly: -5 }, paceWeights: { monthly: 70, weekly: 30 }, minRemainingUsd: 2000 })
  check(policyCheck.thresholds.rolling === 100 && policyCheck.thresholds.weekly === 0 && policyCheck.paceWeights.monthly === 70 && policyCheck.paceWeights.weekly === 30 && policyCheck.minRemainingUsd === 1000, '客户端策略归一化与 Host 同口径')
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
  const actionResult = await helpers.opencodeGoAction({ action: 'save', id: 'key-2', key: 'secret-value' }, 'deepseek-v4.1-flash')
  check(actionRequest?.url === '/__dsh-nevstop-lab-flavor/opencode-go/keys' && actionRequest.init.method === 'POST', 'Key 管理动作调用 keys POST 路由')
  check(JSON.parse(actionRequest.init.body).key === 'secret-value' && JSON.parse(actionRequest.init.body).model === 'deepseek-v4.1-flash' && actionResult.ok === true && actionResult.state.selection.route === 'opencode-go', 'Key 管理响应写回 store 并携带模型口径')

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
    opencodeGoAction: async (payload, model) => { componentTarget.actionCalls.push({ payload, model }); return { ok: true, state } },
    refreshCatalogCache: async () => {},
    useOpencodeGoState: () => state,
    useConfig: () => ({ features: { defaultModel: false }, defaultModel: { provider: '', model: '' } }),
    opencodeGoWeightOf: helpers.opencodeGoWeightOf,
    opencodeGoTierOf: helpers.opencodeGoTierOf,
    opencodeGoPolicyOf: helpers.opencodeGoPolicyOf,
    opencodeGoRealRemaining: helpers.opencodeGoRealRemaining,
    isOpencodeGoRoute: helpers.isOpencodeGoRoute,
    OPENCODE_GO_TIERS: helpers.OPENCODE_GO_TIERS,
    OPENCODE_GO_DEFAULT_TIER: 'go',
    OPENCODE_GO_MAX_MIN_USD: 1000,
    actionCalls: [],
  }
  componentTarget.OpencodeGoUsageRing = undefined
  const componentScope = scopeWith(componentTarget)
  const componentSource = sliceBetween('    function opencodeGoRingColor(percent) {', '    function PluginConfigSection() {')
  const { OpencodeGoUsageRing, OpencodeGoRefresh } = evaluate(componentSource, componentScope, '{ OpencodeGoUsageRing, OpencodeGoRefresh }')
  componentTarget.OpencodeGoUsageRing = OpencodeGoUsageRing
  const ringBase = Date.now()
  const ringUsage = {
    state: 'ready', stale: false, at: 1,
    rolling: { remainingPercent: 95, resetAt: new Date(ringBase + 3600 * 1000).toISOString() },
    weekly: { remainingPercent: 80, resetAt: new Date(ringBase + 2 * 24 * 3600 * 1000).toISOString() },
    monthly: { remainingPercent: 60, resetAt: new Date(ringBase + 10 * 24 * 3600 * 1000).toISOString() },
  }
  const ring = OpencodeGoUsageRing({ usage: ringUsage })
  check(ring.type === 'span' && ring.props.title.includes('opencodeGo.ringTitle') && ring.props.title.includes('"rolling":95') && ring.props.title.includes('"monthly":60'), '三环提示显示 5 小时/周/月剩余')
  const ringChildren = childrenOf(ring)
  check(ringChildren.length === 1 && childrenOf(ringChildren[0]).length === 3, '三环渲染三个同心圆组')
  const constrainedRing = OpencodeGoUsageRing({ usage: { ...ringUsage, rolling: { ...ringUsage.rolling, remainingPercent: 99 }, weekly: { ...ringUsage.weekly, remainingPercent: 99 }, monthly: { ...ringUsage.monthly, remainingPercent: 1 } } })
  check(constrainedRing.props.title.includes('"rolling":5') && constrainedRing.props.title.includes('"weekly":2') && constrainedRing.props.title.includes('"monthly":1'), 'Key 菜单与设置页三环提示显示 5 小时/周/月的真实剩余')
  const constrainedRings = childrenOf(childrenOf(constrainedRing)[0])
  const outerArc = childrenOf(constrainedRings[0])[1]
  const outerRadius = outerArc.props.r
  check(Math.abs(outerArc.props.strokeDashoffset - 2 * Math.PI * outerRadius * (1 - 5 / 100)) < 1e-9, '三环外圈按真实 5 小时剩余填充')
  check(OpencodeGoUsageRing({ usage: null }).props.title.startsWith('opencodeGo.ringUnavailable'), '无用量时显示等待查询提示')

  const subscriptions = [
    {
      id: 'default', label: 'OpenCode Go', route: 'opencode-go', locked: true, configured: true, masked: 'oc_sk_…one',
      tier: 'go', usage: ringUsage,
    },
    {
      id: 'key-2', label: 'OpenCode Go 2', route: 'opencode-go-2', locked: false, configured: true, masked: 'oc_sk_…two',
      weight: 0.5, tier: 'go-plus',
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
    if (node.type === 'div' && node.props?.className === 'nlf-ogk-row') rows.push(node)
    childrenOf(node).forEach(walk)
  }
  walk(settingsTree)
  check(rows.length === 2, '插件配置页为每个已保存 Key 渲染一行 Key 卡片')
  for (const [index, row] of rows.entries()) {
    const rowChildren = childrenOf(row)
    check(rowChildren.length === 2 && rowChildren[0]?.props?.className === 'nlf-ogk-main' && rowChildren[1]?.props?.className === 'nlf-ogk-actions', '第 ' + (index + 1) + ' 行拆成主信息行与操作行两张固定层，不把全部控件挤进一条会自动换行的行')
    const mainChildren = childrenOf(rowChildren[0])
    const actionChildren = childrenOf(rowChildren[1])
    check(mainChildren[0]?.type === OpencodeGoUsageRing, '第 ' + (index + 1) + ' 行主信息最前是该 Key 的余额圆环')
    check(mainChildren[1]?.type === 'input' && mainChildren[1].props.type === 'text' && mainChildren[1].props.value === subscriptions[index].label, '圆环后是预填默认名的可编辑 Key 名称输入框')
    check(mainChildren[2]?.type === 'input' && mainChildren[2].props.type === 'password', '名称输入框后是密钥输入框')
    check(mainChildren[2].props.placeholder.includes(subscriptions[index].masked) || mainChildren[2].props.placeholder.includes('opencodeGo.keyPlaceholder'), '密钥输入框占位显示脱敏 Key 或填写提示')
    check(actionChildren[0]?.type === 'label' && actionChildren[0].props?.className === 'nlf-ogk-tier' && childrenOf(actionChildren[0])[1]?.type === 'select', '操作行最前是套餐档位下拉')
    const tierSelect = childrenOf(actionChildren[0])[1]
    check(tierSelect.props.value === subscriptions[index].tier && childrenOf(tierSelect).length === 3 && childrenOf(tierSelect).some((option) => option.props.value === 'go-plus'), '档位下拉显示 Go / Go Plus / Go Teams 并回显当前档位')
    check(actionChildren[1]?.type === 'label' && actionChildren[1].props?.className === 'nlf-ogk-weight' && childrenOf(actionChildren[1])[1]?.type === 'input' && childrenOf(actionChildren[1])[1].props.type === 'number', '档位后是权重系数输入框')
    check(childrenOf(actionChildren[1])[1]?.props.value === String(index === 0 ? 1 : 0.5), '权重系数输入框显示该 Key 的系数，默认 1')
    check(actionChildren.some((child) => child?.type === 'button' && child.props.children === 'opencodeGo.saveKey'), '每行有保存按钮')
  }
  check(!componentSource.includes('flexWrap'), 'Key 行与策略行不再用 flexWrap 让控件自行挤压换行')
  check(source.includes('.nlf-ogk-row{display:flex;flex-direction:column') && source.includes('.nlf-ogk-actions{display:flex;align-items:center;flex-wrap:wrap'), 'Key 行以内联样式表定义固定两段式布局')
  const settingsText = collectText(settingsTree).join(' ')
  check(settingsText.includes('opencodeGo.keysTitle') && settingsText.includes('opencodeGo.addKey'), '插件配置页显示 Key 列表标题与添加按钮')
  check(settingsText.includes('opencodeGo.selected'), '插件配置页显示当前推荐路由')
  check(settingsText.includes('opencodeGo.policyTitle') && settingsText.includes('opencodeGo.thresholds') && settingsText.includes('opencodeGo.paceLabel') && settingsText.includes('opencodeGo.minRemainingLabel') && settingsText.includes('opencodeGo.savePolicy'), '插件配置页提供门槛、月/周占比、最低剩余金额与保存策略')
  const collectNodes = (node, predicate, out = []) => {
    if (node === null || node === undefined || typeof node !== 'object') return out
    if (Array.isArray(node)) { node.forEach((item) => collectNodes(item, predicate, out)); return out }
    if (predicate(node)) out.push(node)
    childrenOf(node).forEach((item) => collectNodes(item, predicate, out))
    return out
  }
  const policyInputs = collectNodes(settingsTree, (node) => node.type === 'input' && node.props?.className === 'nlf-ogk-policy-input')
  check(policyInputs.length === 3 && policyInputs.map((node) => node.props.value).join(',') === '70,30,1', '策略输入框回显默认月/周占比 70/30 与最低金额 1')
  const savePolicyButton = collectNodes(settingsTree, (node) => node.type === 'button' && node.props?.children === 'opencodeGo.savePolicy')[0]
  componentTarget.actionCalls.length = 0
  savePolicyButton?.props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  const policyCall = componentTarget.actionCalls[0]?.payload
  check(policyCall?.action === 'policy' && policyCall.rolling === 10 && policyCall.weekly === 10 && policyCall.paceMonthly === 70 && policyCall.paceWeekly === 30 && policyCall.minRemainingUsd === 1, '保存策略动作提交门槛、月/周占比与最低金额')
  const buttonsIn = (row) => childrenOf(childrenOf(row)[1]).filter((child) => child?.type === 'button')
  check(buttonsIn(rows[0]).length === 1 && buttonsIn(rows[1]).length === 2, '默认 Key 行不可删除，额外 Key 行有删除按钮')

  // ---------- new-session refresh without key routing ----------
  const watchTarget = {
    cfg: { features: { defaultModel: true }, defaultModel: { provider: 'opencode-go', model: 'deepseek-v4.1-flash' } },
    defaultModelState: { applied: new Set(), inFlight: new Set(), attempts: new Map() },
    currentSummary: { id: 'sess-1', blank: true },
    mainSummary: () => watchTarget.currentSummary,
    listState: null,
    loadCalls: 0,
    loadArgs: [],
    catalogRefreshes: 0,
    selectCalls: [],
    listener: null,
    loadState: {
      configured: true,
      models: [{ id: 'deepseek-v4.1-flash' }, { id: 'beam-contributor' }],
      selection: { route: 'opencode-go-2', subscriptionId: 'key-2', fallback: false },
    },
    opencodeGoLoad: async (force, model) => { watchTarget.loadCalls += 1; watchTarget.loadArgs.push({ force, model }); return watchTarget.loadState },
    refreshCatalogCache: async () => { watchTarget.catalogRefreshes += 1 },
    selectSessionModel: async (request) => { watchTarget.selectCalls.push(request); return { ok: true } },
    requestAnimationFrame: undefined,
    setTimeout,
    clearTimeout,
  }
  const watchScope = scopeWith(watchTarget)
  const watchSource = sliceBetween('    function watchOpencodeGoSessions(services) {', '    // ---------- settings section ----------')
  const watch = evaluate(watchSource, watchScope, 'watchOpencodeGoSessions')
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
  check(watchTarget.loadCalls === 0 && watchTarget.selectCalls.length === 0, '新会话默认模型尚未钉定时暂不刷新或自动切路')
  watchTarget.defaultModelState.applied.add('sess-1')
  await new Promise((resolve) => setTimeout(resolve, 120))
  check(watchTarget.loadCalls === 1 && watchTarget.catalogRefreshes === 1 && watchTarget.selectCalls.length === 0, '新空白会话只刷新模型与用量，不自动切换 Key')
  check(watchTarget.loadArgs[0]?.force === true && watchTarget.loadArgs[0]?.model === 'deepseek-v4.1-flash', '新空白会话刷新时携带当前会话模型口径')
  watchTarget.listener?.()
  await new Promise((resolve) => setTimeout(resolve, 20))
  check(watchTarget.loadCalls === 1 && watchTarget.selectCalls.length === 0, '同一空白会话不重复刷新，也不切路由')
  watchTarget.currentSummary = { id: 'sess-1', blank: false }
  watchTarget.listener?.()
  watchTarget.currentSummary = { id: 'sess-content', blank: false }
  watchTarget.listener?.()
  await new Promise((resolve) => setTimeout(resolve, 60))
  check(watchTarget.loadCalls === 1 && watchTarget.selectCalls.length === 0, '已有内容的会话不自动刷新或切换路由')
  watchTarget.currentSummary = { id: 'sess-2', blank: true }
  watchTarget.listener?.()
  watchTarget.defaultModelState.applied.add('sess-2')
  await new Promise((resolve) => setTimeout(resolve, 120))
  check(watchTarget.loadCalls === 2 && watchTarget.selectCalls.length === 0, '下一个新空白会话仍只刷新，不自动切到推荐路由')
  watchTarget.currentSummary = { id: 'sess-subagent', blank: true }
  watchTarget.listener?.()
  await new Promise((resolve) => setTimeout(resolve, 60))
  check(watchTarget.selectCalls.length === 0, '派发 subagent 时隐式出现的空白会话不会触发自动换 Key')
  cleanup()
  watchTarget.currentSummary = { id: 'sess-3', blank: true }
  watchTarget.listener?.()
  await new Promise((resolve) => setTimeout(resolve, 20))
  check(watchTarget.selectCalls.length === 0, '卸载后不再触发新会话刷新或选路')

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

  const updateStates = []
  let updateStateIndex = 0
  const updateCalls = []
  const commitFetches = []
  const pinnedSha = 'a3554f20f1fbc009b7daf60ca477a4e1521bb312'
  let updateResult = { ok: true, value: { from: '0.19.11', to: '0.19.12', step: 'install', result: { changed: true, application: 'applied' } } }
  let installResult = { ok: true, value: { application: 'applied' } }
  const badgeUpdateTarget = {
    ...badgeTarget,
    unwrapRemoteResult: (answer) => {
      if (answer === null || typeof answer !== 'object' || !('ok' in answer)) return answer
      if (answer.ok === true) return answer.value
      throw new Error(answer.error?.message || 'remote failed')
    },
    React: {
      useState: (initial) => {
        const index = updateStateIndex++
        if (!(index in updateStates)) updateStates[index] = typeof initial === 'function' ? initial() : initial
        return [updateStates[index], (next) => { updateStates[index] = typeof next === 'function' ? next(updateStates[index]) : next }]
      },
      useEffect: () => {},
    },
    useMachineInfo: () => ({ hostname: 'test-host', pluginVersion: '0.19.11' }),
    pluginManagerApi: {
      installBundle: async (...args) => { updateCalls.push(['install', ...args]); return installResult },
      updateBundle: async (...args) => { updateCalls.push(['update', ...args]); return updateResult },
    },
    parseSemver: (value) => {
      const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(typeof value === 'string' ? value.trim() : '')
      return match === null ? null : [Number(match[1]), Number(match[2]), Number(match[3])]
    },
    compareSemver: (left, right) => {
      if (left === null) return -1
      if (right === null) return 1
      for (let index = 0; index < 3; index += 1) if (left[index] !== right[index]) return left[index] < right[index] ? -1 : 1
      return 0
    },
    fetch: async (url) => {
      commitFetches.push(String(url))
      return { ok: true, status: 200, json: async () => ({ sha: pinnedSha }) }
    },
  }
  const VersionBadgeWithApi = evaluate(badgeSource, scopeWith(badgeUpdateTarget), 'VersionBadge')
  const renderBadge = () => {
    updateStateIndex = 0
    return VersionBadgeWithApi({ config: { update: { latest: 'v0.19.12', release: '' } }, save: () => {} })
  }
  const firstBadgeTree = renderBadge()
  const updateButton = collectNodes(firstBadgeTree, (node) => node?.type === 'button').find((node) => collectText(node).join(' ').includes('update.applyTag'))
  check(updateButton !== undefined && collectText(updateButton).join(' ').includes('v0.19.12'), '已保存的新 tag 直接给出更新按钮')
  updateButton?.props?.onClick()
  await new Promise((resolve) => setTimeout(resolve, 20))
  const updateCall = updateCalls.find((call) => call[0] === 'update')
  check(updateCall !== undefined && updateCall[1] === 'dsh-nevstop-lab-flavor' && updateCall[2] === '0.19.12' && updateCall[3]?.spec === 'git+https://github.com/NEVSTOP-LAB/dsh-nevstop-lab-flavor.git#' + pinnedSha, '更新按钮经 updateBundle 传入精确版本与完整 commit 固定的 git spec')
  check(commitFetches.length === 1 && commitFetches[0].includes('/commits/v0.19.12') && updateCalls.every((call) => call[0] !== 'install'), '更新前解析 tag 对应 commit，不调用首次安装的 installBundle')
  const installedBadgeText = collectText(renderBadge()).join(' ')
  check(installedBadgeText.includes('update.installed') && installedBadgeText.includes('v0.19.12'), 'updateBundle 成功后显示已安装版本')
  updateStates.length = 0
  updateStateIndex = 0
  updateCalls.length = 0
  commitFetches.length = 0
  updateResult = { ok: true, value: { from: '0.19.11', to: '0.19.12', step: 'check', result: { changed: false, application: 'failed', stage: 'install', target: 'dsh-nevstop-lab-flavor', error: { code: 'invalid-spec', diagnostic: 'dsh-nevstop-lab-flavor is installed neither from a registry under its own name nor from a Git commit' } } } }
  installResult = { ok: true, value: { application: 'applied' } }
  const retryTree = renderBadge()
  const retryButton = collectNodes(retryTree, (node) => node?.type === 'button').find((node) => collectText(node).join(' ').includes('update.applyTag'))
  retryButton?.props?.onClick()
  await new Promise((resolve) => setTimeout(resolve, 20))
  const fallbackCall = updateCalls.find((call) => call[0] === 'install')
  check(fallbackCall !== undefined && fallbackCall[1] === 'git+https://github.com/NEVSTOP-LAB/dsh-nevstop-lab-flavor.git#' + pinnedSha && fallbackCall[2]?.enabled === true, '标签固定的旧安装被宿主拒绝时改用完整 commit 的 installBundle 完成重新固定')
  const fallbackBadgeText = collectText(renderBadge()).join(' ')
  check(fallbackBadgeText.includes('update.installed') && fallbackBadgeText.includes('v0.19.12'), 'installBundle 回退成功后显示已安装版本')

  updateStates.length = 0
  updateStateIndex = 0
  updateCalls.length = 0
  commitFetches.length = 0
  installResult = { ok: true, value: { application: 'failed', error: { code: 'invalid-spec', diagnostic: 'fallback install failed' } } }
  const failedTree = renderBadge()
  const failedButton = collectNodes(failedTree, (node) => node?.type === 'button').find((node) => collectText(node).join(' ').includes('update.applyTag'))
  failedButton?.props?.onClick()
  await new Promise((resolve) => setTimeout(resolve, 20))
  const repinTitle = collectNodes(renderBadge(), (node) => typeof node?.props?.title === 'string').map((node) => node.props.title).join('\n')
  check(repinTitle.includes('fallback install failed') && repinTitle.includes('update.repin') && repinTitle.includes('#' + pinnedSha) && source.includes("'update.repin': '当前安装不是完整 commit 固定的 git 来源，宿主拒绝升级。请在终端执行一次：dsh plugin --profile <profile> add {spec}'"), '回退安装也失败时显示错误原因与重新固定命令')

  // ---------- independent OpenCode Go key picker ----------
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
    opencodeGoLoad: async (force, model) => { pickerTarget.initialLoadArgs = [...(pickerTarget.initialLoadArgs || []), { force, model }]; return { ...state, subscriptions } },
    selectSessionModel: async (request) => { pickerTarget.selectCalls.push(request); return { ok: true } },
    opencodeGoSubscriptionPace: helpers.opencodeGoSubscriptionPace,
    formatOpencodeGoComposite: helpers.formatOpencodeGoComposite,
    opencodeGoPolicyOf: helpers.opencodeGoPolicyOf,
    OpencodeGoUsageRing: OpencodeGoUsageRing,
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
  check(findByClass(pickerTrigger, 'ogk_triggerRing') === null && !collectNodes(pickerTrigger, (node) => node?.type === OpencodeGoUsageRing).length, '选择器按钮不显示余额圆环（输入框旁已有余额圆环）')
  check(childrenOf(pickerTrigger).some((child) => child?.type === 'svg' && child?.props?.className === 'ogk_keyIcon'), '选择器按钮使用 Key 图标替代 Key 文字')
  check(!childrenOf(pickerTrigger).some((child) => child?.type === 'span' && child?.props?.className === 'ogk_prefix'), '选择器不再渲染 Key 文字前缀')
  check(source.includes('@media (max-width:767px){.ogk_trigger{width:28px;max-width:28px;padding:0;gap:0;justify-content:center}.ogk_label,.ogk_caret{display:none}'), '窄屏下 Key 选择器折叠为图标并隐藏名称与箭头')
  pickerTrigger.props.onClick()
  const openMenu = renderPicker()?.props?.children?.[1]
  const menuButtons = childrenOf(openMenu).filter((child) => child?.props?.role === 'menuitemradio')
  check(menuButtons.length === 2 && menuButtons[0]?.props?.['aria-checked'] === 'true' && menuButtons[1]?.props?.['aria-checked'] === 'false', '选择器菜单列出所有已配置 Key 并标记当前项')
  check(findByClass(menuButtons[1], 'ogk_itemPace') !== null && findByClass(menuButtons[1], 'ogk_itemRing') !== null, '选择器菜单卡片显示圆环与流速行')
  const nameRow = findByClass(menuButtons[0], 'ogk_itemNameRow')
  const periodNode = findByClass(menuButtons[0], 'ogk_itemPeriod')
  check(childrenOf(nameRow)[0]?.props?.className === 'ogk_check' && childrenOf(nameRow)[1]?.props?.className === 'ogk_itemName' && childrenOf(nameRow)[2]?.props?.className === 'ogk_itemPeriod', '勾选标记与 Key 名称及订阅周期在同一行')
  check(periodNode !== null && periodNode !== undefined && periodNode.props.title === 'opencodeGo.keyPeriodTitle' && collectText(periodNode).join(' ').includes('opencodeGo.keyPeriod'), '订阅周期显示月度额度重置日期')
  check(menuButtons.every((button) => findByClass(button, 'ogk_itemRing')?.props?.children?.type === OpencodeGoUsageRing && findByClass(button, 'ogk_itemRing')?.props?.children?.props?.size === 40), '选择器每个 Key 项左侧显示放大的 40px 余额圆环')
  const paceNode = findByClass(menuButtons[0], 'ogk_itemPace')
  check(paceNode !== null && paceNode !== undefined && collectText(paceNode).join(' ').includes('opencodeGo.keyPace'), '选择器显示相对日期消耗与比例行')
  const paceTextSample = collectText(paceNode ?? {}).join(' ')
  check(paceTextSample.includes('"weight":"1"') && paceTextSample.includes('"monthlyUsed"') && /"score":"[+-]?\d/.test(paceTextSample), '流速行携带权重、月/周已用应耗与综合分')
  check(!paceTextSample.includes('"ratio"'), '流速行不再显示比例')
  check(typeof paceNode?.props?.title === 'string' && paceNode.props.title.startsWith('opencodeGo.keyPaceTitle'), '流速行悬停说明给出应耗与比例公式')
  const bodyNode = findByClass(menuButtons[0], 'ogk_itemBody')
  check(childrenOf(bodyNode).filter(Boolean).length === 2 && findByClass(menuButtons[0], 'ogk_itemMeta') === null && findByClass(menuButtons[0], 'ogk_itemAmounts') === null, '卡片只保留名称/周期与流速两行，不再显示余量与金额信息')
  check(source.includes('.ogk_itemPace{color:var(--dsw-alias-label-secondary,#bbb);font-size:11px;line-height:16px;font-variant-numeric:tabular-nums;white-space:nowrap}'), '流速行样式禁止换行')
  check(!source.includes('ogk_itemAmounts') && !source.includes('ogk_itemMeta'), '选择器已移除余额信息和金额行的渲染与样式')
  const unavailableSubscriptions = [{ ...subscriptions[0], usage: { ...ringUsage, state: 'permission', error: 'permission' } }, { ...subscriptions[1], usage: { ...ringUsage, state: 'permission', error: 'permission' } }]
  pickerTarget.useOpencodeGoState = () => ({ ...state, subscriptions: unavailableSubscriptions })
  pickerStates[0] = true
  const unavailableMenu = renderPicker()?.props?.children?.[1]
  const unavailableButtons = childrenOf(unavailableMenu).filter((child) => child?.props?.role === 'menuitemradio')
  const unavailablePaceNodes = unavailableButtons.flatMap((button) => collectNodes(button, (node) => node?.props?.className === 'ogk_itemPace'))
  check(unavailablePaceNodes.length === 0, '用量不可用的 Key 不显示虚构流速与金额')
  const lowSubscriptions = [
    { ...subscriptions[0], usage: { ...ringUsage, monthly: { ...ringUsage.monthly, remainingPercent: 2 } } },
    subscriptions[1],
  ]
  pickerTarget.currentModel = { provider: 'opencode-go', model: 'deepseek-v4-pro' }
  pickerTarget.useOpencodeGoState = () => ({ ...state, subscriptions: lowSubscriptions })
  pickerStates[0] = true
  const lowAmountMenu = renderPicker()?.props?.children?.[1]
  const lowAmountButtons = childrenOf(lowAmountMenu).filter((child) => child?.props?.role === 'menuitemradio')
  check(typeof lowAmountButtons[0]?.props?.title === 'string' && lowAmountButtons[0].props.title.startsWith('opencodeGo.keyAmountBlocked') && lowAmountButtons[0].props.className.includes('ogk_itemBlocked'), '剩余金额低于门槛时在卡片悬停提示不参与自动选择')
  pickerTarget.currentModel = { provider: 'opencode-go', model: 'deepseek-v4.1-flash' }
  pickerTarget.useOpencodeGoState = () => ({ ...state, subscriptions })
  menuButtons[1].props.onClick()
  await Promise.resolve()
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
  check(pickerTarget.selectCalls.length === 1 && pickerTarget.selectCalls[0].sessionId === 'sess-1' && pickerTarget.selectCalls[0].provider === 'opencode-go-2' && pickerTarget.selectCalls[0].model === 'deepseek-v4.1-flash', '手动切换只改变 provider 路由并保留当前模型')
  // 自动选择：用户点击后强制刷新，并按最新推荐路由切换
  pickerTarget.currentModel = { provider: 'opencode-go-2', model: 'deepseek-v4.1-flash' }
  pickerTarget.loadArgs = []
  pickerTarget.opencodeGoLoad = async (force, model) => {
    pickerTarget.loadArgs.push({ force, model })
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
  check(pickerTarget.loadArgs.some((arg) => arg.force === true && arg.model === 'deepseek-v4.1-flash') && (pickerTarget.initialLoadArgs || []).some((arg) => arg.force === true && arg.model === 'deepseek-v4.1-flash'), '打开选择器与自动选择都携带当前模型强制刷新推荐结果')
  check(pickerTarget.selectCalls.length === 2 && pickerTarget.selectCalls[1].sessionId === 'sess-1' && pickerTarget.selectCalls[1].provider === 'opencode-go' && pickerTarget.selectCalls[1].model === 'deepseek-v4.1-flash', '自动选择切到推荐路由并保留当前模型')
  check(pickerStates[0] === false, '自动选择成功后关闭菜单')
  // 无推荐结果时给出失败提示并保留原 Key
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
  check(failedAlert?.props?.children === 'opencodeGo.autoSelectUnavailable', '无推荐结果时自动选择给出提示并保留原 Key')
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
    sliceBetween('    function MemoModelPicker(props) {', '    /** 面板内内联设置抽屉'),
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
  check(defaultProviders.length === 5 && defaultProviders.map((option) => option.value).join(',') === ',deepseek-api,opencode-go,opencode-go-2,deepseek-account', '新会话默认模型供应商下拉与空白对话框一样列出完整模型目录，不合并额外 Key 路由')
  const defaultModels = optionTexts(defaultTree, 'glm-5.3')
  check(defaultModels.length === 2 && defaultModels.some((option) => option.value === 'glm-5.3'), '默认模型下拉保留额外 Key 路由下的模型')
  check(!collectText(defaultTree).join(' ').includes('defaultModel.openOnly') && collectText(defaultTree).join(' ').includes('DeepSeek API'), '默认模型下拉不再提示其他供应商不在选择范围')
  const legacyDefault = renderDefaultModelPicker({ defaultModel: { provider: 'deepseek-api', model: 'deepseek-v4.1-flash' } }, catalog, { state: 'ready' })
  const legacyProviders = optionTexts(legacyDefault, 'deepseek-api')
  check(legacyProviders.some((option) => option.value === 'deepseek-api') && !collectText(legacyDefault).join(' ').includes('defaultModel.openOnly'), '已保存的其他供应商可直接选择并正常生效')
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
