/**
 * OpenCode Go 模型目录与多订阅同步。
 *
 * - 模型列表与价格来自带 Bearer key 的 `/inference/go/v1/models`；
 * - 每个订阅查询 `/zen/go/v1/usage`，按相对日期流速、短窗口门槛、金额门槛与套餐档位推荐路由；
 * - Key 值只写 DSH 凭据服务（`credentials.set/unset`），不进入插件配置、缓存或响应；
 * - 默认订阅路由为 `opencode-go`，后续订阅为 `opencode-go-2`、`opencode-go-3`…；
 * - 通过 DSH `settings.update` 一次写入所有订阅路由，让不同会话可固定使用不同订阅；
 * - 缓存到 `$DSH_HOME/plugin-data/dsh-nevstop-lab-flavor/opencode-go.json`，网络失败保留上一份目录。
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import net from 'node:net'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { sameOrigin } from '../same-origin.js'
import {
  DEFAULT_KEY_TIER,
  DEFAULT_KEY_WEIGHT,
  DEFAULT_MIN_REMAINING_USD,
  DEFAULT_PACE_WEIGHTS,
  DEFAULT_SELECTION_THRESHOLDS,
  MAX_KEY_WEIGHT,
  OPENCODE_GO_MODELS_URL,
  OPENCODE_GO_PROVIDER,
  buildOpencodeGoProfile,
  isOpencodeGoTier,
  normalizeOpencodeGoPolicy,
  normalizeOpencodeGoTier,
  parseOpencodeGoModels,
  publicOpencodeGoModel,
  sameManagedProfile,
  selectOpencodeGoSubscription,
} from './models.js'

export const OPENCODE_GO_ROUTE = '/__dsh-nevstop-lab-flavor/opencode-go'
export const OPENCODE_GO_REFRESH_ROUTE = OPENCODE_GO_ROUTE + '/refresh'
export const OPENCODE_GO_KEYS_ROUTE = OPENCODE_GO_ROUTE + '/keys'

const USAGE_URL = 'https://opencode.ai/zen/go/v1/usage'
const CACHE_VERSION = 2
const MODEL_TTL_MS = 5 * 60 * 1000
const USAGE_TTL_MS = 60 * 1000
const FETCH_TIMEOUT_MS = 15000
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024
const LIMIT = 16384
const USER_AGENT = 'dsh-nevstop-lab-flavor (+https://github.com/NEVSTOP-LAB/dsh-nevstop-lab-flavor)'
let networkDefaultsApplied = false

/** 慢链路上 Node 默认 250ms 的地址尝试窗口会让 opencode.ai 连接过早超时，按需加宽到 3 秒。 */
function ensureNetworkDefaults() {
  if (networkDefaultsApplied) return
  networkDefaultsApplied = true
  try {
    if (typeof net.getDefaultAutoSelectFamily === 'function'
      && typeof net.getDefaultAutoSelectFamilyAttemptTimeout === 'function'
      && typeof net.setDefaultAutoSelectFamilyAttemptTimeout === 'function'
      && net.getDefaultAutoSelectFamily() === true
      && net.getDefaultAutoSelectFamilyAttemptTimeout() < 3000) {
      net.setDefaultAutoSelectFamilyAttemptTimeout(3000)
    }
  } catch {
    // 旧 Node 不提供这些接口时保持原设置。
  }
}

function defaultCacheFile() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(home, 'plugin-data', 'dsh-nevstop-lab-flavor', 'opencode-go.json')
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value))
}

function emptyState() {
  return {
    configured: false,
    status: 'idle',
    refreshing: false,
    models: [],
    subscriptions: [],
    selection: null,
    thresholds: { ...DEFAULT_SELECTION_THRESHOLDS },
    paceWeights: { ...DEFAULT_PACE_WEIGHTS },
    minRemainingUsd: DEFAULT_MIN_REMAINING_USD,
    fetchedAt: null,
    appliedAt: null,
    error: null,
  }
}

function errorCode(error) {
  const message = error !== null && error !== undefined && typeof error.message === 'string' ? error.message : ''
  return ['permission', 'malformed', 'unsupported', 'failed', 'timeout'].includes(message) ? message : 'failed'
}

function applyErrorCode(error) {
  const message = error !== null && error !== undefined && typeof error.message === 'string' ? error.message : ''
  if (/conflict/i.test(message)) return 'conflict'
  if (/no configurable plugin entry|not volatile|settings/i.test(message)) return 'settings-unavailable'
  return 'apply-failed'
}

