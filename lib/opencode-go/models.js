/**
 * OpenCode Go 模型目录与 DSH provider profile 之间的纯数据转换。
 *
 * 模型接口返回的名称、价格、额度、推理档位与兼容字段都来自服务端；
 * 这里不保存密钥，也不依赖 DSH 运行时，便于离线校验。
 */

export const OPENCODE_GO_PROVIDER = 'opencode-go'
export const OPENCODE_GO_MODELS_URL = 'https://opencode.ai/inference/go/v1/models'
export const OPENCODE_GO_BASE_URL = 'https://opencode.ai/inference/go/openai/v1'

/** 统一走 OpenAI 兼容入口时，OpenCode Go 文本模型共用的兼容开关。 */
export const OPENCODE_GO_COMPAT = {
  supportsStore: false,
  supportsStrictMode: true,
  maxTokensField: 'max_tokens',
}

/** 短窗口门槛：余量低于该百分比的 Key 不参与推荐排序。 */
export const DEFAULT_SELECTION_THRESHOLDS = { rolling: 10, weekly: 10 }

/** 三档额度在余额与重置紧迫度中的权重（5 小时、周、月）。 */
export const OPENCODE_GO_WINDOW_WEIGHTS = { monthly: 0.6, weekly: 0.25, rolling: 0.15 }

/** 重置紧迫度在综合分中的占比；余额加权占其余部分。 */
export const OPENCODE_GO_EXPIRY_WEIGHT = 0.2

/** 每个 Key 的加权系数默认值与允许范围；系数只影响排序，不影响资格门槛。 */
export const DEFAULT_KEY_WEIGHT = 1
export const MAX_KEY_WEIGHT = 10

/** 三档窗口的标称时长，用于把“距下次重置的时间”归一成重置紧迫度。 */
export const OPENCODE_GO_WINDOW_MS = {
  rolling: 5 * 60 * 60 * 1000,
  weekly: 7 * 24 * 60 * 60 * 1000,
  monthly: 30 * 24 * 60 * 60 * 1000,
}

const THINKING_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function priceNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : 0
  if (typeof value === 'string' && value.trim() !== '') {
    const number = Number(value)
    return Number.isFinite(number) && number >= 0 ? number : 0
  }
  if (isObject(value)) {
    const numbers = Object.values(value)
      .map((item) => (typeof item === 'number' ? item : Number(item)))
      .filter((item) => Number.isFinite(item) && item >= 0)
    return numbers.length === 0 ? 0 : Math.min(...numbers)
  }
  return 0
}

function positiveInteger(value) {
  const number = Number(value)
  return Number.isFinite(number) && number >= 1 ? Math.round(number) : null
}

function parsePrice(raw) {
  const text = isObject(raw?.cost?.text) ? raw.cost.text : {}
  const input = isObject(text.input) ? text.input : {}
  const cache = isObject(input.cache) ? input.cache : {}
  return {
    input: priceNumber(input.price),
    output: priceNumber(isObject(text.output) ? text.output.price : undefined),
    cacheRead: cache.read === undefined || cache.read === null ? null : priceNumber(cache.read),
    cacheWrite: cache.write === undefined || cache.write === null ? null : priceNumber(cache.write),
  }
}

function parseAllowances(raw) {
  const usage = raw?.go?.monthly_usage
  if (!isObject(usage)) return null
  const allowances = {}
  for (const [key, name] of [['go', 'go'], ['go-plus', 'goPlus'], ['go-teams', 'goTeams']]) {
    const number = usage[key]
    if (typeof number === 'number' && Number.isFinite(number) && number > 0) allowances[name] = number
  }
  return Object.keys(allowances).length === 0 ? null : allowances
}

function parseInput(modalities) {
  const input = modalities?.input
  if (!Array.isArray(input)) return []
  const result = []
  if (input.some((item) => item === 'text' || item === 'text/plain')) result.push('text')
  if (input.some((item) => item === 'image' || (typeof item === 'string' && item.startsWith('image/')))) result.push('image')
  return result
}

