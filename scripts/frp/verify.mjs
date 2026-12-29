#!/usr/bin/env node
/**
 * 公网 frp 映射校验：配置默认关闭、scrypt 与 1 天 Cookie、登录限速、会话持久化与失效、
 * 前缀剥离 HTTP/WebSocket 代理、frpc 下载校验、配置生成与守护重启。
 *
 * 只依赖 Node 内置模块，不访问外网，不修改宿主机配置。
 */
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import { PassThrough } from 'node:stream'
import { gzipSync } from 'node:zlib'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizeConfig } from '../../lib/config.js'
import { buildFrpcConfig, createFrpAccess, FRP_AUTH_HEADER } from '../../lib/frp-access.js'
import { ensureFrpcBinary, extractFrpcArchive } from '../../lib/frp-binary.js'
import {
  hashPassword,
  SESSION_TTL_MS,
  SESSION_TTL_SECONDS,
  startLoginPortal,
  verifyPassword,
} from '../../lib/frp-portal.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const workDir = join(root, '.tmp', `frp-verify-${process.pid}`)
rmSync(workDir, { recursive: true, force: true })
mkdirSync(workDir, { recursive: true })

const failures = []
const check = (value, message) => {
  if (!value) failures.push(message)
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const sha256 = (data) => createHash('sha256').update(data).digest('hex')

async function waitFor(predicate, timeoutMs = 2000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return true
    await wait(10)
  }
  return predicate()
}

async function expectReject(promise, code, message) {
  try {
    await promise
    failures.push(message)
  } catch (error) {
    if (error?.code !== code) failures.push(`${message} (got ${error?.code ?? error?.message})`)
  }
}

function request({ port, method = 'GET', path = '/', headers = {}, body }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers, agent: false }, (res) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }))
    })
    req.on('error', reject)
    req.setTimeout(5000, () => req.destroy(new Error('http timeout')))
    if (body !== undefined) req.write(body)
    req.end()
  })
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve(server.address().port))
  })
}

function close(server) {
  try {
    server.closeAllConnections?.()
    server.close()
  } catch {
    /* 已关闭 */
  }
}

function wsUpgrade(port, path, cookie) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => {
      const lines = [
        `GET ${path} HTTP/1.1`,
        'Host: www.supermanman.top',
        'Connection: Upgrade',
        'Upgrade: websocket',
        'Sec-WebSocket-Version: 13',
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
      ]
      if (cookie !== undefined) lines.push('Cookie: ' + cookie)
      socket.write(lines.join('\r\n') + '\r\n\r\n')
    })
    let buffer = Buffer.alloc(0)
    let headerText = ''
    let upgraded = false
    const finish = (value) => {
      socket.destroy()
      resolve(value)
    }
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk])
      const text = buffer.toString('utf8')
      const at = text.indexOf('\r\n\r\n')
      if (at === -1) return
      if (!upgraded) {
        headerText = text.slice(0, at)
        if (headerText.startsWith('HTTP/1.1 101')) {
          upgraded = true
          socket.write('ping')
        } else {
          finish({ statusLine: headerText.split('\r\n')[0], body: '' })
        }
        return
      }
      if (text.slice(at + 4).includes('ping')) finish({ statusLine: headerText.split('\r\n')[0], body: 'ping' })
    })
    socket.on('error', reject)
    socket.setTimeout(4000, () => {
      socket.destroy()
      reject(new Error('websocket timeout'))
    })
  })
}

function makeTarGz(entries) {
  const blocks = []
  for (const [name, content] of Object.entries(entries)) {
    const data = Buffer.from(content)
    const header = Buffer.alloc(512)
    header.write(name, 0, 'utf8')
    header.write('0000755\0', 100, 'ascii')
    header.write('0000000\0', 108, 'ascii')
    header.write('0000000\0', 116, 'ascii')
    header.write(data.length.toString(8).padStart(11, '0') + '\0', 124, 'ascii')
    header.write('00000000000\0', 136, 'ascii')
    header.fill(0x20, 148, 156)
    header.write('0', 156, 'ascii')
    header.write('ustar\0', 257, 'ascii')
    blocks.push(header)
    blocks.push(data)
    const pad = (512 - (data.length % 512)) % 512
    if (pad > 0) blocks.push(Buffer.alloc(pad))
  }
  blocks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(blocks))
}

