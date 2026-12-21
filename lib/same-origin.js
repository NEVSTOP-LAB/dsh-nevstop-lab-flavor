/**
 * 写入路由的同源判定。
 *
 * 浏览器的同源/同站标记、缺省或不透明 Origin、Electron 自定义协议来源按本机外壳处理；
 * DSH Desktop 的 `dsh-app://app` 请求先在主进程校验 Origin，再删除 Origin/Host/Cookie
 * 并以桌面会话 Cookie 转发到 Host，因此 Host 收到的无 Origin 请求是已认证的同源请求。
 * 带外部 http(s) Origin 的跨站请求仍被拒绝；反向代理/隧道访问时比较 Host 与 X-Forwarded-Host。
 */
export function sameOrigin(req) {
  const headers = req?.headers || {}
  const site = headers['sec-fetch-site']
  if (site === 'same-origin' || site === 'same-site' || site === 'none') return true
  const origin = headers.origin
  if (typeof origin !== 'string' || origin === '' || origin === 'null') return true
  let parsed
  try {
    parsed = new URL(origin)
  } catch {
    return false
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return true
  const forwarded = typeof headers['x-forwarded-host'] === 'string'
    ? headers['x-forwarded-host'].split(',')[0].trim()
    : ''
  return [headers.host, forwarded].some((value) => typeof value === 'string' && value !== '' && value === parsed.host)
}
