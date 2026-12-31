#!/usr/bin/env node
/**
 * frp 状态行 Client 侧冒烟：状态文案与色调、侧栏底部插入顺序、点击打开配置的回调与清理。
 * 只依赖 Node 内置模块；从 lib/client.js 抽取侧栏状态行代码块在受控作用域中执行。
 */
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../../lib/client.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const failures = []
const check = (value, message) => {
  if (!value) failures.push(message)
}

const start = source.indexOf('    // ---------- frp status footer ----------')
const end = source.indexOf('    // ---------- feature 1: provider label ----------', start)
if (start < 0 || end < 0) throw new Error('frp status footer block not found')
const block = source.slice(start, end)

const labels = {
  'frpAccess.footer.connected': 'frp 已连接',
  'frpAccess.footer.connecting': 'frp 连接中',
  'frpAccess.footer.registering': 'frp 注册中',
  'frpAccess.footer.provisioning': 'frp 准备中',
  'frpAccess.footer.waiting': 'frp 待配置',
  'frpAccess.footer.reconnecting': 'frp 重连中',
  'frpAccess.footer.error': 'frp 连接失败',
  'frpAccess.footer.checking': 'frp 检测中',
  'frpAccess.footer.unknown': 'frp 状态未知',
  'frpAccess.footer.title': '公网 frp 映射状态',
  'frpAccess.footer.openConfig': '点击打开配置',
  'frpAccess.state.connected': '已连接',
  'frpAccess.state.connecting': '正在连接 frps…',
  'frpAccess.state.registering': '已连接，注册入口…',
  'frpAccess.state.provisioning': '准备 frpc…',
  'frpAccess.state.waiting': '等待配置',
  'frpAccess.state.reconnecting': '连接断开，自动重连中…',
  'frpAccess.state.error': '启动失败，自动重试中…',
  'frpAccess.missing': '还需配置：{items}',
  'frpAccess.missing.token': 'frps token',
  'frpAccess.lastError': '最近错误：{error}',
  'frpAccess.failed': '读取公网映射状态失败，刷新页面重试。',
}
const t = (key) => labels[key] ?? key

function scopeWith(target) {
  return new Proxy(target, {
    has: (value, name) => typeof name === 'string',
    get: (value, name) => {
      if (name === Symbol.unscopables) return undefined
      if (typeof name !== 'string') return undefined
      if (name in target) return Reflect.get(target, name)
      if (name in globalThis) return Reflect.get(globalThis, name)
      throw new ReferenceError(name + ' is not defined')
    },
  })
}

class FakeClassList {
  constructor(element) {
    this.element = element
    this.set = new Set()
  }
  toggle(name, force) {
    const on = force === undefined ? !this.set.has(name) : Boolean(force)
    if (on) this.set.add(name)
    else this.set.delete(name)
    this.element.attributes.set('class', Array.from(this.set).join(' '))
    return on
  }
  contains(name) {
    return this.set.has(name)
  }
}

class FakeElement {
  constructor(tag, doc) {
    this.tagName = String(tag).toUpperCase()
    this.doc = doc
    this.children = []
    this.parentElement = null
    this.attributes = new Map()
    this.style = {}
    this._text = ''
    this._listeners = new Map()
    this.classList = new FakeClassList(this)
  }
  get className() {
    return Array.from(this.classList.set).join(' ')
  }
  set className(value) {
    this.classList.set = new Set(String(value).split(/\s+/).filter(Boolean))
    this.attributes.set('class', this.className)
  }
  get isConnected() {
    let current = this
    while (current !== null && current !== undefined) {
      if (current === this.doc.body) return true
      current = current.parentElement
    }
    return false
  }
  get nextElementSibling() {
    if (this.parentElement === null) return null
    const index = this.parentElement.children.indexOf(this)
    return index >= 0 ? this.parentElement.children[index + 1] ?? null : null
  }
  setAttribute(name, value) {
    this.attributes.set(name, String(value))
    if (name === 'class') this.className = String(value)
    if (name === 'id') this.id = String(value)
  }
  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null
  }
  hasAttribute(name) {
    return this.attributes.has(name)
  }
  appendChild(child) {
    if (child.parentElement !== null) child.remove()
    child.parentElement = this
    this.children.push(child)
    return child
  }
  insertBefore(child, reference) {
    if (child.parentElement !== null) child.remove()
    const index = reference === null ? this.children.length : this.children.indexOf(reference)
    if (index < 0) return child
    child.parentElement = this
    this.children.splice(index, 0, child)
    return child
  }
  remove() {
    if (this.parentElement === null) return
    const index = this.parentElement.children.indexOf(this)
    if (index >= 0) this.parentElement.children.splice(index, 1)
    this.parentElement = null
  }
  addEventListener(type, listener) {
    const list = this._listeners.get(type) ?? []
    list.push(listener)
    this._listeners.set(type, list)
  }
  dispatch(type, event) {
    for (const listener of this._listeners.get(type) ?? []) listener(event ?? { type })
  }
  get textContent() {
    return this._text + this.children.map((child) => child.textContent).join('')
  }
  set textContent(value) {
    this._text = String(value)
    for (const child of this.children) child.parentElement = null
    this.children = []
  }
  matches(selector) {
    const classContains = /^\[class\*="(.+)"\]$/.exec(selector)
    if (classContains !== null) return this.getAttribute('class') !== null && this.getAttribute('class').includes(classContains[1])
    const attrEquals = /^\[([^=\]]+)="([^"]*)"\]$/.exec(selector)
    if (attrEquals !== null) return this.getAttribute(attrEquals[1]) === attrEquals[2]
    if (selector.startsWith('[') && selector.endsWith(']')) return this.attributes.has(selector.slice(1, -1))
    if (selector.startsWith('.')) return this.classList.contains(selector.slice(1))
    if (selector.startsWith('#')) return this.id === selector.slice(1)
    return this.tagName.toLowerCase() === selector.toLowerCase()
  }
  querySelector(selector) {
    for (const child of this.children) {
      if (child.matches(selector)) return child
      const found = child.querySelector(selector)
      if (found !== null) return found
    }
    return null
  }
  querySelectorAll(selector) {
    const hits = []
    const walk = (node) => {
      for (const child of node.children) {
        if (child.matches(selector)) hits.push(child)
        walk(child)
      }
    }
    walk(this)
    return hits
  }
}

