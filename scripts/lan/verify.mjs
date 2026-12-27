#!/usr/bin/env node
/**
 * 内网访问校验：配置默认值、局域网地址选择、Host/Origin/子网围栏、HTML 兼容注入、
 * mDNS / LLMNR 报文与实时应答、HTTP/WebSocket 代理端到端、0.3.x Provider 与 0.2.x Cookie 适配。
 *
 * 只依赖 Node 内置模块，不访问外网，不修改宿主机配置。
 */
import http from 'node:http'
import net from 'node:net'
import { createSocket } from 'node:dgram'
import {
  LAN_AUTH_HEADER,
  collectLanAddresses,
  createLanAccess,
  createLanProxy,
  injectLanCompat,
  isAllowedLanRequest,
  isSameSubnetAddress,
  lanHostnames,
  lanLlmnrNames,
  lanMdnsNames,
  normalizeHostAuthority,
} from '../../lib/lan-access.js'
import { buildDnsResponse, createLlmnrResponder, createMdnsResponder, encodeDnsName, parseDnsQuery } from '../../lib/lan-dns.js'
import { normalizeConfig } from '../../lib/config.js'

const failures = []
const check = (value, message) => {
  if (!value) failures.push(message)
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function freeTcpPort() {
  const server = net.createServer()
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const port = server.address().port
  await new Promise((resolve) => server.close(resolve))
  return port
}

async function freeUdpPort() {
  const socket = createSocket('udp4')
  await new Promise((resolve, reject) => {
    socket.once('error', reject)
    socket.bind(0, '127.0.0.1', resolve)
  })
  const port = socket.address().port
  await new Promise((resolve) => socket.close(resolve))
  return port
}

function listenHttp(server, port = 0) {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => resolve(server.address().port))
  })
}

function closeHttp(server) {
  try {
    server.closeAllConnections?.()
    server.close()
  } catch {
    /* 已关闭 */
  }
  return Promise.resolve()
}

function httpRequest({ port, path = '/', method = 'GET', headers = {}, body }) {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port, path, method, headers, agent: false }, (response) => {
      const chunks = []
      response.on('data', (chunk) => chunks.push(chunk))
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks).toString('utf8') }))
    })
    request.on('error', reject)
    request.setTimeout(5000, () => {
      request.destroy(new Error('http timeout'))
    })
    if (body !== undefined) request.write(body)
    request.end()
  })
}

function dnsQueryPacket(name, type = 1, id = Math.floor(Math.random() * 0xffff)) {
  const header = Buffer.alloc(12)
  header.writeUInt16BE(id, 0)
  header.writeUInt16BE(1, 4)
  const tail = Buffer.alloc(4)
  tail.writeUInt16BE(type, 0)
  tail.writeUInt16BE(1, 2)
  return { id, packet: Buffer.concat([header, encodeDnsName(name), tail]) }
}

function dnsQueryAndWait({ port, name, type = 1, timeoutMs = 2000 }) {
  return new Promise((resolve) => {
    const { id, packet } = dnsQueryPacket(name, type)
    const socket = createSocket({ type: 'udp4', reuseAddr: true })
    let settled = false
    const done = (value) => {
      if (settled) return
      settled = true
      try {
        socket.close()
      } catch {
        /* 忽略 */
      }
      resolve(value)
    }
    socket.on('error', () => done(undefined))
    socket.on('message', (message) => {
      if (message.length < 12 || message.readUInt16BE(0) !== id) return
      done(message)
    })
    socket.bind(0, '127.0.0.1', () => {
      socket.send(packet, port, '127.0.0.1', () => {})
      setTimeout(() => done(undefined), timeoutMs)
    })
  })
}

function hasIpv4(packet, ip) {
  if (packet === undefined) return false
  const bytes = Buffer.from(ip.split('.').map(Number))
  return packet.indexOf(bytes) !== -1
}

