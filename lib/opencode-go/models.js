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

/** 月度与周度流速在综合落后度中的占比（百分比，保存时归一化为 100）。 */
export const DEFAULT_PACE_WEIGHTS = { monthly: 70, weekly: 30 }

/** 月/周接近耗尽时的对数惩罚系数：有效落后度 = 应耗 − 真实已用 + k × ln(真实剩余比例)。 */
export const OPENCODE_GO_EXHAUSTION_PENALTY = 10

/** 自动选路的绝对剩余金额门槛（美元）；0 表示关闭金额门槛。 */
export const DEFAULT_MIN_REMAINING_USD = 1
export const MAX_MIN_REMAINING_USD = 1000

/** 订阅套餐档位与模型目录 go.monthly_usage 字段的对应关系。 */
export const DEFAULT_KEY_TIER = 'go'
export const OPENCODE_GO_TIERS = ['go', 'go-plus', 'go-teams']
export const OPENCODE_GO_TIER_ALLOWANCE = { go: 'go', 'go-plus': 'goPlus', 'go-teams': 'goTeams' }

/** 5 小时、周、月限额占月额度的比例，用于把剩余百分比换算成绝对剩余金额。 */
export const OPENCODE_GO_LIMIT_SHARE = { rolling: 0.2, weekly: 0.5, monthly: 1 }

/** 每个 Key 的权重系数默认值与允许范围；权重进入应耗目标，不改变资格门槛。 */
export const DEFAULT_KEY_WEIGHT = 1
export const MAX_KEY_WEIGHT = 10

/** 周窗口固定为 7 天；月窗口按自然月回推周期起点。 */
export const OPENCODE_GO_WEEK_MS = 7 * 24 * 60 * 60 * 1000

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

function usableUsage(subscription) {
  const usage = subscription?.usage
  return usage && usage.state === 'ready' && usage.stale !== true
}

function round2(value) {
  return Math.round(Number(value) * 100) / 100
}

function round4(value) {
  return Math.round(Number(value) * 10000) / 10000
}

function firstFinite(values, fallback) {
  for (const value of values) {
    if (value === undefined || value === null || value === '' || typeof value === 'boolean') continue
    const number = Number(value)
    if (Number.isFinite(number)) return number
  }
  return fallback
}

function clampNumber(value, min, max) {
  return Math.max(min, Math.min(max, value))
}

/** 归一化套餐档位；未知值回退 Go。 */
export function normalizeOpencodeGoTier(value) {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return OPENCODE_GO_TIERS.includes(text) ? text : DEFAULT_KEY_TIER
}

export function isOpencodeGoTier(value) {
  return typeof value === 'string' && OPENCODE_GO_TIERS.includes(value)
}

/**
 * 归一化可调策略：短窗口门槛、月/周流速占比与最低剩余金额。
 * 兼容旧版仅含 rolling/weekly 的 thresholds 结构。
 */
export function normalizeOpencodeGoPolicy(raw = {}, fallback = null) {
  const source = isObject(raw) ? raw : {}
  const base = isObject(fallback) ? fallback : {}
  const rawThresholds = isObject(source.thresholds) ? source.thresholds : {}
  const baseThresholds = isObject(base.thresholds) ? base.thresholds : DEFAULT_SELECTION_THRESHOLDS
  const rolling = clampNumber(firstFinite([rawThresholds.rolling, source.rolling], firstFinite([baseThresholds.rolling], DEFAULT_SELECTION_THRESHOLDS.rolling)), 0, 100)
  const weekly = clampNumber(firstFinite([rawThresholds.weekly, source.weekly], firstFinite([baseThresholds.weekly], DEFAULT_SELECTION_THRESHOLDS.weekly)), 0, 100)
  const rawPace = isObject(source.paceWeights) ? source.paceWeights : {}
  const basePace = isObject(base.paceWeights) ? base.paceWeights : DEFAULT_PACE_WEIGHTS
  let monthlyPace = clampNumber(firstFinite([rawPace.monthly, source.paceMonthly], firstFinite([basePace.monthly], DEFAULT_PACE_WEIGHTS.monthly)), 0, 100)
  let weeklyPace = clampNumber(firstFinite([rawPace.weekly, source.paceWeekly], firstFinite([basePace.weekly], DEFAULT_PACE_WEIGHTS.weekly)), 0, 100)
  if (monthlyPace + weeklyPace <= 0) {
    monthlyPace = DEFAULT_PACE_WEIGHTS.monthly
    weeklyPace = DEFAULT_PACE_WEIGHTS.weekly
  } else {
    const total = monthlyPace + weeklyPace
    monthlyPace = round2((monthlyPace / total) * 100)
    weeklyPace = round2(100 - monthlyPace)
  }
  const minRemainingUsd = round2(clampNumber(firstFinite([source.minRemainingUsd], firstFinite([base.minRemainingUsd], DEFAULT_MIN_REMAINING_USD)), 0, MAX_MIN_REMAINING_USD))
  return {
    thresholds: { rolling: round2(rolling), weekly: round2(weekly) },
    paceWeights: { monthly: monthlyPace, weekly: weeklyPace },
    minRemainingUsd,
  }
}