function makeZip(name, content) {
  const nameBuf = Buffer.from(name, 'utf8')
  const data = Buffer.from(content)
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0)
  local.writeUInt16LE(20, 4)
  local.writeUInt16LE(0, 8)
  local.writeUInt32LE(data.length, 18)
  local.writeUInt32LE(data.length, 22)
  local.writeUInt16LE(nameBuf.length, 26)
  const localPart = Buffer.concat([local, nameBuf, data])
  const central = Buffer.alloc(46)
  central.writeUInt32LE(0x02014b50, 0)
  central.writeUInt16LE(20, 4)
  central.writeUInt16LE(20, 6)
  central.writeUInt16LE(0, 10)
  central.writeUInt32LE(data.length, 20)
  central.writeUInt32LE(data.length, 24)
  central.writeUInt16LE(nameBuf.length, 28)
  central.writeUInt32LE(0, 42)
  const centralPart = Buffer.concat([central, nameBuf])
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(1, 8)
  eocd.writeUInt16LE(1, 10)
  eocd.writeUInt32LE(centralPart.length, 12)
  eocd.writeUInt32LE(localPart.length, 16)
  return Buffer.concat([localPart, centralPart, eocd])
}

async function testConfigAndCrypto() {
  const defaults = normalizeConfig({})
  check(defaults.features.frpAccess === false, 'frpAccess 默认关闭')
  check(defaults.frpAccess.serverPort === 443 && defaults.frpAccess.name === '', 'frpAccess 默认端口与空实例名')
  check(normalizeConfig({ features: { frpAccess: true } }).features.frpAccess === true, 'frpAccess 显式开启')
  check(normalizeConfig({ features: { frpAccess: 'yes' } }).features.frpAccess === false, '非法 frpAccess 回落关闭')
  check(normalizeConfig({ frpAccess: { name: 'Office' } }).frpAccess.name === 'office', '实例名归一化为小写')
  check(normalizeConfig({ frpAccess: { name: '/dsh/office/' } }).frpAccess.name === 'office', '实例名兼容 /dsh/name/ 写法')
  check(normalizeConfig({ frpAccess: { publicPath: '/dsh/office/' } }).frpAccess.name === 'office', '旧 publicPath 配置迁移到实例名')
  check(normalizeConfig({ frpAccess: { name: '/../etc' } }).frpAccess.name === '', '实例名拒绝上级目录')
  check(normalizeConfig({ frpAccess: { name: 'bad name' } }).frpAccess.name === '', '实例名拒绝空格')
  check(normalizeConfig({ frpAccess: { serverPort: 0 } }).frpAccess.serverPort === 443, '非法端口回落 443')
  check(normalizeConfig({ frpAccess: { publicHost: 'WWW.Supermanman.top.' } }).frpAccess.publicHost === 'www.supermanman.top', '公网域名归一化')

  check(SESSION_TTL_MS === 24 * 60 * 60 * 1000 && SESSION_TTL_SECONDS === 86400, '会话有效期为 1 天')
  const hashed = hashPassword('correct horse battery staple')
  check(/^[a-f0-9]{32}\$[a-f0-9]{128}$/.test(hashed), 'scrypt 记录格式 salt$hash')
  check(verifyPassword('correct horse battery staple', hashed) === true, 'scrypt 正确密码通过')
  check(verifyPassword('wrong password', hashed) === false, 'scrypt 错误密码拒绝')
  check(verifyPassword('x', 'broken') === false && verifyPassword('x', '') === false, 'scrypt 非法记录拒绝')
  check(hashPassword('same password') !== hashPassword('same password'), 'scrypt 每次使用新盐')
  check(!hashed.includes('correct horse'), 'scrypt 记录不含明文')

  const config = normalizeConfig({
    frpAccess: {
      serverAddr: 'www.supermanman.top',
      serverPort: 443,
      publicHost: 'www.supermanman.top',
      name: 'office',
      caFile: '/certs/ca.pem',
      certFile: '/certs/client.crt',
      keyFile: '/certs/client.key',
    },
  }).frpAccess
  const toml = buildFrpcConfig({ config, credentials: { token: 'token-value' }, localPort: 43210, proxyName: 'dsh-test' })
  check(toml.includes('transport.protocol = "wss"'), 'frpc 使用 WSS')
  check(toml.includes('transport.tls.useSystemCa = true'), 'frpc 校验系统 CA')
  check(toml.includes('transport.tls.trustedCaFile = "/certs/ca.pem"'), 'frpc 支持自定义 CA')
  check(toml.includes('transport.tls.certFile = "/certs/client.crt"') && toml.includes('transport.tls.keyFile = "/certs/client.key"'), 'frpc 支持客户端证书')
  check(toml.includes('transport.tls.serverName = "www.supermanman.top"'), 'frpc SNI 使用服务地址')
  check(toml.includes('auth.token = "token-value"'), 'frpc token 写入配置')
  check(toml.includes('localPort = 43210'), 'frpc 指向本机门户端口')
  check(toml.includes('customDomains = ["www.supermanman.top"]'), 'frpc 绑定公网域名')
  check(toml.includes('locations = ["/dsh/office"]'), 'frpc 注册入口路径前缀')
  check(toml.includes('name = "dsh-test"'), 'frpc 代理名称可配置')
}

