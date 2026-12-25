#!/usr/bin/env node
/**
 * OpenCode Go 模型同步与多订阅校验：目录解析、免费判定、provider profile 映射、
 * 相对日期流速选路、带 key 请求、多 Key 凭据隔离、缓存回退、并发去重与同源保护。
 *
 * 只依赖 Node 内置模块；临时目录位于 `.tmp/opencode-go-verify`，跑完清理。
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  DEFAULT_KEY_TIER,
  DEFAULT_KEY_WEIGHT,
  DEFAULT_MIN_REMAINING_USD,
  DEFAULT_PACE_WEIGHTS,
  MAX_KEY_WEIGHT,
  OPENCODE_GO_BASE_URL,
  OPENCODE_GO_EXHAUSTION_PENALTY,
  OPENCODE_GO_MODELS_URL,
  buildOpencodeGoProfile,
  effectiveOpencodeGoRemaining,
  evaluateOpencodeGoSubscriptions,
  normalizeOpencodeGoPolicy,
  normalizeOpencodeGoTier,
  opencodeGoExhaustionPenalty,
  opencodeGoProgressOf,
  parseOpencodeGoModels,
  publicOpencodeGoModel,
  sameManagedProfile,
  selectOpencodeGoSubscription,
} from '../../lib/opencode-go/models.js'
import {
  OPENCODE_GO_KEYS_ROUTE,
  OPENCODE_GO_REFRESH_ROUTE,
  OPENCODE_GO_ROUTE,
  createOpencodeGoService,
  handleOpencodeGoKeys,
  handleOpencodeGoRefresh,
  parseOpencodeGoUsage,
} from '../../lib/opencode-go/index.js'
import { sameOrigin } from '../../lib/same-origin.js'
import { readPluginVersion } from '../../lib/plugin-version.js'
import { createReader } from '../../lib/balance/adapters.js'

const fixture = readFileSync(new URL('./fixtures/models.json', import.meta.url), 'utf8')
const failures = []
const check = (value, message) => { if (!value) failures.push(message) }
const tempRoot = join(process.cwd(), '.tmp', 'opencode-go-verify')
rmSync(tempRoot, { recursive: true, force: true })
mkdirSync(tempRoot, { recursive: true })

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  }
}

function usagePayload(rolling, weekly, monthly, status = 'ok') {
  return {
    usage: {
      rolling: { status, percent: rolling, resetsAt: new Date(1000 + 3600 * 1000).toISOString() },
      weekly: { status, percent: weekly, resetsAt: new Date(1000 + 2 * 24 * 3600 * 1000).toISOString() },
      monthly: { status, percent: monthly, resetsAt: new Date(1000 + 10 * 24 * 3600 * 1000).toISOString() },
    },
  }
}

const usageByKey = {
  'key-one': usagePayload(5, 20, 40),
  'key-two': usagePayload(30, 20, 10),
  'key-two-new': usagePayload(30, 20, 10),
}

function makeHost(options = {}) {
  const refs = new Map(Object.entries(options.refs ?? { OPENCODE_GO_API_KEY: 'key-one' }))
  const host = {
    refs,
    updates: [],
    mutations: [],
    setCalls: [],
    unsetCalls: [],
    revision: 7,
    value: {
      providers: {
        opencode: { apiKeyEnv: 'OPENCODE_API_KEY' },
        'opencode-go': { apiKeyEnv: 'OPENCODE_GO_API_KEY', displayName: 'Go', headers: { 'x-keep': '1' } },
      },
    },
  }
  const settings = {
    describe() {
      return [{ ns: 'llm-pi-ai', revision: host.revision, value: JSON.parse(JSON.stringify(host.value)) }]
    },
    async update(ns, patch, expectedRevision) {
      if (options.updateError) throw new Error(options.updateError)
      host.updates.push({ ns, patch: JSON.parse(JSON.stringify(patch)), expectedRevision })
      host.value = { ...host.value, ...patch }
      host.revision += 1
    },
    async mutate(ns, ops, expectedRevision) {
      if (options.updateError) throw new Error(options.updateError)
      let providers = JSON.parse(JSON.stringify(host.value.providers || {}))
      for (const op of ops) {
        if (op.path.length === 2 && op.path[0] === 'providers') {
          if (op.op === 'set') providers[op.path[1]] = JSON.parse(JSON.stringify(op.value))
          else if (op.op === 'unset') delete providers[op.path[1]]
        }
      }
      host.mutations.push({ ns, ops: JSON.parse(JSON.stringify(ops)), expectedRevision })
      host.updates.push({ ns, patch: { providers }, expectedRevision })
      host.value = { ...host.value, providers }
      host.revision += 1
    },
  }
  const credentials = options.noCredential ? null : {
    resolve: async (ref) => (refs.has(ref) ? { value: refs.get(ref) } : undefined),
    describe: async (ref) => ({
      configured: refs.has(ref),
      writable: true,
      masked: refs.has(ref) ? 'oc_sk_…' + String(refs.get(ref)).slice(-3) : '',
    }),
    set: async (ref, value) => {
      if (options.credSetError) throw new Error(options.credSetError)
      refs.set(ref, value)
      host.setCalls.push({ ref })
    },
    unset: async (ref) => {
      refs.delete(ref)
      host.unsetCalls.push(ref)
    },
    readRecord: async () => undefined,
  }
  const ctx = {
    get(name) {
      if (name === 'llm') {
        return {
          listConfigurableProviders: () => [{ provider: 'opencode-go', settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'opencode-go'] }],
          listProviders: () => Object.keys(host.value.providers).map((id) => ({ id })),
        }
      }
      if (name === 'settings') return settings
      if (name === 'credentials') return credentials
      return null
    },
  }
  return { ctx, host }
}

function makeFetch(counters, options = {}) {
  return async (url, init) => {
    counters.push({ url, headers: init.headers })
    if (options.gate && url === OPENCODE_GO_MODELS_URL) await options.gate
    if (options.status) return jsonResponse({ error: 'failed' }, options.status)
    if (url === OPENCODE_GO_MODELS_URL) return jsonResponse(fixture)
    if (url === 'https://opencode.ai/zen/go/v1/usage') {
      const key = String(init.headers.Authorization).replace(/^Bearer /, '')
      return jsonResponse(usageByKey[key] ?? usageByKey['key-one'])
    }
    return jsonResponse({}, 404)
  }
}

try {
  const packageVersion = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version
  check(await readPluginVersion() === packageVersion, '从本地插件 package.json 读取当前版本')
  check(await readPluginVersion(new URL('../../README.md', import.meta.url)) === '', '非 package.json 文件返回空版本')

  // ---------- pure parsing and profile mapping ----------
  const models = parseOpencodeGoModels(fixture)
  check(models.length === 6, '只保留去重后的 6 个文本模型')
  check(!models.some((model) => model.id === 'text-embedding-3-small' || model.id === 'gemini-decision-1'), '过滤 embedding 与 decision')
  check(models.filter((model) => model.free).map((model) => model.id).join(',') === 'beam-contributor,iceman-contributor-free', '免费模型由输入/输出零价判定')
  const fast = models.find((model) => model.id === 'deepseek-v4.1-flash-fast')
  check(fast?.name === 'DeepSeek V4.1 Flash 1214 Fast', '保留服务端模型名')
  check(fast?.price.input === 0.3 && fast?.price.output === 1.2 && fast?.price.cacheRead === 0.006 && fast?.price.cacheWrite === null, '解析单价与缺失缓存写入价')
  check(fast?.allowances.go === 20 && fast?.allowances.goPlus === 80 && fast?.allowances.goTeams === 25, '解析 Go 三档月额度')
  check(fast?.hasMultipliers === true, '记录时段倍率存在')
  check(fast?.compat?.thinkingFormat === 'deepseek' && fast?.compat?.requiresReasoningContentOnAssistantMessages === true, 'DeepSeek 模型带推理兼容字段')
  check(fast?.reasoningEfforts?.off === null && fast?.reasoningEfforts?.high === 'high' && fast?.reasoningEfforts?.low === 'low', '推理档位按服务端能力翻译')
  const claude = models.find((model) => model.id === 'claude-haiku-5-5')
  check(claude?.input.join(',') === 'text,image' && claude?.compat === undefined, '图片模态归一化且非 DeepSeek 无额外兼容')
  check(claude?.price.cacheWrite === 0.125, '解析缓存写入价')
  const hy4 = models.find((model) => model.id === 'hy4-flash')
  check(hy4?.reasoningEfforts?.off === 'none' && hy4?.reasoningEfforts?.high === 'high', 'none 档位映射为 off 线值')
  const beam = models.find((model) => model.id === 'beam-contributor')
  check(beam?.free === true && beam?.price.input === 0 && beam?.allowances === null && beam?.reasoningEfforts === false, '免费模型字段完整')
  const iceman = models.find((model) => model.id === 'iceman-contributor-free')
  check(iceman?.reasoningEfforts === undefined, '无推理档位时保留未声明状态')
  let malformed = false
  try { parseOpencodeGoModels('{"data":[]}') } catch (error) { malformed = error.message === 'malformed' }
  check(malformed, '空目录判为 malformed')
  const publicFast = publicOpencodeGoModel(fast)
  check(publicFast.id === fast.id && publicFast.price.input === 0.3 && !('compat' in publicFast) && !('reasoningEfforts' in publicFast), '公开模型不含内部映射字段')

  const profile = buildOpencodeGoProfile({
    apiKeyEnv: 'OPENCODE_GO_API_KEY',
    displayName: 'OpenCode Go',
    headers: { 'x-keep': '1' },
    modelOverrides: { legacy: { name: 'legacy' } },
  }, models)
  check(profile.api === 'openai-completions' && profile.baseURL === OPENCODE_GO_BASE_URL, 'provider 使用统一 OpenAI 兼容入口')
  check(profile.apiKeyEnv === 'OPENCODE_GO_API_KEY' && profile.displayName === 'OpenCode Go' && profile.headers['x-keep'] === '1', '保留用户 provider 字段')
  check(!('modelOverrides' in profile), 'models 列表取代旧 modelOverrides')
  check(profile.compat.supportsStore === false && profile.compat.supportsStrictMode === true && profile.compat.maxTokensField === 'max_tokens', '公共兼容开关写入 provider')
  check(profile.models.length === 6 && profile.models[0].id === 'deepseek-v4.1-flash-fast', '模型顺序与字段写入 profile')
  check(profile.models[0].maxTokens === undefined && profile.models[0].contextWindow === 1000000 && profile.models[0].input.join(',') === 'text,image', '上下文与模态进入 profile，不写请求默认 maxTokens')
  check(sameManagedProfile(profile, { ...profile, headers: { changed: 'yes' } }), '比较只看自动维护字段')
  check(sameManagedProfile({
    ...profile,
    modelOverrides: {},
    compat: { ...profile.compat, chatTemplateKwargs: {}, chatTemplateArgs: {} },
  }, profile), '空 modelOverrides 与 schema 空默认对象不算变化')
  check(!sameManagedProfile({ ...profile, modelOverrides: { legacy: { name: 'legacy' } } }, profile), '非空 modelOverrides 视为需要替换')
  const custom = buildOpencodeGoProfile({ apiKeyEnv: 'OPENCODE_GO_API_KEY', baseURL: 'https://gateway.example/v1' }, models)
  check(custom.baseURL === 'https://gateway.example/v1', '自定义网关地址保留')
  const official = buildOpencodeGoProfile({ apiKeyEnv: 'OPENCODE_GO_API_KEY', baseURL: 'https://opencode.ai/zen/go/v1' }, models)
  check(official.baseURL === OPENCODE_GO_BASE_URL, '官方旧地址规范到统一入口')

  // ---------- usage parsing and pace selection ----------
  const parsedUsage = parseOpencodeGoUsage(usagePayload(20, 50, 10), 1234)
  check(parsedUsage.state === 'ready' && parsedUsage.rolling.remainingPercent === 80 && parsedUsage.weekly.remainingPercent === 50 && parsedUsage.monthly.remainingPercent === 90, '解析三档剩余百分比')
  let badUsage = false
  try { parseOpencodeGoUsage({ usage: { rolling: { percent: 1 } } }, 1) } catch (error) { badUsage = error.message === 'malformed' }
  check(badUsage, '缺少窗口判为 malformed')
  const makeSub = (id, route, usage, extra = {}) => ({
    id, route, label: id, configured: true, usage: { state: 'ready', at: 1, stale: false, ...usage }, ...extra,
  })
  const fixedNow = Date.parse('2026-12-20T00:00:00.000Z')
  const rollingReset = '2026-12-20T02:00:00.000Z'
  const weeklyReset = '2026-12-23T00:00:00.000Z'
  const monthlyReset = '2026-12-30T00:00:00.000Z'
  const cycleUsage = (rolling = 100, weekly = 100, monthly = 100, extra = {}) => ({
    rolling: { remainingPercent: rolling, status: 'ok', resetAt: rollingReset },
    weekly: { remainingPercent: weekly, status: 'ok', resetAt: weeklyReset },
    monthly: { remainingPercent: monthly, status: 'ok', resetAt: monthlyReset },
    ...extra,
  })
  const flashModel = { id: 'deepseek-v4.1-flash', free: false, allowances: { go: 100, goPlus: 200, goTeams: 105 } }
  const proModel = { id: 'deepseek-v4-pro', free: false, allowances: { go: 15, goPlus: 60, goTeams: 20 } }
  const freeModel = { id: 'beam-contributor', free: true, allowances: null }
  const policyDefaults = normalizeOpencodeGoPolicy({})
  check(policyDefaults.thresholds.rolling === 10 && policyDefaults.thresholds.weekly === 10 && policyDefaults.paceWeights.monthly === DEFAULT_PACE_WEIGHTS.monthly && policyDefaults.paceWeights.weekly === DEFAULT_PACE_WEIGHTS.weekly && policyDefaults.minRemainingUsd === DEFAULT_MIN_REMAINING_USD, '策略默认 10/10 门槛、70/30 流速占比、$1 金额门槛')
  const policyNormalized = normalizeOpencodeGoPolicy({ thresholds: { rolling: 150, weekly: -5 }, paceWeights: { monthly: 70, weekly: 20 }, minRemainingUsd: 9999 })
  check(policyNormalized.thresholds.rolling === 100 && policyNormalized.thresholds.weekly === 0 && policyNormalized.paceWeights.monthly === 77.78 && policyNormalized.paceWeights.weekly === 22.22 && policyNormalized.minRemainingUsd === 1000, '策略清洗范围并归一化月/周占比')
  check(normalizeOpencodeGoPolicy({ paceWeights: { monthly: 0, weekly: 0 } }).paceWeights.monthly === 70 && normalizeOpencodeGoPolicy({ minRemainingUsd: 0 }).minRemainingUsd === 0, '占比全 0 回退默认，金额门槛 0 可关闭')
  check(normalizeOpencodeGoTier('go-plus') === 'go-plus' && normalizeOpencodeGoTier('bad') === DEFAULT_KEY_TIER, '套餐档位默认 Go 并归一化')
  check(Math.abs(opencodeGoProgressOf(makeSub('p', 'opencode-go-2', cycleUsage()), 'monthly', fixedNow) - 2 / 3) < 1e-9 && Math.abs(opencodeGoProgressOf(makeSub('p', 'opencode-go-2', cycleUsage()), 'weekly', fixedNow) - 4 / 7) < 1e-9, '月周期按自然月、周周期按 7 天计算相对进度')

  const paceA = makeSub('pace-a', 'opencode-go-2', cycleUsage(100, 100, 80))
  const paceB = makeSub('pace-b', 'opencode-go-3', cycleUsage(100, 100, 30))
  const paceChoice = selectOpencodeGoSubscription([paceA, paceB], {}, fixedNow)
  check(paceChoice?.subscriptionId === 'pace-a' && paceChoice.fallback === false, '按相对日期应耗落后度选择最落后的 Key')
  check(Math.abs(paceChoice.pace.monthly.targetPercent - 66.67) < 0.011 && Math.abs(paceChoice.pace.monthly.deficit - 46.67) < 0.011 && Math.abs(paceChoice.pace.ratio - 0.3) < 0.011, '月应耗 = 进度 × 100，落后度 = 应耗 − 实测，比例 = 实测 ÷ 应耗')
  check(Math.abs(paceChoice.pace.weekly.targetPercent - 57.14) < 0.011 && paceChoice.amounts.mode === 'unknown', '周进度参与应耗计算；未带模型时金额标记未知且放行')

  check(OPENCODE_GO_EXHAUSTION_PENALTY === 10 && opencodeGoExhaustionPenalty(100) === 0 && Math.abs(opencodeGoExhaustionPenalty(50) - 10 * Math.log(0.5)) < 1e-9 && opencodeGoExhaustionPenalty(0) === -Infinity && opencodeGoExhaustionPenalty(null) === 0, '耗尽惩罚 = 10 × ln(真实剩余比例)，满余量为 0、耗尽为负无穷')
  const paceRows = evaluateOpencodeGoSubscriptions([
    makeSub('pace-near', 'opencode-go-2', cycleUsage(100, 100, 1)),
    makeSub('pace-empty', 'opencode-go-3', cycleUsage(100, 100, 0)),
    makeSub('pace-fresh', 'opencode-go-4', cycleUsage(100, 100, 100)),
  ], {}, fixedNow)
  const nearRow = paceRows.find((row) => row.subscriptionId === 'pace-near')
  const emptyRow = paceRows.find((row) => row.subscriptionId === 'pace-empty')
  const expectedNearMonthly = ((2 / 3) * 100 - 99) + 10 * Math.log(0.01)
  const expectedNearWeekly = ((4 / 7) * 100 - 98) + 10 * Math.log(0.02)
  check(Math.abs(nearRow.pace.monthly.deficit - ((2 / 3) * 100 - 99)) < 0.011 && Math.abs(nearRow.pace.monthly.penalty - 10 * Math.log(0.01)) < 0.011 && Math.abs(nearRow.pace.monthly.adjusted - expectedNearMonthly) < 0.011, '公开 pace 保留线性 deficit，并给出月耗尽惩罚与月有效落后度')
  check(Math.abs(nearRow.pace.weekly.deficit - ((4 / 7) * 100 - 98)) < 0.011 && Math.abs(nearRow.pace.weekly.penalty - 10 * Math.log(0.02)) < 0.011 && Math.abs(nearRow.pace.weekly.adjusted - expectedNearWeekly) < 0.011, '周真实剩余被月剩余封顶后同样计算耗尽惩罚与有效落后度')
  check(Math.abs(nearRow.pace.score - (0.7 * expectedNearMonthly + 0.3 * expectedNearWeekly)) < 0.02, '综合分按 70% 月 + 30% 周有效落后度计算')
  check(emptyRow.pace.score === null && emptyRow.pace.monthly.penalty === null && emptyRow.pace.monthly.adjusted === null && Number.isFinite(emptyRow.pace.monthly.deficit), '完全耗尽时 Host 公开 JSON 的分数与负无穷项为 null，线性 deficit 仍保留')

  const weightedRows = evaluateOpencodeGoSubscriptions([
    makeSub('weight-high', 'opencode-go-2', cycleUsage(100, 100, 60), { weight: 2 }),
    makeSub('weight-low', 'opencode-go-3', cycleUsage(100, 100, 60), { weight: 1 }),
  ], {}, fixedNow)
  const highRow = weightedRows.find((row) => row.subscriptionId === 'weight-high')
  const lowRow = weightedRows.find((row) => row.subscriptionId === 'weight-low')
  check(highRow.weight === 2 && Math.abs(highRow.pace.monthly.targetPercent - 88.89) < 0.02 && Math.abs(lowRow.pace.monthly.targetPercent - 44.44) < 0.02, '权重按平均正权重归一：权重 2 的月应耗高于权重 1')
  check(selectOpencodeGoSubscription([
    makeSub('weight-high', 'opencode-go-2', cycleUsage(100, 100, 60), { weight: 2 }),
    makeSub('weight-low', 'opencode-go-3', cycleUsage(100, 100, 60), { weight: 1 }),
  ], {}, fixedNow)?.subscriptionId === 'weight-high', '权重更高的 Key 优先承担更多流量')
  const singleWeighted = evaluateOpencodeGoSubscriptions([makeSub('only', 'opencode-go-2', cycleUsage(100, 100, 60), { weight: 9 })], {}, fixedNow)[0]
  check(Math.abs(singleWeighted.pace.monthly.targetPercent - 66.67) < 0.011, '单个 Key 不会被自身权重加速')

  const weeklyA = makeSub('weekly-a', 'opencode-go-2', cycleUsage(100, 15, 73))
  const weeklyB = makeSub('weekly-b', 'opencode-go-3', cycleUsage(100, 100, 54))
  check(selectOpencodeGoSubscription([weeklyA, weeklyB], {}, fixedNow)?.subscriptionId === 'weekly-b', '周消耗作为次要参考可影响最终选择')
  check(selectOpencodeGoSubscription([weeklyA, weeklyB], { paceWeights: { monthly: 100, weekly: 0 } }, fixedNow)?.subscriptionId === 'weekly-a', '月/周流速占比可调：周占比 0 时只看月度')

  const zeroEligible = selectOpencodeGoSubscription([
    makeSub('positive-fails', 'opencode-go-2', cycleUsage(5, 100, 80), { weight: 1 }),
    makeSub('zero-eligible', 'opencode-go-3', cycleUsage(100, 100, 100), { weight: 0 }),
  ], {}, fixedNow)
  check(zeroEligible?.subscriptionId === 'zero-eligible', '没有正权重合格 Key 时 0 权重才参与')
  const positivePreferred = selectOpencodeGoSubscription([
    makeSub('positive-ahead', 'opencode-go-2', cycleUsage(100, 10, 10), { weight: 1 }),
    makeSub('zero-unused', 'opencode-go-3', cycleUsage(100, 100, 100), { weight: 0 }),
  ], {}, fixedNow)
  check(positivePreferred?.subscriptionId === 'positive-ahead', '存在正权重合格 Key 时不选 0 权重 Key')

  const missingReset = makeSub('missing-reset', 'opencode-go-2', cycleUsage(100, 100, 100, {
    weekly: { remainingPercent: 100, status: 'ok', resetAt: 'not-a-date' },
    monthly: { remainingPercent: 100, status: 'ok', resetAt: null },
  }))
  check(opencodeGoProgressOf(missingReset, 'monthly', fixedNow) === 0 && opencodeGoProgressOf(missingReset, 'weekly', fixedNow) === 0, '缺失或无效重置时间的窗口进度按 0')
  check(selectOpencodeGoSubscription([
    missingReset,
    makeSub('valid-reset', 'opencode-go-3', cycleUsage(100, 100, 100)),
  ], {}, fixedNow)?.subscriptionId === 'valid-reset', '缺失重置时间不获得提前消耗额度')

  const capped = effectiveOpencodeGoRemaining(99, 99, 1)
  check(Math.abs(capped.rolling - 5) < 1e-9 && Math.abs(capped.weekly - 2) < 1e-9 && Math.abs(capped.monthly - 1) < 1e-9, '周真实剩余被月总额度封顶，5 小时同时被周与月封顶')
  const scaled = effectiveOpencodeGoRemaining(60, 60, 40)
  check(Math.abs(scaled.rolling - 60) < 1e-9 && Math.abs(scaled.weekly - 60) < 1e-9 && scaled.monthly === 40, '按占月额度比例折算，不把周/5 小时百分比直接与月百分比取最小')
  const missingCapped = effectiveOpencodeGoRemaining(100, null, 100)
  check(missingCapped.rolling === null && missingCapped.weekly === null && missingCapped.monthly === 100, '父窗口缺失时不伪造真实剩余')
  const screenshotChoice = selectOpencodeGoSubscription([
    makeSub('main-key', 'opencode-go-2', cycleUsage(99, 51, 63)),
    makeSub('nevstop', 'opencode-go-3', cycleUsage(99, 99, 1)),
  ], {}, fixedNow)
  const constrainedRow = evaluateOpencodeGoSubscriptions([
    makeSub('nevstop', 'opencode-go-3', cycleUsage(99, 99, 1)),
  ], {}, fixedNow)[0]
  check(constrainedRow.realRemaining.weekly === 2 && constrainedRow.realRemaining.rolling === 5 && constrainedRow.percentOk === false, '截图同款 nevstop 按真实周/5 小时余量判为不达门槛')
  check(screenshotChoice?.subscriptionId === 'main-key', '周原始剩余很高但月总额度几乎耗尽时不再被优先选中')

  const flashChoice = selectOpencodeGoSubscription([makeSub('flash-key', 'opencode-go-2', cycleUsage(100, 100, 2))], { model: flashModel }, fixedNow)
  check(flashChoice?.amounts.mode === 'paid' && flashChoice.amounts.allowance === 100 && flashChoice.amounts.remaining?.monthly === 2 && flashChoice.amounts.remaining?.weekly === 2 && flashChoice.amounts.remaining?.rolling === 2 && flashChoice.amounts.pass === true, '按 Go 档位月额度与真实剩余比例换算三档实际可用金额')
  check(flashChoice?.modelId === 'deepseek-v4.1-flash' && flashChoice?.tier === 'go', '选路结果携带模型与档位口径')
  const proChoice = selectOpencodeGoSubscription([makeSub('flash-key', 'opencode-go-2', cycleUsage(100, 100, 2))], { model: proModel }, fixedNow)
  check(proChoice === null, '任一窗口剩余金额低于门槛时不参与自动选路（硬门槛返回无推荐）')
  const proPlusChoice = selectOpencodeGoSubscription([makeSub('flash-key', 'opencode-go-2', cycleUsage(100, 100, 2), { tier: 'go-plus' })], { model: proModel }, fixedNow)
  check(proPlusChoice?.amounts.allowance === 60 && proPlusChoice.amounts.remaining?.monthly === 1.2 && proPlusChoice.amounts.pass === true, 'Go Plus 档位按更高月额度换算，月剩余 $1.20 通过门槛')
  const proTeamsChoice = selectOpencodeGoSubscription([makeSub('flash-key', 'opencode-go-2', cycleUsage(100, 100, 2), { tier: 'go-teams' })], { model: proModel }, fixedNow)
  check(proTeamsChoice === null, 'Go Teams 档位按自身月额度换算，月剩余 $0.40 不通过门槛')
  const rollingAmountRows = evaluateOpencodeGoSubscriptions([
    makeSub('rolling-short', 'opencode-go-2', cycleUsage(12, 100, 100)),
    makeSub('healthy', 'opencode-go-3', cycleUsage(100, 100, 60)),
  ], { model: proModel }, fixedNow)
  const rollingShort = rollingAmountRows.find((row) => row.subscriptionId === 'rolling-short')
  check(rollingShort.percentOk === true && rollingShort.amountOk === false && rollingShort.eligible === false, '5 小时百分比过门槛但金额不足时仍被排除')
  check(selectOpencodeGoSubscription([
    makeSub('rolling-short', 'opencode-go-2', cycleUsage(12, 100, 100)),
    makeSub('healthy', 'opencode-go-3', cycleUsage(100, 100, 60)),
  ], { model: proModel }, fixedNow)?.subscriptionId === 'healthy', '金额不足的 Key 不进入排序，改选金额达标者')
  check(selectOpencodeGoSubscription([makeSub('free-key', 'opencode-go-2', cycleUsage(100, 100, 2))], { model: freeModel }, fixedNow)?.amounts.mode === 'free', '免费模型不占额度，不受金额门槛限制')
  check(selectOpencodeGoSubscription([makeSub('pro-key', 'opencode-go-2', cycleUsage(100, 100, 2))], { model: proModel, minRemainingUsd: 0 }, fixedNow)?.subscriptionId === 'pro-key', '金额门槛为 0 时关闭金额限制')
  const fallbackByAmount = selectOpencodeGoSubscription([
    makeSub('amount-blocked', 'opencode-go-2', cycleUsage(100, 100, 2)),
    makeSub('percent-blocked', 'opencode-go-3', cycleUsage(100, 70, 50)),
  ], { model: proModel, thresholds: { rolling: 10, weekly: 80 } }, fixedNow)
  check(fallbackByAmount?.subscriptionId === 'percent-blocked' && fallbackByAmount.fallback === true && fallbackByAmount.reason === 'no-eligible', '无合格 Key 时只在金额达标的新鲜 Key 中按落后度兜底')

  const boundary = [makeSub('boundary', 'opencode-go-2', cycleUsage(10, 10, 20))]
  const boundaryChoice = selectOpencodeGoSubscription(boundary, {}, fixedNow)
  check(boundaryChoice?.subscriptionId === 'boundary' && boundaryChoice.fallback === false, '短窗口余量等于门槛仍合格')
  const stale = selectOpencodeGoSubscription([
    makeSub('stale-ready', 'opencode-go-2', cycleUsage(100, 100, 100), { usage: { state: 'ready', at: 1, stale: true, ...cycleUsage(100, 100, 100) } }),
    makeSub('fresh-low', 'opencode-go-3', cycleUsage(11, 11, 11)),
  ], {}, fixedNow)
  check(stale?.subscriptionId === 'fresh-low' && stale.fallback === false, '陈旧缓存不参与排序')
  const staleOnly = selectOpencodeGoSubscription([
    makeSub('stale', 'opencode-go-2', cycleUsage(100, 100, 100), { usage: { state: 'ready', at: 1, stale: true, ...cycleUsage(100, 100, 100) } }),
  ], {}, fixedNow)
  check(staleOnly?.subscriptionId === 'stale' && staleOnly.fallback === true && staleOnly.reason === 'usage-unavailable', '全部查询失败时按配置顺序取第一个已配置 Key')
  check(selectOpencodeGoSubscription([makeSub('off', 'opencode-go-2', cycleUsage(100, 100, 100), { configured: false })], {}, fixedNow) === null, '未配置 Key 不参与选择')
  const limited = selectOpencodeGoSubscription([makeSub('limited', 'opencode-go-2', cycleUsage(0, 100, 100, { rolling: { remainingPercent: 0, status: 'rate-limited', resetAt: rollingReset } }))], {}, fixedNow)
  check(limited?.fallback === true, 'rate-limited 状态使 Key 不合格')
  const weightedOutOfRange = evaluateOpencodeGoSubscriptions([makeSub('over', 'opencode-go-2', cycleUsage(), { weight: 99 })], {}, fixedNow)[0]
  check(weightedOutOfRange.weight === MAX_KEY_WEIGHT, '超出范围的权重限制在 0–10')

  const balanceReader = createReader({
    get(name) {
      if (name === 'llm') {
        return {
          listConfigurableProviders: () => [{ provider: 'opencode-go', settingsNs: 'opencode-go', settingsPath: [] }],
          listProviders: () => [{ id: 'opencode-go' }],
        }
      }
      if (name === 'settings') {
        return { describe: () => [{ ns: 'opencode-go', value: { baseURL: 'https://opencode.ai', apiKeyEnv: 'OPENCODE_GO_API_KEY' } }] }
      }
      if (name === 'credentials') return { resolve: async () => ({ value: 'test-key' }) }
      return null
    },
  }, {
    fetch: async () => jsonResponse({ usage: { rolling: { percent: 1 }, weekly: { percent: 1 }, monthly: { percent: 99 } } }),
    now: () => 123,
  })
  const balanceState = await balanceReader.get('opencode-go')
  const balanceValues = balanceState.wallets.map((row) => Number(row.total))
  check(balanceState.state === 'ready' && balanceState.kind === 'usage-percent' && balanceValues.join(',') === '5,2,1', '输入区余额圆环接口返回 5 小时/周/月真实剩余')

  // ---------- host service: default key, models, prices, provider route ----------
  const cacheFile = join(tempRoot, 'cache', 'opencode-go.json')
  const counts = []
  const { ctx, host } = makeHost()
  const service = createOpencodeGoService(ctx, { cacheFile, now: () => 1000, fetch: makeFetch(counts) })
  const initial = await service.getState()
  check(initial.configured === true && initial.status === 'idle' && initial.models.length === 0, '初始状态读取现有默认订阅')
  check(initial.subscriptions.length === 1 && initial.subscriptions[0].route === 'opencode-go' && initial.subscriptions[0].locked === true && initial.subscriptions[0].configured === true, '从现有 opencode-go provider 恢复默认 Key 行')
  check(initial.subscriptions[0].tier === 'go' && initial.thresholds.rolling === 10 && initial.paceWeights.monthly === 70 && initial.paceWeights.weekly === 30 && initial.minRemainingUsd === 1, '默认订阅档位与可调策略带默认值')
  const refreshed = await service.refresh({ force: true })
  check(refreshed.configured === true && refreshed.status === 'ready' && refreshed.models.length === 6 && refreshed.error === null, '刷新拉取模型目录并标记 ready（错误：' + String(refreshed.error) + '）')
  check(refreshed.refreshing === false, '刷新响应返回 refreshing:false，界面不会卡在刷新中')
  check(refreshed.fetchedAt === 1000 && refreshed.appliedAt === 1000, '记录拉取与应用时间')
  check(counts.length === 2 && counts[0].url === OPENCODE_GO_MODELS_URL && counts[1].url === 'https://opencode.ai/zen/go/v1/usage', '刷新同时请求模型接口与用量接口')
  check(counts.every((request) => request.headers.Authorization === 'Bearer key-one'), '两个接口都携带解析到的 Bearer key')
  check(counts[0].headers['User-Agent'].startsWith('dsh-nevstop-lab-flavor'), '请求带插件 User-Agent')
  check(host.updates.length === 1 && host.updates[0].ns === 'llm-pi-ai' && host.updates[0].expectedRevision === 7, '使用 describe revision 原子更新设置')
  const written = host.updates[0]?.patch?.providers?.['opencode-go'] || {}
  check(written.api === 'openai-completions' && written.models.length === 6 && written.apiKeyEnv === 'OPENCODE_GO_API_KEY' && written.headers['x-keep'] === '1', '写入目标 provider 且保留其他字段')
  check(host.updates[0]?.patch?.providers?.opencode?.apiKeyEnv === 'OPENCODE_API_KEY', '保留其他 provider')
  check(refreshed.selection?.route === 'opencode-go' && refreshed.selection.fallback === false, '单个合格 Key 被选为推荐路由')
  check(refreshed.selection?.pace && typeof refreshed.selection.pace.monthly.targetPercent === 'number' && refreshed.selection?.amounts?.mode === 'unknown', '推荐结果携带流速口径与金额字段')
  check(refreshed.subscriptions[0].usage?.rolling.remainingPercent === 95 && refreshed.subscriptions[0].usage?.monthly.remainingPercent === 60, '默认 Key 的用量展示在订阅状态中')
  check(!JSON.stringify(refreshed).includes('key-one') && !JSON.stringify(host.value).includes('key-one'), '状态与配置不包含明文 key')
  check(existsSync(cacheFile), '写入模型与订阅缓存文件')
  const cacheText = readFileSync(cacheFile, 'utf8')
  check(!cacheText.includes('key-one') && !cacheText.includes('key-two') && cacheText.includes('deepseek-v4.1-flash-fast') && cacheText.includes('OPENCODE_GO_API_KEY'), '缓存只存订阅引用、公开价格与内部模型映射，不存 key')
  const again = await service.refresh({ force: true })
  check(again.status === 'ready' && host.updates.length === 1 && counts.length === 4, '模型未变时不重复写 DSH 配置，但刷新会重新查询模型与用量')

  // ---------- add, update, remove extra keys and route fan-out ----------
  const added = await service.saveKey({ key: 'key-two' })
  check(added.refreshing === false, '保存 Key 的刷新响应返回 refreshing:false')
  check(host.setCalls.length === 1 && host.setCalls[0].ref === 'OPENCODE_GO_API_KEY_2' && host.refs.get('OPENCODE_GO_API_KEY_2') === 'key-two', '新增 Key 写入 DSH 凭据 refs 而非插件配置')
  check(added.subscriptions.length === 2 && added.subscriptions.some((sub) => sub.route === 'opencode-go-2' && sub.configured === true), '新增订阅出现在状态中')
  check(added.subscriptions.find((sub) => sub.id === 'key-2')?.weight === DEFAULT_KEY_WEIGHT, '新增 Key 的加权系数默认为 1')
  check(added.subscriptions.find((sub) => sub.id === 'key-2')?.tier === 'go', '新增 Key 默认套餐档位为 Go')
  check(added.selection?.route === 'opencode-go-2' && added.selection.subscriptionId === 'key-2' && added.selection.fallback === false, '多 Key 中按相对日期流速选择第二个订阅')
  check(added.selection.remaining.monthly === 90 && added.selection.remaining.weekly === 80 && added.selection.remaining.rolling === 70, '推荐结果携带三档剩余比例')
  const multi = host.updates[host.updates.length - 1]?.patch?.providers || {}
  check(multi?.['opencode-go']?.models?.length === 6 && multi?.['opencode-go-2']?.models?.length === 6, '所有订阅路由都写入最新模型列表')
  check(multi?.['opencode-go-2']?.api === 'openai-completions' && multi?.['opencode-go-2']?.apiKeyEnv === 'OPENCODE_GO_API_KEY_2' && multi?.['opencode-go-2']?.displayName === 'OpenCode Go 2', '额外 provider 路由绑定独立凭据引用与显示名')
  const usageRequests = counts.filter((request) => request.url === 'https://opencode.ai/zen/go/v1/usage')
  check(usageRequests.some((request) => request.headers.Authorization === 'Bearer key-one') && usageRequests.some((request) => request.headers.Authorization === 'Bearer key-two'), '每个 Key 用自己的 Bearer key 查询用量')
  const stateText = JSON.stringify(added)
  const cacheAfterAdd = readFileSync(cacheFile, 'utf8')
  check(!stateText.includes('key-one') && !stateText.includes('key-two') && !cacheAfterAdd.includes('key-one') && !cacheAfterAdd.includes('key-two'), '新增后响应与缓存仍不含明文 Key')

  const renamed = await service.saveKey({ id: 'key-2', label: '备用 Key' })
  check(renamed.subscriptions.find((sub) => sub.id === 'key-2')?.label === '备用 Key', '已有 Key 可只修改显示名称')
  check(host.setCalls.length === 1, '只改名不重新写入密钥')
  check(host.value.providers['opencode-go-2']?.displayName === '备用 Key', '改名同步到额外 provider 路由显示名')
  let badName = false
  try { await service.saveKey({ id: 'key-2', label: 'bad\nname' }) } catch (error) { badName = error.message === 'invalid-name' }
  check(badName, '含控制字符的 Key 名称被拒绝')

  const updated = await service.saveKey({ id: 'key-2', key: 'key-two-new' })
  check(host.refs.get('OPENCODE_GO_API_KEY_2') === 'key-two-new' && host.setCalls.length === 2, '更新已有 Key 覆盖同一凭据引用')
  check(updated.subscriptions.length === 2 && updated.selection?.route === 'opencode-go-2', '更新 Key 后重新查询并保持推荐路由正确')
  check(updated.subscriptions.find((sub) => sub.id === 'key-2')?.label === '备用 Key', '只更新密钥时保留自定义名称')
  check(counts.some((request) => request.url === 'https://opencode.ai/zen/go/v1/usage' && request.headers.Authorization === 'Bearer key-two-new'), '更新后的新 Key 被立即用于用量查询')

  const reweighted = await service.saveKey({ id: 'key-2', weight: 0.2 })
  check(reweighted.subscriptions.find((sub) => sub.id === 'key-2')?.weight === 0.2, '已有 Key 可只修改加权系数保存')
  check(host.setCalls.length === 2, '只改加权系数不重新写入密钥')
  check(reweighted.selection?.route === 'opencode-go' && reweighted.selection?.weight === 1, '降低其他 Key 系数后自动选路转向未降权的 Key')
  const cacheAfterWeight = JSON.parse(readFileSync(cacheFile, 'utf8'))
  check(cacheAfterWeight.subscriptions.find((sub) => sub.id === 'key-2')?.weight === 0.2 && cacheAfterWeight.subscriptions.find((sub) => sub.id === 'default')?.weight === 1, '加权系数写入缓存，默认 Key 保持 1')
  check(cacheAfterWeight.paceWeights?.monthly === 70 && cacheAfterWeight.minRemainingUsd === 1 && cacheAfterWeight.subscriptions.find((sub) => sub.id === 'key-2')?.tier === 'go', '策略与档位写入缓存')
  const reloadedWeights = await createOpencodeGoService(ctx, { cacheFile, now: () => 1000, fetch: makeFetch([]) }).getState()
  check(reloadedWeights.subscriptions.find((sub) => sub.id === 'key-2')?.weight === 0.2, '重载缓存保留加权系数')
  let invalidHighWeight = false
  try { await service.saveKey({ id: 'key-2', weight: 11 }) } catch (error) { invalidHighWeight = error.message === 'invalid-weight' }
  check(invalidHighWeight, '大于 10 的加权系数被拒绝')
  let invalidLowWeight = false
  try { await service.saveKey({ id: 'key-2', weight: -0.1 }) } catch (error) { invalidLowWeight = error.message === 'invalid-weight' }
  check(invalidLowWeight, '负数加权系数被拒绝')

  let locked = false
  try { await service.removeKey('default') } catch (error) { locked = error.message === 'locked' }
  check(locked, '默认 Key 行禁止删除')
  const removed = await service.removeKey('key-2')
  check(host.unsetCalls.includes('OPENCODE_GO_API_KEY_2') && removed.subscriptions.length === 1 && removed.subscriptions[0].route === 'opencode-go', '删除额外 Key 清理凭据引用与订阅')
  const afterRemove = host.updates[host.updates.length - 1]?.patch?.providers || {}
  check(!('opencode-go-2' in afterRemove) && 'opencode-go' in afterRemove, '删除额外 Key 同时清理对应 provider 路由')
  check(removed.selection?.route === 'opencode-go' && removed.selection.fallback === false, '删除后推荐路由回到剩余合格 Key')

  const labelHost = makeHost()
  const labelService = createOpencodeGoService(labelHost.ctx, { cacheFile: join(tempRoot, 'label.json'), fetch: makeFetch([]) })
  const customLabel = await labelService.saveKey({ key: 'key-three', label: '团队 Key', weight: 0.5 })
  const customSub = customLabel.subscriptions.find((sub) => sub.route === 'opencode-go-2')
  check(customSub?.label === '团队 Key' && labelHost.host.value.providers['opencode-go-2']?.displayName === '团队 Key', '新增 Key 可使用自定义名称')
  check(customSub?.weight === 0.5, '新增 Key 可设置初始加权系数')
  const labelRemoved = await labelService.removeKey('key-2')
  check(labelRemoved.subscriptions.length === 1 && !('opencode-go-2' in labelHost.host.value.providers), '删除自定义名称 Key 清理路由')

  // ---------- thresholds, cache fallback, concurrency, error handling ----------
  const thresholdService = createOpencodeGoService(ctx, { cacheFile, now: () => 1500, fetch: makeFetch(counts) })
  await thresholdService.refresh({ force: true })
  await thresholdService.saveKey({ key: 'key-two' })
  const raised = await thresholdService.setThresholds({ rolling: 80, weekly: 80 })
  check(raised.thresholds.rolling === 80 && raised.selection?.route === 'opencode-go' && raised.selection.fallback === false, '提高短窗口门槛后改用仍合格的默认 Key')
  const normalized = await thresholdService.setThresholds({ rolling: 150, weekly: -5 })
  check(normalized.thresholds.rolling === 100 && normalized.thresholds.weekly === 0, '门槛清洗到 0–100')
  const modelPolicy = await thresholdService.setPolicy({
    rolling: 10, weekly: 10, paceMonthly: 70, paceWeekly: 20, minRemainingUsd: 1,
  }, 'glm-5.3-fast')
  check(modelPolicy.paceWeights.monthly === 77.78 && modelPolicy.paceWeights.weekly === 22.22 && modelPolicy.minRemainingUsd === 1, '策略保存归一化月/周占比与最低金额')
  check(modelPolicy.selection?.modelId === 'glm-5.3-fast' && modelPolicy.selection?.amounts?.mode === 'paid' && modelPolicy.selection?.amounts?.allowance === 20, '选路按当前模型与档位换算剩余金额')
  const pricey = await thresholdService.setPolicy({ minRemainingUsd: 1000 }, 'glm-5.3-fast')
  check(pricey.minRemainingUsd === 1000 && pricey.selection === null, '所有 Key 金额低于门槛时返回无推荐（不兜底硬选）')
  await thresholdService.setPolicy({ minRemainingUsd: 1 }, 'glm-5.3-fast')
  const tiered = await thresholdService.saveKey({ id: 'key-2', tier: 'go-plus', model: 'glm-5.3-fast' })
  check(tiered.subscriptions.find((sub) => sub.id === 'key-2')?.tier === 'go-plus', '已有 Key 可只修改套餐档位保存')
  check(tiered.selection?.amounts?.allowance === 80, 'Go Plus 档位改用模型目录 goPlus 月额度')
  let invalidTier = false
  try { await thresholdService.saveKey({ id: 'key-2', tier: 'vip' }) } catch (error) { invalidTier = error.message === 'invalid-tier' }
  check(invalidTier, '不支持的套餐档位被拒绝')
  const reloadedPolicy = await createOpencodeGoService(ctx, { cacheFile, now: () => 1500, fetch: makeFetch([]) }).getState()
  check(reloadedPolicy.paceWeights.monthly === 77.78 && reloadedPolicy.minRemainingUsd === 1 && reloadedPolicy.subscriptions.find((sub) => sub.id === 'key-2')?.tier === 'go-plus', '重载缓存保留策略与套餐档位')
  const legacyCacheFile = join(tempRoot, 'legacy-policy-cache.json')
  writeFileSync(legacyCacheFile, JSON.stringify({
    version: 2,
    fetchedAt: 500,
    appliedAt: 500,
    thresholds: { rolling: 10, weekly: 10 },
    models,
    subscriptions: [{
      id: 'default', label: 'OpenCode Go', route: 'opencode-go', ref: 'OPENCODE_GO_API_KEY', locked: true, weight: 1,
      usage: { state: 'ready', at: 500, stale: false, rolling: { status: 'ok', usedPercent: 5, remainingPercent: 95, resetAt: new Date(500 + 3600 * 1000).toISOString() }, weekly: { status: 'ok', usedPercent: 20, remainingPercent: 80, resetAt: new Date(500 + 2 * 24 * 3600 * 1000).toISOString() }, monthly: { status: 'ok', usedPercent: 40, remainingPercent: 60, resetAt: new Date(500 + 10 * 24 * 3600 * 1000).toISOString() } },
    }],
  }))
  const legacyLoaded = await createOpencodeGoService(makeHost().ctx, { cacheFile: legacyCacheFile, now: () => 1000, fetch: makeFetch([]) }).getState()
  check(legacyLoaded.subscriptions[0].tier === 'go' && legacyLoaded.paceWeights.monthly === 70 && legacyLoaded.paceWeights.weekly === 30 && legacyLoaded.minRemainingUsd === 1 && legacyLoaded.subscriptions[0].usage?.state === 'ready', '旧版缓存缺少档位与策略字段时自动补默认值并保留用量')

  const fallbackHost = makeHost()
  const failCounts = []
  const failedRefresh = await createOpencodeGoService(fallbackHost.ctx, {
    cacheFile, now: () => 2000, fetch: makeFetch(failCounts, { status: 401 }),
  }).refresh({ force: true })
  check(failedRefresh.configured === true && failedRefresh.status === 'partial' && failedRefresh.error === 'permission', '刷新失败沿用缓存并报告错误码')
  check(failedRefresh.models.length === 6 && failedRefresh.fetchedAt === 1500, '缓存模型与时间保留')
  check(failedRefresh.subscriptions.some((sub) => sub.usage?.state === 'ready' && sub.usage?.stale === true), '用量刷新失败时保留上次值并标记 stale')

  const freshCache = join(tempRoot, 'fresh.json')
  const warmCounts = []
  await createOpencodeGoService(makeHost().ctx, { cacheFile: freshCache, now: () => 3000, fetch: makeFetch(warmCounts) }).refresh({ force: true })
  const beforeWarm = warmCounts.length
  const warm = await createOpencodeGoService(makeHost().ctx, { cacheFile: freshCache, now: () => 3000, fetch: makeFetch(warmCounts) }).refresh({ force: false })
  check(warm.status === 'ready' && warm.models.length === 6 && warmCounts.length === beforeWarm, '非强制刷新在模型与用量都新鲜时跳过网络')

  const noKey = makeHost({ noCredential: true })
  let fetchedWithoutKey = 0
  const unconfiguredState = await createOpencodeGoService(noKey.ctx, {
    cacheFile: join(tempRoot, 'unconfigured.json'),
    fetch: async () => { fetchedWithoutKey += 1; return jsonResponse(fixture) },
  }).refresh({ force: true })
  check(unconfiguredState.configured === false && unconfiguredState.status === 'unconfigured' && fetchedWithoutKey === 0, '无 Key 时不发请求')
  check(unconfiguredState.subscriptions.length === 1 && unconfiguredState.subscriptions[0].configured === false && unconfiguredState.selection === null, '新装无 Key 时显示可填写的默认行')
  let invalid = false
  try { await createOpencodeGoService(noKey.ctx, { cacheFile: join(tempRoot, 'x.json'), fetch: makeFetch([]) }).saveKey({ key: 'bad key' }) } catch (error) { invalid = error.message === 'invalid-key' }
  check(invalid, '含空白的 Key 被拒绝')

  let release
  let concurrentModelFetches = 0
  const gate = new Promise((resolve) => { release = resolve })
  const concurrentCounts = []
  const concurrentFetch = makeFetch(concurrentCounts, { gate })
  const concurrentHost = makeHost()
  const concurrent = createOpencodeGoService(concurrentHost.ctx, { cacheFile: join(tempRoot, 'concurrent.json'), fetch: concurrentFetch })
  const first = concurrent.refresh({ force: true })
  const second = concurrent.refresh({ force: true })
  check(first === second, '并发刷新共享同一个 Promise')
  release()
  await Promise.all([first, second])
  for (const request of concurrentCounts) if (request.url === OPENCODE_GO_MODELS_URL) concurrentModelFetches += 1
  check(concurrentModelFetches === 1 && concurrentHost.host.updates.length === 1, '并发刷新只请求模型并写入一次')

  const conflict = makeHost({ updateError: 'SettingsConflictError: conflict' })
  const partialState = await createOpencodeGoService(conflict.ctx, {
    cacheFile: join(tempRoot, 'apply-fail.json'), fetch: makeFetch([]),
  }).refresh({ force: true })
  check(partialState.status === 'partial' && partialState.error === 'conflict' && partialState.models.length === 6, '配置写入冲突保留已获取价格并报告 partial')

  // ---------- HTTP handler guards ----------
  check(sameOrigin({ headers: { host: '127.0.0.1:62711' } }) === true, 'DSH Desktop 删除 Origin 后的已认证转发请求按同源处理')
  check(sameOrigin({ headers: { origin: 'dsh-app://app', host: '127.0.0.1:62711' } }) === true, 'Electron 自定义协议来源按本机外壳处理')
  check(sameOrigin({ headers: { origin: 'https://bridge.example', host: '127.0.0.1:62711', 'x-forwarded-host': 'bridge.example' } }) === true, '反向代理 X-Forwarded-Host 与 Origin 相符时放行')
  check(sameOrigin({ headers: { origin: 'https://bridge.example', host: '127.0.0.1:62711' } }) === false, 'Origin 与 Host 不同且无转发头时拒绝')
  check(sameOrigin({ headers: { origin: 'https://evil.example', host: 'local.example' } }) === false, '外部跨站 Origin 仍被拒绝')
  check(sameOrigin({ headers: { origin: 'not a url', host: 'local.example' } }) === false, '畸形 Origin 被拒绝')
  let routeStatus = 0
  let routeBody = null
  const res = {
    writeHead(status) { routeStatus = status },
    end(body) { routeBody = body ? JSON.parse(body) : null },
  }
  await handleOpencodeGoRefresh({ refresh: async () => { throw new Error('should not run') } }, {
    method: 'POST', headers: { origin: 'https://evil.example', host: 'local.example' }, resume() {},
  }, res)
  check(routeStatus === 403 && routeBody?.ok === false, '刷新路由拒绝跨源 POST')
  routeStatus = 0
  routeBody = null
  await handleOpencodeGoKeys({ saveKey: async () => { throw new Error('should not run') } }, {
    method: 'POST', headers: { origin: 'https://evil.example', host: 'local.example' }, resume() {},
  }, res)
  check(routeStatus === 403 && routeBody?.ok === false, 'Key 管理路由拒绝跨源 POST')
  routeStatus = 0
  routeBody = null
  const withBody = (text) => ({
    method: 'POST', headers: { origin: 'http://local.example', host: 'local.example' },
    on(event, fn) { if (event === 'data') Promise.resolve().then(() => fn(Buffer.from(text))); if (event === 'end') Promise.resolve().then(() => Promise.resolve().then(fn)); },
  })
  await handleOpencodeGoKeys({ saveKey: async () => { throw new Error('invalid-key') } }, withBody('{"action":"save","key":"x"}'), res)
  check(routeStatus === 400 && routeBody?.error === 'invalid-key', 'Key 管理路由映射 invalid-key 为 400')
  routeStatus = 0
  routeBody = null
  let capturedSave = null
  await handleOpencodeGoKeys({ saveKey: async (input) => { capturedSave = input; return { subscriptions: [] } } }, withBody('{"action":"save","label":"我的 Key","key":"secret","weight":0.4}'), res)
  check(routeStatus === 200 && capturedSave?.label === '我的 Key' && capturedSave?.key === 'secret' && capturedSave?.weight === 0.4, 'Key 管理路由把 label 与 weight 转发给 saveKey')
  routeStatus = 0
  routeBody = null
  let capturedPolicy = null
  await handleOpencodeGoKeys({
    setPolicy: async (input, model) => { capturedPolicy = { input, model }; return { selection: null } },
  }, withBody('{"action":"policy","rolling":15,"weekly":20,"paceMonthly":80,"paceWeekly":20,"minRemainingUsd":2.5,"model":"glm-5.3-fast"}'), res)
  check(routeStatus === 200 && capturedPolicy?.input?.rolling === 15 && capturedPolicy?.input?.paceMonthly === 80 && capturedPolicy?.input?.minRemainingUsd === 2.5 && capturedPolicy?.model === 'glm-5.3-fast', '策略动作把门槛、占比、最低金额与模型口径转给 setPolicy')
  routeStatus = 0
  routeBody = null
  let capturedTier = null
  await handleOpencodeGoKeys({ saveKey: async (input) => { capturedTier = input; return { subscriptions: [] } } }, withBody('{"action":"save","id":"key-2","tier":"go-plus","model":"glm-5.3-fast"}'), res)
  check(routeStatus === 200 && capturedTier?.tier === 'go-plus' && capturedTier?.model === 'glm-5.3-fast', '保存 Key 路由转发档位与模型口径')
  routeStatus = 0
  routeBody = null
  await handleOpencodeGoKeys({ saveKey: async () => { throw new Error('invalid-weight') } }, withBody('{"action":"save","id":"x","weight":11}'), res)
  check(routeStatus === 400 && routeBody?.error === 'invalid-weight', 'Key 管理路由映射 invalid-weight 为 400')
  await handleOpencodeGoKeys({ removeKey: async () => { throw new Error('invalid-name') } }, withBody('{"action":"remove","id":"x"}'), res)
  check(routeStatus === 400 && routeBody?.error === 'invalid-name', 'Key 管理路由映射 invalid-name 为 400')
  check(OPENCODE_GO_ROUTE.endsWith('/opencode-go') && OPENCODE_GO_REFRESH_ROUTE.endsWith('/refresh') && OPENCODE_GO_KEYS_ROUTE.endsWith('/keys'), '路由常量稳定')
} finally {
  rmSync(tempRoot, { recursive: true, force: true })
}

if (failures.length > 0) {
  console.error('opencode-go verify failed:\n- ' + failures.join('\n- '))
  process.exit(1)
}
console.log('opencode-go verified')
