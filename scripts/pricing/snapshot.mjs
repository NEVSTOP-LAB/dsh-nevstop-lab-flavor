#!/usr/bin/env node
/**
 * 生成内置价格基线 `lib/pricing/baseline.json`。
 *
 * 运行时插件会自己刷新价格；这份基线只负责「首次启动、离线、抓取失败」时仍有价格可显示。
 * 调价后需要有人重新跑一次并提交，命令：
 *
 *   npm run prices
 *
 * 任一来源抓取或解析失败即整体失败并保留原基线，避免用半份数据覆盖。
 */
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fetchText } from '../../lib/pricing/fetch.js'
import { SOURCES } from '../../lib/pricing/index.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const target = join(root, 'lib', 'pricing', 'baseline.json')

const sources = {}
for (const source of SOURCES) {
  let text
  try {
    text = await fetchText(source.url, { timeoutMs: 30000, attempts: 4 })
  } catch (error) {
    console.error('prices: ' + source.key + ' fetch failed: ' + (error instanceof Error ? error.message : String(error)))
    process.exit(1)
  }
  const parsed = source.parse(text)
  if (parsed === null) {
    console.error('prices: ' + source.key + ' parse failed (page layout changed?)')
    process.exit(1)
  }
  sources[source.key] = { at: Date.now(), models: parsed.models }
  console.log('prices: ' + source.key + ' -> ' + Object.keys(parsed.models).length + ' models')
}

const body = { generatedAt: new Date().toISOString(), sources }
writeFileSync(target, JSON.stringify(body, null, 2) + '\n', 'utf8')

for (const [key, value] of Object.entries(sources)) {
  const sample = Object.entries(value.models).slice(0, 2).map(([id, price]) => id + ' i=' + price.i + ' o=' + price.o).join('; ')
  console.log('prices: ' + key + ' sample: ' + sample)
}
console.log('prices: wrote ' + target)
