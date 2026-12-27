/**
 * 内网访问：让同一局域网内的设备免密打开 DSH 页面。
 *
 * 形态：
 * - DSH 自己的 webserver 保持原有绑定（默认回环），桌面与本机访问不受影响；
 * - 在每个局域网 IPv4 上以同一个端口起一个 HTTP/WebSocket 直通代理，转发到回环 webserver；
 * - 代理只接受 Host 为局域网 IP、本机主机名或 <主机名>.local 的同源请求，
 *   并校验来源地址在同一局域网网段；
 * - 转发时把 Host/Origin/Referer 改写成回环地址，并附上只有进程内的连接认证 Provider/Cookie 才能识别的凭据，
 *   所以局域网浏览器不需要登录；
 * - HTML 响应注入 crypto.randomUUID polyfill，页面可以运行在 http://局域网地址 这种非安全上下文；
 * - 配套 mDNS（<主机名>.local）与 LLMNR（裸机器名）响应器，让局域网设备能用机器名解析到本机。
 */
import { createServer as createHttpServer, request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { createServer as createNetServer } from 'node:net'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { hostname as osHostname, networkInterfaces } from 'node:os'
import { startLanDiscovery } from './lan-dns.js'

export const LAN_ROUTE = '/__dsh-nevstop-lab-flavor/lan'

/** 配置页「应用」按钮：强制重启内网监听（0 端口时重新随机挑选可用端口）。 */
export const LAN_RESTART_ROUTE = '/__dsh-nevstop-lab-flavor/lan/restart'

/** 只有代理发往回环 webserver 的请求才带这个头，局域网客户端自带的同名头会被剥掉。 */
export const LAN_AUTH_HEADER = 'x-dsh-flavor-lan-auth'

const VIRTUAL_INTERFACE = /(docker|veth|^br-|virbr|vmnet|vboxnet|vethernet|hyper-v|wsl|tailscale|zerotier|^zt|^tun|^tap|^wg|loopback)/i

/** 内网访问独立端口的默认值。 */
export const DEFAULT_LAN_PORT = 8787

/** 端口 0 表示随机挑选可用端口。 */
function readConfiguredPort(config) {
  const port = config?.lanAccess?.port
  return typeof port === 'number' && Number.isInteger(port) && port >= 0 && port <= 65535 ? port : DEFAULT_LAN_PORT
}

/** 让系统临时分配一个当前可用的端口，然后立刻释放给后续绑定。 */
function pickFreePort() {
  return new Promise((resolve) => {
    let settled = false
    const probe = createNetServer()
    const done = (port) => {
      if (settled) return
      settled = true
      resolve(port)
    }
    probe.once('error', () => done(0))
    probe.listen(0, '0.0.0.0', () => {
      const port = probe.address()?.port ?? 0
      probe.close(() => done(port))
    })
  })
}

function ipv4ToInt(value) {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(value ?? '').trim())
  if (match === null) return undefined
  const octets = match.slice(1).map(Number)
  if (octets.some((part) => part < 0 || part > 255)) return undefined
  return (((octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3]) >>> 0)
}

function isMeshRange(address) {
  const parts = String(address).split('.').map(Number)
  return parts.length === 4 && parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127
}

function usableLanEntry(name, entry) {
  if (entry === null || typeof entry !== 'object' || entry.internal === true) return false
  const family = entry.family === 4 || entry.family === 'IPv4' ? 4 : 0
  if (family !== 4) return false
  const address = typeof entry.address === 'string' ? entry.address.trim() : ''
  if (address === '' || address.startsWith('127.') || address.startsWith('169.254.')) return false
  if (isMeshRange(address)) return false
  return ipv4ToInt(address) !== undefined
}

/**
 * 选出需要暴露的局域网 IPv4 地址。物理网卡优先；没有物理网卡地址时才回退到虚拟网卡地址。
 * 跳过回环、链路本地、100.64/10 与已知虚拟/VPN 网卡名。
 * @returns {{ address: string, netmask: string, interface: string }[]}
 */