function optionalPrice(input) {
  if (input === null || input === undefined || input === '') return null
  const number = Number(input)
  return Number.isFinite(number) && number >= 0 ? number : null
}

function cacheUsage(raw) {
  if (!isObject(raw)) return null
  const usage = {
    state: typeof raw.state === 'string' ? raw.state : 'failed',
    at: Number.isFinite(Number(raw.at)) ? Number(raw.at) : null,
    stale: raw.stale === true,
    error: typeof raw.error === 'string' ? raw.error : null,
  }
  let complete = true
  for (const key of ['rolling', 'weekly', 'monthly']) {
    const row = raw[key]
    if (!isObject(row)) {
      complete = false
      break
    }
    usage[key] = {
      status: row.status === 'rate-limited' ? 'rate-limited' : 'ok',
      usedPercent: Number.isFinite(Number(row.usedPercent)) ? Math.max(0, Math.min(100, Number(row.usedPercent))) : 0,
      remainingPercent: Number.isFinite(Number(row.remainingPercent)) ? Math.max(0, Math.min(100, Number(row.remainingPercent))) : 0,
      resetAt: typeof row.resetAt === 'string' ? row.resetAt : null,
    }
  }
  if (usage.state === 'ready' && !complete) return null
  if (usage.state !== 'ready') return usage
  return usage
}

function cacheModel(raw) {
  if (!isObject(raw) || typeof raw.id !== 'string' || raw.id === '' || typeof raw.name !== 'string') return null
  const price = isObject(raw.price) ? raw.price : {}
  const allowances = isObject(raw.allowances) ? raw.allowances : null
  const model = {
    id: raw.id,
    name: raw.name,
    free: raw.free === true,
    price: {
      input: Number.isFinite(Number(price.input)) ? Number(price.input) : 0,
      output: Number.isFinite(Number(price.output)) ? Number(price.output) : 0,
      cacheRead: optionalPrice(price.cacheRead),
      cacheWrite: optionalPrice(price.cacheWrite),
    },
    allowances: allowances === null ? null : {
      ...(Number.isFinite(Number(allowances.go)) && Number(allowances.go) > 0 ? { go: Number(allowances.go) } : {}),
      ...(Number.isFinite(Number(allowances.goPlus)) && Number(allowances.goPlus) > 0 ? { goPlus: Number(allowances.goPlus) } : {}),
      ...(Number.isFinite(Number(allowances.goTeams)) && Number(allowances.goTeams) > 0 ? { goTeams: Number(allowances.goTeams) } : {}),
    },
    hasMultipliers: raw.hasMultipliers === true,
    contextWindow: Number.isFinite(Number(raw.contextWindow)) ? Number(raw.contextWindow) : null,
    maxTokens: Number.isFinite(Number(raw.maxTokens)) ? Number(raw.maxTokens) : null,
    input: Array.isArray(raw.input) ? raw.input.filter((item) => item === 'text' || item === 'image') : [],
    reasoningEfforts: raw.reasoningEfforts === false ? false : (isObject(raw.reasoningEfforts) ? { ...raw.reasoningEfforts } : undefined),
    compat: isObject(raw.compat) ? { ...raw.compat } : undefined,
  }
  return model
}

function cacheSubscription(raw) {
  if (!isObject(raw) || typeof raw.id !== 'string' || typeof raw.route !== 'string' || typeof raw.ref !== 'string') return null
  return {
    id: raw.id,
    label: typeof raw.label === 'string' && raw.label !== '' ? raw.label : raw.route,
    route: raw.route,
    ref: raw.ref,
    locked: raw.locked === true,
    weight: normalizeWeight(raw.weight),
    tier: normalizeOpencodeGoTier(raw.tier),
    usage: cacheUsage(raw.usage),
  }
}

function cachePayload(value) {
  if (!isObject(value) || value.version !== CACHE_VERSION) return null
  if (!Array.isArray(value.models) || !Array.isArray(value.subscriptions)) return null
  const models = []
  for (const raw of value.models) {
    const model = cacheModel(raw)
    if (!model) return null
    models.push(model)
  }
  const subscriptions = []
  for (const raw of value.subscriptions) {
    const sub = cacheSubscription(raw)
    if (!sub) return null
    subscriptions.push(sub)
  }
  if (subscriptions.length === 0) return null
  const policy = normalizeOpencodeGoPolicy({
    thresholds: value.thresholds,
    paceWeights: value.paceWeights,
    minRemainingUsd: value.minRemainingUsd,
  })
  return {
    version: CACHE_VERSION,
    fetchedAt: Number.isFinite(Number(value.fetchedAt)) ? Number(value.fetchedAt) : null,
    appliedAt: Number.isFinite(Number(value.appliedAt)) ? Number(value.appliedAt) : null,
    thresholds: policy.thresholds,
    paceWeights: policy.paceWeights,
    minRemainingUsd: policy.minRemainingUsd,
    models,
    subscriptions,
  }
}