async function testConfigAndFences() {
  // ---------- config ----------
  const defaults = normalizeConfig({})
  check(defaults.features.lanAccess === true, 'lanAccess 默认开启')
  check(normalizeConfig({ features: { lanAccess: false } }).features.lanAccess === false, '显式关闭 lanAccess 保留')
  check(normalizeConfig({ features: { lanAccess: 'no' } }).features.lanAccess === true, '非法 lanAccess 回落默认开')
  check(defaults.lanAccess.port === 8787, '内网访问端口默认 8787')
  check(normalizeConfig({ lanAccess: { port: 9123 } }).lanAccess.port === 9123, '自定义端口保留')
  check(normalizeConfig({ lanAccess: { port: 0 } }).lanAccess.port === 0, '端口 0 表示随机并保留')
  check(normalizeConfig({ lanAccess: { port: '0' } }).lanAccess.port === 0, '字符串 0 端口可归一化')
  check(normalizeConfig({ lanAccess: { port: 70000 } }).lanAccess.port === 8787, '越界端口回落 8787')
  check(normalizeConfig({ lanAccess: { port: -1 } }).lanAccess.port === 8787, '负端口回落 8787')
  check(normalizeConfig({ lanAccess: { port: 'abc' } }).lanAccess.port === 8787, '非法端口回落 8787')
  check(normalizeConfig({ lanAccess: 'x' }).lanAccess.port === 8787, '非法 lanAccess 对象回落默认端口')

  // ---------- LAN address selection ----------
  const picked = collectLanAddresses({
    WLAN: [
      { address: '192.168.1.20', family: 'IPv4', internal: false, netmask: '255.255.255.0' },
      { address: '8.8.8.8', family: 'IPv4', internal: false, netmask: '255.0.0.0' },
    ],
    'VMware Network Adapter VMnet8': [{ address: '192.168.56.1', family: 'IPv4', internal: false, netmask: '255.255.255.0' }],
    Loopback: [{ address: '127.0.0.1', family: 'IPv4', internal: true, netmask: '255.0.0.0' }],
    tailscale0: [{ address: '100.100.1.2', family: 'IPv4', internal: false, netmask: '255.192.0.0' }],
  })
  check(picked.length === 2 && picked[0].address === '192.168.1.20' && picked[0].netmask === '255.255.255.0', '优先物理网卡、带掩码、排除虚拟/VPN/回环')
  const virtualOnly = collectLanAddresses({
    'VMware Network Adapter VMnet8': [{ address: '192.168.56.1', family: 'IPv4', internal: false, netmask: '255.255.255.0' }],
  })
  check(virtualOnly.length === 1 && virtualOnly[0].address === '192.168.56.1', '没有物理网卡地址时回退虚拟网卡')
  const none = collectLanAddresses({
    WLAN: [
      { address: '169.254.1.2', family: 'IPv4', internal: false, netmask: '255.255.0.0' },
      { address: '100.64.0.1', family: 'IPv4', internal: false, netmask: '255.255.255.0' },
    ],
  })
  check(none.length === 0, '排除链路本地与 100.64/10')

  // ---------- hostname helpers ----------
  check(JSON.stringify(lanHostnames('My-PC')) === JSON.stringify(['my-pc.local', 'my-pc']), '主机名展示顺序：.local 再裸名')
  check(lanHostnames('host.lab').includes('host.lab') && lanHostnames('host.lab').includes('host.local'), 'FQDN 主机名同时支持完整名与短名 .local')
  check(JSON.stringify(lanMdnsNames('My-PC')) === JSON.stringify(['my-pc.local']), 'mDNS 名为短名 .local')
  check(JSON.stringify(lanLlmnrNames('host.lab')) === JSON.stringify(['host']), 'LLMNR 只发单标签主机名')

  // ---------- authority + fence ----------
  const parsed = normalizeHostAuthority('My-PC.local:3080')
  check(parsed !== undefined && parsed.hostname === 'my-pc.local' && parsed.host === 'my-pc.local:3080', 'Host/authority 归一化')
  check(normalizeHostAuthority('evil.example/path') === undefined, '带路径的 authority 拒绝')
  check(normalizeHostAuthority('user@my-pc') === undefined, '带用户信息的 authority 拒绝')
  const allowed = new Set(['my-pc.local', 'my-pc', '192.168.1.20'])
  check(isAllowedLanRequest({ host: 'My-PC.local:3080' }, allowed) === true, '机器名 .local 允许')
  check(isAllowedLanRequest({ host: 'my-pc:3080' }, allowed) === true, '裸机器名允许')
  check(isAllowedLanRequest({ host: '192.168.1.20:3080' }, allowed) === true, '局域网 IP 允许')
  check(isAllowedLanRequest({ host: 'evil.example:3080' }, allowed) === false, '未知 Host 拒绝（防 DNS rebinding）')
  check(isAllowedLanRequest({ host: 'my-pc.local:3080', origin: 'http://my-pc.local:3080' }, allowed) === true, '同源 Origin 允许')
  check(isAllowedLanRequest({ host: 'my-pc.local:3080', origin: 'http://evil.example:3080' }, allowed) === false, '跨源 Origin 拒绝')
  check(isAllowedLanRequest({ host: 'my-pc.local:3080', origin: 'null' }, allowed) === false, 'null Origin 拒绝')
  check(isAllowedLanRequest({ host: 'my-pc.local:3080', secFetchSite: 'cross-site' }, allowed) === false, 'Sec-Fetch-Site cross-site 拒绝')

  // ---------- subnet ----------
  check(isSameSubnetAddress('192.168.1.55', { address: '192.168.1.20', netmask: '255.255.255.0' }) === true, '同网段来源允许')
  check(isSameSubnetAddress('::ffff:192.168.1.55', { address: '192.168.1.20', netmask: '255.255.255.0' }) === true, 'IPv4-mapped 来源按 IPv4 判断')
  check(isSameSubnetAddress('192.168.2.55', { address: '192.168.1.20', netmask: '255.255.255.0' }) === false, '不同网段来源拒绝')
  check(isSameSubnetAddress('127.0.0.1', { address: '192.168.1.20', netmask: '255.255.255.0' }) === true, '本机回环来源允许')

  // ---------- HTML compat injection ----------
  const html = '<!doctype html><html><head><title>x</title></head><body>ok</body></html>'
  const injected = injectLanCompat(html)
  check(injected.includes('crypto.randomUUID') && injected.includes('data-dsh-flavor-lan="compat"'), 'HTML 注入 randomUUID polyfill')
  check(injected.indexOf('data-dsh-flavor-lan="compat"') < injected.indexOf('</head>'), '注入位于 </head> 之前')
  check(injectLanCompat(injected) === injected, 'HTML 不重复注入')
  check(injectLanCompat('<p>no head</p>').startsWith('<script'), '没有 head 时前置注入')

  // ---------- DNS packet shape ----------
  const { packet } = dnsQueryPacket('my-pc.local', 1, 0x1234)
  const query = parseDnsQuery(packet)
  check(query !== undefined && query.id === 0x1234 && query.questions[0].name === 'my-pc.local' && query.questions[0].type === 1, 'DNS 查询编解码')
  const response = buildDnsResponse({
    id: 7,
    flags: 0x8400,
    questions: [{ name: 'my-pc.local', type: 1, cls: 1 }],
    answers: [{ name: 'my-pc.local', address: '192.168.1.20', ttl: 120, flush: true }],
  })
  check(response.readUInt16BE(0) === 7 && response.readUInt16BE(6) === 1, 'DNS 响应 id 与 A 记录数')
  check(hasIpv4(response, '192.168.1.20'), 'DNS 响应含 IPv4 地址')
  check((response.readUInt16BE(response.length - 12) & 0x8000) !== 0, 'mDNS A 记录带 cache-flush 位')
}

