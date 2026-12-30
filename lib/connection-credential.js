/**
 * 进程内的免密认证适配。
 *
 * - 0.3.x：通过 connection.authentication 注册 Provider，只认代理附带的私有请求头并返回一个 owner Peer；
 * - 0.2.x：读取 connection.browserAuth.launchToken，经回环根路径换取浏览器 Cookie，由代理转发时附带；
 * - 两套接口都不存在时降级为不加凭据（只影响需要登录的版本）。
 */
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { randomBytes, timingSafeEqual } from 'node:crypto'

function authorityOf(host, port) {
  const text = String(host)
  const bracketed = text.includes(':') && !text.startsWith('[') ? `[${text}]` : text
  return `${bracketed}:${port}`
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
 * @param {object} ctx
 * @param {() => ({ host: string, port: number, protocol: string } | undefined)} getTarget
 * @param {(message: string) => void} log
 * @param {{ headerName: string, label?: string }} options
 */
export function createConnectionCredential(ctx, getTarget, log, options) {
  const headerName = options.headerName
  const label = options.label ?? 'connection-auth'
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
      log(`${label}: 当前 DSH 没有可用的连接认证接口，代理访问不加凭据`)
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
            const value = headerOf(request?.headers, headerName)
            return sameSecret(value, secret) ? peer : undefined
          },
        })
        mode = 'peer'
        clearTimeout(timer)
        markReady()
        return
      }
    } catch (error) {
      log(`${label}: 初始化连接认证提供者失败 ${error?.message ?? error}`)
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
      log(`${label}: 初始化连接认证失败 ${error?.message ?? error}`)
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
          log(`${label}: 换取旧版 DSH 的浏览器会话 Cookie 失败，10 秒后再试`)
        }
      }
    },
    attach(headers) {
      if (mode === 'peer') {
        headers[headerName] = secret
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