/**
 * 解析 `/zen/go/v1/usage` 响应，返回三档余量与重置时间。
 * @param payload - JSON 文本或已解析对象。
 * @param at - 查询时间戳。
 */
export function parseOpencodeGoUsage(payload, at) {
  let body = payload
  if (typeof payload === 'string') {
    try { body = JSON.parse(payload) } catch { throw new Error('malformed') }
  }
  if (!isObject(body) || !isObject(body.usage)) throw new Error('malformed')
  const usage = { state: 'ready', at, stale: false, error: null }
  for (const key of ['rolling', 'weekly', 'monthly']) {
    const entry = body.usage[key]
    if (!isObject(entry) || !Number.isFinite(Number(entry.percent))) throw new Error('malformed')
    const usedPercent = Math.max(0, Math.min(100, Number(entry.percent)))
    const status = entry.status === 'rate-limited' ? 'rate-limited' : 'ok'
    usage[key] = {
      status,
      usedPercent,
      remainingPercent: status === 'rate-limited' ? 0 : Math.max(0, 100 - usedPercent),
      resetAt: typeof entry.resetsAt === 'string' ? entry.resetsAt : null,
    }
  }
  return usage
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let text = ''
    req.on('data', (chunk) => {
      text += chunk
      if (text.length > LIMIT) {
        reject(new Error('too large'))
        req.destroy()
      }
    })
    req.on('end', () => resolve(text))
    req.on('error', reject)
  })
}

function validateKey(raw) {
  const key = typeof raw === 'string' ? raw.trim() : ''
  if (key === '' || key.length > 4096 || /[\s\u0000-\u001f\u007f]/.test(key)) throw new Error('invalid-key')
  return key
}

function validateLabel(raw) {
  if (raw === undefined) return undefined
  if (typeof raw !== 'string') throw new Error('invalid-name')
  const label = raw.trim()
  if (label === '' || label.length > 80 || /[\u0000-\u001f\u007f]/.test(label)) throw new Error('invalid-name')
  return label
}

function normalizeWeight(raw) {
  const value = Number(raw)
  return typeof raw !== 'boolean' && raw !== null && raw !== '' && Number.isFinite(value)
    ? Math.round(Math.max(0, Math.min(MAX_KEY_WEIGHT, value)) * 100) / 100
    : DEFAULT_KEY_WEIGHT
}

function validateWeight(raw) {
  if (raw === undefined) return undefined
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0 || raw > MAX_KEY_WEIGHT) throw new Error('invalid-weight')
  return Math.round(raw * 100) / 100
}

function validateTier(raw) {
  if (raw === undefined) return undefined
  if (!isOpencodeGoTier(raw)) throw new Error('invalid-tier')
  return raw
}

function stripKey(runtime) {
  const { key: _key, ...rest } = runtime
  return rest
}

function publicSubscription(sub) {
  return {
    id: sub.id,
    label: sub.label,
    route: sub.route,
    locked: sub.locked === true,
    weight: normalizeWeight(sub.weight),
    tier: normalizeOpencodeGoTier(sub.tier),
    configured: sub.configured === true,
    masked: typeof sub.masked === 'string' ? sub.masked : '',
    usage: sub.usage === null || sub.usage === undefined ? null : cacheUsage(sub.usage),
  }
}

/**
 * 创建 Host 侧同步服务。依赖均可通过 options 注入，便于离线验证。
 */