function remainingOf(subscription, window) {
  const row = subscription?.usage?.[window]
  if (row?.status === 'rate-limited') return 0
  const value = row?.remainingPercent
  return typeof value === 'number' && Number.isFinite(value) ? clampNumber(value, 0, 100) : null
}

/**
 * 把三档原始剩余百分比换算成各自窗口的真实可用剩余。
 * 周可用额度被月总额度封顶；5 小时同时被周和月封顶。
 * 5 小时、周、月限额默认为月额度的 20%、50%、100%。
 */
export function effectiveOpencodeGoRemaining(rolling, weekly, monthly) {
  const finite = (value) => typeof value === 'number' && Number.isFinite(value)
  const raw = {
    rolling: finite(rolling) ? clampNumber(rolling, 0, 100) : null,
    weekly: finite(weekly) ? clampNumber(weekly, 0, 100) : null,
    monthly: finite(monthly) ? clampNumber(monthly, 0, 100) : null,
  }
  const points = {
    rolling: raw.rolling === null ? null : (raw.rolling / 100) * OPENCODE_GO_LIMIT_SHARE.rolling,
    weekly: raw.weekly === null ? null : (raw.weekly / 100) * OPENCODE_GO_LIMIT_SHARE.weekly,
    monthly: raw.monthly === null ? null : (raw.monthly / 100) * OPENCODE_GO_LIMIT_SHARE.monthly,
  }
  return {
    rolling: points.rolling === null || points.weekly === null || points.monthly === null
      ? null
      : clampNumber((Math.min(points.rolling, points.weekly, points.monthly) / OPENCODE_GO_LIMIT_SHARE.rolling) * 100, 0, 100),
    weekly: points.weekly === null || points.monthly === null
      ? null
      : clampNumber((Math.min(points.weekly, points.monthly) / OPENCODE_GO_LIMIT_SHARE.weekly) * 100, 0, 100),
    monthly: raw.monthly,
  }
}

/** 余量 100% 无惩罚，趋近 0 时惩罚快速下降，耗尽为 -Infinity。 */
export function opencodeGoExhaustionPenalty(remainingPercent) {
  if (remainingPercent === null || remainingPercent === undefined) return 0
  return remainingPercent > 0 ? OPENCODE_GO_EXHAUSTION_PENALTY * Math.log(remainingPercent / 100) : -Infinity
}

function weightOf(subscription) {
  const raw = subscription?.weight
  const value = Number(raw)
  return raw !== null && raw !== undefined && raw !== '' && typeof raw !== 'boolean' && Number.isFinite(value)
    ? round2(clampNumber(value, 0, MAX_KEY_WEIGHT))
    : DEFAULT_KEY_WEIGHT
}

