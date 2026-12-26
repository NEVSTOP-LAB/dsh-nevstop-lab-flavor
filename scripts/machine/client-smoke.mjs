#!/usr/bin/env node
/**
 * 本机标识 Client 侧校验：配置到显示行的换算、阈值分档、单行/多行 DOM 与设置页预览。
 *
 * 只依赖 Node 内置模块；从 lib/client.js 抽取机器标识与设置页代码块在受控作用域中执行。
 */
import { readFileSync } from 'node:fs'
import { DEFAULTS, MACHINE_ITEM_KEYS, MACHINE_METRIC_KEYS, normalizeConfig } from '../../lib/config.js'

const source = readFileSync(new URL('../../lib/client.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const failures = []
const check = (value, message) => {
  if (!value) failures.push(message)
}

function sliceBetween(startMarker, endMarker) {
  const start = source.indexOf(startMarker)
  if (start < 0) throw new Error('marker not found: ' + startMarker)
  const end = source.indexOf(endMarker, start + startMarker.length)
  if (end < 0) throw new Error('end marker not found: ' + endMarker)
  return source.slice(start, end)
}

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

function evaluate(sourceText, scope, exportExpression) {
  return new Function('__scope__', 'with (__scope__) {\n' + sourceText + '\nreturn (' + exportExpression + ')\n}')(scope)
}

const clampInt = (value, fallback, min, max) => {
  if (value === null || value === undefined || value === '') return fallback
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.round(number)))
}

const labels = {
  'machineBadge.title': '本机标识',
  'machineBadge.ip': 'IP',
  'machineBadge.profile': 'profile',
  'machineBadge.cpu': 'CPU',
  'machineBadge.memory': '内存',
  'machineBadge.disk': '磁盘',
  'machineBadge.label': '本机显示名',
  'machineBadge.labelHint': '留空则使用主机名。',
  'machineBadge.items': '显示内容',
  'machineBadge.item.hostname': '主机名',
  'machineBadge.item.ip': 'IP 地址',
  'machineBadge.item.version': 'DSH 版本',
  'machineBadge.item.profile': 'DSH profile',
  'machineBadge.item.cpu': 'CPU',
  'machineBadge.item.memory': '内存',
  'machineBadge.item.disk': '磁盘',
  'machineBadge.maxLines': '最多显示行数',
  'machineBadge.maxLinesHint': '1 行时截断；2 行及以上按内容自动换行，超出部分隐藏（1–6 行）。',
  'machineBadge.thresholds': '报警阈值',
  'machineBadge.warnLevel': '黄色阈值',
  'machineBadge.dangerLevel': '红色阈值',
  'machineBadge.thresholdHint': '按显示百分比判断。',
  'machineBadge.preview': '实时预览',
  'machineBadge.previewHint': '与左下角实际显示一致。',
  'machineBadge.previewEmpty': '至少选择一项后显示预览。',
  'machineBadge.unavailable': '读取本机信息失败。',
  'machineBadge.hostname': '主机名',
  'machineBadge.user': '登录用户',
  'machineBadge.platform': '平台',
  'machineBadge.version': 'DSH 版本',
}
const t = (key) => labels[key] ?? key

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
    this.classList = new FakeClassList(this)
  }
  get className() {
    return Array.from(this.classList.set).join(' ')
  }
  set className(value) {
    this.classList.set = new Set(String(value).split(/\s+/).filter(Boolean))
    this.attributes.set('class', this.className)
  }
  setAttribute(name, value) {
    this.attributes.set(name, String(value))
    if (name === 'class') this.className = String(value)
  }
  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null
  }
  hasAttribute(name) {
    return this.attributes.has(name)
  }
  removeAttribute(name) {
    this.attributes.delete(name)
  }
  appendChild(child) {
    if (child.parentElement !== null) child.remove()
    child.parentElement = this
    this.children.push(child)
    return child
  }
  remove() {
    if (this.parentElement === null) return
    const index = this.parentElement.children.indexOf(this)
    if (index >= 0) this.parentElement.children.splice(index, 1)
    this.parentElement = null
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
    if (selector.startsWith('.')) return this.classList.set.has(selector.slice(1))
    if (selector.startsWith('[') && selector.endsWith(']')) return this.attributes.has(selector.slice(1, -1))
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
}