export function createOpencodeGoService(ctx, options = {}) {
  ensureNetworkDefaults()
  const fetchImpl = options.fetch || globalThis.fetch
  const now = options.now || Date.now
  const cacheFile = options.cacheFile || defaultCacheFile()
  const environment = options.environment || null
  const state = emptyState()
  let cacheLoaded = false
  let modelSpecs = []
  let inflight = null

  function settingsService() {
    try { return ctx.get('settings') } catch { return null }
  }

  function credentialsService() {
    try { return ctx.get('credentials') } catch { return null }
  }

  /** 读取 llm-pi-ai 的有效配置；只读取 profile 字典，不读取 Key 值。 */
  function llmSettingsInfo(redactSecrets) {
    let ns = 'llm-pi-ai'
    try {
      const llm = ctx.get('llm')
      const entry = llm?.listConfigurableProviders?.().find((row) => row.provider === OPENCODE_GO_PROVIDER)
      if (entry && typeof entry.settingsNs === 'string' && entry.settingsNs !== '') ns = entry.settingsNs
    } catch {
      // llm 尚未就绪时仍可按默认 llm-pi-ai 命名空间读取设置，后续刷新会重试。
    }
    const settings = settingsService()
    if (!settings || typeof settings.describe !== 'function') return null
    let descriptor
    try {
      const rows = settings.describe(redactSecrets ? { redactSecrets: true } : undefined)
      descriptor = rows.find((row) => row.ns === ns)
    } catch {
      return null
    }
    if (!descriptor) return null
    const value = isObject(descriptor.value) ? descriptor.value : {}
    const providers = isObject(value.providers) ? value.providers : {}
    return { ns, descriptor, value, providers }
  }

  /** 首次安装或旧缓存没有订阅元数据时，从现有 provider 路由恢复。 */
  async function bootstrapSubscriptions() {
    if (state.subscriptions.length > 0) return
    const info = llmSettingsInfo(true)
    const providers = info ? info.providers : {}
    const found = []
    if (isObject(providers[OPENCODE_GO_PROVIDER])) {
      const profile = providers[OPENCODE_GO_PROVIDER]
      found.push({
        id: 'default',
        label: typeof profile.displayName === 'string' && profile.displayName !== '' ? profile.displayName : 'OpenCode Go',
        route: OPENCODE_GO_PROVIDER,
        ref: typeof profile.apiKeyEnv === 'string' && profile.apiKeyEnv !== '' ? profile.apiKeyEnv : 'OPENCODE_GO_API_KEY',
        locked: true,
        weight: DEFAULT_KEY_WEIGHT,
        tier: DEFAULT_KEY_TIER,
        usage: null,
      })
    }
    for (const route of Object.keys(providers)) {
      const match = /^opencode-go-(\d+)$/.exec(route)
      if (!match || !isObject(providers[route])) continue
      const profile = providers[route]
      const index = match[1]
      found.push({
        id: 'key-' + index,
        label: typeof profile.displayName === 'string' && profile.displayName !== '' ? profile.displayName : 'OpenCode Go ' + index,
        route,
        ref: typeof profile.apiKeyEnv === 'string' && profile.apiKeyEnv !== '' ? profile.apiKeyEnv : 'OPENCODE_GO_API_KEY_' + index,
        locked: false,
        weight: DEFAULT_KEY_WEIGHT,
        tier: DEFAULT_KEY_TIER,
        usage: null,
      })
    }
    if (found.length === 0) {
      found.push({
        id: 'default',
        label: 'OpenCode Go',
        route: OPENCODE_GO_PROVIDER,
        ref: 'OPENCODE_GO_API_KEY',
        locked: true,
        weight: DEFAULT_KEY_WEIGHT,
        tier: DEFAULT_KEY_TIER,
        usage: null,
      })
    }
    state.subscriptions = found
  }

  async function loadCache() {
    if (cacheLoaded) return
    cacheLoaded = true
    try {
      const parsed = JSON.parse(await readFile(cacheFile, 'utf8'))
      const value = cachePayload(parsed)
      if (!value) return
      modelSpecs = value.models
      state.models = value.models.map(publicOpencodeGoModel)
      state.fetchedAt = value.fetchedAt
      state.appliedAt = value.appliedAt
      state.thresholds = value.thresholds
      state.paceWeights = value.paceWeights
      state.minRemainingUsd = value.minRemainingUsd
      state.subscriptions = value.subscriptions
    } catch {
      modelSpecs = []
    }
  }

  async function persistState() {
    try {
      await mkdir(dirname(cacheFile), { recursive: true })
      const payload = {
        version: CACHE_VERSION,
        fetchedAt: state.fetchedAt,
        appliedAt: state.appliedAt,
        thresholds: { ...state.thresholds },
        paceWeights: { ...state.paceWeights },
        minRemainingUsd: state.minRemainingUsd,
        models: modelSpecs,
        subscriptions: state.subscriptions.map((sub) => ({
          id: sub.id,
          label: sub.label,
          route: sub.route,
          ref: sub.ref,
          locked: sub.locked === true,
          weight: normalizeWeight(sub.weight),
          tier: normalizeOpencodeGoTier(sub.tier),
          usage: cacheUsage(sub.usage),
        })),
      }
      const tmp = cacheFile + '.tmp-' + process.pid
      await writeFile(tmp, JSON.stringify(payload, null, 2) + '\n', 'utf8')
      await rename(tmp, cacheFile)
    } catch {
      // 缓存写失败不影响已经拉取并下发的目录；下次刷新会重试。
    }
  }

  async function resolveKey(sub, credentials) {
    let key = ''
    try {
      if (credentials) {
        key = (await credentials.resolve(sub.ref))?.value
      } else if (typeof environment === 'function') {
        key = await environment(sub.ref)
      } else {
        const launch = await import('@deepseek-ai/dsh-launch-environment')
        key = launch.launchEnvironmentOf(ctx).get(sub.ref)?.value
      }
    } catch {
      key = ''
    }
    if ((typeof key !== 'string' || key === '') && sub.route === OPENCODE_GO_PROVIDER && credentials?.readRecord) {
      try {
        const record = await credentials.readRecord('llm-pi-ai/' + OPENCODE_GO_PROVIDER)
        if (record?.kind === 'api-key') key = record.key || record.env?.[sub.ref]
      } catch {
        key = ''
      }
    }
    return typeof key === 'string' ? key.trim() : ''
  }

  /** 解析订阅凭据为运行时列表（含 key），同时把不含 key 的表示写回 state。 */
  async function describeSubscriptions() {
    const credentials = credentialsService()
    const runtime = await Promise.all(state.subscriptions.map(async (sub) => {
      const key = await resolveKey(sub, credentials)
      let masked = ''
      if (key !== '' && typeof credentials?.describe === 'function') {
        try { masked = (await credentials.describe(sub.ref))?.masked || '' } catch { masked = '' }
      }
      let usage = sub.usage === null || sub.usage === undefined ? null : cacheUsage(sub.usage)
      if (usage && usage.state === 'ready' && typeof usage.at === 'number' && now() - usage.at > USAGE_TTL_MS) {
        usage = { ...usage, stale: true }
      }
      return { ...sub, key, configured: key !== '', masked, usage }
    }))
    state.subscriptions = runtime.map(stripKey)
    return runtime
  }

  async function fetchJson(url, key) {
    if (typeof fetchImpl !== 'function') throw new Error('failed')
    let response
    try {
      response = await fetchImpl(url, {
        method: 'GET',
        headers: {
          Authorization: 'Bearer ' + key,
          Accept: 'application/json',
          'User-Agent': USER_AGENT,
        },
        redirect: 'error',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      })
    } catch (error) {
      throw new Error(error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'timeout' : 'failed')
    }
    if (!response.ok) {
      const status = Number(response.status)
      throw new Error(status === 401 || status === 403 ? 'permission' : status === 404 || status === 405 ? 'unsupported' : 'failed')
    }
    let text
    try { text = await response.text() } catch { throw new Error('failed') }
    if (text.length > MAX_RESPONSE_BYTES) throw new Error('malformed')
    try { return JSON.parse(text) } catch { throw new Error('malformed') }
  }

  async function fetchModels(key) {
    const body = await fetchJson(OPENCODE_GO_MODELS_URL, key)
    try {
      return parseOpencodeGoModels(body)
    } catch (error) {
      throw new Error(errorCode(error))
    }
  }

  async function fetchUsage(key) {
    const body = await fetchJson(USAGE_URL, key)
    try {
      return parseOpencodeGoUsage(body, now())
    } catch (error) {
      throw new Error(errorCode(error))
    }
  }

  /**
   * 把所有订阅路由写入 llm-pi-ai 的 providers 字典；默认订阅保留 opencode-go，
   * 新增订阅使用 opencode-go-N，已删除订阅对应的数字路由会被清理。
   */
  async function applyModels(models) {
    const info = llmSettingsInfo(false)
    if (!info) throw new Error('settings-unavailable')
    const settings = settingsService()
    if (typeof settings?.mutate !== 'function' && typeof settings?.update !== 'function') throw new Error('settings-unavailable')
    const userProviders = isObject(info.descriptor.user?.providers) ? info.descriptor.user.providers : {}
    const baseProviders = isObject(info.descriptor.base?.providers) ? info.descriptor.base.providers : {}
    const rawExisting = (route) => {
      if (isObject(userProviders[route])) return userProviders[route]
      if (isObject(baseProviders[route])) return baseProviders[route]
      return isObject(info.providers[route]) ? info.providers[route] : {}
    }
    const nextProfiles = new Map()
    for (const sub of state.subscriptions) {
      const existing = rawExisting(sub.route)
      const source = { ...existing, apiKeyEnv: sub.ref }
      if (sub.route !== OPENCODE_GO_PROVIDER) source.displayName = sub.label
      const next = buildOpencodeGoProfile(source, models)
      next.apiKeyEnv = sub.ref
      if (sub.route !== OPENCODE_GO_PROVIDER) next.displayName = sub.label
      nextProfiles.set(sub.route, next)
    }
    const staleRoutes = Object.keys(info.providers).filter((route) => /^opencode-go-\d+$/.test(route) && !nextProfiles.has(route))
    const ops = []
    for (const [route, next] of nextProfiles) {
      const current = isObject(info.providers[route]) ? info.providers[route] : null
      const unchanged = current !== null
        && sameManagedProfile(current, next)
        && current.apiKeyEnv === next.apiKeyEnv
        && current.displayName === next.displayName
      if (!unchanged) ops.push({ op: 'set', path: ['providers', route], value: next })
    }
    for (const route of staleRoutes) ops.push({ op: 'unset', path: ['providers', route] })
    if (ops.length === 0) return { changed: false }
    if (typeof settings.mutate === 'function') {
      await settings.mutate(info.ns, ops, info.descriptor.revision)
      return { changed: true }
    }
    // 兼容没有 mutate 的旧宿主：providers 需要带齐其他路由，旧路由无法通过 update 删除。
    const nextProviders = { ...baseProviders, ...userProviders }
    for (const [route, profile] of nextProfiles) nextProviders[route] = profile
    for (const route of staleRoutes) delete nextProviders[route]
    const patch = cloneJson(info.descriptor.value)
    patch.providers = nextProviders
    await settings.update(info.ns, patch, info.descriptor.revision)
    return { changed: true }
  }

  function computeSelection(modelId) {
    const model = typeof modelId === 'string' && modelId !== ''
      ? modelSpecs.find((item) => item && item.id === modelId) || null
      : null
    return selectOpencodeGoSubscription(state.subscriptions, {
      thresholds: state.thresholds,
      paceWeights: state.paceWeights,
      minRemainingUsd: state.minRemainingUsd,
      model: model === null ? null : publicOpencodeGoModel(model),
      modelId: typeof modelId === 'string' && modelId !== '' ? modelId : null,
    }, now())
  }

  function snapshot() {
    return {
      configured: state.configured,
      status: state.status,
      refreshing: state.refreshing,
      models: state.models,
      subscriptions: state.subscriptions.map(publicSubscription),
      selection: state.selection,
      thresholds: { ...state.thresholds },
      paceWeights: { ...state.paceWeights },
      minRemainingUsd: state.minRemainingUsd,
      fetchedAt: state.fetchedAt,
      appliedAt: state.appliedAt,
      error: state.error,
    }
  }

  async function getState(model = undefined) {
    await loadCache()
    await bootstrapSubscriptions()
    const runtime = await describeSubscriptions()
    state.configured = runtime.some((sub) => sub.configured)
    if (!state.configured) {
      state.status = 'unconfigured'
      state.error = null
      state.selection = null
    } else if (!inflight && (state.status === 'unconfigured' || state.status === 'idle')) {
      state.status = state.models.length > 0 ? 'ready' : 'idle'
      state.selection = computeSelection(model)
    } else if (!inflight) {
      state.selection = computeSelection(model)
    }
    return snapshot()
  }

  function refresh({ force = true, model = undefined } = {}) {
    if (inflight) {
      if (model === undefined) return inflight
      return inflight.then(() => {
        state.selection = computeSelection(model)
        return snapshot()
      })
    }
    const task = (async () => {
      try {
        await loadCache()
        await bootstrapSubscriptions()
        let runtime = await describeSubscriptions()
        state.configured = runtime.some((sub) => sub.configured)
        if (!state.configured) {
          state.status = 'unconfigured'
          state.error = null
          state.selection = null
          state.refreshing = false
          state.subscriptions = runtime.map((sub) => ({ ...stripKey(sub), configured: false, masked: '', usage: null }))
          await persistState()
          return snapshot()
        }
        state.refreshing = true
        if (modelSpecs.length === 0) state.status = 'refreshing'
        let modelsError = null
        const modelsFresh = modelSpecs.length > 0 && state.fetchedAt !== null && now() - state.fetchedAt < MODEL_TTL_MS
        if (force || !modelsFresh) {
          let fetched = null
          for (const sub of runtime.filter((row) => row.configured)) {
            try {
              fetched = await fetchModels(sub.key)
              break
            } catch (error) {
              modelsError = errorCode(error)
            }
          }
          if (fetched) {
            modelSpecs = fetched
            state.models = fetched.map(publicOpencodeGoModel)
            state.fetchedAt = now()
            state.error = null
            state.status = 'ready'
          } else {
            state.models = modelSpecs.map(publicOpencodeGoModel)
            state.status = state.models.length > 0 ? 'partial' : 'error'
            state.error = modelsError || 'failed'
          }
        } else {
          state.models = modelSpecs.map(publicOpencodeGoModel)
          if (state.status === 'idle' || state.status === 'unconfigured') state.status = 'ready'
        }
        const updated = await Promise.all(runtime.map(async (sub) => {
          if (!sub.configured) return { ...sub, usage: null }
          const previous = sub.usage
          if (!force && previous && previous.state === 'ready' && previous.stale !== true && typeof previous.at === 'number' && now() - previous.at < USAGE_TTL_MS) return sub
          try {
            return { ...sub, usage: await fetchUsage(sub.key) }
          } catch (error) {
            const code = errorCode(error)
            return {
              ...sub,
              usage: previous && previous.state === 'ready'
                ? { ...previous, stale: true, error: code }
                : { state: code, at: now(), stale: false, error: code },
            }
          }
        }))
        state.subscriptions = updated.map(stripKey)
        if (modelSpecs.length > 0) {
          try {
            const applied = await applyModels(modelSpecs)
            if (applied.changed || state.appliedAt === null) state.appliedAt = now()
            if (modelsError === null && ['apply-failed', 'conflict', 'settings-unavailable'].includes(state.error)) state.error = null
            if (modelsError === null && state.status === 'partial' && state.models.length > 0) state.status = 'ready'
          } catch (error) {
            state.status = state.models.length > 0 ? 'partial' : 'error'
            state.error = applyErrorCode(error)
          }
        }
        state.selection = computeSelection(model)
        if (state.models.length === 0) state.status = 'error'
        await persistState()
        state.refreshing = false
        return snapshot()
      } catch (error) {
        state.status = state.models.length > 0 ? 'partial' : 'error'
        state.error = errorCode(error)
        state.refreshing = false
        return snapshot()
      } finally {
        state.refreshing = false
      }
    })()
    inflight = task
    const settle = () => {
      if (inflight === task) inflight = null
      state.refreshing = false
    }
    task.then(settle, settle)
    return task
  }

  async function saveKey(input = {}) {
    await loadCache()
    await bootstrapSubscriptions()
    const id = typeof input.id === 'string' ? input.id : ''
    const label = validateLabel(input.label)
    const weight = validateWeight(input.weight)
    const tier = validateTier(input.tier)
    const keyProvided = typeof input.key === 'string' && input.key.trim() !== ''
    if (id !== '') {
      const sub = state.subscriptions.find((row) => row.id === id)
      if (!sub) throw new Error('not-found')
      if (!keyProvided && label === undefined && weight === undefined && tier === undefined) return getState(input.model)
      if (keyProvided) {
        const key = validateKey(input.key)
        const credentials = credentialsService()
        if (!credentials || typeof credentials.set !== 'function') throw new Error('credentials-unavailable')
        await credentials.set(sub.ref, key)
        sub.usage = null
      }
      if (label !== undefined) sub.label = label
      if (weight !== undefined) sub.weight = weight
      if (tier !== undefined) sub.tier = tier
    } else {
      const key = validateKey(input.key)
      const credentials = credentialsService()
      if (!credentials || typeof credentials.set !== 'function') throw new Error('credentials-unavailable')
      const info = llmSettingsInfo(true)
      let index = 2
      while (state.subscriptions.some((row) => row.route === 'opencode-go-' + index || row.ref === 'OPENCODE_GO_API_KEY_' + index)
        || (info && Object.hasOwn(info.providers, 'opencode-go-' + index))) index += 1
      const sub = {
        id: 'key-' + index,
        label: label ?? 'OpenCode Go ' + index,
        route: 'opencode-go-' + index,
        ref: 'OPENCODE_GO_API_KEY_' + index,
        locked: false,
        weight: weight ?? DEFAULT_KEY_WEIGHT,
        tier: tier ?? DEFAULT_KEY_TIER,
        usage: null,
      }
      await credentials.set(sub.ref, key)
      state.subscriptions.push(sub)
    }
    await persistState()
    return refresh({ force: true, model: input.model })
  }

  async function removeKey(id, model = undefined) {
    await loadCache()
    await bootstrapSubscriptions()
    const sub = state.subscriptions.find((row) => row.id === id)
    if (!sub) throw new Error('not-found')
    if (sub.locked) throw new Error('locked')
    const credentials = credentialsService()
    if (!credentials || typeof credentials.unset !== 'function') throw new Error('credentials-unavailable')
    await credentials.unset(sub.ref)
    state.subscriptions = state.subscriptions.filter((row) => row.id !== id)
    if (modelSpecs.length > 0) {
      try {
        await applyModels(modelSpecs)
      } catch (error) {
        state.status = 'partial'
        state.error = applyErrorCode(error)
      }
    }
    await persistState()
    return refresh({ force: true, model })
  }

  async function setPolicy(input = {}, model = undefined) {
    await loadCache()
    const next = normalizeOpencodeGoPolicy({
      rolling: input.rolling,
      weekly: input.weekly,
      paceMonthly: input.paceMonthly,
      paceWeekly: input.paceWeekly,
      minRemainingUsd: input.minRemainingUsd,
    }, {
      thresholds: state.thresholds,
      paceWeights: state.paceWeights,
      minRemainingUsd: state.minRemainingUsd,
    })
    state.thresholds = next.thresholds
    state.paceWeights = next.paceWeights
    state.minRemainingUsd = next.minRemainingUsd
    state.selection = computeSelection(model)
    await persistState()
    return snapshot()
  }

  return { getState, refresh, saveKey, removeKey, setPolicy, setThresholds: setPolicy }
}

