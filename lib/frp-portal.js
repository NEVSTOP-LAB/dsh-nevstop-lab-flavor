/**
 * frp 登录门户：零依赖 Web 登录页 + scrypt 校验 + 1 天 HttpOnly Cookie 会话。
 *
 * 请求路径形如 /dsh/<实例>/，门户对外保留该前缀，转发到本机 DSH 时剥离前缀，
 * 并改写 Host/Origin/Referer 为回环地址、附带连接凭据，交给 DSH 的信任围栏处理。
 * 未登录的页面请求跳转登录页，接口与 WebSocket 返回 401，不发送 Basic Auth 挑战。
 */
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createServer, request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { dirname } from 'node:path'
import { publicPath as normalizePublicPath } from './config.js'

export const SESSION_COOKIE = 'dsh_frp_session'
export const SESSION_TTL_SECONDS = 24 * 60 * 60
export const SESSION_TTL_MS = SESSION_TTL_SECONDS * 1000
export const LOGIN_LIMIT = 10
export const LOGIN_WINDOW_MS = 15 * 60 * 1000

const SCRYPT_N = 16384
const SCRYPT_R = 8
const SCRYPT_P = 1
const SCRYPT_KEYLEN = 64
const LOGIN_BODY_LIMIT = 8192

/** 生成 scrypt 密码记录：saltHex$hashHex。 */
export function hashPassword(plaintext) {
  const salt = randomBytes(16)
  const hash = scryptSync(String(plaintext), salt, SCRYPT_KEYLEN, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P })
  return salt.toString('hex') + '$' + hash.toString('hex')
}

/** 校验 scrypt 密码记录；格式错误或长度不符一律返回 false。 */
export function verifyPassword(input, record) {
  try {
    const [saltHex, hashHex] = String(record).split('$')
    if (!/^[a-f0-9]{32}$/i.test(saltHex ?? '') || !/^[a-f0-9]{128}$/i.test(hashHex ?? '')) return false
    const expected = Buffer.from(hashHex, 'hex')
    const actual = scryptSync(String(input), Buffer.from(saltHex, 'hex'), SCRYPT_KEYLEN, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P })
    return expected.length === actual.length && timingSafeEqual(expected, actual)
  } catch {
    return false
  }
}

function sameText(left, right) {
  const a = Buffer.from(String(left ?? ''), 'utf8')
  const b = Buffer.from(String(right ?? ''), 'utf8')
  return a.length === b.length && timingSafeEqual(a, b)
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]))
}

/** 公共入口主机名：仅允许 ASCII 域名或 IPv4，不带协议、端口与路径。 */
export function normalizePublicHost(value) {
  const host = typeof value === 'string' ? value.trim().toLowerCase().replace(/\.+$/, '') : ''
  if (host === '' || host.length > 253) return ''
  if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(host)) return ''
  if (host.includes('..')) return ''
  return host
}

function requestHostname(req) {
  const raw = String(req?.headers?.host ?? '').trim().toLowerCase()
  if (raw === '') return ''
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']')
    return end === -1 ? '' : raw.slice(1, end)
  }
  return raw.split(':')[0].replace(/\.+$/, '')
}

function sameOriginRequest(req) {
  const site = String(req.headers['sec-fetch-site'] ?? '').toLowerCase()
  if (site === 'cross-site') return false
  const origin = req.headers.origin
  if (origin === undefined || origin === null || origin === '') return true
  if (origin === 'null') return site === 'same-origin'
  try {
    const parsed = new URL(String(origin))
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.hostname.toLowerCase().replace(/\.+$/, '') === requestHostname(req)
  } catch {
    return false
  }
}

function requestIp(req) {
  const forwarded = req.headers['x-forwarded-for']
  if (typeof forwarded === 'string' && forwarded.trim() !== '') {
    const parts = forwarded.split(',').map((item) => item.trim()).filter(Boolean)
    if (parts.length > 0 && parts[parts.length - 1].length <= 64) return parts[parts.length - 1]
  }
  return typeof req.socket?.remoteAddress === 'string' && req.socket.remoteAddress !== '' ? req.socket.remoteAddress : 'unknown'
}