const fakeDocument = {
  createElement(tag) {
    return new FakeElement(tag, fakeDocument)
  },
}

const machineScopeTarget = {
  DEFAULTS,
  clampInt,
  t,
  window: { __DSH_BOOT__: { release: { version: '0.3.0' } } },
  document: fakeDocument,
  fetch: async () => ({ json: async () => ({}) }),
  cfg: { features: { machineBadge: true }, machine: DEFAULTS.machine },
  listeners: new Set(),
  sidebarCollapsed: () => false,
  MutationObserver: function MutationObserver() {},
  requestAnimationFrame: () => {},
  setInterval: () => 0,
  clearInterval: () => {},
  console,
}
const machineScope = scopeWith(machineScopeTarget)
const machineBlock = sliceBetween('    const MACHINE_STYLE_ID', '    // ---------- queue dock')
const machine = evaluate(
  machineBlock,
  machineScope,
  '{ machineView, machineMetricOf, machineThresholdOf, machineLevelOf, machineTokenClass, machineTokenSeparator, applyMachineViewDom, machineDisplayLabel, machineVersionOf, machineIpOf, machineProfileOf, MACHINE_CSS, MACHINE_DETAIL_LINE_HEIGHT }',
)

const h = (type, props, ...children) => {
  const next = { ...(props || {}) }
  if (children.length > 0) next.children = children.length === 1 ? children[0] : children
  return { type, props: next }
}

function walk(node, visit) {
  if (node === null || node === undefined || typeof node === 'boolean') return
  if (Array.isArray(node)) {
    for (const item of node) walk(item, visit)
    return
  }
  if (typeof node !== 'object') return
  visit(node)
  if (node.props && 'children' in node.props) walk(node.props.children, visit)
}

function findNode(node, predicate) {
  let hit = null
  walk(node, (current) => {
    if (hit === null && predicate(current)) hit = current
  })
  return hit
}

function findAll(node, predicate) {
  const hits = []
  walk(node, (current) => {
    if (predicate(current)) hits.push(current)
  })
  return hits
}

