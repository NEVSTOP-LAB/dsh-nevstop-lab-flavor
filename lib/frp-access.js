/**
 * 公网 frp 映射：托管内置 frpc、自动重连、WSS 证书校验与登录门户。
 *
 * - 配置开关 `features.frpAccess` 默认关闭；
 * - 入口路径为 https://<publicHost><publicPath>，门户按该前缀剥离后转发到本机 DSH；
 * - frpc 固定版本自动下载、SHA-256 校验并缓存，退出后 5 秒重启，下载失败 60 秒重试；
 * - frps token、登录用户名与 scrypt 密码哈希保存在插件数据目录的 0600 凭据文件，不随配置接口返回。
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, hostname as osHostname } from 'node:os'
import { dirname, join } from 'node:path'
import { frpPublicPath, normalizeConfig } from './config.js'
import { createConnectionCredential } from './connection-credential.js'
import { ensureFrpcBinary, FRP_VERSION } from './frp-binary.js'
import { hashPassword, normalizePublicHost, startLoginPortal } from './frp-portal.js'
import { readWebServerTarget } from './lan-access.js'
import { sameOrigin } from './same-origin.js'

export const FRP_ROUTE = '/__dsh-nevstop-lab-flavor/frp'
export const FRP_CREDENTIALS_ROUTE = FRP_ROUTE + '/credentials'
export const FRP_RESTART_ROUTE = FRP_ROUTE + '/restart'
export const FRP_AUTH_HEADER = 'x-dsh-flavor-frp-auth'

const BODY_LIMIT = 8192

function pluginDataDir() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(home, 'plugin-data', 'dsh-nevstop-lab-flavor')
}

function tomlString(value) {
  return JSON.stringify(String(value))
}

function proxyNameFromHostname(hostname = osHostname()) {
  const cleaned = String(hostname ?? '').trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '')
  return 'dsh-' + (cleaned === '' ? 'local' : cleaned.slice(0, 40))
}

function validServerAddr(value) {
  return typeof value === 'string' && value !== '' && value.length <= 253 && !/\s/.test(value) && !value.includes('/') && /^[a-z0-9:.[\]-]+$/i.test(value)
}

/**
 * 生成 frpc TOML 配置。
 * @param {{ config: object, credentials: { token: string }, localPort: number, proxyName?: string }} options
 */
export function buildFrpcConfig(options) {
  const config = normalizeConfig({ frpAccess: options.config }).frpAccess
  const serverAddr = config.serverAddr
  const serverName = config.serverName !== '' ? config.serverName : serverAddr
  const host = normalizePublicHost(config.publicHost)
  const path = frpPublicPath(config.name)
  const lines = [
    `serverAddr = ${tomlString(serverAddr)}`,
    `serverPort = ${config.serverPort}`,
    'loginFailExit = false',
    'auth.method = "token"',
    `auth.token = ${tomlString(options.credentials.token)}`,
    '',
    'transport.protocol = "wss"',
    'transport.tls.enable = true',
    'transport.tls.useSystemCa = true',
    'transport.tls.disableCustomTLSFirstByte = true',
    `transport.tls.serverName = ${tomlString(serverName)}`,
  ]
  if (config.caFile !== '') lines.push(`transport.tls.trustedCaFile = ${tomlString(config.caFile)}`)
  if (config.certFile !== '' && config.keyFile !== '') {
    lines.push(`transport.tls.certFile = ${tomlString(config.certFile)}`)
    lines.push(`transport.tls.keyFile = ${tomlString(config.keyFile)}`)
  }
  lines.push(
    '',
    'log.to = "console"',
    'log.level = "info"',
    '',
    '[[proxies]]',
    `name = ${tomlString(options.proxyName ?? proxyNameFromHostname())}`,
    'type = "http"',
    'localIP = "127.0.0.1"',
    `localPort = ${options.localPort}`,
    `customDomains = [${tomlString(host)}]`,
    `locations = [${tomlString(path.slice(0, -1))}]`,
    '',
  )
  return lines.join('\n')
}

function emptyCredentials() {
  return { token: '', username: '', passwordHash: '' }
}

function readCredentialsFile(file) {
  try {
    if (!existsSync(file)) return emptyCredentials()
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return {
      token: typeof parsed?.token === 'string' ? parsed.token : '',
      username: typeof parsed?.username === 'string' ? parsed.username : '',
      passwordHash: typeof parsed?.passwordHash === 'string' ? parsed.passwordHash : '',
    }
  } catch {
    return emptyCredentials()
  }
}