export function collectLanAddresses(interfaces = networkInterfaces()) {
  const physical = []
  const virtual = []
  const seen = new Set()
  if (interfaces === null || typeof interfaces !== 'object') return []
  for (const [name, entries] of Object.entries(interfaces)) {
    if (!Array.isArray(entries)) continue
    for (const entry of entries) {
      if (!usableLanEntry(name, entry)) continue
      const address = entry.address.trim()
      if (seen.has(address)) continue
      seen.add(address)
      const item = { address, netmask: typeof entry.netmask === 'string' ? entry.netmask : '', interface: name }
      if (VIRTUAL_INTERFACE.test(String(name))) virtual.push(item)
      else physical.push(item)
    }
  }
  return physical.length > 0 ? physical : virtual
}

/**
 * 本机可用于访问页面的主机名（小写，展示顺序）：
 * <短主机名>.local、<短主机名>，主机名本身带点时再补完整主机名。
 */
export function lanHostnames(hostname = osHostname()) {
  const raw = String(hostname ?? '').trim().toLowerCase().replace(/\.+$/, '')
  if (raw === '') return []
  const short = raw.split('.')[0]
  return [...new Set([short + '.local', short, raw].filter((name) => name !== ''))]
}

/** 主机名对应的 mDNS 名（仅 .local）。 */
export function lanMdnsNames(hostname = osHostname()) {
  const raw = String(hostname ?? '').trim().toLowerCase().replace(/\.+$/, '')
  const short = raw.split('.')[0]
  return short === '' ? [] : [short + '.local']
}

/** 主机名对应的 LLMNR 名（裸机器名，单标签）。 */
export function lanLlmnrNames(hostname = osHostname()) {
  const raw = String(hostname ?? '').trim().toLowerCase().replace(/\.+$/, '')
  const short = raw.split('.')[0]
  return [...new Set([short, raw].filter((name) => name !== '' && !name.includes('.')))]
}

/**
 * 解析 Host/authority 文本。拒绝带路径、用户信息、查询等非裸 authority 的写法。
 * @returns {{ hostname: string, host: string } | undefined}
 */
