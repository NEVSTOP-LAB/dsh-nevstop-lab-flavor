/**
 * OpenCode 模型价目解析。
 *
 * 数据源（公开、无需 key）：
 * - `https://opencode.ai/zen/v1/models` —— provider `opencode`；
 * - `https://opencode.ai/zen/go/v1/models` —— provider `opencode-go`。
 *
 * 每个模型带 `cost.text`：`input.price` / `input.cache.read` / `input.cache.write` / `output.price`
 * 与可选 `multipliers`（时段、批量等倍率）。这里只保留「按 UTC 星期与小时」的时段倍率；
 * 依赖上下文长度、批量、service_tier 的倍率在选模型时无从判断，直接忽略。
 */

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']

function priceOf(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : 0
  if (value === null || typeof value !== 'object') return 0
  // 缓存写入价可能按 TTL 分档（如 `{ "30m": 0.25, "12h": 0.5 }`）：取最低一档。
  const numbers = Object.values(value).map((item) => (typeof item === 'number' ? item : Number.NaN)).filter((item) => Number.isFinite(item) && item >= 0)
  return numbers.length === 0 ? 0 : Math.min(...numbers)
}

function hourOf(text) {
  if (typeof text !== 'string') return null
  const match = /^(\d{1,2}):(\d{2})$/.exec(text.trim())
  if (match === null) return null
  const hour = Number(match[1])
  const minute = Number(match[2])
  if (hour > 24 || minute > 59) return null
  return hour + minute / 60
}

function factorOf(factor) {
  if (typeof factor === 'number') return Number.isFinite(factor) ? factor : null
  if (factor !== null && typeof factor === 'object' && typeof factor.text === 'number') return factor.text
  return null
}

/**
 * 归约时段条件为小时区间。
 * 端点用两种写法表达同一个窗口：`{ utc_hours: { gte, lt } }`，或
 * `{ all: [{ utc_hours: { gte } }, { utc_hours: { lt } }] }`。
 */
function hourRanges(node) {
  if (node === null || typeof node !== 'object') return null
  const ranges = []
  for (const key of Object.keys(node)) {
    const value = node[key]
    if (key === 'utc_hours') {
      const from = hourOf(value?.gte)
      const to = hourOf(value?.lt)
      if (from === null || to === null || to <= from) return null
      ranges.push([from, to])
      continue
    }
    if (key === 'all') {
      if (!Array.isArray(value) || value.length === 0) return null
      let from = null
      let to = null
      for (const child of value) {
        const keys = Object.keys(child ?? {})
        if (keys.length !== 1 || keys[0] !== 'utc_hours') return null
        if (child.utc_hours?.gte !== undefined) from = hourOf(child.utc_hours.gte)
        if (child.utc_hours?.lt !== undefined) to = hourOf(child.utc_hours.lt)
      }
      if (from === null || to === null || to <= from) return null
      ranges.push([from, to])
      continue
    }
    if (key === 'any') {
      if (!Array.isArray(value) || value.length === 0) return null
      for (const child of value) {
        const inner = hourRanges(child)
        if (inner === null) return null
        ranges.push(...inner)
      }
      continue
    }
    return null
  }
  return ranges.length === 0 ? null : ranges
}

/** 把一个 `when` 节点归约成 `{ d?, h }`；遇到未支持的键返回 null。 */
function windowOf(when) {
  if (when === null || typeof when !== 'object') return null
  const rest = {}
  let days
  for (const key of Object.keys(when)) {
    if (key === 'utc_days') {
      const list = when.utc_days?.in
      if (!Array.isArray(list) || list.length === 0) return null
      const picked = list.filter((day) => DAYS.includes(day))
      if (picked.length !== list.length) return null
      days = [...new Set(picked)]
      continue
    }
    if (key !== 'utc_hours' && key !== 'all' && key !== 'any') return null
    rest[key] = when[key]
  }
  if (Object.keys(rest).length === 0) return null
  const hours = hourRanges(rest)
  if (hours === null) return null
  return days === undefined || days.length === 7 ? { h: hours } : { d: days, h: hours }
}

function overridesOf(multipliers) {
  if (!Array.isArray(multipliers)) return undefined
  const list = []
  for (const item of multipliers) {
    const factor = factorOf(item?.factor)
    if (factor === null || factor <= 1) continue
    const window = windowOf(item?.when)
    if (window === null) continue
    list.push({ ...window, f: factor })
  }
  return list.length === 0 ? undefined : list
}

/**
 * Go 套餐的月度美元额度（`go` 字段每档一份）。
 * 菜单行用「套餐月费 ÷ 该模型额度」把 list price 折算成订阅下的实际成本。
 */
function allowancesOf(usage) {
  if (usage === null || typeof usage !== 'object') return undefined
  const plans = {}
  for (const plan of ['go', 'go-plus']) {
    const value = usage[plan]
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) plans[plan] = value
  }
  return Object.keys(plans).length === 0 ? undefined : plans
}

/**
 * 解析一个模型列表响应。
 * @param payload - JSON 文本或已解析对象。
 * @returns `{ models }`；`data` 不是数组或没有任何可用模型时返回 null。
 */
export function parseOpencodeModels(payload) {
  let body = payload
  if (typeof payload === 'string') {
    try {
      body = JSON.parse(payload)
    } catch {
      return null
    }
  }
  const list = Array.isArray(body?.data) ? body.data : null
  if (list === null) return null
  const models = {}
  for (const raw of list) {
    const id = raw?.id
    if (typeof id !== 'string' || id === '') continue
    const text = raw.cost?.text ?? {}
    const input = priceOf(text.input?.price)
    const output = priceOf(text.output?.price)
    const cacheRead = priceOf(text.input?.cache?.read)
    const cacheWrite = priceOf(text.input?.cache?.write)
    const entry = { i: input, o: output, cr: cacheRead, cw: cacheWrite }
    const over = overridesOf(raw.cost?.multipliers)
    if (over !== undefined) entry.over = over
    const allowances = allowancesOf(raw.go?.monthly_usage)
    if (allowances !== undefined) entry.go = allowances
    models[id] = entry
  }
  return Object.keys(models).length === 0 ? null : { models }
}