async function testDnsResponders() {
  const suffix = `${process.pid}-${Math.random().toString(16).slice(2, 8)}`
  const mdnsName = `flavor-test-${suffix}.local`
  const mdnsPort = await freeUdpPort()
  const mdns = createMdnsResponder({ names: [mdnsName], addresses: ['192.168.1.20'], port: mdnsPort, multicast: false })
  await wait(120)
  const mdnsReply = await dnsQueryAndWait({ port: mdnsPort, name: mdnsName, type: 1 })
  check(hasIpv4(mdnsReply, '192.168.1.20'), 'mDNS 对 A 查询返回局域网 IPv4')
  check(mdnsReply !== undefined && mdnsReply.readUInt16BE(6) >= 1, 'mDNS 应答带回答记录')
  const aaaaReply = await dnsQueryAndWait({ port: mdnsPort, name: mdnsName, type: 28, timeoutMs: 500 })
  check(aaaaReply !== undefined && aaaaReply.readUInt16BE(6) === 0, 'mDNS 对 AAAA 查询返回空 NOERROR')
  const otherReply = await dnsQueryAndWait({ port: mdnsPort, name: `other-${suffix}.local`, type: 1, timeoutMs: 400 })
  check(otherReply === undefined, 'mDNS 不应答其他主机名')
  mdns.close()

  const llmnrName = `flavor-test-${suffix}`
  const llmnrPort = await freeUdpPort()
  const llmnr = createLlmnrResponder({ names: [llmnrName], addresses: ['192.168.1.20'], port: llmnrPort, multicast: false })
  await wait(120)
  const llmnrReply = await dnsQueryAndWait({ port: llmnrPort, name: llmnrName, type: 1 })
  check(hasIpv4(llmnrReply, '192.168.1.20'), 'LLMNR 对裸机器名 A 查询返回局域网 IPv4')
  check(llmnrReply !== undefined && (llmnrReply.readUInt16BE(2) & 0x8000) !== 0, 'LLMNR 应答设置 QR 位')
  llmnr.close()
}