function writeFileAtomic(file, content, mode = 0o600) {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
  try {
    writeFileSync(tmp, content, { mode })
    try { chmodSync(tmp, mode) } catch { /* Windows 忽略 POSIX 权限 */ }
    renameSync(tmp, file)
  } finally {
    try {
      if (existsSync(tmp)) rmSync(tmp, { force: true })
    } catch {
      /* 忽略清理失败 */
    }
  }
}

function inputError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

function validateAndMergeCredentials(input, existing) {
  const source = input !== null && typeof input === 'object' ? input : {}
  let username = existing.username
  if (Object.prototype.hasOwnProperty.call(source, 'username')) {
    if (typeof source.username !== 'string') throw inputError('invalid-username', 'username must be a string')
    username = source.username.trim()
  }
  if (username === '' || username.length > 64 || /[\x00-\x1f\x7f]/.test(username)) {
    throw inputError('invalid-username', 'username must be 1-64 printable characters')
  }
  let passwordHash = existing.passwordHash
  if (Object.prototype.hasOwnProperty.call(source, 'password') && source.password !== undefined && source.password !== '') {
    if (typeof source.password !== 'string' || source.password.length < 8 || source.password.length > 256) {
      throw inputError('invalid-password', 'password must be 8-256 characters')
    }
    passwordHash = hashPassword(source.password)
  }
  let token = existing.token
  if (Object.prototype.hasOwnProperty.call(source, 'token') && source.token !== undefined && String(source.token).trim() !== '') {
    if (typeof source.token !== 'string') throw inputError('invalid-token', 'token must be a string')
    token = source.token.trim()
    if (token.length > 512 || /[\x00-\x1f\x7f\s]/.test(token)) throw inputError('invalid-token', 'token must not contain whitespace or control characters')
  }
  return { token, username, passwordHash }
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let text = ''
    let tooLarge = false
    req.setEncoding('utf8')
    req.on('data', (chunk) => {
      if (tooLarge) return
      text += chunk
      if (text.length > limit) {
        tooLarge = true
        reject(inputError('too-large', 'request too large'))
      }
    })
    req.on('end', () => { if (!tooLarge) resolve(text) })
    req.on('error', reject)
  })
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
  })
  res.end(text)
}

function collectMissing(config, credentials, target) {
  const missing = []
  if (!validServerAddr(config.serverAddr)) missing.push('serverAddr')
  if (normalizePublicHost(config.publicHost) === '') missing.push('publicHost')
  if (config.name === '') missing.push('name')
  if (config.serverName !== '' && normalizePublicHost(config.serverName) === '') missing.push('serverName')
  if (credentials.token === '') missing.push('token')
  if (credentials.username === '' || credentials.passwordHash === '') missing.push('login')
  if ((config.certFile === '') !== (config.keyFile === '')) missing.push('clientCert')
  if (config.caFile !== '' && !existsSync(config.caFile)) missing.push('caFile')
  if (config.certFile !== '' && !existsSync(config.certFile)) missing.push('clientCert')
  if (config.keyFile !== '' && !existsSync(config.keyFile)) missing.push('clientKey')
  if (target === undefined) missing.push('webServer')
  return [...new Set(missing)]
}

function configSignature(config, credentials, target) {
  return createHash('sha256').update(JSON.stringify({
    enabled: true,
    config,
    token: credentials.token,
    username: credentials.username,
    passwordHash: credentials.passwordHash,
    target: target === undefined ? null : { host: target.host, port: target.port, protocol: target.protocol },
  })).digest('hex')
}

/**
 * 公网 frp 映射控制器。
 */