async function testArchiveAndBinary() {
  const binaryContent = 'fake-frpc-binary-0123456789'
  const tar = makeTarGz({ 'frp_0.72.1_linux_amd64/frpc': binaryContent, 'frp_0.72.1_linux_amd64/LICENSE': 'MIT' })
  check(extractFrpcArchive(tar, 'linux_amd64.tar.gz', 'frpc').toString('utf8') === binaryContent, 'tar.gz 解出 frpc')
  const zip = makeZip('frp_0.72.1_windows_amd64/frpc.exe', binaryContent)
  check(extractFrpcArchive(zip, 'windows_amd64.zip', 'frpc.exe').toString('utf8') === binaryContent, 'zip 解出 frpc.exe')

  const cacheDir = join(workDir, 'bin-cache')
  let downloads = 0
  let lastUrl = ''
  const release = { 'linux-x64': { asset: 'linux_amd64.tar.gz', binary: 'frpc', sha256: sha256(tar) } }
  const download = async (url) => {
    downloads += 1
    lastUrl = url
    return tar
  }
  const first = await ensureFrpcBinary({ cacheDir, platform: 'linux', arch: 'x64', releases: release, mirror: 'https://mirror.example/', download })
  check(first.source === 'downloaded' && readFileSync(first.path, 'utf8') === binaryContent, '首次下载并缓存 frpc')
  check(lastUrl === 'https://mirror.example/https://github.com/fatedier/frp/releases/download/v0.72.1/frp_0.72.1_linux_amd64.tar.gz', '优先使用镜像站下载')
  const second = await ensureFrpcBinary({ cacheDir, platform: 'linux', arch: 'x64', releases: release, mirror: 'https://mirror.example/', download })
  check(second.source === 'cache' && downloads === 1, '已校验缓存不重复下载')
  writeFileSync(first.path, 'tampered')
  await ensureFrpcBinary({ cacheDir, platform: 'linux', arch: 'x64', releases: release, mirror: 'https://mirror.example/', download })
  check(downloads === 2, '缓存校验失败时重新下载')

  await expectReject(
    ensureFrpcBinary({
      cacheDir: join(workDir, 'bin-bad'),
      platform: 'linux',
      arch: 'x64',
      releases: release,
      mirror: 'https://mirror.example/',
      download: async () => Buffer.from('not-the-same'),
    }),
    'FRPC_CHECKSUM_MISMATCH',
    '下载内容 SHA-256 不符时拒绝',
  )
  await expectReject(
    ensureFrpcBinary({ cacheDir, configuredPath: join(workDir, 'missing-frpc') }),
    'FRPC_NOT_FOUND',
    '本地 frpc 路径不存在时拒绝',
  )
}

