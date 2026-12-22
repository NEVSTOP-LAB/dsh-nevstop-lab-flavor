/**
 * Host 半边：为 NEVSTOP-LAB 定制口味插件提供配置读写。
 *
 * - 路由 `GET/POST /__dsh-nevstop-lab-flavor/config`；
 * - 路由 `GET /__dsh-nevstop-lab-flavor/machine`：本机标识，浏览器侧取不到主机名；
 * - 配置存 `$DSH_HOME/plugin-data/dsh-nevstop-lab-flavor/config.json`（默认 `~/.dsh/...`）；
 * - 写入要求同源请求，读取不设限；
 * - 校验是「总量式」的：任何缺字段、手改坏值都回落到该字段默认值，绝不因配置把插件带崩。
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { BalanceRingService } from './balance/index.js'
import { createUsageSampler } from './machine-usage.js'
import { CONFIG_PATH as BALANCE_CONFIG_PATH, handleConfigRequest as handleBalanceConfigRequest } from './balance/config.js'
import { MEMO_ROUTE, handleMemoRequest } from './memo/route.js'
import { mountMemo, setMemoSettings } from './memo/index.js'
import { hasMemoData } from './memo/store.js'
import { DEFAULT_PROMPT as MEMO_DEFAULT_PROMPT } from './memo/extract.js'
import { MEMO_PROMPT } from './memo/prompt.js'
import { readPluginVersion } from './plugin-version.js'
import { sameOrigin } from './same-origin.js'
import {
  OPENCODE_GO_KEYS_ROUTE,
  OPENCODE_GO_REFRESH_ROUTE,
  OPENCODE_GO_ROUTE,
  createOpencodeGoService,
  handleOpencodeGoKeys,
  handleOpencodeGoRefresh,
  handleOpencodeGoState,
} from './opencode-go/index.js'
import { arch, homedir, hostname, platform, release, userInfo } from 'node:os'
import { dirname, join } from 'node:path'

export const name = 'dsh-nevstop-lab-flavor'

/** Hard dependency: the HTTP carrier must exist before the route registers. */
export const inject = ['webServer']

export const ROUTE = '/__dsh-nevstop-lab-flavor/config'

export const MACHINE_ROUTE = '/__dsh-nevstop-lab-flavor/machine'

export { DEFAULTS, DOUBLE_CLICK_ACTIONS, KEY_BEHAVIORS, normalizeConfig } from './config.js'

// 配置形状、默认值与归一化在 `config.js`：校验脚本用同一份，不连带加载运行时依赖。
import { DEFAULTS, normalizeConfig, text } from './config.js'

const LIMIT = 8192

function configFile() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(home, 'plugin-data', 'dsh-nevstop-lab-flavor', 'config.json')
}

export async function readConfig() {
  let raw = null
  let parsed = false
  let missing = false
  try {
    raw = JSON.parse(await readFile(configFile(), 'utf8'))
    parsed = true
  } catch (error) {
    raw = null
    missing = error !== null && error !== undefined && error.code === 'ENOENT'
  }
  let config = normalizeConfig(raw !== null && raw !== undefined ? raw : DEFAULTS)
  // 新装默认关闭：只有「配置里从未写过 features.memo」且备忘目录已有数据的老安装才保持开启。
  // 配置可读或本来不存在时把这次决定落盘；配置文件损坏时只在内存里生效，不覆盖用户的配置。
  const explicit = raw !== null && raw !== undefined && raw.features !== null && typeof raw.features === 'object' && typeof raw.features.memo === 'boolean'
  if (!explicit && config.features.memo !== true && (await hasMemoData())) {
    const enabled = { ...config, features: { ...config.features, memo: true } }
    config = parsed || missing ? await writeConfig(enabled) : enabled
  }
  setMemoSettings(config)
  return config
}

export async function writeConfig(value) {
  const config = normalizeConfig(value)
  const file = configFile()
  await mkdir(dirname(file), { recursive: true })
  const tmp = file + '.tmp-' + process.pid
  await writeFile(tmp, JSON.stringify(config, null, 2) + '\n', 'utf8')
  await rename(tmp, file)
  setMemoSettings(config)
  return config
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

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

export async function handleConfigRequest(req, res) {
  try {
    if (req.method === 'GET' || req.method === 'HEAD') {
      sendJson(res, 200, { ok: true, config: await readConfig(), memoDefaults: { prompt: MEMO_DEFAULT_PROMPT, review: MEMO_PROMPT } })
      return
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'GET, HEAD, POST' })
      res.end()
      return
    }
    if (!sameOrigin(req)) {
      sendJson(res, 403, { ok: false, error: 'same-origin request required' })
      return
    }
    const text = await readBody(req)
    let parsed = {}
    try {
      parsed = JSON.parse(text || '{}')
    } catch {
      sendJson(res, 400, { ok: false, error: 'invalid json' })
      return
    }
    sendJson(res, 200, { ok: true, config: await writeConfig(parsed) })
  } catch {
    sendJson(res, 400, { ok: false, error: 'bad request' })
  }
}