export function createFrpAccess(ctx, options = {}) {
  const dataDir = options.dataDir ?? pluginDataDir()
  const credentialsFile = options.credentialsFile ?? join(dataDir, 'frp-credentials.json')
  const sessionFile = options.sessionFile ?? join(dataDir, 'frp-sessions.json')
  const frpcConfigPath = options.frpcConfigPath ?? join(dataDir, 'frpc.toml')
  const binaryDir = options.binaryDir ?? join(dataDir, 'bin')
  const log = options.log ?? ((message) => { try { console.log(message) } catch { /* 忽略 */ } })
  const spawnFn = options.spawn ?? spawn
  const ensureBinary = options.ensureBinary ?? ensureFrpcBinary
  const portalFactory = options.portalFactory ?? startLoginPortal
  const getTarget = options.getTarget ?? (() => readWebServerTarget(ctx))
  const retryMs = options.retryMs ?? 60000
  const respawnMs = options.respawnMs ?? 5000
  const proxyName = options.proxyName ?? proxyNameFromHostname()
  const credential = options.credential ?? createConnectionCredential(ctx, getTarget, log, {
    headerName: FRP_AUTH_HEADER,
    label: 'frp-access',
  })
  let enabled = false
  let disposed = false
  let config = normalizeConfig({}).frpAccess
  let credentials = readCredentialsFile(credentialsFile)
  let generation = 0
  let activeSignature = ''
  let runtime = null
  let retryTimer = null
  let snapshot = {}

  function computePublic() {
    const publicHost = normalizePublicHost(config.publicHost)
    const publicPath = frpPublicPath(config.name)
    return {
      publicHost,
      publicPath,
      publicUrl: publicHost === '' || config.name === '' ? '' : `https://${publicHost}${publicPath}`,
    }
  }

  function baseStatus(overrides = {}) {
    const publicFields = computePublic()
    return {
      enabled,
      state: enabled ? 'waiting' : 'disabled',
      running: false,
      connected: false,
      ...publicFields,
      username: credentials.username,
      loginConfigured: credentials.username !== '' && credentials.passwordHash !== '',
      tokenConfigured: credentials.token !== '',
      localPort: 0,
      childPid: 0,
      binaryPath: '',
      frpcVersion: FRP_VERSION,
      missing: [],
      lastError: '',
      errorDetail: '',
      logTail: [],
      ...overrides,
    }
  }

  function refreshStatus() {
    snapshot = { ...baseStatus(), ...snapshot, enabled, ...computePublic(), ...{
      username: credentials.username,
      loginConfigured: credentials.username !== '' && credentials.passwordHash !== '',
      tokenConfigured: credentials.token !== '',
    } }
    if (!enabled) {
      snapshot = baseStatus({ state: 'disabled', running: false, connected: false })
    }
  }

  snapshot = baseStatus()

  function clearRetry() {
    if (retryTimer !== null && retryTimer !== undefined) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
  }

  function scheduleRetry() {
    if (disposed || !enabled) return
    clearRetry()
    retryTimer = setTimeout(() => {
      retryTimer = null
      if (!disposed && enabled) void reconcile()
    }, retryMs)
    retryTimer.unref?.()
  }

  function stopRuntime() {
    const current = runtime
    runtime = null
    if (current !== null && current !== undefined) {
      current.stopped = true
      if (current.respawnTimer !== undefined && current.respawnTimer !== null) {
        clearTimeout(current.respawnTimer)
        current.respawnTimer = null
      }
      if (current.child !== null && current.child !== undefined) {
        const child = current.child
        current.child = null
        try { child.kill() } catch { /* 已退出 */ }
      }
      try { current.portal?.close?.() } catch { /* 已关闭 */ }
    }
    if (snapshot !== null && typeof snapshot === 'object') {
      snapshot = { ...snapshot, running: false, connected: false, localPort: 0, childPid: 0 }
    }
  }

  function noteLine(runtimeObj, rawLine) {
    const line = String(rawLine).trim()
    if (line === '') return
    runtimeObj.logTail.push(line.slice(0, 600))
    if (runtimeObj.logTail.length > 20) runtimeObj.logTail.shift()
    const isKey = /login to server success|login to server failed|start proxy success|start error|connect to server error|try to connect to server/i.test(line)
    if (isKey) log(`frp-access: frpc: ${line.slice(0, 300)}`)
    if (/login to server success/i.test(line)) {
      snapshot = { ...snapshot, state: 'registering', connected: false, logTail: [...runtimeObj.logTail] }
    }
    if (/start proxy success/i.test(line)) {
      runtimeObj.connected = true
      snapshot = { ...snapshot, state: 'connected', connected: true, lastError: '', errorDetail: '', logTail: [...runtimeObj.logTail] }
    }
    if (/login to server failed|login to server error|connect to server error/i.test(line)) {
      runtimeObj.connected = false
      snapshot = { ...snapshot, state: 'connecting', connected: false, lastError: 'frpc-login-failed', errorDetail: line.slice(0, 300), logTail: [...runtimeObj.logTail] }
    }
    if (/\bstart error\b|proxy .*failed|session shutdown|control writer is closing|connection closed/i.test(line)) {
      runtimeObj.connected = false
      snapshot = { ...snapshot, state: 'reconnecting', connected: false, logTail: [...runtimeObj.logTail] }
    }
  }

  function spawnChild(runtimeObj) {
    if (disposed || !enabled || runtime !== runtimeObj || runtimeObj.stopped) return
    let child
    try {
      child = spawnFn(runtimeObj.binary.path, ['-c', runtimeObj.configPath], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })
    } catch (error) {
      runtimeObj.lastError = error?.code ?? 'frpc-spawn-failed'
      snapshot = { ...snapshot, running: true, connected: false, state: 'reconnecting', lastError: runtimeObj.lastError, errorDetail: error?.message ?? String(error) }
      scheduleRespawn(runtimeObj)
      return
    }
    runtimeObj.child = child
    snapshot = { ...snapshot, running: true, connected: false, state: 'connecting', childPid: child.pid ?? 0, lastError: '', errorDetail: '' }
    const consume = (chunk) => {
      runtimeObj.pending += chunk.toString('utf8')
      if (runtimeObj.pending.length > 32768) runtimeObj.pending = runtimeObj.pending.slice(-16384)
      const lines = runtimeObj.pending.split(/\r?\n/)
      runtimeObj.pending = lines.pop() ?? ''
      for (const line of lines) noteLine(runtimeObj, line)
    }
    child.stdout?.on('data', consume)
    child.stderr?.on('data', consume)
    child.on('error', (error) => {
      if (runtime !== runtimeObj || runtimeObj.stopped) return
      runtimeObj.lastError = error?.code ?? 'frpc-spawn-failed'
      snapshot = { ...snapshot, connected: false, state: 'reconnecting', lastError: runtimeObj.lastError, errorDetail: error?.message ?? String(error) }
      scheduleRespawn(runtimeObj)
    })
    child.on('exit', (code, signal) => {
      if (runtime !== runtimeObj || runtimeObj.stopped) return
      if (runtimeObj.child !== child) return
      runtimeObj.child = null
      runtimeObj.connected = false
      snapshot = {
        ...snapshot,
        running: true,
        connected: false,
        childPid: 0,
        state: 'reconnecting',
        lastError: code === 0 || code === null ? (signal === null || signal === undefined ? '' : 'frpc-exited') : `frpc-exit-${code}`,
      }
      log(`frp-access: frpc 已退出（code=${code ?? 'null'}, signal=${signal ?? 'null'}），${Math.round(respawnMs / 1000)} 秒后重启`)
      scheduleRespawn(runtimeObj)
    })
  }

  function scheduleRespawn(runtimeObj) {
    if (disposed || !enabled || runtime !== runtimeObj || runtimeObj.stopped) return
    if (runtimeObj.respawnTimer !== undefined && runtimeObj.respawnTimer !== null) clearTimeout(runtimeObj.respawnTimer)
    runtimeObj.respawnTimer = setTimeout(() => {
      runtimeObj.respawnTimer = null
      spawnChild(runtimeObj)
    }, respawnMs)
    runtimeObj.respawnTimer.unref?.()
  }

  async function reconcile() {
    if (disposed) return
    const myGeneration = ++generation
    const target = getTarget()
    const missing = collectMissing(config, credentials, target)
    const publicUrl = computePublic().publicUrl
    if (missing.length > 0) {
      clearRetry()
      activeSignature = ''
      stopRuntime()
      snapshot = baseStatus({ enabled: true, state: 'waiting', missing, publicUrl })
      return
    }
    const signature = configSignature(config, credentials, target)
    if (runtime !== null && signature === activeSignature) {
      snapshot = { ...snapshot, enabled: true, missing: [] }
      return
    }
    clearRetry()
    stopRuntime()
    activeSignature = ''
    snapshot = baseStatus({ enabled: true, state: 'provisioning', missing: [], publicUrl })
    try {
      const binary = await ensureBinary({
        cacheDir: binaryDir,
        configuredPath: config.frpcPath,
        log,
      })
      if (disposed || !enabled || myGeneration !== generation) return
      const portal = await portalFactory({
        port: 0,
        host: '127.0.0.1',
        target,
        publicHost: normalizePublicHost(config.publicHost),
        publicPath: frpPublicPath(config.name),
        username: credentials.username,
        passwordHash: credentials.passwordHash,
        sessionFile,
        credential,
        log,
      })
      if (disposed || !enabled || myGeneration !== generation) {
        try { portal.close() } catch { /* 忽略 */ }
        return
      }
      const toml = buildFrpcConfig({ config, credentials, localPort: portal.port, proxyName })
      writeFileAtomic(frpcConfigPath, toml, 0o600)
      const runtimeObj = {
        binary,
        portal,
        configPath: frpcConfigPath,
        child: null,
        respawnTimer: null,
        pending: '',
        logTail: [],
        stopped: false,
        connected: false,
      }
      runtime = runtimeObj
      activeSignature = signature
      snapshot = baseStatus({
        enabled: true,
        state: 'connecting',
        running: true,
        connected: false,
        localPort: portal.port,
        binaryPath: binary.path,
        frpcVersion: binary.version ?? FRP_VERSION,
        publicUrl,
      })
      spawnChild(runtimeObj)
    } catch (error) {
      if (disposed || !enabled || myGeneration !== generation) return
      stopRuntime()
      activeSignature = ''
      snapshot = baseStatus({
        enabled: true,
        state: 'error',
        lastError: error?.code ?? 'frpc-start-failed',
        errorDetail: error?.message ?? String(error),
        publicUrl,
      })
      log(`frp-access: 启动失败 ${snapshot.lastError} ${snapshot.errorDetail}`)
      scheduleRetry()
    }
  }

  return {
    update(nextConfig) {
      if (disposed) return
      const normalized = normalizeConfig(nextConfig)
      config = normalized.frpAccess
      const nextEnabled = normalized.features.frpAccess === true
      if (!nextEnabled) {
        enabled = false
        generation += 1
        clearRetry()
        activeSignature = ''
        stopRuntime()
        snapshot = baseStatus({ enabled: false, state: 'disabled' })
        return
      }
      enabled = true
      snapshot = { ...snapshot, enabled: true, ...computePublic() }
      void reconcile()
    },
    saveCredentials(input) {
      const next = validateAndMergeCredentials(input, credentials)
      writeFileAtomic(credentialsFile, JSON.stringify(next, null, 2) + '\n', 0o600)
      credentials = next
      refreshStatus()
      if (enabled) void reconcile()
      return this.status()
    },
    refresh() {
      if (!disposed && enabled) void reconcile()
    },
    restart() {
      if (disposed || !enabled) return
      generation += 1
      activeSignature = ''
      stopRuntime()
      void reconcile()
    },
    status() {
      refreshStatus()
      return { ...snapshot, enabled, logTail: Array.isArray(snapshot.logTail) ? [...snapshot.logTail] : [] }
    },
    dispose() {
      disposed = true
      enabled = false
      generation += 1
      clearRetry()
      activeSignature = ''
      stopRuntime()
      snapshot = baseStatus({ enabled: false, state: 'disabled' })
    },
  }
}