const listeners = new Set()
const intervals = []
const documentListeners = new Map()
const fakeDocument = {
  visibilityState: 'visible',
  createElement(tag) {
    return new FakeElement(tag, fakeDocument)
  },
  getElementById(id) {
    return fakeDocument.head.querySelector('#' + id)
  },
  querySelector(selector) {
    return fakeDocument.body.querySelector(selector)
  },
  querySelectorAll(selector) {
    return fakeDocument.body.querySelectorAll(selector)
  },
  addEventListener(type, listener) {
    const list = documentListeners.get(type) ?? []
    list.push(listener)
    documentListeners.set(type, list)
  },
  removeEventListener(type, listener) {
    const list = documentListeners.get(type) ?? []
    documentListeners.set(type, list.filter((item) => item !== listener))
  },
}
fakeDocument.head = new FakeElement('head', fakeDocument)
fakeDocument.body = new FakeElement('body', fakeDocument)
const foot = fakeDocument.createElement('div')
foot.className = 'sidebar_footArea_x'
const machine = fakeDocument.createElement('div')
machine.setAttribute('data-dsh-nlf-machine', '')
const settings = fakeDocument.createElement('div')
settings.className = 'sidebar_settingsArea_x'
foot.appendChild(machine)
foot.appendChild(settings)
fakeDocument.body.appendChild(foot)

const fetchCalls = []
let statusResponse = { ok: true, enabled: true, state: 'connected', publicUrl: 'https://example.com/dsh/office/', missing: [], lastError: '' }
const scopeTarget = {
  FRP_STATUS_URL: '/__dsh-nevstop-lab-flavor/frp',
  MACHINE_FOOT_SELECTOR: '[class*="_footArea"]',
  MACHINE_SETTINGS_SELECTOR: '[class*="_settingsArea"]',
  t,
  cfg: { features: { frpAccess: true } },
  listeners,
  document: fakeDocument,
  window: {
    setInterval(callback, ms) {
      const handle = { callback, ms }
      intervals.push(handle)
      return handle
    },
    clearInterval(handle) {
      const index = intervals.indexOf(handle)
      if (index >= 0) intervals.splice(index, 1)
    },
  },
  fetch(url, init) {
    fetchCalls.push({ url, init })
    return Promise.resolve({ json: () => Promise.resolve(statusResponse) })
  },
  MutationObserver: function MutationObserver() {
    this.observe = () => {}
    this.disconnect = () => {}
  },
  requestAnimationFrame: (callback) => callback(),
  setTimeout: (callback) => callback(),
  sidebarCollapsed: () => false,
}

const footer = new Function('__scope__', 'with (__scope__) {\n' + block + '\nreturn { frpFooterSummary, requestConfigCard, consumePendingConfigCard, syncFrpRow, loadFrpStatus, watchFrpStatusRow, configCardListeners }\n}')(scopeWith(scopeTarget))