/** GET 路由：返回当前同步状态、订阅列表、价格目录与推荐路由（不含密钥）。 */
export async function handleOpencodeGoState(service, req, res) {
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD' })
      res.end()
      return
    }
    let model
    try {
      const url = new URL(req.url || '/', 'http://localhost')
      const value = url.searchParams.get('model')
      if (typeof value === 'string' && value !== '') model = value
    } catch {
      model = undefined
    }
    sendJson(res, 200, { ok: true, state: await service.getState(model) })
  } catch {
    sendJson(res, 500, { ok: false, error: 'state failed' })
  }
}

/** POST 路由：立即刷新模型目录、各 Key 用量并应用 provider 路由。 */
export async function handleOpencodeGoRefresh(service, req, res) {
  try {
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST' })
      res.end()
      return
    }
    if (!sameOrigin(req)) {
      sendJson(res, 403, { ok: false, error: 'same-origin request required' })
      return
    }
    let model
    try {
      const raw = await readBody(req)
      if (raw.trim() !== '') {
        const body = JSON.parse(raw)
        if (typeof body?.model === 'string' && body.model !== '') model = body.model
      }
    } catch {
      sendJson(res, 400, { ok: false, error: 'invalid json' })
      return
    }
    sendJson(res, 200, { ok: true, state: await service.refresh({ force: true, model }) })
  } catch {
    sendJson(res, 500, { ok: false, error: 'refresh failed' })
  }
}