export function handleFrpRequest(access, req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { allow: 'GET, HEAD' })
    res.end()
    return
  }
  const text = JSON.stringify({ ok: true, ...access.status() })
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
  })
  res.end(req.method === 'HEAD' ? undefined : text)
}

export async function handleFrpCredentialsRequest(access, req, res) {
  if (req.method !== 'POST') {
    res.writeHead(405, { allow: 'POST' })
    res.end()
    return
  }
  if (!sameOrigin(req)) {
    sendJson(res, 403, { ok: false, error: 'same-origin request required' })
    return
  }
  let parsed
  try {
    parsed = JSON.parse((await readBody(req, BODY_LIMIT)) || '{}')
  } catch (error) {
    sendJson(res, error?.code === 'too-large' ? 413 : 400, { ok: false, error: error?.code === 'too-large' ? 'too-large' : 'invalid-json' })
    return
  }
  try {
    const status = access.saveCredentials(parsed)
    sendJson(res, 200, { ok: true, ...status })
  } catch (error) {
    sendJson(res, 400, { ok: false, error: error?.code ?? 'bad-request' })
  }
}

export function handleFrpRestartRequest(access, req, res) {
  if (req.method !== 'POST') {
    res.writeHead(405, { allow: 'POST' })
    res.end()
    return
  }
  if (!sameOrigin(req)) {
    sendJson(res, 403, { ok: false, error: 'same-origin request required' })
    return
  }
  access.restart()
  sendJson(res, 200, { ok: true, ...access.status() })
}