function parseReasoningEfforts(raw) {
  const reasoning = raw?.capabilities?.reasoning
  if (!isObject(reasoning) || reasoning.supported !== true) return false
  const offered = Array.isArray(reasoning.effort) ? reasoning.effort : []
  const efforts = {}
  for (const item of offered) {
    if (item === 'none') efforts.off = 'none'
    else if (THINKING_LEVELS.includes(item)) efforts[item] = item
  }
  if (reasoning.toggle === true && efforts.off === undefined) efforts.off = null
  return Object.keys(efforts).some((key) => key !== 'off') ? efforts : undefined
}

function parseCompat(raw) {
  const family = typeof raw?.family === 'string' ? raw.family : ''
  const id = typeof raw?.id === 'string' ? raw.id : ''
  if (family.startsWith('deepseek') || id.startsWith('deepseek-')) {
    return {
      thinkingFormat: 'deepseek',
      requiresReasoningContentOnAssistantMessages: true,
    }
  }
  return undefined
}

/**
 * 解析 `/inference/go/v1/models` 响应，只保留可对话的文本模型。
 * @param payload - JSON 文本或已解析的对象。
 * @returns 归一化模型列表；响应形状不对或没有文本模型时抛出 `malformed`。
 */
export function parseOpencodeGoModels(payload) {
  let body = payload
  if (typeof payload === 'string') {
    try {
      body = JSON.parse(payload)
    } catch {
      throw new Error('malformed')
    }
  }
  if (!isObject(body) || !Array.isArray(body.data)) throw new Error('malformed')
  const models = []
  const seen = new Set()
  for (const raw of body.data) {
    if (!isObject(raw) || raw.type !== 'chat') continue
    const id = typeof raw.id === 'string' ? raw.id.trim() : ''
    if (id === '' || seen.has(id)) continue
    const price = parsePrice(raw)
    const model = {
      id,
      name: typeof raw.name === 'string' && raw.name.trim() !== '' ? raw.name.trim() : id,
      free: price.input === 0 && price.output === 0,
      contextWindow: positiveInteger(raw.limit?.context),
      maxTokens: positiveInteger(raw.limit?.output),
      input: parseInput(raw.modalities),
      reasoningEfforts: parseReasoningEfforts(raw),
      compat: parseCompat(raw),
      price,
      allowances: parseAllowances(raw),
      hasMultipliers: Array.isArray(raw.cost?.multipliers) && raw.cost.multipliers.length > 0,
    }
    seen.add(id)
    models.push(model)
  }
  if (models.length === 0) throw new Error('malformed')
  return models
}

/** 发给浏览器与余额卡片的公开字段，不含内部推理/兼容配置。 */
export function publicOpencodeGoModel(model) {
  return {
    id: model.id,
    name: model.name,
    free: model.free === true,
    price: { ...model.price },
    allowances: model.allowances === null ? null : { ...model.allowances },
    hasMultipliers: model.hasMultipliers === true,
    contextWindow: model.contextWindow,
    maxTokens: model.maxTokens,
  }
}

function modelProfile(model) {
  const entry = { id: model.id, name: model.name }
  if (model.contextWindow !== null) entry.contextWindow = model.contextWindow
  if (Array.isArray(model.input) && model.input.length > 0) entry.input = [...model.input]
  if (model.reasoningEfforts === false) entry.reasoningEfforts = false
  else if (isObject(model.reasoningEfforts) && Object.keys(model.reasoningEfforts).length > 0) {
    entry.reasoningEfforts = { ...model.reasoningEfforts }
  }
  if (isObject(model.compat) && Object.keys(model.compat).length > 0) entry.compat = { ...model.compat }
  return entry
}

function isOfficialOpencodeBase(value) {
  try {
    return new URL(value).hostname === 'opencode.ai'
  } catch {
    return false
  }
}

