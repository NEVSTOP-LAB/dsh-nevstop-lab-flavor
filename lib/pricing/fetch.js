/**
 * 取价格数据用的最小 HTTP 客户端。
 *
 * 只依赖 Node 内置模块：跟随重定向、限制响应大小、超时即止。
 * 默认连接排序在部分网络下会因 Happy Eyeballs 过早放弃，首次失败后改用 IPv4 再试一次。
 */
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'

const MAX_BYTES = 4 * 1024 * 1024
const MAX_REDIRECTS = 4
const USER_AGENT = 'dsh-nevstop-lab-flavor (+https://github.com/NEVSTOP-LAB/dsh-nevstop-lab-flavor)'

function once(url, { timeoutMs, family, headers }) {
  return new Promise((resolve, reject) => {
    let target
    try {
      target = new URL(url)
    } catch {
      reject(new Error('invalid url'))
      return
    }
    const send = target.protocol === 'http:' ? httpRequest : httpsRequest
    const options = {
      method: 'GET',
      timeout: timeoutMs,
      headers: { 'user-agent': USER_AGENT, accept: 'text/html,application/json;q=0.9,*/*;q=0.8', ...headers },
    }
    if (family !== undefined) options.family = family
    const req = send(target, options, (res) => {
      const status = res.statusCode ?? 0
      if (status >= 300 && status < 400 && typeof res.headers.location === 'string') {
        res.resume()
        resolve({ status, location: new URL(res.headers.location, target).toString(), body: '' })
        return
      }
      let size = 0
      const chunks = []
      res.on('data', (chunk) => {
        size += chunk.length
        if (size > MAX_BYTES) {
          req.destroy(new Error('response too large'))
          return
        }
        chunks.push(chunk)
      })
      res.on('end', () => resolve({ status, body: Buffer.concat(chunks).toString('utf8') }))
      res.on('error', reject)
    })
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', reject)
    req.end()
  })
}

/**
 * 读取一个 URL 的文本。
 * @param url - 绝对地址。
 * @param options - `timeoutMs` 单次请求超时，`attempts` 总尝试次数。
 * @returns 响应文本；非 2xx 抛错。
 */
export async function fetchText(url, options = {}) {
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 15000
  const attempts = Number.isFinite(options.attempts) && options.attempts > 0 ? Math.round(options.attempts) : 3
  let last = null
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const family = attempt === 0 ? undefined : 4
    try {
      let current = url
      for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
        const response = await once(current, { timeoutMs, family, headers: options.headers })
        if (response.location === undefined) {
          if (response.status < 200 || response.status >= 300) throw new Error('http ' + response.status)
          return response.body
        }
        current = response.location
      }
      throw new Error('too many redirects')
    } catch (error) {
      last = error
    }
  }
  throw last instanceof Error ? last : new Error('fetch failed')
}