/** POST 路由：保存/更新 Key、删除额外 Key 或修改短窗口门槛。 */
export async function handleOpencodeGoKeys(service, req, res) {
  try {
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST' })
      res.end()
      return
    }
    if (!sameOrigin(req)) {
      sendJson(res, 403, { ok: false, error: 'same-origin request required' })
      return
    }
    let body
    try {
      body = JSON.parse((await readBody(req)) || '{}')
    } catch {
      sendJson(res, 400, { ok: false, error: 'invalid json' })
      return
    }
    let state
    const model = typeof body?.model === 'string' && body.model !== '' ? body.model : undefined
    if (body?.action === 'save') state = await service.saveKey({ id: body.id, label: body.label, key: body.key, weight: body.weight, tier: body.tier, model })
    else if (body?.action === 'remove') state = await service.removeKey(body.id, model)
    else if (body?.action === 'thresholds' || body?.action === 'policy') {
      state = await service.setPolicy({
        rolling: body.rolling,
        weekly: body.weekly,
        paceMonthly: body.paceMonthly,
        paceWeekly: body.paceWeekly,
        minRemainingUsd: body.minRemainingUsd,
      }, model)
    }
    else {
      sendJson(res, 400, { ok: false, error: 'bad request' })
      return
    }
    sendJson(res, 200, { ok: true, state })
  } catch (error) {
    const code = error !== null && error !== undefined && typeof error.message === 'string' ? error.message : ''
    if (code === 'invalid-key' || code === 'invalid-name' || code === 'invalid-weight' || code === 'invalid-tier') sendJson(res, 400, { ok: false, error: code })
    else if (code === 'not-found') sendJson(res, 404, { ok: false, error: code })
    else if (code === 'locked') sendJson(res, 409, { ok: false, error: code })
    else if (code === 'credentials-unavailable') sendJson(res, 503, { ok: false, error: code })
    else sendJson(res, 500, { ok: false, error: 'request failed' })
  }
}