export function normalizeHostAuthority(value) {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (text === '' || /[\s/?#@\\]/.test(text)) return undefined
  try {
    const url = new URL('http://' + text)
    if (url.pathname !== '/' || url.search !== '' || url.hash !== '' || url.username !== '' || url.password !== '') return undefined
    const hostname = url.hostname.toLowerCase().replace(/\.+$/, '')
    const port = url.port === '' ? '' : ':' + url.port
    return { hostname, host: hostname + port }
  } catch {
    return undefined
  }
}

/**
 * 代理的浏览器信任围栏：Host 必须是允许的局域网 IP / 机器名；
 * 带 Sec-Fetch-Site: cross-site 的请求、Origin 非同源的请求一律拒绝（防 DNS rebinding 与跨站调用）。
 * @param {{ host?: string, origin?: string, secFetchSite?: string }} facts
 * @param {Set<string>} allowedHostnames
 */
export function isAllowedLanRequest(facts, allowedHostnames) {
  const authority = normalizeHostAuthority(facts?.host)
  if (authority === undefined || !(allowedHostnames instanceof Set) || !allowedHostnames.has(authority.hostname)) return false
  if (facts?.secFetchSite === 'cross-site') return false
  const origin = facts?.origin
  if (origin === undefined || origin === null || origin === '') return true
  if (origin === 'null') return false
  try {
    const parsed = new URL(origin)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
    const originHostname = parsed.hostname.toLowerCase().replace(/\.+$/, '')
    const originHost = originHostname + (parsed.port === '' ? '' : ':' + parsed.port)
    return originHost === authority.host
  } catch {
    return false
  }
}

/**
 * 来源地址是否在监听地址所在网段内；本机回环访问也算允许。
 * @param {string | undefined} remoteAddress
 * @param {{ address: string, netmask?: string }} bound
 */
export function isSameSubnetAddress(remoteAddress, bound) {
  let remote = String(remoteAddress ?? '').trim().toLowerCase()
  if (remote.startsWith('::ffff:')) remote = remote.slice(7)
  const zoneAt = remote.indexOf('%')
  if (zoneAt !== -1) remote = remote.slice(0, zoneAt)
  if (remote.startsWith('127.')) return true
  const remoteInt = ipv4ToInt(remote)
  const localInt = ipv4ToInt(bound?.address)
  if (remoteInt === undefined || localInt === undefined) return false
  const mask = ipv4ToInt(bound?.netmask)
  if (mask === undefined) return true
  return (remoteInt & mask) === (localInt & mask)
}

/** 注入非安全上下文所需的极小兼容脚本；重复调用不重复注入。 */
export function injectLanCompat(html) {
  if (typeof html !== 'string') return html
  if (html.includes('data-dsh-flavor-lan="compat"')) return html
  const script = '<script data-dsh-flavor-lan="compat">(function(){try{if(typeof crypto!=="undefined"&&typeof crypto.randomUUID!=="function"){crypto.randomUUID=function(){var b=crypto.getRandomValues(new Uint8Array(16));b[6]=(b[6]&15)|64;b[8]=(b[8]&63)|128;var h=Array.prototype.map.call(b,function(x){return("0"+x.toString(16)).slice(-2)});return h.slice(0,4).join("")+"-"+h.slice(4,6).join("")+"-"+h.slice(6,8).join("")+"-"+h.slice(8,10).join("")+"-"+h.slice(10,16).join("")};}}catch(e){}})();</script>'
  const at = html.search(/<\/head\s*>/i)
  return at === -1 ? script + html : html.slice(0, at) + script + html.slice(at)
}

function authorityOf(host, port) {
  const text = String(host)
  const bracketed = text.includes(':') && !text.startsWith('[') ? `[${text}]` : text
  return `${bracketed}:${port}`
}

function isUnspecifiedHost(host) {
  const lower = String(host).replace(/^\[|\]$/g, '').toLowerCase()
  return lower === '0.0.0.0' || lower === '::' || lower === '::ffff:0.0.0.0'
}

function headerOf(headers, name) {
  if (headers === undefined || headers === null) return undefined
  if (typeof headers.get === 'function') {
    const value = headers.get(name)
    return typeof value === 'string' ? value : undefined
  }
  const value = headers[name] ?? headers[name.toUpperCase()]
  if (Array.isArray(value)) return typeof value[0] === 'string' ? value[0] : undefined
  return typeof value === 'string' ? value : undefined
}

function sameSecret(received, expected) {
  if (typeof received !== 'string') return false
  const a = Buffer.from(received, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  if (a.length !== b.length) return false
  try {
    return timingSafeEqual(a, b)
  } catch {
    return false
  }
}

/**
 * 进程内的免密认证适配：
 * - 0.3.x：通过 connection.authentication 注册 Provider，只认代理附带的私有请求头并返回一个 owner Peer；
 * - 0.2.x：读取 connection.browserAuth.launchToken，经回环根路径换取浏览器 Cookie，由代理转发时附带；
 * - 两套接口都不存在时降级为不加凭据（只影响需要登录的版本）。
 */
function createCredential(ctx, getTarget, log) {
  const secret = randomBytes(24).toString('hex')
  let resolveReady
  const ready = new Promise((resolve) => { resolveReady = resolve })
  let readyResolved = false
  const markReady = () => { if (!readyResolved) { readyResolved = true; resolveReady() } }
  let mode = 'pending'
  let launchToken = ''
  let cookie
  let retryAfter = 0
  const timer = setTimeout(() => {
    if (mode === 'pending') {
      mode = 'none'
      log('lan-access: 当前 DSH 没有可用的连接认证接口，局域网访问不加凭据')
      markReady()
    }
  }, 5000)
  timer.unref?.()

  // 0.3.x：connection.authentication 是独立的嵌套服务，访问前必须显式注入。
  ctx.inject(['connection', 'connection.authentication'], (scope) => {
    try {
      const connection = scope.get('connection')
      const authentication = scope.get('connection.authentication')
      if (authentication !== null && typeof authentication === 'object' &&
          typeof authentication.register === 'function' &&
          typeof connection.createPeer === 'function') {
        const peer = connection.createPeer({ principal: { kind: 'owner' } })
        authentication.register({
          authenticate(request) {
            const value = headerOf(request?.headers, LAN_AUTH_HEADER)
            return sameSecret(value, secret) ? peer : undefined
          },
        })
        mode = 'peer'
        clearTimeout(timer)
        markReady()
        return
      }
    } catch (error) {
      log(`lan-access: 初始化连接认证提供者失败 ${error?.message ?? error}`)
    }
  })
  // 0.2.x：连接服务自带 browserAuth；不声明 connection.authentication，老版本没有这个服务。
  ctx.inject(['connection'], (scope) => {
    try {
      const connection = scope.get('connection')
      if (mode !== 'pending' && mode !== 'none') return
      const browserAuth = connection?.browserAuth
      if (browserAuth !== null && typeof browserAuth === 'object' && typeof browserAuth.launchToken === 'string' && browserAuth.launchToken !== '') {
        launchToken = browserAuth.launchToken
        mode = 'cookie'
        clearTimeout(timer)
        markReady()
        return
      }
    } catch (error) {
      log(`lan-access: 初始化连接认证失败 ${error?.message ?? error}`)
    }
    if (mode === 'pending') {
      mode = 'none'
      clearTimeout(timer)
      markReady()
    }
  })

  function exchangeCookie() {
    const target = getTarget()
    if (target === undefined) return Promise.resolve(false)
    const authority = authorityOf(target.host, target.port)
    return new Promise((resolve) => {
      let settled = false
      const done = (ok) => {
        if (!settled) {
          settled = true
          resolve(ok)
        }
      }
      try {
        const request = (target.protocol === 'https:' ? httpsRequest : httpRequest)({
          host: target.host,
          port: target.port,
          method: 'GET',
          path: '/?token=' + encodeURIComponent(launchToken),
          headers: { host: authority, accept: 'text/html', connection: 'close' },
          setHost: false,
          agent: false,
          rejectUnauthorized: false,
        }, (response) => {
          const setCookie = response.headers['set-cookie']
          if (Array.isArray(setCookie)) {
            for (const item of setCookie) {
              const pair = String(item).split(';')[0]
              if (pair.includes('=')) {
                cookie = pair
                break
              }
            }
          }
          response.resume()
          response.on('end', () => done(cookie !== undefined))
        })
        request.on('error', () => done(false))
        request.setTimeout(3000, () => {
          request.destroy()
          done(false)
        })
        request.end()
      } catch {
        done(false)
      }
    })
  }

  return {
    async prepare() {
      await ready
      if (mode === 'cookie' && cookie === undefined && Date.now() >= retryAfter) {
        const ok = await exchangeCookie()
        if (!ok) {
          retryAfter = Date.now() + 10000
          log('lan-access: 换取旧版 DSH 的浏览器会话 Cookie 失败，10 秒后再试')
        }
      }
    },
    attach(headers) {
      if (mode === 'peer') {
        headers[LAN_AUTH_HEADER] = secret
        return
      }
      if (mode === 'cookie' && cookie !== undefined) {
        headers.cookie = headers.cookie === undefined ? cookie : `${headers.cookie}; ${cookie}`
      }
    },
    mode() {
      return mode
    },
  }
}

/**
 * 局域网 HTTP/WebSocket 直通代理。
 * @param {object} options
 * @param {{ host: string, port: number, protocol: string }} options.target 回环 webserver
 * @param {{ prepare: () => Promise<void>, attach: (headers: object) => void }} options.credential
 * @param {(message: string) => void} [options.log]
 */
export function createLanProxy({ target, credential, log = () => {} }) {
  const targetProtocol = target.protocol === 'https:' ? 'https:' : 'http:'
  const requestFn = targetProtocol === 'https:' ? httpsRequest : httpRequest
  const authority = authorityOf(target.host, target.port)
  const targetOrigin = `${targetProtocol}//${authority}`
  const servers = new Map()
  const trackedSockets = new Set()
  const loggedErrors = new Set()
  const bindErrors = new Map()
  let desiredPort = target.port
  let activePort = desiredPort > 0 ? desiredPort : 0
  let wantedAddresses = new Map()
  let allowedHostnames = new Set()
  let closed = false
  let picking = false
  let portGeneration = 0

  function track(socket) {
    trackedSockets.add(socket)
    socket.on('close', () => trackedSockets.delete(socket))
  }

  function refuse(res, status, text) {
    try {
      res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
      res.end(text)
    } catch {
      /* 连接已断开 */
    }
  }

  function refuseSocket(socket, status, text) {
    try {
      socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
    } catch {
      /* 忽略 */
    }
    socket.destroy()
  }

  function allowed(entry, req) {
    if (!isSameSubnetAddress(req.socket.remoteAddress, entry.bound)) return false
    return isAllowedLanRequest(
      { host: req.headers.host, origin: req.headers.origin, secFetchSite: req.headers['sec-fetch-site'] },
      allowedHostnames,
    )
  }

  function upstreamHeaders(req, upgrade) {
    const headers = {}
    const drop = upgrade
      ? ['host', 'origin', 'referer', 'accept-encoding', 'expect', 'proxy-connection', LAN_AUTH_HEADER]
      : ['host', 'origin', 'referer', 'accept-encoding', 'expect', 'connection', 'keep-alive', 'upgrade', 'transfer-encoding', 'proxy-connection', 'te', 'trailer', LAN_AUTH_HEADER]
    for (const [key, value] of Object.entries(req.headers)) {
      if (value === undefined) continue
      if (drop.includes(key.toLowerCase())) continue
      headers[key.length === 0 ? key : key.toLowerCase()] = value
    }
    headers.host = authority
    if (req.headers.origin !== undefined) headers.origin = targetOrigin
    if (req.headers.referer !== undefined) {
      try {
        const ref = new URL(req.headers.referer)
        headers.referer = targetOrigin + ref.pathname + ref.search
      } catch {
        delete headers.referer
      }
    }
    credential.attach(headers)
    return headers
  }

  async function handleHttp(entry, req, res) {
    if (closed) {
      refuse(res, 503, 'lan access is off')
      return
    }
    if (!allowed(entry, req)) {
      refuse(res, 403, 'forbidden')
      return
    }
    try {
      await credential.prepare()
    } catch {
      /* 继续转发，由上游给出 401 */
    }
    if (closed) {
      refuse(res, 503, 'lan access is off')
      return
    }
    let upstream
    try {
      upstream = requestFn({
        host: target.host,
        port: target.port,
        method: req.method,
        path: req.url,
        headers: upstreamHeaders(req, false),
        setHost: false,
        agent: false,
        rejectUnauthorized: false,
      }, (upRes) => {
        const status = upRes.statusCode ?? 502
        const headers = { ...upRes.headers }
        const contentType = String(headers['content-type'] ?? '')
        const isHtml = req.method !== 'HEAD' && /^text\/html\b/i.test(contentType) && headers['content-encoding'] === undefined
        if (!isHtml) {
          res.writeHead(status, headers)
          upRes.on('error', () => res.destroy())
          upRes.pipe(res)
          return
        }
        const chunks = []
        upRes.on('data', (chunk) => chunks.push(chunk))
        upRes.on('error', () => {
          if (!res.headersSent) refuse(res, 502, 'bad gateway')
          else res.destroy()
        })
        upRes.on('end', () => {
          const body = injectLanCompat(Buffer.concat(chunks).toString('utf8'))
          delete headers['content-length']
          delete headers['transfer-encoding']
          delete headers.connection
          if (headers['cache-control'] === undefined) headers['cache-control'] = 'no-store'
          res.writeHead(status, headers)
          res.end(body)
        })
      })
      upstream.on('error', () => {
        if (!res.headersSent) refuse(res, 502, 'bad gateway')
        else res.destroy()
      })
      res.on('close', () => {
        if (!res.writableEnded) upstream.destroy()
      })
      req.on('error', () => upstream.destroy())
      req.pipe(upstream)
    } catch {
      if (!res.headersSent) refuse(res, 502, 'bad gateway')
      else res.destroy()
    }
  }

  function handleUpgrade(entry, req, socket, head) {
    if (closed || !allowed(entry, req)) {
      refuseSocket(socket, closed ? 503 : 403, closed ? 'Service Unavailable' : 'Forbidden')
      return
    }
    socket.on('error', () => {
      /* 客户端断开 */
    })
    track(socket)
    void (async () => {
      try {
        await credential.prepare()
      } catch {
        /* 交给上游判定 */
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
          path: req.url,
          headers: upstreamHeaders(req, true),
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
        track(upSocket)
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
        try {
          socket.write(raw)
        } catch {
          /* 连接已断开 */
        }
        upRes.on('error', () => socket.destroy())
        upRes.on('end', () => {
          try {
            socket.end()
          } catch {
            /* 忽略 */
          }
        })
        upRes.pipe(socket)
      })
      upstream.on('error', () => {
        refuseSocket(socket, 502, 'Bad Gateway')
      })
      socket.on('close', () => upstream.destroy())
      upstream.end()
    })()
  }

  function closeEntry(entry) {
    try {
      entry.server.close()
    } catch {
      /* 忽略 */
    }
    try {
      entry.server.closeAllConnections?.()
    } catch {
      /* 忽略 */
    }
  }

  function bindAll(port) {
    for (const bound of wantedAddresses.values()) ensureServer(bound, port)
  }

  function startPick() {
    if (closed || picking || desiredPort !== 0 || activePort > 0 || wantedAddresses.size === 0) return
    picking = true
    const generation = ++portGeneration
    pickFreePort().then((picked) => {
      picking = false
      if (closed || generation !== portGeneration || desiredPort !== 0 || activePort > 0) return
      if (!(picked > 0)) {
        const retry = setTimeout(() => startPick(), 30000)
        retry.unref?.()
        return
      }
      activePort = picked
      bindAll(picked)
    })
  }

  function ensureServer(bound, port) {
    const key = bound.address
    const existing = servers.get(key)
    if (existing !== undefined) {
      existing.bound = bound
      if (existing.port === port) return
      closeEntry(existing)
      servers.delete(key)
    }
    const entry = { bound, server: undefined, ready: false, error: '', port }
    const server = createHttpServer((req, res) => {
      void handleHttp(entry, req, res)
    })
    entry.server = server
    server.on('upgrade', (req, socket, head) => handleUpgrade(entry, req, socket, head))
    server.on('clientError', (_error, socket) => {
      try {
        socket.destroy()
      } catch {
        /* 忽略 */
      }
    })
    server.on('error', (error) => {
      entry.error = error?.code ?? String(error)
      entry.ready = false
      bindErrors.set(key, entry.error)
      if (!loggedErrors.has(key + ':' + port)) {
        loggedErrors.add(key + ':' + port)
        log(`lan-access: 无法在 ${key}:${port} 监听（${entry.error}）`)
      }
      if (servers.get(key) === entry) {
        servers.delete(key)
        if (desiredPort === 0) {
          // 随机端口在探测与绑定之间被占用时，整批丢弃并重新挑一个可用端口。
          if (activePort === port) {
            activePort = 0
            portGeneration += 1
            for (const [otherKey, other] of [...servers]) {
              if (other.port === port) {
                closeEntry(other)
                servers.delete(otherKey)
              }
            }
            startPick()
          }
        } else {
          const retry = setTimeout(() => {
            if (!closed && servers.get(key) === undefined && wantedAddresses.has(key) && desiredPort > 0) {
              ensureServer(wantedAddresses.get(key), desiredPort)
            }
          }, 30000)
          retry.unref?.()
        }
      }
    })
    server.listen(port, bound.address, () => {
      entry.ready = true
      entry.error = ''
      bindErrors.delete(key)
      log(`lan-access: 已监听 http://${bound.address}:${port}/`)
    })
    servers.set(key, entry)
  }

  return {
    /**
     * @param {{ addresses: {address: string, netmask: string}[], port?: number, allowedHostnames: Set<string> }} next
     */
    update({ addresses, port, allowedHostnames: nextAllowed }) {
      if (closed) return
      const nextPort = typeof port === 'number' && Number.isInteger(port) && port >= 0 && port <= 65535 ? port : desiredPort
      if (nextPort !== desiredPort) {
        portGeneration += 1
        picking = false
        for (const entry of servers.values()) closeEntry(entry)
        servers.clear()
        bindErrors.clear()
        desiredPort = nextPort
        activePort = desiredPort > 0 ? desiredPort : 0
      }
      allowedHostnames = nextAllowed instanceof Set ? nextAllowed : new Set(nextAllowed ?? [])
      const wanted = new Map()
      for (const item of Array.isArray(addresses) ? addresses : []) {
        if (item !== null && typeof item === 'object' && typeof item.address === 'string' && item.address !== '') {
          wanted.set(item.address, { address: item.address, netmask: typeof item.netmask === 'string' ? item.netmask : '' })
        }
      }
      for (const [key, entry] of [...servers]) {
        if (!wanted.has(key)) {
          closeEntry(entry)
          servers.delete(key)
          bindErrors.delete(key)
        }
      }
      wantedAddresses = wanted
      if (desiredPort > 0) {
        activePort = desiredPort
        bindAll(activePort)
      } else if (wantedAddresses.size > 0) {
        if (activePort > 0) bindAll(activePort)
        else startPick()
      } else {
        activePort = 0
      }
    },
    status() {
      const ready = [...servers.values()].filter((entry) => entry.ready)
      return {
        running: ready.length > 0,
        port: desiredPort > 0 ? desiredPort : activePort,
        addresses: ready.map((entry) => entry.bound.address),
        errors: [...bindErrors.values()].filter((value) => value !== ''),
      }
    },
    close() {
      closed = true
      portGeneration += 1
      picking = false
      activePort = 0
      for (const entry of servers.values()) closeEntry(entry)
      servers.clear()
      bindErrors.clear()
      for (const socket of [...trackedSockets]) {
        try {
          socket.destroy()
        } catch {
          /* 忽略 */
        }
      }
      trackedSockets.clear()
    },
  }
}

function safeGet(ctx, key) {
  try {
    return ctx.get(key)
  } catch {
    return undefined
  }
}

/**
 * 内网访问控制器：读取开关、周期性重算局域网地址并启停代理与机器名发现。
 */
export function createLanAccess(ctx, options = {}) {
  const log = options.log ?? ((message) => { try { console.log(message) } catch { /* 忽略 */ } })
  const getHostname = options.hostname ?? (() => osHostname())
  const collect = options.collectAddresses ?? (() => collectLanAddresses())
  const discoveryFactory = options.startDiscovery ?? startLanDiscovery
  const proxyFactory = options.createProxy ?? createLanProxy
  const REFRESH_MS = options.refreshMs ?? 15000

  function webTarget() {
    const webServer = safeGet(ctx, 'webServer')
    if (webServer === undefined || webServer === null) return undefined
    let port
    try {
      port = webServer.port
    } catch {
      return undefined
    }
    if (!Number.isInteger(port) || port <= 0) return undefined
    const rawHost = typeof webServer.host === 'string' && webServer.host !== '' ? webServer.host : '127.0.0.1'
    const protocol = webServer.protocol === 'https:' ? 'https:' : 'http:'
    const host = isUnspecifiedHost(rawHost) ? '127.0.0.1' : rawHost
    return { host, port, protocol, bindHost: rawHost }
  }

  const credential = createCredential(ctx, webTarget, log)
  let enabled = false
  let desiredPort = DEFAULT_LAN_PORT
  let timer
  let proxy
  let discovery
  let discoverySignature = ''
  let snapshot = {
    enabled: false,
    running: false,
    port: 0,
    configuredPort: DEFAULT_LAN_PORT,
    hostname: '',
    addresses: [],
    urls: [],
    discovery: { mdns: { listening: false, error: '' }, llmnr: { listening: false, error: '' } },
    errors: [],
  }

  function buildUrls(hostname, port, addresses) {
    if (addresses.length === 0) return []
    const urls = []
    const seen = new Set()
    for (const name of lanHostnames(hostname)) {
      const url = `http://${name}:${port}`
      if (!seen.has(url)) {
        seen.add(url)
        urls.push({ url, kind: 'hostname' })
      }
    }
    for (const item of addresses) {
      const address = typeof item === 'string' ? item : item?.address
      if (typeof address !== 'string' || address === '') continue
      const url = `http://${address}:${port}`
      if (!seen.has(url)) {
        seen.add(url)
        urls.push({ url, kind: 'ip' })
      }
    }
    return urls
  }

  function reconcile() {
    if (!enabled) return
    const target = webTarget()
    if (target === undefined) return
    let addresses = []
    try {
      const collected = collect?.()
      addresses = Array.isArray(collected) ? collected : []
    } catch {
      addresses = []
    }
    const hostname = String(getHostname() ?? '').trim().toLowerCase()
    const allowedHostnames = new Set([...lanHostnames(hostname), ...addresses.map((item) => item.address)])
    try {
      if (proxy === undefined) proxy = proxyFactory({ target, credential, log })
      proxy.update({ addresses, port: desiredPort, allowedHostnames })
    } catch (error) {
      log(`lan-access: 启动局域网代理失败 ${error?.message ?? error}`)
    }
    const signature = `${target.port}|${addresses.map((item) => item.address).join(',')}|${hostname}`
    if (signature !== discoverySignature) {
      discoverySignature = signature
      if (discovery !== undefined) {
        try {
          discovery.close()
        } catch {
          /* 忽略 */
        }
        discovery = undefined
      }
      if (addresses.length > 0) {
        try {
          discovery = discoveryFactory({
            addresses: addresses.map((item) => item.address),
            hostname,
            log,
          })
        } catch (error) {
          log(`lan-access: 启动机器名发现失败 ${error?.message ?? error}`)
        }
      }
    }
    const proxyStatus = proxy?.status?.() ?? { running: false, port: 0, addresses: [], errors: [] }
    const actualPort = Number.isInteger(proxyStatus.port) && proxyStatus.port > 0 ? proxyStatus.port : 0
    snapshot = {
      enabled: true,
      running: proxyStatus.running === true,
      port: actualPort,
      configuredPort: desiredPort,
      hostname,
      addresses: addresses.map((item) => item.address),
      urls: actualPort > 0 ? buildUrls(hostname, actualPort, addresses) : [],
      discovery: discovery?.status?.() ?? { mdns: { listening: false, error: '' }, llmnr: { listening: false, error: '' } },
      errors: proxyStatus.errors ?? [],
    }
  }

  function stop() {
    if (timer !== undefined) {
      clearInterval(timer)
      timer = undefined
    }
    if (proxy !== undefined) {
      try {
        proxy.close()
      } catch {
        /* 忽略 */
      }
      proxy = undefined
    }
    if (discovery !== undefined) {
      try {
        discovery.close()
      } catch {
        /* 忽略 */
      }
      discovery = undefined
    }
    discoverySignature = ''
    snapshot = {
      enabled: false,
      running: false,
      port: 0,
      configuredPort: desiredPort,
      hostname: '',
      addresses: [],
      urls: [],
      discovery: { mdns: { listening: false, error: '' }, llmnr: { listening: false, error: '' } },
      errors: [],
    }
  }

  return {
    update(config) {
      const want = config?.features?.lanAccess === true
      desiredPort = readConfiguredPort(config)
      if (want === enabled) {
        if (want) reconcile()
        return
      }
      enabled = want
      if (!enabled) {
        stop()
        return
      }
      reconcile()
      if (timer === undefined) {
        timer = setInterval(() => {
          try {
            reconcile()
          } catch (error) {
            log(`lan-access: 刷新局域网地址失败 ${error?.message ?? error}`)
          }
        }, REFRESH_MS)
        timer.unref?.()
      }
    },
    restart() {
      if (!enabled) return
      if (proxy !== undefined) {
        try {
          proxy.close()
        } catch {
          /* 忽略 */
        }
        proxy = undefined
      }
      snapshot = { ...snapshot, running: false, port: 0, urls: [], errors: [] }
      reconcile()
    },
    status() {
      if (enabled) {
        const proxyStatus = proxy?.status?.() ?? {}
        const port = Number.isInteger(proxyStatus.port) && proxyStatus.port > 0 ? proxyStatus.port : 0
        return {
          ...snapshot,
          enabled: true,
          running: proxyStatus.running === true,
          port,
          configuredPort: desiredPort,
          urls: port > 0 ? buildUrls(snapshot.hostname, port, snapshot.addresses) : [],
          discovery: discovery?.status?.() ?? snapshot.discovery,
          errors: proxyStatus.errors ?? [],
        }
      }
      return snapshot
    },
    dispose() {
      enabled = false
      stop()
    },
  }
}

/** 插件配置页读取内网访问状态的路由处理。 */
export function handleLanRequest(access, req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { allow: 'GET, HEAD' })
    res.end()
    return
  }
  const body = JSON.stringify({ ok: true, ...access.status() })
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(req.method === 'HEAD' ? undefined : body)
}