function parseCookieHeader(header) {
  const out = {}
  if (typeof header !== 'string') return out
  for (const part of header.split(';')) {
    const at = part.indexOf('=')
    if (at <= 0) continue
    const name = part.slice(0, at).trim()
    if (name === '' || out[name] !== undefined) continue
    try {
      out[name] = decodeURIComponent(part.slice(at + 1).trim())
    } catch {
      out[name] = part.slice(at + 1).trim()
    }
  }
  return out
}

function stripSessionCookie(header) {
  if (typeof header !== 'string' || header === '') return ''
  return header.split(';').map((part) => part.trim()).filter((part) => part !== '' && !part.startsWith(SESSION_COOKIE + '=')).join('; ')
}

function sessionHash(token) {
  return createHash('sha256').update(String(token)).digest('hex')
}

function credentialFingerprint(username, passwordHash) {
  return createHash('sha256').update('dsh-frp-session\0').update(String(username)).update('\0').update(String(passwordHash)).digest('hex')
}

function readSessionFile(file, fingerprint) {
  const sessions = new Map()
  if (typeof file !== 'string' || file === '' || !existsSync(file)) return sessions
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    if (parsed?.version !== 1 || parsed.credential !== fingerprint || parsed.sessions === null || typeof parsed.sessions !== 'object') return sessions
    const now = Date.now()
    for (const [key, expiry] of Object.entries(parsed.sessions)) {
      if (typeof key === 'string' && key.length === 64 && typeof expiry === 'number' && expiry > now) sessions.set(key, expiry)
    }
  } catch {
    /* 损坏的会话文件从空开始 */
  }
  return sessions
}

function writeSessionFile(file, fingerprint, sessions) {
  if (typeof file !== 'string' || file === '') return
  try {
    mkdirSync(dirname(file), { recursive: true })
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
    writeFileSync(tmp, JSON.stringify({ version: 1, credential: fingerprint, sessions: Object.fromEntries(sessions) }) + '\n', { mode: 0o600 })
    try { chmodSync(tmp, 0o600) } catch { /* Windows 忽略 POSIX 权限 */ }
    renameSync(tmp, file)
  } catch {
    /* 会话持久化失败只影响重启后的登录态 */
  }
}

function loginPage({ action, next, message, username }) {
  return [
    '<!DOCTYPE html>',
    '<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
    '<title>登录 · DeepSeek Harness</title>',
    '<style>',
    ':root{color-scheme:dark}',
    '*{box-sizing:border-box}',
    'body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:radial-gradient(circle at 50% 0,#1b2746 0,#0f1115 55%);color:#e6e8ee;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}',
    '.card{width:min(100%,380px);padding:30px 26px 24px;border:1px solid #2a3040;border-radius:16px;background:#171a21;box-shadow:0 20px 60px rgba(0,0,0,.45)}',
    '.mark{width:38px;height:38px;border-radius:11px;display:grid;place-items:center;margin-bottom:18px;background:rgba(86,134,254,.14);color:#5686fe;font-size:20px;font-weight:700}',
    'h1{font-size:19px;line-height:26px;margin:0 0 6px;font-weight:600}',
    'p.sub{margin:0 0 22px;color:#8f98aa;font-size:13px;line-height:20px}',
    'label{display:block;margin:0 0 6px;color:#b8c0d0;font-size:12px}',
    'input[type=text],input[type=password]{width:100%;height:42px;margin:0 0 14px;padding:0 12px;border:1px solid #30374a;border-radius:9px;background:#0f1115;color:#eef1f7;font-size:15px;outline:none}',
    'input:focus{border-color:#5686fe;box-shadow:0 0 0 3px rgba(86,134,254,.18)}',
    'button{width:100%;height:42px;border:0;border-radius:9px;background:#3d78f5;color:#fff;font-size:15px;font-weight:600;cursor:pointer}',
    'button:active{transform:translateY(1px)}',
    '.err{min-height:18px;margin:12px 0 0;color:#ff8585;font-size:12.5px;line-height:18px}',
    '.foot{margin:14px 0 0;color:#7d8698;font-size:11.5px;line-height:18px;text-align:center}',
    '</style></head><body>',
    '<main class="card">',
    '<div class="mark" aria-hidden="true">D</div>',
    '<h1>登录 DeepSeek Harness</h1>',
    '<p class="sub">输入本机插件里配置的用户名和密码</p>',
    `<form method="post" action="${escapeHtml(action)}">`,
    `<input type="hidden" name="next" value="${escapeHtml(next)}">`,
    '<label for="user">用户名</label>',
    `<input id="user" type="text" name="user" value="${escapeHtml(username)}" autocomplete="username" autocapitalize="off" autocorrect="off" spellcheck="false" required autofocus>`,
    '<label for="pass">密码</label>',
    '<input id="pass" type="password" name="pass" autocomplete="current-password" required>',
    `<button type="submit">登录</button>`,
    `<div class="err" role="alert">${escapeHtml(message)}</div>`,
    '</form>',
    '<p class="foot">登录状态保留 1 天，到期后需要重新登录</p>',
    '</main></body></html>',
  ].join('\n')
}

