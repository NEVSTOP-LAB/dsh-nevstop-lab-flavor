/**
 * DeepSeek 官方价格页解析。
 *
 * 数据源：`https://api-docs.deepseek.com/quick_start/pricing/`（302 后才是内容页）。
 * 页面里的价格表是「模型 × 输入(缓存命中) / 输入(缓存未命中) / 输出 × 谷时、峰时」的网格；
 * 表结构一变就整份返回 null，调用方保留上一份可用数据，界面宁可没有价格也不显示错价。
 */

/** 峰时：周一至周五 UTC 01:00-04:00 与 06:00-10:00；页面写明节假日按谷时，这里不判定节假日。 */
const DEFAULT_PEAK_DAYS = ['mon', 'tue', 'wed', 'thu', 'fri']
const DEFAULT_PEAK_HOURS = [[1, 4], [6, 10]]

/** 文档注明仍被接受的历史模型名，按当前在售模型的价目计费。 */
const LEGACY_ALIASES = {
  'deepseek-v4-flash': 'deepseek-flash',
  'deepseek-v4-flash-vision-exp': 'deepseek-flash',
}

const MONEY = /^\$\s*([0-9]+(?:\.[0-9]+)?)$/
const MODEL_ID = /^[a-z0-9][a-z0-9.-]*$/i

function textOf(cell) {
  return cell
    .replace(/<sup[\s\S]*?<\/sup>/g, '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;|&#160;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim()
}

function rows(html) {
  return [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((row) =>
    [...row[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((cell) => textOf(cell[1])))
}

function tableAround(html, marker) {
  const at = html.indexOf(marker)
  if (at < 0) return null
  const start = html.lastIndexOf('<table', at)
  const end = html.indexOf('</table>', at)
  if (start < 0 || end < 0) return null
  return html.slice(start, end + '</table>'.length)
}

function money(cell) {
  const match = MONEY.exec(cell)
  return match === null ? null : Number(match[1])
}

/** 价格行标签 → 归一化字段。 */
function fieldOf(label) {
  if (/CACHE HIT/i.test(label)) return 'cr'
  if (/CACHE MISS/i.test(label)) return 'i'
  if (/OUTPUT TOKENS/i.test(label)) return 'o'
  return null
}

function isPrice(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

/** 峰时时段：优先读页面上的说明，读不到用文档常量。 */
export function parsePeakHours(html) {
  const flat = textOf(html)
  const match = /Peak hours are ([\d:]+)\s*-\s*([\d:]+) and ([\d:]+)\s*-\s*([\d:]+) UTC, Monday through Friday/i.exec(flat)
  if (match === null) return DEFAULT_PEAK_HOURS
  const hours = [match[1], match[2], match[3], match[4]].map((text) => Number(text.split(':')[0]))
  if (hours.some((hour) => !Number.isInteger(hour) || hour < 0 || hour > 24)) return DEFAULT_PEAK_HOURS
  return [[hours[0], hours[1]], [hours[2], hours[3]]]
}

/**
 * 解析价目页。
 * @param html - 完整页面 HTML。
 * @returns `{ models, peakDays, peakHours }`；结构不符返回 null。
 */
export function parseDeepseekPricing(html) {
  if (typeof html !== 'string' || html === '') return null
  const table = tableAround(html, '1M INPUT TOKENS')
  if (table === null) return null
  const grid = rows(table)
  const header = grid.find((cells) => cells[0] === 'MODEL' && cells.length > 1)
  if (header === undefined) return null
  const models = header.slice(1)
    .map((cell) => cell.replace(/\(\d+\)$/, '').trim())
    .filter((cell) => MODEL_ID.test(cell))
  if (models.length === 0) return null

  const offpeak = {}
  const peak = {}
  let field = null
  for (const cells of grid) {
    const label = cells.map(fieldOf).find((value) => value !== null)
    if (label !== undefined) field = label
    const tierAt = cells.findIndex((cell) => cell === 'OFF-PEAK' || cell === 'PEAK')
    if (tierAt < 0 || field === null) continue
    const values = cells.slice(tierAt + 1).map(money)
    if (values.length !== models.length || values.some((value) => value === null)) continue
    const bucket = cells[tierAt] === 'PEAK' ? peak : offpeak
    const slots = bucket[field] ?? (bucket[field] = [])
    values.forEach((value, index) => {
      if (slots[index] === undefined) slots[index] = value
    })
  }

  const models_ = {}
  let factor = null
  for (let index = 0; index < models.length; index += 1) {
    const input = offpeak.i?.[index]
    const output = offpeak.o?.[index]
    const cacheRead = offpeak.cr?.[index]
    if (!isPrice(input) || !isPrice(output) || !isPrice(cacheRead)) return null
    if (input === 0 && output === 0 && cacheRead === 0) {
      models_[models[index]] = { i: 0, o: 0, cr: 0, cw: 0 }
      continue
    }
    const peakInput = peak.i?.[index]
    const peakOutput = peak.o?.[index]
    const peakRead = peak.cr?.[index]
    const ratios = [[input, peakInput], [output, peakOutput], [cacheRead, peakRead]]
      .filter(([base, up]) => isPrice(base) && isPrice(up) && base > 0)
      .map(([base, up]) => up / base)
    // 只有「所有字段同一个倍率」才写成时段倍率；不一致时宁可不标注峰时，也不显示错价。
    const uniform = ratios.length > 0 && ratios.every((ratio) => Math.abs(ratio - ratios[0]) < 1e-9) ? ratios[0] : null
    if (uniform !== null && uniform > 1) factor = uniform
    models_[models[index]] = { i: input, o: output, cr: cacheRead, cw: 0 }
  }

  const peakHours = parsePeakHours(html)
  const peakDays = DEFAULT_PEAK_DAYS
  if (factor !== null) {
    const when = { d: peakDays, h: peakHours, f: factor }
    for (const entry of Object.values(models_)) entry.over = [when]
  }

  for (const [legacy, current] of Object.entries(LEGACY_ALIASES)) {
    if (models_[current] !== undefined && models_[legacy] === undefined) models_[legacy] = models_[current]
  }

  return { models: models_, peakDays, peakHours }
}