async function testPortal() {
  const captured = []
  const capturedUpgrades = []
  const upstream = http.createServer((req, res) => {
    captured.push({ url: req.url, headers: req.headers })
    if (req.url === '/redirect') {
      res.writeHead(302, { location: '/after', 'set-cookie': ['dsh_up=1; Path=/; HttpOnly', 'dsh_up2=2; Path=/; Secure; HttpOnly'] })
      res.end()
      return
    }
    res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': ['dsh_up=1; Path=/; HttpOnly'] })
    res.end(JSON.stringify({ ok: true, url: req.url, headers: req.headers }))
  })
  upstream.on('upgrade', (req, socket) => {
    capturedUpgrades.push({ url: req.url, headers: req.headers })
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n')
    socket.on('data', (chunk) => socket.write(chunk))
    socket.on('error', () => {})
  })
  const upstreamPort = await listen(upstream)
  const target = { host: '127.0.0.1', port: upstreamPort, protocol: 'http:' }
  const credential = {
    prepare: async () => {},
    attach: (headers) => { headers[FRP_AUTH_HEADER] = 'portal-secret' },
  }
  const publicHost = 'www.supermanman.top'
  const publicPath = '/dsh/office/'
  const username = 'alice'
  const password = 's3cret-pass-word'
  const passwordHash = hashPassword(password)
  const sessionFile = join(workDir, 'portal-sessions.json')
  const baseOptions = {
    target,
    publicHost,
    publicPath,
    username,
    passwordHash,
    sessionFile,
    credential,
    secureCookie: true,
    log: () => {},
  }
  const hostHeaders = { host: publicHost }
  const htmlHeaders = { host: publicHost, accept: 'text/html' }
  const apiHeaders = { host: publicHost, accept: 'application/json' }
  const portal = await startLoginPortal({ ...baseOptions, loginLimit: 10 })

  const wrongHost = await request({ port: portal.port, headers: { host: 'evil.example', accept: 'text/html' } })
  check(wrongHost.status === 403, '门户拒绝未知 Host')
  const bare = await request({ port: portal.port, path: '/dsh/office', headers: htmlHeaders })
  check(bare.status === 308 && bare.headers.location === '/dsh/office/', '入口缺少尾斜杠时 308 补全')
  const unauthHtml = await request({ port: portal.port, path: '/dsh/office/', headers: htmlHeaders })
  check(unauthHtml.status === 302 && String(unauthHtml.headers.location).startsWith('/dsh/office/__frp_auth__/login?next='), '未登录页面跳转登录页')
  check(unauthHtml.headers['www-authenticate'] === undefined, '不发送 Basic Auth 挑战')
  const unauthApi = await request({ port: portal.port, path: '/dsh/office/api/state', headers: apiHeaders })
  check(unauthApi.status === 401 && JSON.parse(unauthApi.body).error === 'unauthorized', '未登录接口返回 401 JSON')
  const loginGet = await request({ port: portal.port, path: '/dsh/office/__frp_auth__/login', headers: htmlHeaders })
  check(loginGet.status === 200 && loginGet.body.includes('<form method="post" action="/dsh/office/__frp_auth__/login">'), '登录页为内联表单')
  check(!/https?:\/\//.test(loginGet.body), '登录页零外部资源依赖')
  check(loginGet.body.includes('登录状态保留 1 天'), '登录页提示 1 天过期')
  check(String(loginGet.headers['content-security-policy']).includes("default-src 'none'"), '登录页带 CSP')

  const wrongOrigin = await request({
    port: portal.port,
    method: 'POST',
    path: '/dsh/office/__frp_auth__/login',
    headers: { ...htmlHeaders, 'content-type': 'application/x-www-form-urlencoded', origin: 'https://evil.example', 'x-forwarded-for': '203.0.113.5' },
    body: new URLSearchParams({ user: username, pass: password }).toString(),
  })
  check(wrongOrigin.status === 403, '跨源登录被拒绝')
  const nullOrigin = await request({
    port: portal.port,
    method: 'POST',
    path: '/dsh/office/__frp_auth__/login',
    headers: {
      ...htmlHeaders,
      'content-type': 'application/x-www-form-urlencoded',
      origin: 'null',
      'sec-fetch-site': 'same-origin',
      'x-forwarded-for': '203.0.113.6',
    },
    body: new URLSearchParams({ user: username, pass: 'wrong-password' }).toString(),
  })
  check(nullOrigin.status === 401, '同源表单的 Origin:null 进入密码校验')
  const nullCrossSite = await request({
    port: portal.port,
    method: 'POST',
    path: '/dsh/office/__frp_auth__/login',
    headers: {
      ...htmlHeaders,
      'content-type': 'application/x-www-form-urlencoded',
      origin: 'null',
      'sec-fetch-site': 'cross-site',
      'x-forwarded-for': '203.0.113.7',
    },
    body: new URLSearchParams({ user: username, pass: password }).toString(),
  })
  check(nullCrossSite.status === 403, '跨源 Origin:null 仍被拒绝')
  const wrongPass = await request({
    port: portal.port,
    method: 'POST',
    path: '/dsh/office/__frp_auth__/login',
    headers: { ...htmlHeaders, 'content-type': 'application/x-www-form-urlencoded', origin: 'https://' + publicHost, 'x-forwarded-for': '203.0.113.5' },
    body: new URLSearchParams({ user: username, pass: 'wrong-password', next: '/dsh/office/next' }).toString(),
  })
  check(wrongPass.status === 401 && wrongPass.body.includes('用户名或密码错误'), '错误密码返回 401')
  const login = await request({
    port: portal.port,
    method: 'POST',
    path: '/dsh/office/__frp_auth__/login',
    headers: { ...htmlHeaders, 'content-type': 'application/x-www-form-urlencoded', origin: 'https://' + publicHost, 'x-forwarded-for': '203.0.113.5' },
    body: new URLSearchParams({ user: username, pass: password, next: '/dsh/office/next?x=1' }).toString(),
  })
  const setCookie = Array.isArray(login.headers['set-cookie']) ? login.headers['set-cookie'][0] : ''
  const cookiePair = setCookie.split(';')[0]
  const cookieToken = cookiePair.split('=')[1]
  check(login.status === 302 && login.headers.location === '/dsh/office/next?x=1', '正确凭据跳回原路径')
  check(setCookie.includes('Max-Age=86400'), 'Cookie 有效期为 1 天')
  check(setCookie.includes('HttpOnly') && setCookie.includes('SameSite=Lax') && setCookie.includes('Secure'), 'Cookie 为 HttpOnly + Secure + SameSite=Lax')
  check(setCookie.includes('Path=/dsh/office/'), 'Cookie 作用域限定入口路径')
  check(typeof cookieToken === 'string' && cookieToken.length >= 32, '会话 token 足够随机')
  portal.close()

  const portal2 = await startLoginPortal({ ...baseOptions, loginLimit: 10 })
  const proxied = await request({
    port: portal2.port,
    path: '/dsh/office/hello?x=1',
    headers: {
      ...apiHeaders,
      origin: 'https://' + publicHost,
      referer: 'https://' + publicHost + '/dsh/office/page',
      cookie: `${cookiePair}; keep=1`,
    },
  })
  const seen = captured.at(-1)
  check(proxied.status === 200 && JSON.parse(proxied.body).url === '/hello?x=1', '会话持久化且前缀被剥离')
  check(seen !== undefined && seen.headers.host === `127.0.0.1:${upstreamPort}`, '转发时 Host 改写为回环')
  check(seen !== undefined && seen.headers.origin === `http://127.0.0.1:${upstreamPort}`, '转发时 Origin 改写为回环')
  check(seen !== undefined && seen.headers.referer === `http://127.0.0.1:${upstreamPort}/page`, '转发时 Referer 改写为回环')
  check(seen !== undefined && seen.headers[FRP_AUTH_HEADER] === 'portal-secret', '转发时附带连接凭据')
  check(seen !== undefined && seen.headers.cookie === 'keep=1', '门户会话 Cookie 不转发给 DSH')
  const upstreamCookie = Array.isArray(proxied.headers['set-cookie']) ? proxied.headers['set-cookie'][0] : ''
  check(upstreamCookie.includes('Path=/dsh/office/'), '上游 Cookie 作用域改写为入口路径')
  const redirected = await request({ port: portal2.port, path: '/dsh/office/redirect', headers: { ...apiHeaders, cookie: cookiePair } })
  check(redirected.status === 302 && redirected.headers.location === '/dsh/office/after', '上游重定向补全入口前缀')
  const redirectedCookies = Array.isArray(redirected.headers['set-cookie']) ? redirected.headers['set-cookie'] : []
  check(redirectedCookies.every((item) => item.includes('Path=/dsh/office/')), '重定向响应中的 Cookie 路径同步改写')

  const unauthWs = await wsUpgrade(portal2.port, '/dsh/office/ws', undefined)
  check(unauthWs.statusLine.startsWith('HTTP/1.1 401'), '未登录 WebSocket 握手返回 401')
  const ws = await wsUpgrade(portal2.port, '/dsh/office/ws', cookiePair)
  check(ws.statusLine.startsWith('HTTP/1.1 101') && ws.body === 'ping', '已登录 WebSocket 正常转发')
  const upgradeSeen = capturedUpgrades.at(-1)
  check(upgradeSeen !== undefined && upgradeSeen.url === '/ws', 'WebSocket 路径剥离前缀')
  check(upgradeSeen !== undefined && upgradeSeen.headers[FRP_AUTH_HEADER] === 'portal-secret', 'WebSocket 附带连接凭据')
  check(upgradeSeen !== undefined && !String(upgradeSeen.headers.cookie ?? '').includes('dsh_frp_session='), 'WebSocket 不转发门户会话 Cookie')

  const logout = await request({
    port: portal2.port,
    method: 'POST',
    path: '/dsh/office/__frp_auth__/logout',
    headers: { ...htmlHeaders, origin: 'https://' + publicHost, cookie: cookiePair },
  })
  check(logout.status === 302 && String(logout.headers['set-cookie'] ?? '').includes('Max-Age=0'), '退出登录清除 Cookie')
  const afterLogout = await request({ port: portal2.port, path: '/dsh/office/api/state', headers: { ...apiHeaders, cookie: cookiePair } })
  check(afterLogout.status === 401, '退出后会话失效')
  const relogin = await request({
    port: portal2.port,
    method: 'POST',
    path: '/dsh/office/__frp_auth__/login',
    headers: { ...htmlHeaders, 'content-type': 'application/x-www-form-urlencoded', origin: 'https://' + publicHost, 'x-forwarded-for': '203.0.113.5' },
    body: new URLSearchParams({ user: username, pass: password }).toString(),
  })
  const cookie2 = (Array.isArray(relogin.headers['set-cookie']) ? relogin.headers['set-cookie'][0] : '').split(';')[0]
  portal2.close()

  const portalChanged = await startLoginPortal({ ...baseOptions, passwordHash: hashPassword('another-password-1') })
  const oldCookie = await request({ port: portalChanged.port, path: '/dsh/office/api/state', headers: { ...apiHeaders, cookie: cookie2 } })
  check(oldCookie.status === 401, '修改密码后旧会话失效')
  portalChanged.close()

  const portalRate = await startLoginPortal({ ...baseOptions, sessionFile: join(workDir, 'portal-rate-sessions.json'), loginLimit: 2 })
  for (let i = 0; i < 2; i += 1) {
    await request({
      port: portalRate.port,
      method: 'POST',
      path: '/dsh/office/__frp_auth__/login',
      headers: { ...htmlHeaders, 'content-type': 'application/x-www-form-urlencoded', origin: 'https://' + publicHost, 'x-forwarded-for': '198.51.100.9' },
      body: new URLSearchParams({ user: username, pass: 'bad-password' }).toString(),
    })
  }
  const limited = await request({
    port: portalRate.port,
    method: 'POST',
    path: '/dsh/office/__frp_auth__/login',
    headers: { ...htmlHeaders, 'content-type': 'application/x-www-form-urlencoded', origin: 'https://' + publicHost, 'x-forwarded-for': '198.51.100.9' },
    body: new URLSearchParams({ user: username, pass: password }).toString(),
  })
  check(limited.status === 429, '同一来源连续失败触发登录限速')
  portalRate.close()

  const portalTtl = await startLoginPortal({
    ...baseOptions,
    sessionFile: join(workDir, 'portal-ttl-sessions.json'),
    sessionTtlMs: 60,
  })
  const shortLogin = await request({
    port: portalTtl.port,
    method: 'POST',
    path: '/dsh/office/__frp_auth__/login',
    headers: { ...htmlHeaders, 'content-type': 'application/x-www-form-urlencoded', origin: 'https://' + publicHost },
    body: new URLSearchParams({ user: username, pass: password }).toString(),
  })
  const shortCookie = (Array.isArray(shortLogin.headers['set-cookie']) ? shortLogin.headers['set-cookie'][0] : '').split(';')[0]
  await wait(120)
  const expired = await request({ port: portalTtl.port, path: '/dsh/office/api/state', headers: { ...apiHeaders, cookie: shortCookie } })
  check(expired.status === 401, '会话到达有效期后失效')
  portalTtl.close()
  close(upstream)
}

async function testController() {
  const dataDir = join(workDir, 'controller')
  const children = []
  const portals = []
  let spawnCount = 0
  const fakeSpawn = (_path, _args, _options) => {
    const child = new EventEmitter()
    child.pid = 9000 + spawnCount
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.killed = false
    child.kill = () => { child.killed = true }
    spawnCount += 1
    children.push(child)
    return child
  }
  const fakePortalFactory = async (options) => {
    const portal = { options, port: 45000 + portals.length, closed: false, close() { this.closed = true } }
    portals.push(portal)
    return portal
  }
  const fakeEnsureBinary = async () => ({ path: 'C:/fake/frpc.exe', version: '0.72.1', source: 'cache' })
  const fakeCredential = { prepare: async () => {}, attach: () => {} }
  const access = createFrpAccess({}, {
    dataDir,
    credential: fakeCredential,
    getTarget: () => ({ host: '127.0.0.1', port: 3080, protocol: 'http:' }),
    spawn: fakeSpawn,
    portalFactory: fakePortalFactory,
    ensureBinary: fakeEnsureBinary,
    respawnMs: 20,
    retryMs: 30,
    log: () => {},
  })
  check(access.status().enabled === false && access.status().state === 'disabled', '控制器初始关闭')
  access.update({ features: { frpAccess: true } })
  await wait(20)
  check(spawnCount === 0 && portals.length === 0, '缺少配置时不会启动门户与 frpc')
  const waiting = access.status()
  check(waiting.state === 'waiting' && waiting.missing.includes('serverAddr') && waiting.missing.includes('publicHost') && waiting.missing.includes('name') && waiting.missing.includes('token') && waiting.missing.includes('login'), '缺少配置时列出缺失项')

  const saved = access.saveCredentials({ username: 'alice', password: 'correct-password', token: 'token-value' })
  check(saved.loginConfigured === true && saved.tokenConfigured === true && saved.username === 'alice', '保存登录凭据与 token')
  const statusText = JSON.stringify(saved)
  check(!statusText.includes('token-value') && !statusText.includes('correct-password') && !statusText.includes('passwordHash'), '状态接口不泄露 token、密码或哈希')
  const credFile = readFileSync(join(dataDir, 'frp-credentials.json'), 'utf8')
  check(credFile.includes('passwordHash') && !credFile.includes('correct-password'), '凭据文件只保存 scrypt 哈希')
  for (const [input, code] of [
    [{ username: '' }, 'invalid-username'],
    [{ password: 'short' }, 'invalid-password'],
    [{ token: 'has space' }, 'invalid-token'],
  ]) {
    try {
      access.saveCredentials(input)
      failures.push(`凭据校验应拒绝 ${code}`)
    } catch (error) {
      check(error?.code === code, `凭据校验错误码 ${code}`)
    }
  }

  access.update({
    features: { frpAccess: true },
    frpAccess: {
      serverAddr: 'www.supermanman.top',
      serverPort: 443,
      publicHost: 'www.supermanman.top',
      name: 'office',
    },
  })
  check(await waitFor(() => spawnCount === 1 && portals.length === 1), '配置完整后启动门户与 frpc')
  const toml = readFileSync(join(dataDir, 'frpc.toml'), 'utf8')
  check(toml.includes('locations = ["/dsh/office"]') && toml.includes('localPort = 45000') && toml.includes('auth.token = "token-value"'), '写入 frpc.toml')
  check(portals[0].options.publicPath === '/dsh/office/' && portals[0].options.username === 'alice', '门户使用配置的入口与登录用户')
  check(children[0].stdout.listenerCount('data') > 0, '控制器监听 frpc 输出')
  children[0].stdout.write('2026-12-29 00:00:00.000 [I] [client/service.go:389] login to server success, get run id [abc]\n')
  children[0].stdout.write('2026-12-29 00:00:00.001 [I] [client/control.go:174] [abc] [dsh] start proxy success\n')
  await wait(20)
  check(access.status().connected === true && access.status().state === 'connected', 'frpc 输出成功后状态为已连接')

  children[0].emit('exit', 1, null)
  await wait(5)
  check(access.status().connected === false && access.status().state === 'reconnecting', 'frpc 退出后进入重连状态')
  check(await waitFor(() => spawnCount === 2), 'frpc 退出后自动重启')
  check(portals.length === 1 && portals[0].closed === false, 'frpc 重启不重建登录门户')
  children[1].stdout.write('login to server success, get run id [def]\nstart proxy success\n')
  await wait(20)
  check(access.status().connected === true, '重启后重新进入已连接')

  const oldPortal = portals[0]
  access.saveCredentials({ password: 'brand-new-password' })
  check(await waitFor(() => portals.length === 2 && spawnCount === 3), '修改密码后重建门户与 frpc')
  check(oldPortal.closed === true && children[1].killed === true, '重建时关闭旧门户与旧 frpc')
  check(portals[1].options.passwordHash !== portals[0].options.passwordHash, '新门户使用新密码哈希')
  access.update({ features: { frpAccess: false } })
  await wait(20)
  check(access.status().enabled === false && access.status().state === 'disabled', '关闭开关后停止映射')
  check(portals[1].closed === true && children[2].killed === true, '关闭开关关闭门户与 frpc')
  const spawnedAfterStop = spawnCount
  await wait(60)
  check(spawnCount === spawnedAfterStop, '关闭后不再自动重启')
  access.dispose()

  let attempts = 0
  const retryDir = join(workDir, 'controller-retry')
  const retryAccess = createFrpAccess({}, {
    dataDir: retryDir,
    credential: fakeCredential,
    getTarget: () => ({ host: '127.0.0.1', port: 3080, protocol: 'http:' }),
    spawn: fakeSpawn,
    portalFactory: fakePortalFactory,
    ensureBinary: async () => {
      attempts += 1
      if (attempts === 1) throw Object.assign(new Error('offline'), { code: 'FRPC_DOWNLOAD_FAILED' })
      return { path: 'C:/fake/frpc.exe', version: '0.72.1' }
    },
    retryMs: 25,
    log: () => {},
  })
  retryAccess.saveCredentials({ username: 'alice', password: 'correct-password', token: 'token-value' })
  retryAccess.update({
    features: { frpAccess: true },
    frpAccess: { serverAddr: 'www.supermanman.top', serverPort: 443, publicHost: 'www.supermanman.top', name: 'retry' },
  })
  await wait(10)
  check(retryAccess.status().state === 'error' && retryAccess.status().lastError === 'FRPC_DOWNLOAD_FAILED', '下载失败进入错误状态')
  check(await waitFor(() => attempts >= 2), '下载失败后自动重试')
  await wait(10)
  check(retryAccess.status().state === 'connecting' || retryAccess.status().state === 'connected', '重试成功后恢复启动')
  retryAccess.dispose()
}

async function main() {
  await testConfigAndCrypto()
  await testArchiveAndBinary()
  await testPortal()
  await testController()
  if (failures.length > 0) {
    for (const item of failures) console.error('FAIL ' + item)
    rmSync(workDir, { recursive: true, force: true })
    process.exit(1)
  }
  rmSync(workDir, { recursive: true, force: true })
  console.log('frp verified: config, scrypt, 24h cookie session, portal http/ws, binary checksum, supervisor reconnect')
}

main().catch((error) => {
  console.error(error)
  rmSync(workDir, { recursive: true, force: true })
  process.exit(1)
})