function responseHeaders(extra = {}) {
  return {
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'same-origin',
    ...extra,
  }
}

const LOGIN_CSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"

function sendHtml(res, status, html) {
  res.writeHead(status, responseHeaders({ 'content-type': 'text/html; charset=utf-8', 'content-security-policy': LOGIN_CSP, 'content-length': Buffer.byteLength(html) }))
  res.end(html)
}

function sendText(res, status, text) {
  res.writeHead(status, responseHeaders({ 'content-type': 'text/plain; charset=utf-8', 'content-length': Buffer.byteLength(text) }))
  res.end(text)
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, responseHeaders({ 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text) }))
  res.end(text)
}

function redirect(res, status, location, cookie) {
  const headers = responseHeaders({ location, 'content-length': '0' })
  if (cookie !== undefined) headers['set-cookie'] = cookie
  res.writeHead(status, headers)
  res.end()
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
        reject(new Error('too large'))
      }
    })
    req.on('end', () => { if (!tooLarge) resolve(text) })
    req.on('error', reject)
  })
}

function authorityOf(host, port) {
  const text = String(host)
  const bracketed = text.includes(':') && !text.startsWith('[') ? `[${text}]` : text
  return `${bracketed}:${port}`
}

/** 把上游绝对路径重定向改写回公共前缀下。 */
export function rewriteLocation(location, { publicPath, publicHost, targetOrigin }) {
  if (typeof location !== 'string' || location === '') return location
  const base = publicPath.slice(0, -1)
  if (location.startsWith('//')) return location
  if (location.startsWith('/')) {
    if (location === base || location.startsWith(publicPath)) return location
    return base + location
  }
  try {
    const parsed = new URL(location)
    if (parsed.origin === targetOrigin) {
      const pathname = parsed.pathname === base || parsed.pathname.startsWith(publicPath)
        ? parsed.pathname
        : base + (parsed.pathname.startsWith('/') ? parsed.pathname : '/' + parsed.pathname)
      return `https://${publicHost}${pathname}${parsed.search}${parsed.hash}`
    }
  } catch {
    /* 相对地址原样保留 */
  }
  return location
}

/** 上游 Cookie 的作用域收敛到当前入口路径，避免同域多实例互相覆盖。 */
export function rewriteSetCookie(value, publicPath) {
  const text = String(value)
  if (!/;\s*Path=/i.test(text)) return `${text}; Path=${publicPath}`
  return text.replace(/;\s*Path=([^;]*)/i, `; Path=${publicPath}`)
}

/**
 * 启动登录门户。
 * @param {{
 *   host?: string,
 *   port?: number,
 *   target: { host: string, port: number, protocol: string },
 *   publicHost: string,
 *   publicPath: string,
 *   username: string,
 *   passwordHash: string,
 *   sessionFile: string,
 *   credential: { prepare: () => Promise<void>, attach: (headers: object) => void },
 *   secureCookie?: boolean,
 *   loginLimit?: number,
 *   log?: (message: string) => void,
 * }} options
 */
