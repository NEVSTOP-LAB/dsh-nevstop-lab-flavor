#!/usr/bin/env node
/**
 * 价格解析校验：文档表格与模型列表的解析结果，以及结构变化时的「整份丢弃」行为。
 *
 * 只依赖 Node 内置模块与 `scripts/pricing/fixtures/` 下的样本，不联网。
 * 任何断言失败打印 `pricing verify: <原因>` 并以退出码 1 结束；全部通过输出一行 `pricing verified`。
 */
import { readFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseDeepseekPricing } from '../../lib/pricing/parse-deepseek.js'
import { parseOpencodeModels } from '../../lib/pricing/parse-opencode.js'
import { createPriceCatalog } from '../../lib/pricing/index.js'
import { GO_PLANS, normalizeConfig } from '../../lib/config.js'

const here = dirname(fileURLToPath(import.meta.url))
const fixture = (name) => readFileSync(join(here, 'fixtures', name), 'utf8')

const failures = []
const check = (value, message) => {
  if (!value) failures.push(message)
}
const near = (left, right) => Math.abs(left - right) < 1e-9

const deepseek = parseDeepseekPricing(fixture('deepseek-pricing.html'))
check(deepseek !== null, 'DeepSeek 价格表可解析')
if (deepseek !== null) {
  const flash = deepseek.models['deepseek-flash']
  const pro = deepseek.models['deepseek-v4-pro']
  check(flash !== undefined && pro !== undefined, 'DeepSeek 两个模型都在')
  check(flash !== undefined && near(flash.i, 0.15) && near(flash.o, 0.6) && near(flash.cr, 0.003) && flash.cw === 0, 'flash 谷时价')
  check(pro !== undefined && near(pro.i, 0.66) && near(pro.o, 1.98) && near(pro.cr, 0.022), 'v4-pro 谷时价')
  check(flash?.over?.length === 1 && near(flash.over[0].f, 2), '峰时倍率为 2')
  check(flash?.over?.[0]?.d?.join(',') === 'mon,tue,wed,thu,fri', '峰时按周一至周五')
  check(JSON.stringify(deepseek.peakHours) === '[[2,5],[7,11]]', '峰时时段取自页面说明')
  check(deepseek.models['deepseek-v4-flash'] === flash, '历史模型名映射到 flash')
  check(parseDeepseekPricing('<html><body>no table here</body></html>') === null, '缺表时整份丢弃')
  check(parseDeepseekPricing('') === null, '空输入返回 null')
}

const opencode = parseOpencodeModels(fixture('opencode-models.json'))
check(opencode !== null, 'OpenCode 模型列表可解析')
if (opencode !== null) {
  check(opencode.models['m-free'].i === 0 && opencode.models['m-free'].o === 0, '免费模型价为 0')
  check(near(opencode.models['m-ttl'].cw, 0.25), '缓存写入按 TTL 取最低档')
  const peak = opencode.models['m-peak']
  check(near(peak.i, 0.15) && near(peak.cr, 0.003), '基础价不被倍率改写')
  check(peak.over?.length === 1 && near(peak.over[0].f, 2), '时段倍率解析为倍率项')
  check(peak.over?.[0]?.h?.length === 2 && peak.over[0].h[0][0] === 1 && peak.over[0].h[1][1] === 10, '时段倍率窗口')
  check(opencode.models['m-batch'].over === undefined, '不支持的倍率（批量）被忽略')
  check(parseOpencodeModels('not json') === null, '非 JSON 返回 null')
  check(parseOpencodeModels({ data: [] }) === null, '空列表返回 null')
}

// ---- 宿主缓存、基线兜底与刷新 ----

const workdir = join(here, '..', '..', '.tmp', 'pricing-verify')
rmSync(workdir, { recursive: true, force: true })
mkdirSync(workdir, { recursive: true })

const offline = createPriceCatalog({
  file: join(workdir, 'prices.json'),
  fetchText: () => { throw new Error('offline') },
})
const cold = await offline.get()
check(cold.providers?.['deepseek-account']?.models?.['deepseek-flash'] !== undefined, '无网络时回落到内置基线')
check(cold.providers?.['opencode-go']?.models !== undefined, '基线覆盖 OpenCode Go')
check(cold.stale === true, '基线不算新鲜数据，首次请求会去刷新')

const online = createPriceCatalog({
  file: join(workdir, 'prices.json'),
  fetchText: async (url) => (url.includes('deepseek') ? fixture('deepseek-pricing.html') : fixture('opencode-models.json')),
})
await online.refreshNow()
const warm = await online.get()
check(near(warm.providers?.['deepseek-account']?.models?.['deepseek-flash']?.i ?? -1, 0.15), '刷新后 DeepSeek 价目生效')
check(near(warm.providers?.opencode?.models?.['m-peak']?.i ?? -1, 0.15), '刷新后 OpenCode 价目生效')
check(warm.providers?.['opencode-go']?.models?.['m-free'] !== undefined, '两个 OpenCode provider 共用同一份来源')
check(warm.providers?.opencode?.models?.['m-go']?.go?.['go'] === 100, 'Go 套餐额度随价目下发')
check(warm.providers?.opencode?.models?.['m-go']?.go?.['go-plus'] === 200, 'Go Plus 额度同时保留')
check(warm.providers?.opencode?.models?.['m-ttl']?.go === undefined, '没有套餐额度的模型不带 go 字段')

writeFileSync(join(workdir, 'prices.json'), JSON.stringify({
  sources: { opencode: { at: Date.now(), models: { 'cached-model': { i: 1, o: 2, cr: 0, cw: 0 } } } },
}), 'utf8')
const fromCache = createPriceCatalog({ file: join(workdir, 'prices.json'), fetchText: () => { throw new Error('offline') } })
const hit = await fromCache.get()
check(near(hit.providers?.opencode?.models?.['cached-model']?.i ?? -1, 1), '磁盘缓存优先于基线')

rmSync(workdir, { recursive: true, force: true })

// ---- 配置默认值与清洗 ----

const defaults = normalizeConfig({})
check(defaults.providerLabel.referenceModel === 'deepseek-v4.1-flash', '参考模型默认 DeepSeek V4.1 Flash')
check(defaults.providerLabel.referenceProvider === '', '参考供应商默认为自动')
check(defaults.providerLabel.goPlan === 'go' && defaults.providerLabel.goMonthlyCost === 10, 'Go 套餐默认 Go / $10')
const cleaned = normalizeConfig({ providerLabel: { referenceModel: '  glm-5.3  ', goPlan: 'nope', goMonthlyCost: 'x' } })
check(cleaned.providerLabel.referenceModel === 'glm-5.3', '参考模型去空白')
check(cleaned.providerLabel.goPlan === 'go', '非法套餐回落到默认')
check(cleaned.providerLabel.goMonthlyCost === 10, '非法月费回落到默认')
check(normalizeConfig({ providerLabel: { goMonthlyCost: 0 } }).providerLabel.goMonthlyCost === 0, '月费允许 0（不折算）')
check(GO_PLANS.join(',') === 'go,go-plus', '套餐列表只含 go 与 go-plus')

if (failures.length > 0) {
  for (const failure of failures) console.error('pricing verify: ' + failure)
  process.exit(1)
}
console.log('pricing verified')
