/**
 * 价格目录：把两个公开来源合并成「provider → 模型 → 单价」。
 *
 * 请求路径永远不等网络：先给出已有数据（内存 → 磁盘缓存 → 内置基线），
 * 过期时在后台刷新，下一次请求拿到新值。任一来源失败只影响自己，其余照旧。
 * 单价单位：美元 / 1M token；`over` 是按 UTC 时间生效的倍率（峰时价）。
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fetchText as defaultFetchText } from './fetch.js'
import { parseDeepseekPricing } from './parse-deepseek.js'
import { parseOpencodeModels } from './parse-opencode.js'

/** 缓存有效期：价格变动以天为尺度，6 小时足够新。 */
export const DEFAULT_TTL_MS = 6 * 60 * 60 * 1000

/** 每个来源负责哪些 provider id；DeepSeek 的两条路由共用同一份官方价目。 */
export const SOURCES = [
  {
    key: 'deepseek',
    providers: ['deepseek-official', 'deepseek-account'],
    url: 'https://api-docs.deepseek.com/quick_start/pricing',
    parse: parseDeepseekPricing,
  },
  {
    key: 'opencode',
    providers: ['opencode'],
    url: 'https://opencode.ai/zen/v1/models',
    parse: parseOpencodeModels,
  },
  {
    key: 'opencode-go',
    providers: ['opencode-go'],
    url: 'https://opencode.ai/zen/go/v1/models',
    parse: parseOpencodeModels,
  },
]

const BASELINE = fileURLToPath(new URL('./baseline.json', import.meta.url))

function isEntry(entry) {
  return entry !== null && typeof entry === 'object'
    && ['i', 'o', 'cr', 'cw'].every((key) => typeof entry[key] === 'number' && Number.isFinite(entry[key]) && entry[key] >= 0)
}

function isModels(models) {
  if (models === null || typeof models !== 'object') return false
  const entries = Object.values(models)
  return entries.length > 0 && entries.every(isEntry)
}

function isSource(source) {
  return source !== null && typeof source === 'object'
    && typeof source.at === 'number' && Number.isFinite(source.at)
    && isModels(source.models)
}

function normalizeSources(raw) {
  const sources = {}
  const input = raw !== null && typeof raw === 'object' && raw.sources !== null && typeof raw.sources === 'object' ? raw.sources : {}
  for (const source of SOURCES) {
    const value = input[source.key]
    if (isSource(value)) sources[source.key] = { at: value.at, models: value.models }
  }
  return sources
}

function project(sources) {
  const providers = {}
  for (const source of SOURCES) {
    const value = sources[source.key]
    if (value === undefined) continue
    for (const provider of source.providers) providers[provider] = { models: value.models }
  }
  return providers
}

async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch {
    return null
  }
}

/**
 * 价格目录实例。
 * @param options - `file` 缓存文件路径；`ttlMs` 有效期；`fetchText` 便于测试替换。
 */
export function createPriceCatalog(options = {}) {
  const file = typeof options.file === 'string' && options.file !== '' ? options.file : null
  const ttlMs = Number.isFinite(options.ttlMs) ? options.ttlMs : DEFAULT_TTL_MS
  const getText = typeof options.fetchText === 'function' ? options.fetchText : defaultFetchText
  let sources = null
  let loading = null
  let refreshing = null

  async function load() {
    const baseline = normalizeSources(await readJson(BASELINE))
    // 基线只是兜底：时间戳归零，保证第一次请求就会去刷新，而不是把基线当成新鲜数据。
    for (const value of Object.values(baseline)) value.at = 0
    const cached = file === null ? {} : normalizeSources(await readJson(file))
    // 磁盘缓存优先；缺的来源用内置基线补齐，保证全新安装也立刻有价格。
    const merged = { ...baseline }
    for (const [key, value] of Object.entries(cached)) merged[key] = value
    sources = merged
  }

  async function ensure() {
    if (sources !== null) return sources
    if (loading === null) loading = load().finally(() => { loading = null })
    await loading
    return sources
  }

  function stale() {
    const now = Date.now()
    return SOURCES.some((source) => {
      const value = sources?.[source.key]
      return value === undefined || now - value.at > ttlMs
    })
  }

  async function store() {
    if (file === null) return
    try {
      const body = {
        fetchedAt: Math.max(0, ...Object.values(sources).map((value) => value.at)),
        sources,
      }
      await mkdir(dirname(file), { recursive: true })
      const tmp = file + '.tmp-' + process.pid
      await writeFile(tmp, JSON.stringify(body, null, 2) + '\n', 'utf8')
      await rename(tmp, file)
    } catch {
      // 写不进缓存不影响本次结果，下次启动回落到内置基线。
    }
  }

  async function refresh() {
    const current = await ensure()
    let changed = false
    await Promise.all(SOURCES.map(async (source) => {
      if (!staleFor(source)) return
      try {
        const text = await getText(source.url, { timeoutMs: 20000, attempts: 3 })
        const parsed = source.parse(text)
        if (parsed === null || !isModels(parsed.models)) return
        current[source.key] = { at: Date.now(), models: parsed.models }
        changed = true
      } catch {
        // 单个来源失败就保留上一份，其余来源照常更新。
      }
    }))
    if (changed) await store()
  }

  function staleFor(source) {
    const value = sources?.[source.key]
    return value === undefined || Date.now() - value.at > ttlMs
  }

  return {
    /** 立即返回当前可用价格表，必要时触发后台刷新。 */
    async get() {
      const current = await ensure()
      const outdated = stale()
      if (outdated && refreshing === null) {
        refreshing = refresh().finally(() => { refreshing = null })
      }
      const fetchedAt = Math.max(0, ...Object.values(current).map((value) => value.at))
      return { fetchedAt, stale: outdated, providers: project(current) }
    },
    /** 强制刷新并等待结果，供脚本与排查使用。 */
    async refreshNow() {
      await ensure()
      await refresh()
      return {
        fetchedAt: Math.max(0, ...Object.values(sources).map((value) => value.at)),
        providers: project(sources),
      }
    },
  }
}

/** 默认缓存位置，与插件其它数据同目录。 */
export function priceFile() {
  const home = process.env.DSH_HOME || join(process.env.USERPROFILE || process.env.HOME || '.', '.dsh')
  return join(home, 'plugin-data', 'dsh-nevstop-lab-flavor', 'prices.json')
}