/**
 * 在保留用户已有 provider 字段的前提下，生成自动维护的 opencode-go profile。
 * 统一路由走 OpenCode 的 OpenAI 兼容入口，所有文本模型由网关转换到各自原生协议。
 */
export function buildOpencodeGoProfile(existing, models) {
  const source = isObject(existing) ? existing : {}
  const { modelOverrides: _legacyOverrides, ...rest } = source
  let baseURL = typeof source.baseURL === 'string' ? source.baseURL.trim() : ''
  if (baseURL === '' || isOfficialOpencodeBase(baseURL)) baseURL = OPENCODE_GO_BASE_URL
  return {
    ...rest,
    api: 'openai-completions',
    baseURL,
    compat: { ...OPENCODE_GO_COMPAT },
    models: models.map(modelProfile),
  }
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue)
  if (isObject(value)) {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]))
  }
  return value
}

function stableJson(value) {
  return JSON.stringify(stableValue(value))
}

/** 忽略 schema 解析产生的空默认对象（如空的 chatTemplateKwargs），只比较有值的字段。 */
function comparableValue(value) {
  if (value === undefined) return undefined
  if (Array.isArray(value)) return value.map(comparableValue)
  if (isObject(value)) {
    const result = {}
    for (const key of Object.keys(value).sort()) {
      const child = comparableValue(value[key])
      if (child === undefined) continue
      if (isObject(child) && Object.keys(child).length === 0) continue
      result[key] = child
    }
    return result
  }
  return value
}

/** 只比较本插件维护的字段，用户自定义的 headers 等字段不参与变化判断。 */
export function sameManagedProfile(left, right) {
  if (!isObject(left) || !isObject(right)) return false
  if (isObject(left.modelOverrides) && Object.keys(left.modelOverrides).length > 0) return false
  const managed = (profile) => comparableValue({
    api: profile.api,
    baseURL: profile.baseURL,
    compat: profile.compat,
    models: profile.models,
  })
  return stableJson(managed(left)) === stableJson(managed(right))
}

function remainingOf(subscription, window) {
  const row = subscription?.usage?.[window]
  if (row?.status === 'rate-limited') return 0
  const value = row?.remainingPercent
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : null
}

function resetUrgencyOf(subscription, window, nowMs) {
  const value = subscription?.usage?.[window]?.resetAt
  if (typeof value !== 'string' || value === '') return 0
  const resetAt = Date.parse(value)
  if (!Number.isFinite(resetAt)) return 0
  const remainingMs = resetAt - nowMs
  if (remainingMs <= 0) return 1
  const duration = OPENCODE_GO_WINDOW_MS[window]
  return Math.max(0, Math.min(1, 1 - remainingMs / duration))
}

function usableUsage(subscription) {
  const usage = subscription?.usage
  return usage && usage.state === 'ready' && usage.stale !== true
}

/**
 * 计算单个订阅的综合评分。
 * 余额分 = 三档剩余百分比分别乘窗口权重后求和；
 * 到期分 = 100 × 三档重置紧迫度（越接近 resetAt 越高）分别乘同一组窗口权重后求和；
 * 基础综合分 = (1 - 重置权重) × 余额分 + 重置权重 × 到期分；
 * 综合分 = 该 Key 的加权系数 × 基础综合分。
 */
export function scoreOpencodeGoSubscription(subscription, nowMs = Date.now()) {
  const at = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now()
  const remaining = {}
  let balanceScore = 0
  let expiryScore = 0
  for (const window of ['rolling', 'weekly', 'monthly']) {
    const remainingPercent = remainingOf(subscription, window)
    remaining[window] = remainingPercent
    balanceScore += OPENCODE_GO_WINDOW_WEIGHTS[window] * (remainingPercent === null ? 0 : remainingPercent)
    expiryScore += OPENCODE_GO_WINDOW_WEIGHTS[window] * 100 * resetUrgencyOf(subscription, window, at)
  }
  const rawScore = (1 - OPENCODE_GO_EXPIRY_WEIGHT) * balanceScore + OPENCODE_GO_EXPIRY_WEIGHT * expiryScore
  const rawWeight = Number(subscription?.weight)
  const weight = Number.isFinite(rawWeight) && typeof subscription?.weight !== 'boolean' && subscription?.weight !== null && subscription?.weight !== ''
    ? Math.max(0, Math.min(MAX_KEY_WEIGHT, rawWeight))
    : DEFAULT_KEY_WEIGHT
  const score = weight * rawScore
  return { score, balanceScore, expiryScore, rawScore, weight, remaining }
}