const flush = async () => {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

try {
  // ---------- pure summary ----------
  const connected = footer.frpFooterSummary({ ok: true, enabled: true, state: 'connected', publicUrl: 'https://example.com/dsh/office/' }, false, t)
  check(connected.state === 'connected' && connected.label === 'frp 已连接' && connected.tone === 'ok', '已连接状态给出成功色调与短文案')
  check(connected.title.includes('https://example.com/dsh/office/') && connected.title.includes('点击打开配置'), '提示包含公网地址与打开配置入口')

  const reconnecting = footer.frpFooterSummary({ ok: true, enabled: true, state: 'reconnecting' }, false, t)
  check(reconnecting.label === 'frp 重连中' && reconnecting.tone === 'warn', '重连状态给出警告色调')

  const errored = footer.frpFooterSummary({ ok: true, enabled: true, state: 'error', lastError: 'frpc-start-failed', errorDetail: 'boom' }, false, t)
  check(errored.label === 'frp 连接失败' && errored.tone === 'danger' && errored.title.includes('boom'), '失败状态给出错误色调与最近错误')

  const waiting = footer.frpFooterSummary({ ok: true, enabled: true, state: 'waiting', missing: ['token'] }, false, t)
  check(waiting.label === 'frp 待配置' && waiting.title.includes('frps token'), '等待配置状态列出缺失项')

  const loading = footer.frpFooterSummary(null, false, t)
  check(loading.state === 'checking' && loading.label === 'frp 检测中' && loading.tone === 'busy', '首次读取前显示检测中')
  const unknown = footer.frpFooterSummary(null, true, t)
  check(unknown.state === 'unknown' && unknown.tone === 'warn' && unknown.title.includes('读取公网映射状态失败'), '读取失败显示状态未知')

  const disabled = footer.frpFooterSummary({ ok: true, enabled: false, state: 'disabled' }, false, t)
  check(disabled.state === 'waiting', '后端尚未启用时仍为待配置状态')

  // ---------- pending config card ----------
  footer.requestConfigCard('frpAccess')
  check(footer.consumePendingConfigCard() === 'frpAccess', '配置页未挂载时记住待展开卡片')
  let receivedCard = null
  const cardListener = (key) => { receivedCard = key }
  footer.configCardListeners.add(cardListener)
  footer.requestConfigCard('frpAccess')
  check(receivedCard === 'frpAccess' && footer.consumePendingConfigCard() === null, '配置页已挂载时立即通知展开卡片')
  footer.configCardListeners.delete(cardListener)

  // ---------- row insertion, label, click, cleanup ----------
  let opened = 0
  const dispose = footer.watchFrpStatusRow(() => { opened += 1 })
  footer.syncFrpRow()
  check(foot.children.length === 3 && foot.children[0] === machine && foot.children[1].getAttribute('data-dsh-nlf-frp') !== null && foot.children[2] === settings, '状态行插在本机标识与设置按钮之间')
  check(fakeDocument.body.querySelectorAll('[data-dsh-nlf-frp]').length === 1, '状态行只保留一份')
  const row = foot.children[1]
  check(row.tagName === 'BUTTON' && row.getAttribute('type') === 'button', '状态行使用可键盘触发的按钮')
  check(fetchCalls.length === 1 && fetchCalls[0].url === '/__dsh-nevstop-lab-flavor/frp', '启用后立即读取状态接口')
  await flush()
  check(row.textContent.includes('frp 已连接') && row.getAttribute('data-tone') === 'ok', '状态响应写入按钮文案与色调')
  check(row.getAttribute('title').includes('点击打开配置'), '悬停提示说明可点击打开配置')
  row.dispatch('click')
  check(opened === 1, '点击状态行调用打开配置回调')

  statusResponse = { ok: true, enabled: true, state: 'reconnecting', publicUrl: 'https://example.com/dsh/office/' }
  footer.loadFrpStatus()
  await flush()
  check(row.textContent.includes('frp 重连中') && row.getAttribute('data-tone') === 'warn', '后续轮询更新状态文案')
  check(intervals.length === 1 && intervals[0].ms === 4000, '轮询间隔为 4 秒')

  scopeTarget.cfg.features.frpAccess = false
  for (const listener of listeners) listener(scopeTarget.cfg)
  check(fakeDocument.body.querySelectorAll('[data-dsh-nlf-frp]').length === 0, '关闭 frp 功能后移除状态行')
  check(fakeDocument.head.querySelectorAll('style').length === 0, '关闭 frp 功能后移除状态行样式')

  dispose()
  check(listeners.size === 0 && intervals.length === 0, '卸载时清理配置监听与轮询定时器')
} catch (error) {
  failures.push('footer smoke threw: ' + (error && error.stack ? error.stack : String(error)))
}

if (failures.length > 0) {
  for (const item of failures) console.error('FAIL ' + item)
  process.exit(1)
}
console.log('frp footer verified: summary, placement, click, polling and cleanup')