/** 把重置时间往前推一个自然月，日期溢出时落到目标月最后一天。 */
function monthBefore(resetMs) {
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

function resetMsOf(subscription, window) {
  const value = subscription?.usage?.[window]?.resetAt
  if (typeof value !== 'string' || value === '') return null
  const resetMs = Date.parse(value)
  return Number.isFinite(resetMs) ? resetMs : null
}

/** 当前时间在月/周周期中的相对进度（0–1）；重置时间缺失或无效时按 0。 */
export function opencodeGoProgressOf(subscription, window, nowMs = Date.now()) {
  const resetMs = resetMsOf(subscription, window)
  if (resetMs === null) return 0
  const startMs = window === 'monthly' ? monthBefore(resetMs) : resetMs - OPENCODE_GO_WEEK_MS
  if (!(resetMs > startMs)) return 0
  const elapsed = Number(nowMs) - startMs
  return Math.max(0, Math.min(1, elapsed / (resetMs - startMs)))
}

function normalizeSelectionModel(model) {
  if (!isObject(model)) return null
  const allowances = isObject(model.allowances) ? model.allowances : null
  return {
    id: typeof model.id === 'string' ? model.id : '',
    free: model.free === true,
    allowances,
  }
}

function amountsOf(row, model, threshold) {
  const tier = row.tier
  const allowanceKey = OPENCODE_GO_TIER_ALLOWANCE[tier]
  const allowance = model?.allowances && Number.isFinite(Number(model.allowances[allowanceKey])) && Number(model.allowances[allowanceKey]) > 0
    ? Number(model.allowances[allowanceKey])
    : null
  if (model?.free === true) {
    return { mode: 'free', tier, allowance: null, remaining: null, threshold, pass: true }
  }
  if (allowance === null) {
    return { mode: 'unknown', tier, allowance: null, remaining: null, threshold, pass: true }
  }
  const monthly = row.realRemaining.monthly
  const weekly = row.realRemaining.weekly
  const rolling = row.realRemaining.rolling
  if (monthly === null || weekly === null || rolling === null) {
    return { mode: 'paid', tier, allowance, remaining: null, threshold, pass: true }
  }
  const remaining = {
    rolling: (rolling / 100) * OPENCODE_GO_LIMIT_SHARE.rolling * allowance,
    weekly: (weekly / 100) * OPENCODE_GO_LIMIT_SHARE.weekly * allowance,
    monthly: (monthly / 100) * OPENCODE_GO_LIMIT_SHARE.monthly * allowance,
  }
  const pass = threshold <= 0 || ['rolling', 'weekly', 'monthly'].every((window) => remaining[window] + 1e-9 >= threshold)
  return { mode: 'paid', tier, allowance, remaining, threshold, pass }
}

function rowPublic(row) {
  const publicNumber = (value) => (Number.isFinite(value) ? round2(value) : null)
  const publicPace = (window) => ({
    progress: round4(row.progress[window]),
    usedPercent: round2(row.used[window]),
    targetPercent: round2(row.target[window]),
    deficit: round2(row.deficit[window]),
    penalty: publicNumber(row.penalty[window]),
    adjusted: publicNumber(row.adjusted[window]),
  })
  return {
    subscriptionId: row.sub.id,
    route: row.sub.route,
    label: row.sub.label,
    weight: row.weight,
    tier: row.tier,
    modelId: row.modelId,
    remaining: { ...row.remaining },
    realRemaining: {
      rolling: row.realRemaining.rolling === null ? null : round2(row.realRemaining.rolling),
      weekly: row.realRemaining.weekly === null ? null : round2(row.realRemaining.weekly),
      monthly: row.realRemaining.monthly === null ? null : round2(row.realRemaining.monthly),
    },
    pace: {
      score: publicNumber(row.score),
      ratio: row.ratio === null ? null : round2(row.ratio),
      monthly: publicPace('monthly'),
      weekly: publicPace('weekly'),
    },
    amounts: {
      mode: row.amounts.mode,
      tier: row.amounts.tier,
      allowance: row.amounts.allowance,
      remaining: row.amounts.remaining === null ? null : {
        rolling: round2(row.amounts.remaining.rolling),
        weekly: round2(row.amounts.remaining.weekly),
        monthly: round2(row.amounts.remaining.monthly),
      },
      threshold: round2(row.amounts.threshold),
      pass: row.amounts.pass === true,
    },
    fresh: row.fresh,
    percentOk: row.percentOk,
    amountOk: row.amountOk,
    eligible: row.eligible,
  }
}

function evaluateRows(subscriptions, policy = {}, nowMs = Date.now()) {
  const list = Array.isArray(subscriptions)
    ? subscriptions.filter((sub) => sub && typeof sub.route === 'string' && sub.route !== '')
    : []
  const normalized = normalizeOpencodeGoPolicy(policy)
  const model = normalizeSelectionModel(policy?.model)
  const modelId = model?.id || (typeof policy?.modelId === 'string' && policy.modelId !== '' ? policy.modelId : null)
  const weights = list.map(weightOf)
  const positive = weights.filter((weight) => weight > 0)
  const weightBar = positive.length > 0 ? positive.reduce((sum, weight) => sum + weight, 0) / positive.length : 1
  const monthlyShare = normalized.paceWeights.monthly / 100
  const weeklyShare = normalized.paceWeights.weekly / 100
  const rows = list.map((sub, index) => {
    const weight = weights[index]
    const tier = normalizeOpencodeGoTier(sub.tier)
    const remaining = {
      rolling: remainingOf(sub, 'rolling'),
      weekly: remainingOf(sub, 'weekly'),
      monthly: remainingOf(sub, 'monthly'),
    }
    const realRemaining = effectiveOpencodeGoRemaining(remaining.rolling, remaining.weekly, remaining.monthly)
    const used = {
      rolling: realRemaining.rolling === null ? 0 : 100 - realRemaining.rolling,
      weekly: realRemaining.weekly === null ? 0 : 100 - realRemaining.weekly,
      monthly: realRemaining.monthly === null ? 0 : 100 - realRemaining.monthly,
    }
    const progress = {
      monthly: opencodeGoProgressOf(sub, 'monthly', nowMs),
      weekly: opencodeGoProgressOf(sub, 'weekly', nowMs),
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
    const score = exhausted ? -Infinity : monthlyShare * adjusted.monthly + weeklyShare * adjusted.weekly
    const ratio = target.monthly > 0 ? used.monthly / target.monthly : null
    const fresh = usableUsage(sub) && remaining.rolling !== null && remaining.weekly !== null && remaining.monthly !== null
    const amounts = amountsOf({ tier, realRemaining }, model, normalized.minRemainingUsd)
    const percentOk = fresh
      && realRemaining.rolling >= normalized.thresholds.rolling
      && realRemaining.weekly >= normalized.thresholds.weekly
      && realRemaining.monthly > 0
    const amountOk = amounts.pass === true
    return {
      sub,
      index,
      weight,
      tier,
      modelId,
      remaining,
      realRemaining,
      used,
      progress,
      target,
      deficit,
      penalty,
      adjusted,
      score,
      ratio,
      fresh,
      percentOk,
      amountOk,
      eligible: percentOk && amountOk,
      amounts,
    }
  })
  return rows
}

/** 返回每个订阅的公开计算结果，供界面与测试复用。 */
export function evaluateOpencodeGoSubscriptions(subscriptions, policy = {}, nowMs = Date.now()) {
  return evaluateRows(subscriptions, policy, nowMs).map(rowPublic)
}

function pickByWeight(candidates) {
  const positive = candidates.filter((row) => row.weight > 0)
  const pool = positive.length > 0 ? positive : candidates
  const compareDesc = (left, right) => {
    if (left === right) return 0
    if (left === -Infinity) return 1
    if (right === -Infinity) return -1
    return right - left
  }
  pool.sort((left, right) => {
    const scoreDiff = compareDesc(left.score, right.score)
    if (Math.abs(scoreDiff) > 1e-9) return scoreDiff
    const monthlyDeficitDiff = compareDesc(left.adjusted.monthly, right.adjusted.monthly)
    if (Math.abs(monthlyDeficitDiff) > 1e-9) return monthlyDeficitDiff
    const weeklyDeficitDiff = compareDesc(left.adjusted.weekly, right.adjusted.weekly)
    if (Math.abs(weeklyDeficitDiff) > 1e-9) return weeklyDeficitDiff
    return (right.realRemaining.monthly - left.realRemaining.monthly)
      || (right.realRemaining.weekly - left.realRemaining.weekly)
      || (right.realRemaining.rolling - left.realRemaining.rolling)
      || (left.index - right.index)
  })
  return pool[0]
}

/**
 * 按相对日期消耗流速选路。
 *
 * 合格条件：用量新鲜、三档窗口完整、5 小时真实余量 ≥ rolling 门槛、周真实余量 ≥ weekly 门槛、
 * 月余量 > 0，且剩余金额门槛通过。合格 Key 按综合落后度降序选，权重 0 仅在无正权重候选时参与。
 * 没有合格 Key 时，在金额达标的剩余新鲜 Key 中按同一落后度兜底；
 * 新鲜 Key 全部金额不足时返回 null；全部没有新鲜用量时按配置顺序取第一个已配置 Key。
 */
export function selectOpencodeGoSubscription(subscriptions, policy = {}, nowMs = Date.now()) {
  const configured = Array.isArray(subscriptions)
    ? subscriptions.filter((sub) => sub && sub.configured === true)
    : []
  const rows = evaluateRows(configured, policy, nowMs)
  if (rows.length === 0) return null
  const result = (row, fallback, reason) => {
    const publicRow = rowPublic(row)
    return {
      subscriptionId: publicRow.subscriptionId,
      route: publicRow.route,
      label: publicRow.label,
      fallback,
      reason,
      weight: publicRow.weight,
      tier: publicRow.tier,
      modelId: publicRow.modelId,
      remaining: publicRow.remaining,
      realRemaining: publicRow.realRemaining,
      pace: publicRow.pace,
      amounts: publicRow.amounts,
    }
  }
  const eligible = rows.filter((row) => row.eligible === true)
  if (eligible.length > 0) return result(pickByWeight(eligible), false, null)
  const freshPassingAmount = rows.filter((row) => row.fresh === true && row.amountOk === true)
  if (freshPassingAmount.length > 0) return result(pickByWeight(freshPassingAmount), true, 'no-eligible')
  if (rows.some((row) => row.fresh === true)) return null
  return result(rows[0], true, 'usage-unavailable')
}