/**
 * 短窗口门槛 + 余额与重置到期综合评分。
 *
 * 合格条件：5 小时余量 >= rolling 门槛、周余量 >= weekly 门槛、月余量 > 0，
 * 且用量查询成功且不是陈旧缓存。合格 Key 按综合分降序，平手再比余额分与三档余量。
 * 综合分同时考虑余额与各窗口距离下次重置的紧迫度，越接近重置的窗口权重越高。
 * 没有合格 Key 时：有新鲜用量的按同一综合分兜底；
 * 全部查询失败时按配置顺序取第一个已配置 Key；都没有时返回 null。
 */
export function selectOpencodeGoSubscription(subscriptions, thresholds = DEFAULT_SELECTION_THRESHOLDS, nowMs = Date.now()) {
  const list = Array.isArray(subscriptions) ? subscriptions.filter((sub) => sub && sub.configured === true && typeof sub.route === 'string' && sub.route !== '') : []
  if (list.length === 0) return null
  const rollingFloor = Number.isFinite(Number(thresholds?.rolling)) ? Number(thresholds.rolling) : DEFAULT_SELECTION_THRESHOLDS.rolling
  const weeklyFloor = Number.isFinite(Number(thresholds?.weekly)) ? Number(thresholds.weekly) : DEFAULT_SELECTION_THRESHOLDS.weekly
  const withRemaining = list.map((sub, index) => {
    const scored = scoreOpencodeGoSubscription(sub, nowMs)
    return {
      sub,
      index,
      ...scored,
      rolling: scored.remaining.rolling,
      weekly: scored.remaining.weekly,
      monthly: scored.remaining.monthly,
      fresh: usableUsage(sub),
    }
  })
  const eligible = withRemaining.filter((row) => row.fresh
    && row.rolling !== null && row.weekly !== null && row.monthly !== null
    && row.rolling >= rollingFloor && row.weekly >= weeklyFloor && row.monthly > 0)
  const result = (row, fallback, reason) => ({
    subscriptionId: row.sub.id,
    route: row.sub.route,
    label: row.sub.label,
    fallback,
    reason,
    remaining: { rolling: row.rolling, weekly: row.weekly, monthly: row.monthly },
    score: Math.round(row.score * 100) / 100,
    balanceScore: Math.round(row.balanceScore * 100) / 100,
    expiryScore: Math.round(row.expiryScore * 100) / 100,
    rawScore: Math.round(row.rawScore * 100) / 100,
    weight: row.weight,
  })
  const rank = (left, right) => {
    const scoreDiff = right.score - left.score
    if (Math.abs(scoreDiff) > 1e-9) return scoreDiff
    const balanceDiff = right.balanceScore - left.balanceScore
    if (Math.abs(balanceDiff) > 1e-9) return balanceDiff
    return right.monthly - left.monthly || right.weekly - left.weekly || right.rolling - left.rolling || left.index - right.index
  }
  if (eligible.length > 0) {
    eligible.sort(rank)
    return result(eligible[0], false, null)
  }
  const fresh = withRemaining.filter((row) => row.fresh && row.rolling !== null && row.weekly !== null && row.monthly !== null)
  if (fresh.length > 0) {
    fresh.sort(rank)
    return result(fresh[0], true, 'no-eligible')
  }
  return result(withRemaining[0], true, 'usage-unavailable')
}