export function startLoginPortal(options) {
  const log = options.log ?? (() => {})
  const host = options.host ?? '127.0.0.1'
  const requestedPort = Number.isInteger(options.port) && options.port >= 0 ? options.port : 0
  const publicHost = normalizePublicHost(options.publicHost)
  const publicPath = normalizePublicPath(options.publicPath)
  const username = String(options.username ?? '')
  const passwordHash = String(options.passwordHash ?? '')
  const target = options.target
  if (publicHost === '') throw new Error('frp portal: invalid publicHost')
  if (typeof username !== 'string' || username === '' || passwordHash === '') throw new Error('frp portal: missing login credentials')
  if (target === null || typeof target !== 'object' || !Number.isInteger(target.port) || target.port <= 0) throw new Error('frp portal: invalid target')
  if (options.credential === null || typeof options.credential !== 'object' || typeof options.credential.prepare !== 'function' || typeof options.credential.attach !== 'function') {
    throw new Error('frp portal: missing connection credential')
  }
  const fingerprint = credentialFingerprint(username, passwordHash)
  const sessions = readSessionFile(options.sessionFile, fingerprint)
  const attempts = new Map()
  const loginLimit = Number.isInteger(options.loginLimit) && options.loginLimit > 0 ? options.loginLimit : LOGIN_LIMIT
  const secureCookie = options.secureCookie !== false
  const sessionTtlMs = Number.isFinite(options.sessionTtlMs) && options.sessionTtlMs > 0 ? options.sessionTtlMs : SESSION_TTL_MS
  const sessionMaxAgeSeconds = Math.max(1, Math.ceil(sessionTtlMs / 1000))
  const base = publicPath.slice(0, -1)
  const targetProtocol = target.protocol === 'https:' ? 'https:' : 'http:'
  const requestFn = targetProtocol === 'https:' ? httpsRequest : httpRequest
  const targetAuthority = authorityOf(target.host, target.port)
  const targetOrigin = `${targetProtocol}//${targetAuthority}`
  const sockets = new Set()
  let closed = false

  const persist = () => writeSessionFile(options.sessionFile, fingerprint, sessions)
  const pruneSessions = () => {
    const now = Date.now()
    let changed = false
    for (const [key, expiry] of sessions) {
      if (expiry <= now) {
        sessions.delete(key)
        changed = true
      }
    }
    if (changed) persist()
  }

  function cookieValue(token, maxAgeSeconds) {
    return `${SESSION_COOKIE}=${token}; Path=${publicPath}; Max-Age=${maxAgeSeconds}; HttpOnly; SameSite=Lax${secureCookie ? '; Secure' : ''}`
  }

  function sessionOf(req) {
    const token = parseCookieHeader(req.headers.cookie)[SESSION_COOKIE]
    if (typeof token !== 'string' || token === '') return undefined
    const hash = sessionHash(token)
    const expiry = sessions.get(hash)
    if (expiry === undefined) return undefined
    if (expiry <= Date.now()) {
      sessions.delete(hash)
      persist()
      return undefined
    }
    return { token, hash, expiry }
  }

  function issueSession() {
    pruneSessions()
    const token = randomBytes(32).toString('base64url')
    const hash = sessionHash(token)
    sessions.set(hash, Date.now() + sessionTtlMs)
    if (sessions.size > 256) {
      const oldest = [...sessions.entries()].sort((a, b) => a[1] - b[1])
      for (let i = 0; i < oldest.length && sessions.size > 256; i += 1) sessions.delete(oldest[i][0])
    }
    persist()
    return token
  }

  function recentFailures(ip) {
    const now = Date.now()
    const list = (attempts.get(ip) ?? []).filter((time) => now - time < LOGIN_WINDOW_MS)
    if (list.length === 0) attempts.delete(ip)
    else attempts.set(ip, list)
    return list
  }

  function throttled(ip) {
    return recentFailures(ip).length >= loginLimit
  }

  function recordFailure(ip) {
    const list = recentFailures(ip)
    list.push(Date.now())
    attempts.set(ip, list)
    if (attempts.size > 4096) {
      const first = attempts.keys().next().value
      if (first !== undefined) attempts.delete(first)
    }
  }

  function safeNext(value) {
    if (typeof value !== 'string' || value === '' || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return publicPath
    const at = value.indexOf('?')
    const path = at === -1 ? value : value.slice(0, at)
    if (path !== base && !path.startsWith(publicPath)) return publicPath
    return value
  }

  function loginAction() {
    return publicPath + '__frp_auth__/login'
  }

  function redirectToLogin(req, res) {
    const next = encodeURIComponent(req.url ?? publicPath)
    redirect(res, 302, loginAction() + '?next=' + next)
  }

  function wantsHtml(req, internalPath) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return false
    if (internalPath === '/') return true
    const accept = String(req.headers.accept ?? '').toLowerCase()
    return accept.includes('text/html')
  }

  function stripAndRewriteHeaders(req, upgrade, credential) {
    const headers = {}
    const drop = upgrade
      ? ['host', 'origin', 'referer', 'accept-encoding', 'expect', 'proxy-connection']
      : ['host', 'origin', 'referer', 'accept-encoding', 'expect', 'connection', 'keep-alive', 'upgrade', 'transfer-encoding', 'proxy-connection', 'te', 'trailer']
    for (const [rawKey, value] of Object.entries(req.headers)) {
      if (value === undefined) continue
      const key = rawKey.toLowerCase()
      if (drop.includes(key) || key.startsWith('x-dsh-flavor-')) continue
      if (key === 'cookie') {
        const cleaned = stripSessionCookie(Array.isArray(value) ? value.join('; ') : String(value))
        if (cleaned !== '') headers.cookie = cleaned
        continue
      }
      headers[key] = value
    }
    headers.host = targetAuthority
    if (req.headers.origin !== undefined) headers.origin = targetOrigin
    if (req.headers.referer !== undefined) {
      try {
        const ref = new URL(req.headers.referer)
        let refPath = ref.pathname
        if (refPath === base) refPath = '/'
        else if (refPath.startsWith(publicPath)) refPath = '/' + refPath.slice(publicPath.length)
        headers.referer = targetOrigin + refPath + ref.search
      } catch {
        delete headers.referer
      }
    }
    credential.attach(headers)
    return headers
  }

  async function handleLogin(req, res, query) {
    if (req.method === 'GET' || req.method === 'HEAD') {
      const existing = sessionOf(req)
      if (existing !== undefined) {
        redirect(res, 302, safeNext(query.get('next') ?? ''))
        return
      }
      const page = loginPage({ action: loginAction(), next: safeNext(query.get('next') ?? ''), message: '', username: '' })
      sendHtml(res, 200, page)
      return
    }
    if (req.method !== 'POST') {
      res.writeHead(405, responseHeaders({ allow: 'GET, HEAD, POST', 'content-length': '0' }))
      res.end()
      return
    }
    if (!sameOriginRequest(req)) {
      log(`frp-access: 拒绝跨源登录 host=${String(req.headers.host ?? '')} origin=${String(req.headers.origin ?? '')} site=${String(req.headers['sec-fetch-site'] ?? '')}`)
      sendHtml(res, 403, loginPage({ action: loginAction(), next: publicPath, message: '请求来源不受信任，请重新打开登录页', username: '' }))
      return
    }
    const ip = requestIp(req)
    if (throttled(ip)) {
      sendHtml(res, 429, loginPage({ action: loginAction(), next: safeNext(query.get('next') ?? ''), message: '尝试过于频繁，请稍后再试', username: '' }))
      return
    }
    let body
    try {
      body = await readBody(req, LOGIN_BODY_LIMIT)
    } catch {
      sendHtml(res, 413, loginPage({ action: loginAction(), next: publicPath, message: '请求内容过大', username: '' }))
      return
    }
    const fields = new URLSearchParams(body)
    const enteredUser = fields.get('user') ?? ''
    const enteredPass = fields.get('pass') ?? ''
    const next = safeNext(fields.get('next') ?? '')
    const userOk = sameText(enteredUser, username)
    const passOk = verifyPassword(enteredPass, passwordHash)
    if (!userOk || !passOk) {
      recordFailure(ip)
      sendHtml(res, 401, loginPage({ action: loginAction(), next, message: '用户名或密码错误', username: enteredUser }))
      return
    }
    attempts.delete(ip)
    const token = issueSession()
    redirect(res, 302, next, cookieValue(token, sessionMaxAgeSeconds))
  }

  async function handleHttp(req, res) {
    if (closed) {
      res.writeHead(503, responseHeaders({ 'content-type': 'text/plain; charset=utf-8', 'content-length': '0' }))
      res.end()
      return
    }
    if (requestHostname(req) !== publicHost) {
      sendText(res, 403, 'host not allowed')
      return
    }
    const rawUrl = req.url ?? '/'
    if (!rawUrl.startsWith('/') || rawUrl.startsWith('//')) {
      sendText(res, 400, 'bad request')
      return
    }
    const queryAt = rawUrl.indexOf('?')
    const rawPath = queryAt === -1 ? rawUrl : rawUrl.slice(0, queryAt)
    const search = queryAt === -1 ? '' : rawUrl.slice(queryAt)
    if (rawPath === base) {
      redirect(res, 308, publicPath + search)
      return
    }
    if (!rawPath.startsWith(publicPath)) {
      sendText(res, 404, 'not found')
      return
    }
    const internalPath = '/' + rawPath.slice(publicPath.length)
    const query = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search)
    if (internalPath === '/__frp_auth__/login') {
      await handleLogin(req, res, query)
      return
    }
    if (internalPath === '/__frp_auth__/logout') {
      if (req.method !== 'POST') {
        res.writeHead(405, responseHeaders({ allow: 'POST', 'content-length': '0' }))
        res.end()
        return
      }
      if (!sameOriginRequest(req)) {
        sendText(res, 403, 'cross-origin request rejected')
        return
      }
      const current = sessionOf(req)
      if (current !== undefined) {
        sessions.delete(current.hash)
        persist()
      }
      redirect(res, 302, loginAction(), cookieValue('', 0))
      return
    }
    if (internalPath === '/__frp_auth__' || internalPath.startsWith('/__frp_auth__/')) {
      sendText(res, 404, 'not found')
      return
    }
    if (sessionOf(req) === undefined) {
      if (wantsHtml(req, internalPath)) redirectToLogin(req, res)
      else sendJson(res, 401, { ok: false, error: 'unauthorized' })
      return
    }
    try {
      await options.credential.prepare()
    } catch {
      /* 由上游给出最终响应 */
    }
    if (closed) {
      sendText(res, 503, 'service unavailable')
      return
    }
    const internalUrl = internalPath + search
    let upstream
    try {
      upstream = requestFn({
        host: target.host,
        port: target.port,
        method: req.method,
        path: internalUrl,
        headers: stripAndRewriteHeaders(req, false, options.credential),
        setHost: false,
        agent: false,
        rejectUnauthorized: false,
      }, (upRes) => {
        const headers = { ...upRes.headers }
        if (typeof headers.location === 'string') {
          headers.location = rewriteLocation(headers.location, { publicPath, publicHost, targetOrigin })
        }
        if (Array.isArray(headers['set-cookie'])) {
          headers['set-cookie'] = headers['set-cookie'].map((item) => rewriteSetCookie(item, publicPath))
        } else if (typeof headers['set-cookie'] === 'string') {
          headers['set-cookie'] = rewriteSetCookie(headers['set-cookie'], publicPath)
        }
        res.writeHead(upRes.statusCode ?? 502, headers)
        upRes.on('error', () => res.destroy())
        upRes.pipe(res)
      })
      upstream.on('error', () => {
        if (!res.headersSent) sendText(res, 502, 'upstream unavailable')
        else res.destroy()
      })
      res.on('close', () => {
        if (!res.writableEnded) upstream.destroy()
      })
      req.on('error', () => upstream.destroy())
      req.pipe(upstream)
    } catch {
      if (!res.headersSent) sendText(res, 502, 'upstream unavailable')
      else res.destroy()
    }
  }

  function handleUpgrade(req, socket, head) {
    socket.on('error', () => { /* 客户端断开 */ })
    if (closed || requestHostname(req) !== publicHost) {
      try { socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n') } catch { /* 忽略 */ }
      socket.destroy()
      return
    }
    const rawUrl = req.url ?? '/'
    const queryAt = rawUrl.indexOf('?')
    const rawPath = queryAt === -1 ? rawUrl : rawUrl.slice(0, queryAt)
    if (!rawPath.startsWith(publicPath) || rawPath === base) {
      try { socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n') } catch { /* 忽略 */ }
      socket.destroy()
      return
    }
    const internalPath = '/' + rawPath.slice(publicPath.length)
    if (internalPath.startsWith('/__frp_auth__')) {
      try { socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n') } catch { /* 忽略 */ }
      socket.destroy()
      return
    }
    if (sessionOf(req) === undefined) {
      try { socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n') } catch { /* 忽略 */ }
      socket.destroy()
      return
    }
    const internalUrl = internalPath + (queryAt === -1 ? '' : rawUrl.slice(queryAt))
    void (async () => {
      try {
        await options.credential.prepare()
      } catch {
        /* 交给上游 */
      }
      if (closed) {
        socket.destroy()
        return
      }
      let upstream
      try {
        upstream = requestFn({
          host: target.host,
          port: target.port,
          method: req.method ?? 'GET',
          path: internalUrl,
          headers: stripAndRewriteHeaders(req, true, options.credential),
          setHost: false,
          agent: false,
          rejectUnauthorized: false,
        })
      } catch {
        socket.destroy()
        return
      }
      upstream.on('upgrade', (upRes, upSocket, upHead) => {
        if (closed) {
          socket.destroy()
          upSocket.destroy()
          return
        }
        sockets.add(upSocket)
        upSocket.on('close', () => sockets.delete(upSocket))
        let raw = `HTTP/1.1 ${upRes.statusCode} ${upRes.statusMessage ?? ''}\r\n`
        for (let i = 0; i + 1 < upRes.rawHeaders.length; i += 2) raw += `${upRes.rawHeaders[i]}: ${upRes.rawHeaders[i + 1]}\r\n`
        raw += '\r\n'
        socket.write(raw)
        if (upHead !== undefined && upHead.length > 0) socket.write(upHead)
        if (head !== undefined && head.length > 0) upSocket.write(head)
        upSocket.pipe(socket)
        socket.pipe(upSocket)
        const destroyBoth = () => {
          socket.destroy()
          upSocket.destroy()
        }
        upSocket.on('error', destroyBoth)
        socket.on('error', destroyBoth)
        upSocket.on('close', () => socket.destroy())
        socket.on('close', () => upSocket.destroy())
      })
      upstream.on('response', (upRes) => {
        let raw = `HTTP/1.1 ${upRes.statusCode} ${upRes.statusMessage ?? ''}\r\n`
        for (let i = 0; i + 1 < upRes.rawHeaders.length; i += 2) raw += `${upRes.rawHeaders[i]}: ${upRes.rawHeaders[i + 1]}\r\n`
        raw += '\r\n'
        try { socket.write(raw) } catch { /* 已断开 */ }
        upRes.on('error', () => socket.destroy())
        upRes.pipe(socket)
      })
      upstream.on('error', () => {
        try { socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n') } catch { /* 忽略 */ }
        socket.destroy()
      })
      socket.on('close', () => upstream.destroy())
      upstream.end()
    })()
  }

  const server = createServer((req, res) => { void handleHttp(req, res) })
  server.on('upgrade', (req, socket, head) => handleUpgrade(req, socket, head))
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  server.on('clientError', (_error, socket) => {
    try { socket.destroy() } catch { /* 忽略 */ }
  })
  const cleanupTimer = setInterval(() => {
    pruneSessions()
    const now = Date.now()
    for (const [ip] of attempts) {
      if (recentFailures(ip).every((time) => now - time >= LOGIN_WINDOW_MS)) attempts.delete(ip)
    }
  }, 10 * 60 * 1000)
  cleanupTimer.unref?.()

  return new Promise((resolve, reject) => {
    let settled = false
    server.once('error', (error) => {
      if (settled) return
      settled = true
      clearInterval(cleanupTimer)
      reject(error)
    })
    server.listen(requestedPort, host, () => {
      if (settled) return
      settled = true
      const actualPort = server.address()?.port ?? requestedPort
      log(`frp-access: 登录门户监听 http://${host}:${actualPort}${publicPath} -> ${targetOrigin}`)
      resolve({
        port: actualPort,
        host,
        publicPath,
        publicHost,
        close() {
          if (closed) return
          closed = true
          clearInterval(cleanupTimer)
          try { server.close() } catch { /* 已关闭 */ }
          try { server.closeAllConnections?.() } catch { /* 忽略 */ }
          for (const socket of [...sockets]) {
            try { socket.destroy() } catch { /* 忽略 */ }
          }
          sockets.clear()
        },
      })
    })
  })
}
