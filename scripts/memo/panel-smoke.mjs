#!/usr/bin/env node
/**
 * 备忘录面板渲染冒烟：把 MemoPanel 取出来放进受控作用域，宿主界面辅助函数用替身，
 * 渲染两次（有/无「上一轮漏复核」提醒），渲染期访问到未声明的名字会抛 ReferenceError。
 *
 * 只依赖 Node 内置模块；默认检查 `lib/client.js`，也可传入文件路径。
 * 失败时打印原因并以退出码 1 结束；通过输出 `memo panel smoke: ok`。
 */
import { readFileSync } from 'node:fs'

/** 面板函数结束于 4 空格缩进的独立 `}`；内部代码缩进更深，不会提前截断。 */
function extractPanel(source) {
  const text = source.replace(/\r\n/g, '\n')
  const start = text.indexOf('    function MemoPanel(props) {')
  if (start < 0) throw new Error('MemoPanel not found')
  const rest = text.slice(start)
  const end = rest.indexOf('\n    }\n')
  if (end < 0) throw new Error('MemoPanel end not found')
  return rest.slice(0, end + '\n    }'.length)
}

/**
 * 受控作用域：只解析这里给出的替身与全局对象；其余名字一律抛 ReferenceError，
 * 面板引用到作用域外的变量会在这里暴露，而不是被宿主边界吞成一条错误文案。
 */
function makeScope(overrides) {
  const target = {
    React: {
      useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
      useEffect: () => {},
      useRef: (initial) => ({ current: initial }),
      useMemo: (fn) => fn(),
      useCallback: (fn) => fn,
    },
    h: (type, props, ...children) => ({ type, props, children }),
    t: (key, vars) => key + (vars === undefined ? '' : ' ' + JSON.stringify(vars)),
    memoInputs: new Map(),
    cfg: { memo: { autoCloseDone: true } },
    window: { setTimeout, clearTimeout },
    useInput: (selector) => selector({ draft: '' }),
    memoNoopInputHook: () => '',
    memoLeavesOf: (items) => {
      const leaves = []
      const walk = (node) => {
        if (node.children !== undefined && node.children.length > 0) node.children.forEach(walk)
        else leaves.push(node)
      }
      items.forEach(walk)
      return leaves
    },
    MemoGroup: () => null,
    MemoSettingsDrawer: () => null,
    memoJumpToTurn: () => {},
    memoJumpToQuote: () => {},
    memoAppendToDraft: () => true,
    memoCopyText: () => Promise.resolve(true),
    closeMemoPanel: () => {},
    ...overrides,
  }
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

/** 收集渲染结果里的文本，用来确认提醒行出现或消失。 */
function collectText(node, out = []) {
  if (node === null || node === undefined) return out
  if (typeof node === 'string' || typeof node === 'number') {
    out.push(String(node))
    return out
  }
  if (Array.isArray(node)) {
    for (const item of node) collectText(item, out)
    return out
  }
  if (typeof node === 'object') {
    collectText(node.children, out)
    if (node.props !== null && node.props !== undefined && typeof node.props === 'object') {
      for (const value of Object.values(node.props)) if (typeof value === 'string') out.push(value)
    }
  }
  return out
}

function renderPanel(source, snapshot) {
  const panelSource = extractPanel(source)
  const store = {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    toggle: () => Promise.resolve({ ok: true }),
    refresh: () => {},
  }
  const scope = makeScope({
    memoStoreFor: () => store,
    useMemoSnapshot: () => store.getSnapshot(),
  })
  const factory = new Function('__scope__', `
    with (__scope__) {
      ${panelSource}
      return MemoPanel
    }
  `)
  const MemoPanel = factory(scope)
  return MemoPanel({ sessionId: 'sess-smoke', useInput: scope.useInput, inputActions: null })
}

const file = process.argv[2] || new URL('../../lib/client.js', import.meta.url)
const source = readFileSync(file, 'utf8')
const base = {
  status: 'ready',
  groups: [{ turn: 4, prompt: '检查面板', items: [{ id: 'm1', text: '仍未覆盖：刷新面板', done: false, children: [] }] }],
  counts: { total: 1, unfinished: 1, done: false },
  review: { missing: true, turn: 4 },
  error: '',
  store: { ok: true, reason: '', recovered: false },
}
const hinted = collectText(renderPanel(source, base))
if (!hinted.some((text) => text.startsWith('memo.reviewMissing'))) throw new Error('漏复核时没有显示提醒行')
const quiet = collectText(renderPanel(source, { ...base, review: { missing: false, turn: 0 } }))
if (quiet.some((text) => text.startsWith('memo.reviewMissing'))) throw new Error('没有漏复核时不应显示提醒行')
console.log('memo panel smoke: ok')
