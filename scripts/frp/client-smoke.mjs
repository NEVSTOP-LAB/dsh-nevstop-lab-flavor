#!/usr/bin/env node
/**
 * 公网 frp 映射 Client 侧冒烟：在受控作用域中渲染配置组件，确认表单、凭据输入与操作按钮存在。
 * 只依赖 Node 内置模块，不执行网络请求。
 */
import { readFileSync } from 'node:fs'
import { DEFAULTS } from '../../lib/config.js'

const source = readFileSync(new URL('../../lib/client.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const failures = []
const check = (value, message) => {
  if (!value) failures.push(message)
}

const start = source.indexOf('    function FrpAccessInfo(props) {')
const end = source.indexOf('    // ---------- balance ring (imported from dsh-balance-chip, MIT) ----------', start)
if (start < 0 || end < 0) throw new Error('FrpAccessInfo component block not found')
const componentSource = source.slice(start, end)

const labels = {
  'frpAccess.statusTitle': '映射状态',
  'frpAccess.loading': '正在读取公网映射状态…',
  'frpAccess.credentialsTitle': '登录与认证',
  'frpAccess.username': '登录用户名',
  'frpAccess.password': '登录密码',
  'frpAccess.passwordConfigured': '已设置密码；留空保持不变',
  'frpAccess.passwordMissing': '尚未设置密码（至少 8 位）',
  'frpAccess.token': 'frps token',
  'frpAccess.tokenConfigured': '已配置 token；留空保持不变',
  'frpAccess.tokenMissing': '尚未配置 token',
  'frpAccess.serverAddr': 'frps 服务地址',
  'frpAccess.serverAddrHint': '例如 www.supermanman.top；frpc 通过 WSS（默认 443）连接。',
  'frpAccess.serverPort': '服务端口',
  'frpAccess.publicHost': '公网域名',
  'frpAccess.publicHostHint': 'nginx 反代使用的域名，例如 www.supermanman.top。',
  'frpAccess.name': '实例名',
  'frpAccess.nameHint': '只填名称，例如 office；入口固定为 /dsh/<name>/。',
  'frpAccess.nameInvalid': '实例名只支持小写字母、数字、连字符与下划线，长度 1–64。',
  'frpAccess.certTitle': 'TLS 证书（可选）',
  'frpAccess.certHint': '默认使用系统 CA 校验 frps 证书并强制 WSS。',
  'frpAccess.caFile': 'CA 证书路径',
  'frpAccess.serverName': '证书主机名',
  'frpAccess.serverNameHint': '留空则使用 frps 服务地址。',
  'frpAccess.certFile': '客户端证书路径',
  'frpAccess.keyFile': '客户端私钥路径',
  'frpAccess.frpcPath': 'frpc 路径（可选）',
  'frpAccess.frpcPathHint': '留空自动下载并校验 frpc 0.72.1。',
  'frpAccess.save': '保存并应用',
  'frpAccess.restart': '重新连接',
}
const t = (key) => labels[key] ?? key
let hookIndex = 0
const hookValues = []
const React = {
  Fragment: 'Fragment',
  createElement: (type, props, ...children) => ({
    type,
    props: { ...(props || {}), ...(children.length > 0 ? { children: children.length === 1 ? children[0] : children } : {}) },
  }),
  useState(initial) {
    const index = hookIndex++
    if (!(index in hookValues)) hookValues[index] = typeof initial === 'function' ? initial() : initial
    return [hookValues[index], (value) => { hookValues[index] = typeof value === 'function' ? value(hookValues[index]) : value }]
  },
  useRef(initial) {
    const index = hookIndex++
    if (!(index in hookValues)) hookValues[index] = { current: initial }
    return hookValues[index]
  },
  useEffect() {},
  useCallback(fn) { return fn },
}

const scope = {
  React,
  h: React.createElement,
  DEFAULTS,
  styles: { keyHint: {}, note: {}, versionButton: {} },
  T: { borderL2: '#333', layer2: '#222', labelPrimary: '#fff', labelSecondary: '#aaa', brand: '#5686fe' },
  FRP_STATUS_URL: '/__dsh-nevstop-lab-flavor/frp',
  FRP_CREDENTIALS_URL: '/__dsh-nevstop-lab-flavor/frp/credentials',
  FRP_RESTART_URL: '/__dsh-nevstop-lab-flavor/frp/restart',
  t,
  fetch: async () => ({ json: async () => ({}) }),
  setInterval: () => 0,
  clearInterval: () => {},
}
const component = new Function('__scope__', 'with (__scope__) {\n' + componentSource + '\nreturn FrpAccessInfo\n}')(scope)
const config = {
  ...DEFAULTS,
  features: { ...DEFAULTS.features, frpAccess: true },
  frpAccess: { ...DEFAULTS.frpAccess, serverAddr: 'www.supermanman.top', publicHost: 'www.supermanman.top', name: 'office' },
}
const tree = component({ config, save: async () => true })

const routeStart = source.indexOf('    const PLUGIN_BASE_PATH = ')
const routeEnd = source.indexOf('    const KEY_BEHAVIORS', routeStart)
if (routeStart < 0 || routeEnd < 0) throw new Error('client route constants block not found')
const routeSource = source.slice(routeStart, routeEnd)
const routeFor = (href) => new Function('window', routeSource + '\nreturn { CONFIG_URL, FRP_STATUS_URL }\n')(
  { location: { href } },
)
const rootRoutes = routeFor('http://127.0.0.1:3099/')
const prefixedRoutes = routeFor('https://www.supermanman.top/dsh/office/')
check(rootRoutes.CONFIG_URL === '/__dsh-nevstop-lab-flavor/config', '根路径下插件路由保持原生根地址')
check(prefixedRoutes.CONFIG_URL === '/dsh/office/__dsh-nevstop-lab-flavor/config', '路径入口下配置路由自动带前缀')
check(prefixedRoutes.FRP_STATUS_URL === '/dsh/office/__dsh-nevstop-lab-flavor/frp', '路径入口下 frp 状态路由自动带前缀')

const nodes = []
const texts = []
const walk = (node) => {
  if (node === null || node === undefined || typeof node === 'boolean') return
  if (typeof node === 'string' || typeof node === 'number') {
    texts.push(String(node))
    return
  }
  if (Array.isArray(node)) {
    for (const item of node) walk(item)
    return
  }
  if (typeof node !== 'object') return
  nodes.push(node)
  if (node.props && 'children' in node.props) walk(node.props.children)
}
walk(tree)
const inputs = nodes.filter((node) => node.type === 'input')
const buttons = nodes.filter((node) => node.type === 'button')
check(inputs.length >= 10, '配置表单包含地址、凭据与证书输入框')
check(inputs.filter((node) => node.props.type === 'password').length === 2, '密码与 token 使用密码输入框')
check(inputs.some((node) => node.props.value === 'office'), '实例名回填当前配置')
check(buttons.some((node) => node.props.children === '保存并应用'), '存在保存并应用按钮')
check(buttons.some((node) => node.props.children === '重新连接'), '存在重新连接按钮')
check(inputs.some((node) => node.props.placeholder === '尚未配置 token'), '未配置 token 时有提示')
check(!componentSource.includes('localStorage'), '组件不直接持久化秘密')

if (failures.length > 0) {
  for (const item of failures) console.error('FAIL ' + item)
  process.exit(1)
}
console.log('frp client verified: settings form, secret inputs, save and reconnect actions')