async function testProxy() {
  const seen = []
  const seenUpgrades = []
  let prepared = 0
  const upstream = http.createServer((req, res) => {
    seen.push({ url: req.url, method: req.method, host: req.headers.host, origin: req.headers.origin, secret: req.headers[LAN_AUTH_HEADER], cookie: req.headers.cookie })
    if (req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end('<!doctype html><html><head><title>root</title></head><body>root-body</body></html>')
      return
    }
    if (req.url === '/style.css') {
      res.writeHead(200, { 'content-type': 'text/css' })
      res.end('body{color:red}')
      return
    }
    if (req.url === '/api/echo') {
      const chunks = []
      req.on('data', (chunk) => chunks.push(chunk))
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'set-cookie': ['a=1; Path=/', 'b=2; Path=/'] })
        res.end(JSON.stringify({
          body: Buffer.concat(chunks).toString('utf8'),
          host: req.headers.host,
          origin: req.headers.origin,
          referer: req.headers.referer,
          secret: req.headers[LAN_AUTH_HEADER],
          cookie: req.headers.cookie,
        }))
      })
      return
    }
    res.writeHead(404, { 'content-type': 'text/plain' })
    res.end('missing')
  })
  upstream.on('upgrade', (req, socket) => {
    seenUpgrades.push({ url: req.url, host: req.headers.host, origin: req.headers.origin, secret: req.headers[LAN_AUTH_HEADER] })
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: echo\r\n\r\n')
    socket.on('data', (chunk) => socket.write(chunk))
  })
  const upstreamPort = await listenHttp(upstream, 0)
  const proxyPort = await freeTcpPort()
  const proxy = createLanProxy({
    target: { host: '127.0.0.1', port: upstreamPort, protocol: 'http:' },
    credential: {
      async prepare() {
        prepared += 1
      },
      attach(headers) {
        headers[LAN_AUTH_HEADER] = 'proxy-secret'
      },
    },
    log: () => {},
  })
  proxy.update({
    addresses: [{ address: '127.0.0.1', netmask: '255.0.0.0' }],
    port: proxyPort,
    allowedHostnames: new Set(['test-pc.local', 'test-pc', '127.0.0.1']),
  })
  for (let i = 0; i < 50 && !proxy.status().running; i += 1) await wait(40)
  check(proxy.status().running === true, '代理开始监听')

  // root HTML through machine name, spoofed auth header replaced
  const root = await httpRequest({
    port: proxyPort,
    path: '/',
    headers: { host: `test-pc.local:${proxyPort}`, 'x-dsh-flavor-lan-auth': 'spoofed' },
  })
  check(root.status === 200 && root.body.includes('root-body') && root.body.includes('data-dsh-flavor-lan="compat"'), '机器名 Host 访问 HTML 并注入兼容脚本')
  check(seen.length === 1 && seen[0].host === `127.0.0.1:${upstreamPort}`, '上游 Host 改写为回环地址')
  check(seen[0].secret === 'proxy-secret', '上游附带代理私有凭据且剥掉客户端伪造的同名头')

  // origin rewrite, referer rewrite, cookies forwarded
  const echo = await httpRequest({
    port: proxyPort,
    path: '/api/echo',
    method: 'POST',
    headers: {
      host: `test-pc.local:${proxyPort}`,
      origin: `http://test-pc.local:${proxyPort}`,
      referer: `http://test-pc.local:${proxyPort}/session/1`,
      cookie: 'browser=1',
      'content-type': 'text/plain',
    },
    body: 'hello-lan',
  })
  const echoBody = JSON.parse(echo.body)
  check(echo.status === 200 && echoBody.body === 'hello-lan', 'POST 请求体转发')
  check(echoBody.host === `127.0.0.1:${upstreamPort}` && echoBody.origin === `http://127.0.0.1:${upstreamPort}`, 'Origin 改写为回环同源')
  check(echoBody.referer === `http://127.0.0.1:${upstreamPort}/session/1`, 'Referer 改写为回环地址')
  check(echoBody.cookie === 'browser=1' && echoBody.secret === 'proxy-secret', 'Cookie 保留、凭据只由代理添加')
  check(Array.isArray(echo.headers['set-cookie']) && echo.headers['set-cookie'].length === 2, '多条 Set-Cookie 原样透传')

  const css = await httpRequest({ port: proxyPort, path: '/style.css', headers: { host: `test-pc.local:${proxyPort}` } })
  check(css.status === 200 && css.body === 'body{color:red}' && !css.body.includes('dsh-flavor-lan'), '非 HTML 响应原样透传')

  // fence refusals
  const evil = await httpRequest({ port: proxyPort, path: '/', headers: { host: `evil.example:${proxyPort}` } })
  check(evil.status === 403, '未知 Host 被代理拒绝')
  const crossOrigin = await httpRequest({ port: proxyPort, path: '/', headers: { host: `test-pc.local:${proxyPort}`, origin: 'http://evil.example' } })
  check(crossOrigin.status === 403, '跨源 Origin 被代理拒绝')
  const crossSite = await httpRequest({ port: proxyPort, path: '/', headers: { host: `test-pc.local:${proxyPort}`, 'sec-fetch-site': 'cross-site' } })
  check(crossSite.status === 403, 'cross-site 请求被代理拒绝')
  const ipHost = await httpRequest({ port: proxyPort, path: '/', headers: { host: `127.0.0.1:${proxyPort}` } })
  check(ipHost.status === 200, '局域网 IP Host 允许')
  check(prepared === 4, '每次转发前等待凭据就绪')

  // WebSocket-style upgrade through the proxy
  const upgradeReply = await new Promise((resolve, reject) => {
    const socket = net.connect(proxyPort, '127.0.0.1', () => {
      socket.write(
        `GET /api/ws HTTP/1.1\r\nHost: test-pc.local:${proxyPort}\r\nConnection: Upgrade\r\nUpgrade: echo\r\n` +
          `Origin: http://test-pc.local:${proxyPort}\r\n\r\n`,
      )
    })
    let text = ''
    let sent = false
    let finished = false
    const finish = (value) => {
      if (finished) return
      finished = true
      try {
        socket.destroy()
      } catch {
        /* 忽略 */
      }
      resolve(value)
    }
    socket.on('data', (chunk) => {
      text += chunk.toString('utf8')
      if (!sent && text.includes('\r\n\r\n')) {
        sent = true
        check(text.startsWith('HTTP/1.1 101'), 'WebSocket 升级返回 101')
        socket.write('upgrade-ping')
      }
      if (sent && text.includes('upgrade-ping')) finish(text)
    })
    socket.on('error', reject)
    setTimeout(() => finish(text), 2500)
  })
  check(seenUpgrades.length === 1 && seenUpgrades[0].host === `127.0.0.1:${upstreamPort}` && seenUpgrades[0].origin === `http://127.0.0.1:${upstreamPort}` && seenUpgrades[0].secret === 'proxy-secret', 'WebSocket 上游 Host/Origin/凭据改写')
  check(typeof upgradeReply === 'string' && upgradeReply.includes('upgrade-ping'), 'WebSocket 帧经代理双向透传')

  // upgrade fence: bad host must be refused before reaching upstream
  await new Promise((resolve) => {
    const socket = net.connect(proxyPort, '127.0.0.1', () => {
      socket.write(`GET /api/ws HTTP/1.1\r\nHost: evil.example:${proxyPort}\r\nConnection: Upgrade\r\nUpgrade: echo\r\n\r\n`)
    })
    let text = ''
    socket.on('data', (chunk) => {
      text += chunk.toString('utf8')
    })
    socket.on('close', () => {
      check(text.startsWith('HTTP/1.1 403'), '未知 Host 的升级请求被拒绝')
      resolve()
    })
    socket.on('error', resolve)
    setTimeout(() => resolve(), 1500)
  })

  proxy.close()

  // ---------- port 0: one random available port shared by the LAN addresses ----------
  const randomProxy = createLanProxy({
    target: { host: '127.0.0.1', port: upstreamPort, protocol: 'http:' },
    credential: {
      async prepare() {},
      attach(headers) {
        headers[LAN_AUTH_HEADER] = 'proxy-secret'
      },
    },
    log: () => {},
  })
  randomProxy.update({
    addresses: [{ address: '127.0.0.1', netmask: '255.0.0.0' }],
    port: 0,
    allowedHostnames: new Set(['test-pc.local', 'test-pc', '127.0.0.1']),
  })
  for (let i = 0; i < 100 && !(randomProxy.status().running && randomProxy.status().port > 0); i += 1) await wait(40)
  const randomPort = randomProxy.status().port
  check(randomProxy.status().running === true && Number.isInteger(randomPort) && randomPort > 0 && randomPort <= 65535, '端口 0 随机挑选到可用端口')
  check(randomPort !== upstreamPort, '随机端口与上游 webserver 端口独立')
  const randomRoot = await httpRequest({ port: randomPort, path: '/', headers: { host: `test-pc.local:${randomPort}` } })
  check(randomRoot.status === 200 && randomRoot.body.includes('root-body'), '随机端口可正常提供内网页面')
  randomProxy.close()

  // ---------- occupied port surfaces a listen error ----------
  const blocker = net.createServer()
  await new Promise((resolve, reject) => {
    blocker.once('error', reject)
    blocker.listen(0, '127.0.0.1', resolve)
  })
  const blockedPort = blocker.address().port
  const conflictProxy = createLanProxy({
    target: { host: '127.0.0.1', port: upstreamPort, protocol: 'http:' },
    credential: {
      async prepare() {},
      attach(headers) {
        headers[LAN_AUTH_HEADER] = 'proxy-secret'
      },
    },
    log: () => {},
  })
  conflictProxy.update({
    addresses: [{ address: '127.0.0.1', netmask: '255.0.0.0' }],
    port: blockedPort,
    allowedHostnames: new Set(['test-pc.local', 'test-pc', '127.0.0.1']),
  })
  for (let i = 0; i < 100 && conflictProxy.status().errors.length === 0; i += 1) await wait(30)
  check(conflictProxy.status().running === false && conflictProxy.status().errors.includes('EADDRINUSE'), '固定端口被占用时状态暴露监听异常')
  conflictProxy.close()
  await new Promise((resolve) => blocker.close(resolve))

  await closeHttp(upstream)
  check(seenUpgrades.length === 1, '被拒绝的升级请求未到达上游')
}