try {
  const info = {
    hostname: 'lab-host',
    ip: '192.168.1.20',
    version: '0.3.0',
    profile: 'desktop',
    usage: {
      cpu: 0.25,
      memory: { ratio: 0.55 },
      disk: { ratio: 0.85 },
    },
  }

  // ---------- pure view ----------
  const defaultConfig = normalizeConfig({})
  const defaultView = machine.machineView(defaultConfig, info, t)
  check(defaultView.head.map((token) => token.key).join(',') === 'hostname,version', '默认第一行包含主机名与 DSH 版本')
  check(defaultView.details.map((token) => token.key).join(',') === 'profile,cpu,memory', '默认第二行包含 profile、CPU、内存，不含 IP 与磁盘')
  check(defaultView.details.find((token) => token.key === 'cpu').level === 'normal' && defaultView.details.find((token) => token.key === 'memory').level === 'normal', '默认阈值下 25% CPU 与 55% 内存为普通色')
  check(defaultView.maxLines === 2 && defaultView.detailLines === 1 && defaultView.single === false, '默认两行时详情占一行')
  check(defaultView.aria === '本机标识: lab-host · DSH:0.3.0 · profile: desktop · CPU: 25% · 内存: 55%', 'aria 标签按显示项生成')

  const customConfig = normalizeConfig({
    machine: {
      label: '办公室主机',
      items: { hostname: true, ip: true, version: true, profile: true, cpu: true, memory: true, disk: true },
      thresholds: { cpu: { warn: 20, danger: 70 }, memory: { warn: 50, danger: 90 }, disk: { warn: 60, danger: 80 } },
      maxLines: 4,
    },
  })
  const customView = machine.machineView(customConfig, info, t)
  check(customView.head[0].text === '办公室主机', '自定义显示名覆盖主机名')
  check(customView.details.map((token) => token.key).join(',') === 'ip,profile,cpu,memory,disk', '全部显示项按固定顺序输出')
  check(customView.details.find((token) => token.key === 'ip').text === 'IP: 192.168.1.20', 'IP 地址带标签显示')
  check(customView.details.find((token) => token.key === 'cpu').level === 'warn', 'CPU 25% 达到自定义黄色阈值 20%')
  check(customView.details.find((token) => token.key === 'memory').level === 'warn', '内存 55% 达到自定义黄色阈值 50%')
  check(customView.details.find((token) => token.key === 'disk').level === 'danger', '磁盘 85% 达到自定义红色阈值 80%')
  check(customView.maxLines === 4 && customView.detailLines === 3, '四行配置时详情最多占三行')

  const singleView = machine.machineView({ ...customConfig, machine: { ...customConfig.machine, maxLines: 1 } }, info, t)
  check(singleView.single === true && singleView.detailLines === 0 && singleView.all.length === 7, '一行配置合并全部显示项并截断')
  check(singleView.all.map((token) => token.key).join(',') === 'hostname,version,ip,profile,cpu,memory,disk', '单行仍保持固定顺序')

  const noHeadView = machine.machineView(
    normalizeConfig({ machine: { items: { hostname: false, version: false, ip: true, profile: false, cpu: false, memory: false, disk: false }, maxLines: 2 } }),
    info,
    t,
  )
  check(noHeadView.head.length === 0 && noHeadView.details.length === 1 && noHeadView.detailLines === 2, '没有第一行时详情可使用全部行数')

  const emptyView = machine.machineView(
    normalizeConfig({ machine: { items: { hostname: false, ip: false, version: false, profile: false, cpu: false, memory: false, disk: false } } }),
    info,
    t,
  )
  check(emptyView.empty === true && emptyView.all.length === 0, '全部关闭时视图为空')

  const boundary = {
    hostname: 'h',
    version: '1',
    usage: { cpu: 0.6, memory: { ratio: 0.85 }, disk: { ratio: 0.9 } },
  }
  const boundaryView = machine.machineView(
    normalizeConfig({ machine: { items: { hostname: false, version: false, profile: false, cpu: true, memory: true, disk: true } } }),
    boundary,
    t,
  )
  check(boundaryView.details.find((token) => token.key === 'cpu').level === 'warn', 'CPU 60% 达到默认黄色阈值')
  check(boundaryView.details.find((token) => token.key === 'memory').level === 'danger', '内存 85% 达到默认红色阈值')
  check(boundaryView.details.find((token) => token.key === 'disk').level === 'danger', '磁盘 90% 达到默认红色阈值')
  const below = {
    hostname: 'h',
    version: '1',
    usage: { cpu: 0.59, memory: { ratio: 0.84 }, disk: { ratio: 0.89 } },
  }
  const belowView = machine.machineView(
    normalizeConfig({ machine: { items: { hostname: false, version: false, profile: false, cpu: true, memory: true, disk: true } } }),
    below,
    t,
  )
  check(belowView.details.find((token) => token.key === 'cpu').level === 'normal', 'CPU 59% 仍为普通色')
  check(belowView.details.find((token) => token.key === 'memory').level === 'warn', '内存 84% 仍为黄色')
  check(belowView.details.find((token) => token.key === 'disk').level === 'warn', '磁盘 89% 仍为黄色')

  const missingUsage = machine.machineView(
    normalizeConfig({ machine: { items: { hostname: true, ip: true, version: true, profile: true, cpu: true, memory: true, disk: true } } }),
    { hostname: 'h', version: '1', profile: 'p' },
    t,
  )
  check(missingUsage.details.map((token) => token.key).join(',') === 'profile', '缺失 IP 与用量时只显示可用项')
  check(machine.machineMetricOf(defaultConfig, { usage: {} }, 'cpu', 'machineBadge.cpu') === null, '缺失 CPU 数据返回空')
  check(machine.machineMetricOf(defaultConfig, { usage: { memory: { ratio: null } } }, 'memory', 'machineBadge.memory') === null, '缺失内存比例返回空')
  check(machine.machineMetricOf(defaultConfig, { usage: { disk: null } }, 'disk', 'machineBadge.disk') === null, '缺失磁盘数据返回空')

  const fallbackVersion = machine.machineView(
    normalizeConfig({ machine: { items: { hostname: true, version: true, ip: false, profile: false, cpu: false, memory: false, disk: false } } }),
    { hostname: 'h' },
    t,
  )
  check(fallbackVersion.head.find((token) => token.key === 'version').text === 'DSH:0.3.0', 'Host 版本缺失时回退页面启动注入版本')
  check(machine.machineView(defaultConfig, null, t).empty === true, '本机信息未到达且没有自定义显示名时不显示空行')
  const labelOnly = machine.machineView(normalizeConfig({ machine: { label: '办公室主机' } }), null, t)
  check(labelOnly.head.map((token) => token.text).join(' | ') === '办公室主机 | DSH:0.3.0', '本机信息未到达时保留自定义显示名与启动版本兜底')

  const threshold = machine.machineThresholdOf({ machine: { thresholds: { cpu: { warn: 90, danger: 50 } } } }, 'cpu')
  check(threshold.warn === 49 && threshold.danger === 50, '客户端阈值同样保证黄色小于红色')
  check(machine.machineLevelOf(59, { warn: 60, danger: 85 }) === 'normal' && machine.machineLevelOf(60, { warn: 60, danger: 85 }) === 'warn' && machine.machineLevelOf(84, { warn: 60, danger: 85 }) === 'warn' && machine.machineLevelOf(85, { warn: 60, danger: 85 }) === 'danger', '阈值分档含边界')
  check(machine.machineTokenClass({ key: 'hostname' }) === 'nlf-machine-item nlf-machine-name' && machine.machineTokenClass({ key: 'memory' }) === 'nlf-machine-item nlf-machine-mem' && machine.machineTokenClass({ key: 'cpu' }) === 'nlf-machine-item nlf-machine-cpu', '显示项使用稳定的类名')
  check(machine.machineTokenSeparator([{ group: 'head' }, { group: 'head' }], 1) === ' | ' && machine.machineTokenSeparator([{ group: 'head' }, { group: 'detail' }], 1) === ' · ' && machine.machineTokenSeparator([{ group: 'detail' }, { group: 'detail' }], 1) === ' · ' && machine.machineTokenSeparator([{ group: 'head' }], 0) === '', '分隔符按首行与详情区分')
  check(machine.MACHINE_CSS.includes('data-level="warn"') && machine.MACHINE_CSS.includes('data-level="danger"') && machine.MACHINE_CSS.includes('flex-wrap:wrap'), '样式包含阈值着色与详情自动换行')

  // ---------- DOM rendering ----------
  const row = fakeDocument.createElement('div')
  const text = fakeDocument.createElement('span')
  text.className = 'nlf-machine-text'
  row.appendChild(text)
  machine.applyMachineViewDom(row, defaultView, fakeDocument)
  check(row.getAttribute('data-max-lines') === '2', 'DOM 行记录最多行数')
  check(text.children.length === 2 && text.children[0].className === 'nlf-machine-head' && text.children[1].className === 'nlf-machine-details', '多行 DOM 拆成首行与详情')
  check(text.children[1].style.maxHeight === '15px', '两行配置的详情最大高度为一行')
  check(text.children[0].children.map((node) => node.getAttribute('data-machine-item')).join(',') === 'hostname,version', 'DOM 首行节点顺序正确')
  check(text.children[1].children.map((node) => node.getAttribute('data-machine-item')).join(',') === 'profile,cpu,memory', 'DOM 详情节点顺序正确')
  check(text.children[1].children.find((node) => node.getAttribute('data-machine-item') === 'cpu').getAttribute('data-level') === null, '普通指标不写 data-level')
  const firstHead = text.children[0]
  machine.applyMachineViewDom(row, defaultView, fakeDocument)
  check(text.children[0] === firstHead, '相同视图不重建 DOM')
  machine.applyMachineViewDom(row, singleView, fakeDocument)
  check(row.getAttribute('data-max-lines') === '1' && text.children.length === 1 && text.children[0].className === 'nlf-machine-single', '一行配置切换为单行 DOM')
  check(text.children[0].children.length === 7, '单行 DOM 包含全部显示项')
  machine.applyMachineViewDom(row, customView, fakeDocument)
  check(row.getAttribute('data-max-lines') === '4' && text.children[1].style.maxHeight === '45px', '四行配置的详情最大高度为三行')
  check(text.children[1].children.find((node) => node.getAttribute('data-machine-item') === 'disk').getAttribute('data-level') === 'danger', 'DOM 中磁盘达到红色阈值')
  check(text.textContent.includes('办公室主机') && text.textContent.includes('IP: 192.168.1.20') && text.textContent.includes('磁盘: 85%'), 'DOM 文本包含全部配置项')

  // ---------- settings UI ----------
  const settingsScopeTarget = {
    h,
    React: { useState: (value) => [value, () => {}], useEffect: () => {} },
    DEFAULTS,
    MACHINE_ITEM_KEYS,
    MACHINE_METRIC_KEYS,
    MACHINE_DETAIL_LINE_HEIGHT: machine.MACHINE_DETAIL_LINE_HEIGHT,
    machineView: machine.machineView,
    machineTokenClass: machine.machineTokenClass,
    machineTokenSeparator: machine.machineTokenSeparator,
    t,
    styles: {
      config: {},
      note: {},
      keyRow: {},
      keyName: {},
      keyChip: {},
      keyHint: {},
      number: {},
      text: {},
    },
    T: { labelPrimary: 'primary', labelSecondary: 'secondary', labelTertiary: 'tertiary', borderL1: 'border1', borderL2: 'border2', layer1: 'layer1', layer2: 'layer2', brand: 'brand' },
    FeatureIcon: (props) => ({ type: 'FeatureIcon', props }),
    TextRow: (props) => ({ type: 'TextRow', props }),
    NumberRow: (props) => ({ type: 'NumberRow', props }),
    useMachineInfo: () => info,
    save: (next) => {
      settingsScopeTarget.saved = next
    },
    saved: null,
  }
  const settingsScope = scopeWith(settingsScopeTarget)
  const settingsBlock = sliceBetween('    /** 插件配置页里的实时预览', '    function DefaultModelPicker')
  const settings = evaluate(settingsBlock, settingsScope, '{ MachineSettings, MachinePreview, MachineItemToggle, MachineThresholdRow }')
  const tree = settings.MachineSettings({ config: customConfig })
  check(tree.type === 'div', '设置卡片渲染根节点')
  const labelRow = findNode(tree, (node) => node.type === settingsScopeTarget.TextRow && node.props.label === '本机显示名')
  check(labelRow !== null && labelRow.props.value === '办公室主机', '设置页显示名输入绑定当前配置')
  labelRow.props.onChange('新名字')
  check(settingsScopeTarget.saved.machine.label === '新名字', '修改显示名写回配置')

  const itemToggles = findAll(tree, (node) => node.type === settings.MachineItemToggle)
  check(itemToggles.length === 7, '设置页列出七个显示项开关')
  check(itemToggles.map((node) => node.props.label).join(',') === '主机名,IP 地址,DSH 版本,DSH profile,CPU,内存,磁盘', '显示项开关顺序与标签正确')
  const ipToggle = itemToggles.find((node) => node.props.label === 'IP 地址')
  check(ipToggle.props.checked === true, 'IP 开关反映当前配置')
  ipToggle.props.onChange(false)
  check(settingsScopeTarget.saved.machine.items.ip === false && settingsScopeTarget.saved.machine.items.hostname === true, '切换 IP 开关只改对应显示项')

  const linesRow = findNode(tree, (node) => node.type === settingsScopeTarget.NumberRow && node.props.label === '最多显示行数')
  check(linesRow !== null && linesRow.props.value === 4 && linesRow.props.min === 1 && linesRow.props.max === 6, '行数输入绑定当前配置并限制 1–6')
  linesRow.props.onChange(3)
  check(settingsScopeTarget.saved.machine.maxLines === 3, '修改行数写回配置')

  const thresholdRows = findAll(tree, (node) => node.type === settings.MachineThresholdRow)
  check(thresholdRows.length === 3 && thresholdRows.map((node) => node.props.label).join(',') === 'CPU,内存,磁盘', '设置页列出 CPU/内存/磁盘三组阈值')
  const cpuRow = thresholdRows.find((node) => node.props.label === 'CPU')
  check(cpuRow.props.warn === 20 && cpuRow.props.danger === 70, 'CPU 阈值输入绑定当前配置')
  cpuRow.props.onWarn(30)
  check(settingsScopeTarget.saved.machine.thresholds.cpu.warn === 30 && settingsScopeTarget.saved.machine.thresholds.cpu.danger === 70, '修改黄色阈值只改对应指标')
  cpuRow.props.onDanger(80)
  check(settingsScopeTarget.saved.machine.thresholds.cpu.danger === 80 && settingsScopeTarget.saved.machine.thresholds.cpu.warn === 20, '修改红色阈值只改对应指标')

  const previewNode = findNode(tree, (node) => node.type === settings.MachinePreview)
  check(previewNode !== null, '设置页包含实时预览组件')
  const previewTree = settings.MachinePreview(previewNode.props)
  const previewTokens = findAll(previewTree, (node) => node.props && node.props['data-machine-item'] !== undefined)
  check(previewTokens.map((node) => node.props['data-machine-item']).join(',') === 'hostname,version,ip,profile,cpu,memory,disk', '预览按配置显示全部项')
  check(previewTokens.find((node) => node.props['data-machine-item'] === 'cpu').props['data-level'] === 'warn', '预览中 CPU 按自定义阈值着色')
  check(previewTokens.find((node) => node.props['data-machine-item'] === 'disk').props['data-level'] === 'danger', '预览中磁盘按自定义阈值着色')
  const previewDetails = findNode(previewTree, (node) => node.props && node.props.className === 'nlf-machine-details')
  check(previewDetails !== null && previewDetails.props.style.maxHeight === '45px', '预览详情最大高度跟随行数配置')
  const previewRow = findNode(previewTree, (node) => node.props && node.props.className === 'nlf-machine nlf-machine-preview-row')
  check(previewRow !== null && previewRow.props['data-max-lines'] === '4', '预览行记录最多行数')

  const emptyPreview = settings.MachinePreview({ config: normalizeConfig({ machine: { items: { hostname: false, ip: false, version: false, profile: false, cpu: false, memory: false, disk: false } } }), info })
  check(JSON.stringify(emptyPreview).includes('至少选择一项后显示预览'), '全部关闭时预览给出提示')
  const unavailablePreview = settings.MachinePreview({ config: customConfig, info: null })
  check(JSON.stringify(unavailablePreview).includes('读取本机信息失败'), '本机信息不可用时预览给出提示')
  settingsScopeTarget.useMachineInfo = () => null
  const unavailableTree = settings.MachineSettings({ config: customConfig })
  check(unavailableTree !== null && JSON.stringify(unavailableTree).includes('读取本机信息失败'), '本机信息不可用时设置卡片仍可渲染并给出提示')
} catch (error) {
  failures.push('client smoke threw: ' + (error && error.stack ? error.stack : String(error)))
}

if (failures.length > 0) {
  console.error('machine client smoke failed:\n- ' + failures.join('\n- '))
  process.exit(1)
}
console.log('machine client smoke: ok')