/**
 * 本机标识：主机名、登录用户、平台与 DSH 版本。
 * 浏览器侧取不到这些值——远程访问时 location.host 是隧道地址或 127.0.0.1——所以由 Host 提供。
 */
let cachedDshVersion = null
let cachedPluginVersion = null

async function readDshVersion() {
  if (cachedDshVersion !== null) return cachedDshVersion
  cachedDshVersion = ''
  try {
    const dir = process.env.DSH_INSTALL_DIR
    if (typeof dir === 'string' && dir !== '') {
      const raw = await readFile(join(dir, 'package.json'), 'utf8')
      const parsed = JSON.parse(raw)
      if (parsed !== null && typeof parsed.version === 'string') cachedDshVersion = parsed.version.trim()
    }
  } catch {
    // 读不到版本时留空，界面省略这一项，其余信息照常显示。
  }
  return cachedDshVersion
}

async function pluginVersion() {
  if (cachedPluginVersion === null) cachedPluginVersion = await readPluginVersion()
  return cachedPluginVersion
}

/** CPU / 内存采样器：只在收到请求时算一次，最短 1 秒复用一次结果。 */
const usageSampler = createUsageSampler()

/** 当前宿主加载的 profile 名，由 apply() 从 profileContext 取一次。 */
let currentProfileName = ''

/**
 * profile 名：桌面版固定 `desktop`（`profiles/desktop`），CLI 由 `--profile` 指定。
 * 值来自宿主提供的 profileContext，与 profile 目录名一致。
 */
function readProfileName(ctx) {
  try {
    const profile = ctx.get('profileContext')
    if (profile !== null && typeof profile === 'object' && typeof profile.name === 'string') return profile.name.trim()
  } catch {
    // 非 profile 启动的宿主没有这个服务，留空即可。
  }
  return ''
}

export async function machineInfo(config) {
  let username = ''
  try {
    username = userInfo().username
  } catch {
    // 取不到用户名时留空。
  }
  const label = config !== null && config !== undefined && config.machine !== null && config.machine !== undefined ? config.machine.label : ''
  return {
    hostname: hostname(),
    username,
    platform: platform(),
    release: release(),
    arch: arch(),
    version: await readDshVersion(),
    pluginVersion: await pluginVersion(),
    profile: currentProfileName,
    label: text(label, ''),
    usage: await usageSampler.read(),
  }
}

export async function handleMachineRequest(req, res) {
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD' })
      res.end()
      return
    }
    sendJson(res, 200, { ok: true, machine: await machineInfo(await readConfig()) })
  } catch {
    sendJson(res, 500, { ok: false })
  }
}

export function apply(ctx) {
  currentProfileName = readProfileName(ctx)
  const opencodeGo = createOpencodeGoService(ctx)
  ctx.plugin(BalanceRingService)
  // 启动时同步一次开关；失败只影响备忘录功能，插件其余部分照常。
  void readConfig().catch(() => {})
  ctx.inject(['tools', 'systemPrompt'], (scope) => {
    mountMemo(scope)
  })
  ctx.inject(['webServer'], (scope) => {
    const webServer = scope.get('webServer')
    scope.effect(
      () => webServer.register({ kind: 'exact', path: ROUTE, handler: handleConfigRequest }),
      'dsh-nevstop-lab-flavor: config route',
    )
    scope.effect(() => webServer.register({ kind: 'exact', path: MACHINE_ROUTE, handler: handleMachineRequest }), 'dsh-nevstop-lab-flavor: machine route')
    scope.effect(() => webServer.register({ kind: 'exact', path: BALANCE_CONFIG_PATH, handler: handleBalanceConfigRequest }), 'dsh-nevstop-lab-flavor: balance config route')
    scope.effect(() => webServer.register({ kind: 'exact', path: MEMO_ROUTE, handler: handleMemoRequest }), 'dsh-nevstop-lab-flavor: memo route')
    scope.effect(() => webServer.register({ kind: 'exact', path: OPENCODE_GO_ROUTE, handler: (req, res) => handleOpencodeGoState(opencodeGo, req, res) }), 'dsh-nevstop-lab-flavor: opencode-go state route')
    scope.effect(() => webServer.register({ kind: 'exact', path: OPENCODE_GO_REFRESH_ROUTE, handler: (req, res) => handleOpencodeGoRefresh(opencodeGo, req, res) }), 'dsh-nevstop-lab-flavor: opencode-go refresh route')
    scope.effect(() => webServer.register({ kind: 'exact', path: OPENCODE_GO_KEYS_ROUTE, handler: (req, res) => handleOpencodeGoKeys(opencodeGo, req, res) }), 'dsh-nevstop-lab-flavor: opencode-go keys route')
  })
  // 配置了 opencode-go 时，启动阶段在缓存过期后后台更新一次模型目录。
  void opencodeGo.refresh({ force: false }).catch(() => {})
}