async function testController() {
  let provider
  let createdOptions
  const peer = { id: 'owner-peer' }
  let proxyClosed = false
  let proxyCreations = 0
  let discoveryClosed = false
  let capturedCredential
  let capturedDiscovery
  const proxyUpdates = []
  const services = {
    webServer: { host: '127.0.0.1', port: 43123, protocol: 'http:' },
    connection: {
      createPeer(options) {
        createdOptions = options
        return peer
      },
    },
    'connection.authentication': {
      register(value) {
        provider = value
        return () => {}
      },
    },
  }
  const fakeCtx = {
    get(key) {
      return services[key]
    },
    inject(keys, callback) {
      if (keys.every((key) => services[key] !== undefined)) callback({ get: (key) => services[key], effect: () => {} })
    },
  }
  const access = createLanAccess(fakeCtx, {
    hostname: () => 'My-PC',
    collectAddresses: () => [{ address: '192.168.1.20', netmask: '255.255.255.0' }],
    createProxy: ({ credential }) => {
      capturedCredential = credential
      proxyCreations += 1
      let lastDesired = 8787
      return {
        update(next) {
          proxyUpdates.push(next)
          lastDesired = next.port
        },
        status() {
          return { running: true, port: lastDesired === 0 ? 54321 : lastDesired, addresses: ['192.168.1.20'], errors: [] }
        },
        close() {
          proxyClosed = true
        },
      }
    },
    startDiscovery: (options) => {
      capturedDiscovery = options
      return {
        close() {
          discoveryClosed = true
        },
        status() {
          return { mdns: { listening: true, error: '' }, llmnr: { listening: true, error: '' } }
        },
      }
    },
    refreshMs: 600000,
    log: () => {},
  })

  access.update({ features: { lanAccess: true } })
  const last = proxyUpdates[proxyUpdates.length - 1]
  check(last !== undefined && last.port === 8787 && last.addresses[0].address === '192.168.1.20', '没有配置端口时内网访问默认使用 8787')
  check(last.port !== 43123, '内网访问端口与 DSH webserver 端口独立')
  check(last.allowedHostnames.has('my-pc.local') && last.allowedHostnames.has('my-pc') && last.allowedHostnames.has('192.168.1.20'), '代理放行主机名与 IP')
  check(capturedDiscovery !== undefined && capturedDiscovery.addresses[0] === '192.168.1.20' && capturedDiscovery.hostname === 'my-pc', '控制器启动机器名发现')
  const status = access.status()
  check(status.enabled === true && status.running === true, '状态显示已开启并在运行')
  check(status.urls.some((item) => item.url === 'http://my-pc.local:8787') && status.urls.some((item) => item.url === 'http://192.168.1.20:8787'), '状态给出使用内网端口的机器名与 IP 地址')
  check(status.port === 8787 && status.configuredPort === 8787, '状态暴露实际端口与配置端口')

  access.update({ features: { lanAccess: true }, lanAccess: { port: 9123 } })
  check(proxyUpdates[proxyUpdates.length - 1].port === 9123 && access.status().port === 9123, '自定义端口下发到代理并反映在状态')
  check(access.status().urls.some((item) => item.url === 'http://my-pc.local:9123'), '自定义端口的地址正确')

  access.update({ features: { lanAccess: true }, lanAccess: { port: 0 } })
  const zeroStatus = access.status()
  check(proxyUpdates[proxyUpdates.length - 1].port === 0, '端口 0 原样交给代理随机挑选')
  check(zeroStatus.configuredPort === 0 && zeroStatus.port === 54321, '随机端口模式下状态使用代理实际端口')
  check(zeroStatus.urls.some((item) => item.url === 'http://my-pc.local:54321'), '随机端口的地址使用实际端口')

  const beforeRestart = proxyUpdates.length
  proxyClosed = false
  access.restart()
  check(proxyClosed === true && proxyCreations === 2 && proxyUpdates.length === beforeRestart + 1, '应用重启会关闭旧代理并重新建立监听')
  check(access.status().running === true, '重启后状态恢复运行')
  check(createdOptions !== undefined && createdOptions.principal.kind === 'owner', '0.3.x 适配创建 owner Peer')
  check(typeof provider?.authenticate === 'function', '0.3.x 适配注册认证 Provider')

  await capturedCredential.prepare()
  const headers = {}
  capturedCredential.attach(headers)
  const secret = headers[LAN_AUTH_HEADER]
  check(typeof secret === 'string' && secret.length >= 32 && capturedCredential.mode() === 'peer', '0.3.x 适配附带进程内私有凭据')
  check(provider.authenticate({ headers: { [LAN_AUTH_HEADER]: secret } }) === peer, 'Provider 识别代理私有凭据并返回 Peer')
  check(provider.authenticate({ headers: { [LAN_AUTH_HEADER]: 'wrong' } }) === undefined, 'Provider 拒绝错误凭据')
  check(provider.authenticate({ headers: {} }) === undefined, 'Provider 对无凭据请求不放行')
  check(provider.authenticate({ headers: new Headers({ [LAN_AUTH_HEADER]: secret }) }) === peer, 'Provider 兼容 Fetch Headers')

  access.update({ features: { lanAccess: false }, lanAccess: { port: 8787 } })
  check(proxyClosed === true && discoveryClosed === true, '关闭开关时停止代理与机器名发现')
  check(access.status().enabled === false && access.status().running === false && access.status().urls.length === 0, '关闭后状态清空')
  access.dispose()
}

async function testCookieAdapter() {
  const seen = []
  const upstream = http.createServer((req, res) => {
    seen.push({ url: req.url, host: req.headers.host, cookie: req.headers.cookie })
    if (req.url === '/?token=tok-123') {
      res.writeHead(302, { location: './', 'set-cookie': ['dsh_session=abc123; Path=/; HttpOnly; SameSite=Lax'] })
      res.end()
      return
    }
    res.writeHead(401)
    res.end('unauthorized')
  })
  const upstreamPort = await listenHttp(upstream, 0)
  let capturedCredential
  const services = {
    webServer: { host: '127.0.0.1', port: upstreamPort, protocol: 'http:' },
    connection: { browserAuth: { launchToken: 'tok-123' } },
  }
  const fakeCtx = {
    get(key) {
      return services[key]
    },
    inject(keys, callback) {
      if (keys.every((key) => services[key] !== undefined)) callback({ get: (key) => services[key], effect: () => {} })
    },
  }
  const access = createLanAccess(fakeCtx, {
    hostname: () => 'cookie-pc',
    collectAddresses: () => [],
    createProxy: ({ credential }) => {
      capturedCredential = credential
      return {
        update() {},
        status() {
          return { running: false, port: 0, addresses: [], errors: [] }
        },
        close() {},
      }
    },
    startDiscovery: () => ({ close() {}, status: () => ({ mdns: { listening: false, error: '' }, llmnr: { listening: false, error: '' } }) }),
    refreshMs: 600000,
    log: () => {},
  })
  access.update({ features: { lanAccess: true } })
  await capturedCredential.prepare()
  const headers = { cookie: 'browser=1' }
  capturedCredential.attach(headers)
  check(capturedCredential.mode() === 'cookie', '0.2.x 适配进入 Cookie 模式')
  check(headers.cookie === 'browser=1; dsh_session=abc123', '0.2.x 适配合并换取的会话 Cookie')
  check(seen.length === 1 && seen[0].url === '/?token=tok-123' && seen[0].host === `127.0.0.1:${upstreamPort}`, '0.2.x 适配经回环地址换取 Cookie')
  // 再取一次不重复换 Cookie
  await capturedCredential.prepare()
  check(seen.length === 1, '已有 Cookie 时不重复换取')
  access.dispose()
  await closeHttp(upstream)
}

try {
  await testConfigAndFences()
  await testDnsResponders()
  await testProxy()
  await testController()
  await testCookieAdapter()
} catch (error) {
  failures.push(`未捕获异常：${error?.stack ?? error}`)
}

if (failures.length > 0) {
  for (const item of failures) console.error(`FAIL: ${item}`)
  process.exit(1)
}
console.log('lan verified: config, fences, dns, proxy, websocket, auth adapters')
