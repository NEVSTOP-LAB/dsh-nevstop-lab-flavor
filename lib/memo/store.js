/**
 * 备忘录存储：按会话分文件的插件私有 JSON，条目是任意层级的树。
 *
 * - 位置 `$DSH_HOME/plugin-data/dsh-nevstop-lab-flavor/memo/<sessionId>.json`；
 * - 与会话日志完全分离：文件损坏、缺失或删除只影响面板读取，不影响会话加载；
 * - 校验是「逐字段回落」的：坏节点丢弃、好节点照常，深度与每层数量都有上限；
 * - 有子节点的节点，`done` 恒等于子节点全部完成；父节点勾选时整组切换（全完成→全部取消，否则全部标记完成）；
 * - 写入走同目录临时文件 + rename，避免半截文件。
 */
import { constants } from 'node:fs'
import { appendFile, copyFile, mkdir, open, readdir, readFile, rename, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { normalizeMemoText, reconcileMemoNodes, richerMemoItem, similarMemoItem, supersedesMemoText } from './merge.js'

export const MEMO_VERSION = 1

const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/
const MAX_GROUPS = 400
const MAX_ITEMS_PER_GROUP = 200
const MAX_DEPTH = 5
const MAX_TITLE = 400
const MAX_PROMPT = 200
const MAX_TEXT = 800
const CALLOUTS = ['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION']
/** 条目的关闭来源：面板勾选、Agent 判断（完成/失效/重复）、宿主的机械规则。 */
const CLOSE_REASONS = ['user', 'agent-done', 'agent-obsolete', 'agent-duplicate', 'rule-superseded', 'rule-deduped', 'rule-confirmed', 'rule-semantic']

export function isSessionId(value) {
  return typeof value === 'string' && SESSION_ID.test(value)
}

export function memoRoot() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(home, 'plugin-data', 'dsh-nevstop-lab-flavor', 'memo')
}

function memoFile(sessionId) {
  if (!isSessionId(sessionId)) throw new Error('invalid session id')
  return join(memoRoot(), sessionId + '.json')
}

function calloutOf(value) {
  if (typeof value !== 'string') return undefined
  const upper = value.toUpperCase()
  return CALLOUTS.includes(upper) ? upper : undefined
}

/** 关闭来源取值；未知值按未记录处理，旧数据没有该字段时同样返回 undefined。 */
function closeReasonOf(value) {
  return typeof value === 'string' && CLOSE_REASONS.includes(value) ? value : undefined
}

function text(value, limit) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (trimmed.length <= limit) return trimmed
  return trimmed.slice(0, limit - 1).trimEnd() + '…'
}

function positiveInt(value) {
  const number = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(number) && number >= 0 ? Math.round(number) : 0
}

function newId(prefix) {
  return prefix + '_' + randomUUID().replace(/-/g, '').slice(0, 12)
}

/** 递归归一化一个节点；字符串按叶子节点处理。 */
function normalizeNode(raw, depth) {
  if (typeof raw === 'string') {
    const value = text(raw, MAX_TITLE)
    return value === '' ? null : { id: newId('m'), text: value, done: false, source: 'agent', children: [] }
  }
  if (raw === null || typeof raw !== 'object') return null
  const value = text(raw.text, MAX_TITLE)
  if (value === '') return null
  const children = []
  if (depth < MAX_DEPTH && Array.isArray(raw.children)) {
    for (const child of raw.children) {
      const node = normalizeNode(child, depth + 1)
      if (node !== null) children.push(node)
    }
  }
  const node = {
    id: typeof raw.id === 'string' && raw.id !== '' ? raw.id : newId('m'),
    text: value,
    done: raw.done === true,
    source: raw.source === 'user' ? 'user' : 'agent',
    children,
  }
  const callout = calloutOf(raw.callout)
  if (callout !== undefined) node.callout = callout
  // 原文定位：面板按它在聊天记录里找回原句，必须与正文一起持久保存。
  const quote = text(raw.quote, MAX_TEXT)
  if (quote !== '') node.quote = quote
  // 子代理父节点的结构性标记要持久保存：主会话的去重与回收靠它跳过整棵子树。
  if (raw.subagent === true) node.subagent = true
  // 兼容 0.17.15 及更早写入的子代理父节点：当时没有标记，按标题与子节点推断回来。
  else if (raw.subagent === undefined && children.length > 0 && LEGACY_SUBAGENT_LABEL.test(value)) node.subagent = true
  if (children.length > 0) node.done = children.every((child) => child.done === true)
  // 关闭来源只挂在叶子上：父项状态由子树推导，来源跟着各自的叶子走。
  const closeReason = closeReasonOf(raw.closeReason)
  if (closeReason !== undefined && node.done === true && children.length === 0) node.closeReason = closeReason
  return node
}

function normalizeGroup(raw) {
  if (raw === null || typeof raw !== 'object') return null
  const items = Array.isArray(raw.items) ? raw.items.map((item) => normalizeNode(item, 0)).filter(Boolean).slice(0, MAX_ITEMS_PER_GROUP) : []
  if (items.length === 0) return null
  const group = {
    turn: positiveInt(raw.turn),
    prompt: text(raw.prompt, MAX_PROMPT),
    items,
  }
  // 合成组标记要持久保存：面板靠它显示「(新一轮)」，写入侧靠它避开真实轮次编号。
  if (raw.newTurn === true) group.newTurn = true
  // 兼容旧版：标记曾经写进提示词，读到时按合成组处理，避免它继续冒充真实轮次。
  else if (group.prompt === NEW_TURN_LABEL) {
    group.newTurn = true
    group.prompt = ''
  }
  return group
}

export function normalizeMemo(raw, sessionId) {
  const source = raw !== null && typeof raw === 'object' ? raw : {}
  const groups = Array.isArray(source.groups) ? source.groups.map(normalizeGroup).filter(Boolean).slice(-MAX_GROUPS) : []
  return { version: MEMO_VERSION, sessionId, groups }
}

export function emptyMemo(sessionId) {
  return { version: MEMO_VERSION, sessionId, groups: [] }
}

/**
 * 统计口径：只数叶子节点；主会话待办与子代理记录分开计数。
 * `total` / `unfinished` 只含主会话待办，标题栏计数与「勾完最后一条」都按这套数；
 * 子代理收录是它自己的工作记录，单独给出 `subagentTotal` / `subagentUnfinished`。
 */
export function countMemo(doc) {
  const main = { total: 0, unfinished: 0 }
  const subagent = { total: 0, unfinished: 0 }
  const visit = (node, bucket) => {
    if (node.children.length === 0) {
      bucket.total += 1
      if (node.done !== true) bucket.unfinished += 1
      return
    }
    const nested = node.subagent === true ? subagent : bucket
    for (const child of node.children) visit(child, nested)
  }
  for (const group of doc.groups) for (const item of group.items) visit(item, main)
  return {
    total: main.total,
    unfinished: main.unfinished,
    done: main.total > 0 && main.unfinished === 0,
    subagentTotal: subagent.total,
    subagentUnfinished: subagent.unfinished,
  }
}

/** 备忘目录里是否已有数据：新装默认关闭功能，老安装据此保持开启。 */
export async function hasMemoData() {
  try {
    const names = await readdir(memoRoot())
    return names.some((name) => name.endsWith('.json'))
  } catch {
    return false
  }
}

/** 备份后缀：写入前保留上一份，主文件坏掉时按顺序回退。 */
const BACKUP_NAMES = ['.bak', '.bak.1', '.bak.2']
const STORE_LOG = '_store.log'
/** 同一会话的读改写串行化：自动收录、勾选与去重可能同时发生，不能让后写的覆盖先写的。 */
const sessionLocks = new Map()

function memoError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

async function logStore(message) {
  try {
    await appendFile(join(memoRoot(), STORE_LOG), new Date().toISOString() + ' ' + message + '\n', 'utf8')
  } catch {
    // 诊断日志失败不影响存储。
  }
}

function errorText(error) {
  if (error === null || error === undefined) return 'unknown'
  const code = typeof error.code === 'string' ? error.code : ''
  const message = typeof error.message === 'string' ? error.message : String(error)
  return [code, message].filter((part) => part !== '').join(' ')
}

function withSessionLock(sessionId, task) {
  const previous = sessionLocks.get(sessionId) || Promise.resolve()
  const run = previous.then(task, task)
  const tail = run.then(() => {}, () => {})
  sessionLocks.set(sessionId, tail)
  return run.finally(() => {
    if (sessionLocks.get(sessionId) === tail) sessionLocks.delete(sessionId)
  })
}

/** 依次读取可用的备份；返回 `{ doc, name }`，都没有时返回 `null`。 */
async function readBackup(sessionId) {
  const file = memoFile(sessionId)
  for (const suffix of BACKUP_NAMES) {
    try {
      const raw = await readFile(file + suffix, 'utf8')
      return { doc: normalizeMemo(JSON.parse(raw), sessionId), name: suffix }
    } catch {
      // 试下一份备份。
    }
  }
  return null
}

/**
 * 读取主文件并区分四种状态：
 * - `ok: true`：文件存在且合法，或本来就不存在且没有备份（首次使用）；
 * - `reason: 'read'`：文件在但读不出来（权限、占用、磁盘错误），绝不覆盖；
 * - `reason: 'parse'`：文件内容不是合法 JSON，先用备份显示，写入前把坏文件原样留档；
 * - `reason: 'missing'`：主文件不在了但备份还在，用备份显示并补齐主文件。
 * 读不出来时会尝试 `.bak` / `.bak.1` / `.bak.2`。
 */
async function readChecked(sessionId) {
  const file = memoFile(sessionId)
  let raw
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if (error !== null && error !== undefined && error.code === 'ENOENT') {
      // 主文件不在：新会话是正常空状态；如果还有备份，说明可能是崩溃/误删留下的现场，用备份顶上。
      const lostBackup = await readBackup(sessionId)
      if (lostBackup !== null) {
        await logStore('main missing ' + sessionId + ' | using ' + lostBackup.name)
        return {
          doc: lostBackup.doc,
          ok: false,
          reason: 'missing',
          exists: false,
          backup: true,
          backupName: lostBackup.name,
        }
      }
      return { doc: emptyMemo(sessionId), ok: true, exists: false }
    }
    const backup = await readBackup(sessionId)
    await logStore('read failed ' + sessionId + ' | ' + errorText(error) + (backup === null ? ' | no backup' : ' | using ' + backup.name))
    return {
      doc: backup !== null ? backup.doc : emptyMemo(sessionId),
      ok: false,
      reason: 'read',
      exists: true,
      backup: backup !== null,
      backupName: backup !== null ? backup.name : '',
      error: errorText(error),
    }
  }
  try {
    return { doc: normalizeMemo(JSON.parse(raw), sessionId), ok: true, exists: true }
  } catch (error) {
    const backup = await readBackup(sessionId)
    await logStore('parse failed ' + sessionId + ' | ' + errorText(error) + (backup === null ? ' | no backup' : ' | using ' + backup.name))
    return {
      doc: backup !== null ? backup.doc : emptyMemo(sessionId),
      ok: false,
      reason: 'parse',
      exists: true,
      backup: backup !== null,
      backupName: backup !== null ? backup.name : '',
      error: errorText(error),
    }
  }
}

export async function readMemo(sessionId) {
  if (!isSessionId(sessionId)) return emptyMemo('')
  return (await readChecked(sessionId)).doc
}

/** 面板读取：带上读取状态，区分「没有数据」与「文件读不出来」。 */
export async function readMemoState(sessionId) {
  if (!isSessionId(sessionId)) return { doc: emptyMemo(''), ok: false, exists: false, reason: 'invalid-session' }
  return readChecked(sessionId)
}

/** 轮换备份：`.bak.1` → `.bak.2`，`.bak` → `.bak.1`，当前主文件 → `.bak`。 */
async function rotateBackup(file, sessionId) {
  const backup = file + '.bak'
  try {
    await rename(backup + '.1', backup + '.2')
  } catch {
    // 没有更旧的备份。
  }
  try {
    await rename(backup, backup + '.1')
  } catch {
    // 还没有主备份。
  }
  try {
    await copyFile(file, backup)
  } catch (error) {
    // 备份失败不阻止本次写入，但留下可排查记录。
    await logStore('backup failed ' + sessionId + ' | ' + errorText(error))
  }
}

/** 坏文件原样改名留档；改名失败时拒绝写入，避免直接覆盖。 */
async function preserveCorrupt(file, sessionId) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const target = file + '.corrupt-' + stamp
  try {
    await rename(file, target)
  } catch (error) {
    await logStore('preserve corrupt failed ' + sessionId + ' | ' + errorText(error))
    throw memoError('store-preserve-failed', 'cannot preserve the unreadable memo file')
  }
  await logStore('preserved corrupt file ' + sessionId + ' -> ' + target)
  return target
}

/** Windows 上改名可能被杀毒或同步软件短暂占用：短暂重试几次。 */
async function renameWithRetry(from, to, sessionId) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await rename(from, to)
      return
    } catch (error) {
      if (attempt === 2) {
        await logStore('rename failed ' + sessionId + ' | ' + errorText(error))
        throw error
      }
      await new Promise((resolve) => setTimeout(resolve, 60 * (attempt + 1)))
    }
  }
}

/** 所有叶子的总数（含子代理记录）：空写保护用，避免只有子代理记录时被当成空文档。 */
function totalLeafCount(doc) {
  const counts = countMemo(doc)
  return counts.total + counts.subagentTotal
}

/**
 * 落盘一份文档。调用方必须已持有该会话的锁。
 *
 * 保护顺序：读失败直接拒绝 → 数值从有到全空拒绝 → 临时文件 + fsync → 坏文件留档/主文件备份 → 改名替换。
 */
async function writeDoc(sessionId, doc, state) {
  const file = memoFile(sessionId)
  const normalized = normalizeMemo(doc, sessionId)
  if (!state.ok && state.reason === 'read') {
    await logStore('refused write ' + sessionId + ' | store unreadable')
    throw memoError('store-unreadable', 'memo file is unreadable; refusing to overwrite it')
  }
  const before = totalLeafCount(state.doc)
  const after = totalLeafCount(normalized)
  if (before > 0 && after === 0) {
    await logStore('refused write ' + sessionId + ' | empty over ' + before + ' item(s)')
    throw memoError('store-empty-write', 'refusing to replace a non-empty memo with an empty one')
  }
  await mkdir(dirname(file), { recursive: true })
  // 先把新内容完整写到临时文件并落盘，再动主文件：中途失败时原文件仍在。
  const tmp = file + '.tmp-' + process.pid + '-' + randomUUID()
  const handle = await open(tmp, 'w')
  try {
    await handle.writeFile(JSON.stringify(normalized, null, 2) + '\n', 'utf8')
    await handle.sync()
  } finally {
    await handle.close()
  }
  if (state.reason === 'parse' && state.exists === true) {
    // 坏文件原样留档，再用备份（若有）继续写入。
    await preserveCorrupt(file, sessionId)
  } else if (state.ok && state.exists === true) {
    await rotateBackup(file, sessionId)
  }
  await renameWithRetry(tmp, file, sessionId)
  // 首次写入也留一份种子备份（已有备份时不覆盖），保证任何时刻至少有一份可恢复副本。
  try {
    await copyFile(file, file + '.bak', constants.COPYFILE_EXCL)
  } catch {
    // 备份已存在或复制失败都不影响本次写入。
  }
  return normalized
}

export async function writeMemo(sessionId, doc) {
  if (!isSessionId(sessionId)) throw new Error('invalid session id')
  return withSessionLock(sessionId, async () => {
    const state = await readChecked(sessionId)
    return writeDoc(sessionId, doc, state)
  })
}

/** 把被吸收条目的 id 转到吸收它的叶子身上：白名单按 id 勾选时不会因为「条目换了形态」而漏勾。 */
function transferAbsorbedIds(before, after) {
  const present = new Set(after.map((node) => node.id))
  const gone = before.filter((node) => !present.has(node.id))
  if (gone.length === 0) return after
  const leaves = []
  const collect = (node) => {
    for (const child of node.children) collect(child)
    if (node.children.length === 0) leaves.push(node)
  }
  for (const node of after) collect(node)
  const assigned = new Set()
  for (const node of gone) {
    if (assigned.has(node.id)) continue
    const target = leaves.find((leaf) => !assigned.has(leaf.id) && similarMemoItem(leaf.text, node.text))
    if (target === undefined) continue
    assigned.add(node.id)
    target.id = node.id
  }
  return after
}

/**
 * 同一条目的新写法替换旧条目时，保留用户侧的状态：id、来源、勾选结果与 callout 类型。
 * 带子任务的写法按子任务重算自身完成状态，子任务文本与旧条目叶子同名的照样保留勾选。
 */
function keepNodeState(candidate, existing) {
  const node = { ...candidate, id: existing.id, source: existing.source }
  if (node.callout === undefined && existing.callout !== undefined) node.callout = existing.callout
  if (node.quote === undefined && existing.quote !== undefined) node.quote = existing.quote
  if (node.children.length === 0) {
    node.done = existing.done
    if (existing.done === true && existing.closeReason !== undefined) node.closeReason = existing.closeReason
    return node
  }
  return markDone(node, doneLeavesOf(existing))
}

/** 收集已勾选的叶子及其关闭来源；只记完成态，用来把勾选结果搬到重写后的条目上。 */
function doneLeavesOf(node, leaves = []) {
  if (node === null || node === undefined || typeof node === 'string') return leaves
  if (node.children.length === 0) {
    if (node.done === true) leaves.push({ text: node.text, closeReason: node.closeReason })
    return leaves
  }
  for (const child of node.children) doneLeavesOf(child, leaves)
  return leaves
}

/** 按文本恢复勾选与关闭来源：命中的叶子标为完成（相似写法也算命中），父项状态继续由子树推导。 */
function markDone(node, doneLeaves) {
  const children = node.children.map((child) => markDone(child, doneLeaves))
  const next = { ...node, children }
  if (children.length > 0) {
    next.done = children.every((child) => child.done === true)
    return next
  }
  const hit = doneLeaves.find((leaf) => similarMemoItem(leaf.text, node.text))
  if (hit === undefined) return next
  next.done = true
  if (hit.closeReason !== undefined) next.closeReason = hit.closeReason
  return next
}

/**
 * 轮次缺失时新开一组：压缩后合成事件可能带 0 或负数轮次，
 * 这时按「现有最大轮次 + 1」新建一组并打上 `newTurn` 标记（面板显示「(新一轮)」），
 * 既不丢条目也不并进旧组。提示词是什么都照常保留，标记与提示词互不影响。
 */
const NEW_TURN_LABEL = '(新一轮)'
/** 旧版子代理父节点的标题形态：`子代理(<名字>)`；裸标题「子代理」不参与推断，避免误吞用户自建的同名节点。 */
const LEGACY_SUBAGENT_LABEL = /^子代理\s*[\(（]/

function freeTurnNumber(doc) {
  const taken = new Set(doc.groups.map((group) => group.turn))
  let turn = doc.groups.reduce((latest, group) => Math.max(latest, group.turn), 0) + 1
  while (taken.has(turn)) turn += 1
  return turn
}

/**
 * 真实轮次到来时给同号合成组让位：合成组的编号只是占位，顺延到最高编号之后，
 * 否则真实条目会并进合成组，组头仍挂着「(新一轮)」，真假轮次混在一起。
 * 让位不改变分组在文件里的位置：面板按首次写入的先后排列，后到的真实轮次追加在末尾。
 */
function releaseTurnNumber(doc, turnNumber) {
  const holder = doc.groups.find((group) => group.turn === turnNumber && group.newTurn === true)
  if (holder === undefined) return
  holder.turn = freeTurnNumber(doc)
}

/**
 * 自动收录的防重复签名：同一次回复被真实回合与合成事件各触发一次时只提取一次。
 * @param turn - 落点轮次。
 * @param reply - 回复全文。
 * @param scope - 可选归属标记（子代理名字等），同一轮里不同子代理的相同回复不应互相顶掉。
 */
export function captureSignature(turn, reply, scope) {
  const value = typeof reply === 'string' ? reply : ''
  const number = Number.isFinite(Number(turn)) ? Number(turn) : 0
  const extra = typeof scope === 'string' && scope !== '' ? '|' + scope : ''
  return number + '|' + value.length + '|' + value.slice(0, 48) + extra
}

/**
 * 子代理收录节点的标题：`子代理(<名字>)`；拿不到名字时退回「子代理」。
 * 嵌套子代理的 `self` 是斜杠路径（如 `reviewer/checker`），标题只取最后一段。
 * @param name - 子代理名称（`subagents.namesOf().self`）。
 */
export function subagentMemoLabel(name) {
  const full = text(name, 120)
  const leaf = full.split('/').filter((part) => part !== '').pop() || ''
  const value = text(leaf, 60)
  return value === '' ? '子代理' : '子代理(' + value + ')'
}

/** 整棵树的节点 id：统计写入结果时子代理节点下的条目也要算进去。 */
function nodeIdsOf(nodes, ids = new Set()) {
  for (const node of nodes) {
    ids.add(node.id)
    nodeIdsOf(node.children, ids)
  }
  return ids
}

/**
 * 追加一条或多条待办到指定轮次的分组，条目可以是树。
 * 同轮内按内容去重：换措辞、拆成子项的重复不再写入；带子任务的写法替换平铺写法并保留勾选状态。
 * 给 `parentText` 时把条目挂到该标题的节点下（子代理收录用），同名节点复用并继续追加。
 */
export async function addMemoItems(sessionId, options) {
  if (!isSessionId(sessionId)) throw new Error('invalid session id')
  return withSessionLock(sessionId, () => addMemoItemsLocked(sessionId, options))
}

async function addMemoItemsLocked(sessionId, { turn, prompt, items, parentText }) {
  const state = await readChecked(sessionId)
  const doc = state.doc
  const requestedTurn = positiveInt(turn)
  const synthetic = requestedTurn < 1
  if (!synthetic) releaseTurnNumber(doc, requestedTurn)
  const turnNumber = synthetic ? freeTurnNumber(doc) : requestedTurn
  const promptText = text(prompt, MAX_PROMPT)
  let group = synthetic ? undefined : doc.groups.find((entry) => entry.turn === turnNumber)
  if (group === undefined) {
    group = { turn: turnNumber, prompt: promptText, items: [] }
    if (synthetic) group.newTurn = true
    // 追加到末尾而不是按轮号插入：面板顺序就是分组第一次写入的先后。
    doc.groups.push(group)
  } else if (group.prompt === '' && promptText !== '') {
    group.prompt = promptText
  }
  // 子代理收录：同一轮里同名子代理只留一个父节点，后续条目继续往它的子节点里加。
  const parentLabel = text(parentText, MAX_TITLE)
  let parent = null
  if (parentLabel !== '') {
    parent = group.items.find((node) => node.text === parentLabel && node.children.length > 0) || null
    if (parent === null) {
      parent = { id: newId('m'), text: parentLabel, done: false, source: 'agent', children: [], subagent: true }
      group.items.push(parent)
    }
  }
  const container = parent !== null ? parent.children : group.items
  const incoming = []
  const replaced = []
  for (const raw of Array.isArray(items) ? items : []) {
    const item = normalizeNode(raw, 0)
    if (item === null) continue
    incoming.push(item)
    // 每次都跟当前清单比：上一条替换掉旧写法后，后面的条目要跟新写法比才判得准。
    const at = container.findIndex((existing) => similarMemoItem(existing.text, item.text))
    if (at < 0) {
      container.push(item)
      continue
    }
    if (richerMemoItem(item, container[at])) {
      const kept = container[at]
      container[at] = keepNodeState(item, kept)
      replaced.push(kept.id)
    }
  }
  // 与自动收录路径同一套规则：子任务已经平铺收录过的，平铺条目让位给带子任务的条目。
  // 只有被吸收掉的条目才把勾选结果搬到新条目上，未涉及的条目保持原状。
  const beforeReconcile = container.slice()
  let next = reconcileMemoNodes(container)
  const surviving = new Set(next.map((item) => item.id))
  const doneLeaves = []
  for (const node of beforeReconcile) if (!surviving.has(node.id)) doneLeavesOf(node, doneLeaves)
  next = transferAbsorbedIds(beforeReconcile, next)
  if (doneLeaves.length > 0) next = next.map((node) => markDone(node, doneLeaves))
  if (next.length > MAX_ITEMS_PER_GROUP) next = next.slice(-MAX_ITEMS_PER_GROUP)
  if (parent !== null) {
    parent.children = next
    parent.done = next.length > 0 && next.every((node) => node.done === true)
  } else {
    group.items = next
  }
  // 跨轮重复：新写法取代更早轮次里几乎逐字相同的未完成条目，旧的那条自动勾掉。
  // 作用域跟着落点走：子代理的收录只回收它自己名下的旧条目，主会话待办照旧不受影响。
  const superseded = supersedeEarlier(group, doc, incoming, parent === null ? '' : parentLabel)
  const saved = await writeDoc(sessionId, doc, state)
  // 实际落进面板的条目数：新写入的与替换掉旧写法的都算，被吸收掉的不算。
  const present = nodeIdsOf(group.items)
  const counted = new Set()
  for (const item of incoming) if (present.has(item.id)) counted.add(item.id)
  for (const id of replaced) if (present.has(id)) counted.add(id)
  return { doc: saved, turn: group.turn, newTurn: group.newTurn === true, added: counted.size, skipped: incoming.length - counted.size, superseded, ...countMemo(saved) }
}

/** 找到节点及其祖先链（根在前）；找不到返回 null。 */
function trailOf(nodes, nodeId, trail = []) {
  for (const node of nodes) {
    const next = [...trail, node]
    if (node.id === nodeId) return next
    const nested = trailOf(node.children, nodeId, next)
    if (nested !== null) return nested
  }
  return null
}

/** 收集所有文本相似的叶子及其祖先链；跨轮重复的条目会全部命中。 */
function leafTrailsOf(nodes, text, trail = [], found = []) {
  for (const node of nodes) {
    const next = [...trail, node]
    if (node.children.length === 0) {
      if (similarMemoItem(node.text, text)) found.push(next)
      continue
    }
    leafTrailsOf(node.children, text, next, found)
  }
  return found
}

/**
 * 短引的唯一匹配：规范化后不足 8 个字符的引文不会走包含匹配，
 * 这里只在整个面板恰好一条叶子包含它时命中，避免用两三个字勾错条目。
 * @param doc - 备忘录文档。
 * @param text - 原文短引。
 * @returns 命中的叶子祖先链；没有命中或多条命中时返回 `null`。
 */
function uniqueShortQuoteTrail(doc, text) {
  const quote = normalizeMemoText(text)
  if (quote.length < 3) return null
  const found = []
  const visit = (nodes, trail) => {
    for (const node of nodes) {
      const next = [...trail, node]
      if (node.children.length === 0) {
        if (normalizeMemoText(node.text).includes(quote)) found.push(next)
        continue
      }
      visit(node.children, next)
    }
  }
  for (const group of doc.groups) visit(group.items, [])
  return found.length === 1 ? found[0] : null
}

/** 自底向上重算祖先的推导状态。 */
function recomputeTrail(trail) {
  for (let index = trail.length - 2; index >= 0; index -= 1) {
    trail[index].done = trail[index].children.every((child) => child.done === true)
  }
}

/**
 * 仍未完成的叶子及其轮次与 id，供 Agent 在勾选前先看清单、也给自动回收当白名单。
 * 不按条数截断：清单本身就是 Agent 判断的依据。
 * @param doc - 备忘录文档。
 * @param options - `includeSubagents: false` 时跳过「子代理(<名字>)」子树（主会话的自动回收与去重不看它）。
 */
export function openMemoItems(doc, options) {
  const includeSubagents = !(options !== null && options !== undefined && options.includeSubagents === false)
  const open = []
  const visit = (node, turn, newTurn, underSubagent) => {
    if (!includeSubagents && node.subagent === true) return
    const flagged = underSubagent || node.subagent === true
    if (node.children.length === 0) {
      if (node.done !== true) {
        const item = { id: node.id, turn, text: node.text }
        if (newTurn) item.newTurn = true
        if (flagged) item.subagent = true
        open.push(item)
      }
      return
    }
    for (const child of node.children) visit(child, turn, newTurn, flagged)
  }
  for (const group of doc.groups) for (const item of group.items) visit(item, group.turn, group.newTurn === true, false)
  return open
}

/**
 * 把整份文档摊平成可读列表：父项在前、子项随后，带层级深度。
 * @param doc - 备忘录文档。
 * @returns `{ turn, id, text, done, depth, callout? }[]`，按文档顺序。
 */
export function flattenMemoItems(doc) {
  const rows = []
  const visit = (node, turn, depth, newTurn, underSubagent) => {
    const flagged = underSubagent || node.subagent === true
    const row = { turn, id: node.id, text: node.text, done: node.done === true, depth }
    if (newTurn) row.newTurn = true
    if (flagged) row.subagent = true
    if (node.callout !== undefined) row.callout = node.callout
    if (node.closeReason !== undefined) row.closeReason = node.closeReason
    rows.push(row)
    for (const child of node.children) visit(child, turn, depth + 1, newTurn, flagged)
  }
  for (const group of doc.groups) for (const item of group.items) visit(item, group.turn, 0, group.newTurn === true, false)
  return rows
}

/**
 * 读取提取诊断日志的尾部：只读文件末尾若干 KB，避免把整份日志读进内存。
 * @param limit - 最多返回行数（上限 200）；0 表示不读。
 * @returns 行数组；文件不存在或读取失败时为空数组。
 */
export async function readExtractLog(limit = 0) {
  const count = Number.isFinite(Number(limit)) ? Math.min(200, Math.max(0, Math.round(Number(limit)))) : 0
  if (count === 0) return []
  try {
    const file = join(memoRoot(), '_extract.log')
    const info = await stat(file)
    const tailBytes = Math.min(info.size, 64 * 1024)
    if (tailBytes === 0) return []
    const handle = await open(file, 'r')
    try {
      const buffer = Buffer.alloc(tailBytes)
      const { bytesRead } = await handle.read(buffer, 0, tailBytes, info.size - tailBytes)
      const lines = buffer.subarray(0, bytesRead).toString('utf8').split(/\r?\n/).filter((line) => line !== '')
      // 从文件中间读起时第一行是残行，丢掉。
      if (info.size > tailBytes && lines.length > 0) lines.shift()
      return lines.slice(-count)
    } finally {
      await handle.close()
    }
  } catch {
    return []
  }
}

/** 叶子文本的排序键：轮次优先（留最新的），同轮时取信息更全的。 */
function leafScore(entry) {
  return [entry.group.turn, normalizeMemoText(entry.node.text).length]
}

function betterThan(left, right) {
  if (left[0] !== right[0]) return left[0] > right[0]
  return left[1] > right[1]
}

/**
 * 复查去重：面板里同一件事留下的多条未完成叶子只留一条，其余标为完成。
 * 判据与写入去重一致（换措辞也算同一条）；保留最新的一条，同轮时保留信息更全的。
 * 只在同一作用域内配对：主会话条目之间、同一名字的子代理子树之间各算各的，
 * 子代理的记录不会勾掉主会话待办，主会话也不会勾掉它。
 * @param doc - 备忘录文档（就地修改）。
 * @returns `{ count, merges }`：被标为完成的条数，以及每对合并的原文（供日志审计）。
 */
export function dedupeMemoItems(doc) {
  const open = []
  const collect = (nodes, group, trail, scope) => {
    for (const node of nodes) {
      const nodeScope = node.subagent === true ? node.text : scope
      const next = [...trail, node]
      if (node.children.length === 0) {
        if (node.done !== true) open.push({ node, group, trail: next, scope: nodeScope })
        continue
      }
      collect(node.children, group, next, nodeScope)
    }
  }
  for (const group of doc.groups) collect(group.items, group, [], '')
  const dropped = new Set()
  const merges = []
  for (let index = 0; index < open.length; index += 1) {
    if (dropped.has(index)) continue
    for (let other = index + 1; other < open.length; other += 1) {
      if (dropped.has(other)) continue
      if (open[index].scope !== open[other].scope) continue
      if (!similarMemoItem(open[index].node.text, open[other].node.text)) continue
      const keepIndex = betterThan(leafScore(open[index]), leafScore(open[other])) ? index : other
      const dropIndex = keepIndex === index ? other : index
      dropped.add(dropIndex)
      open[dropIndex].node.done = true
      open[dropIndex].node.closeReason = 'rule-deduped'
      recomputeTrail(open[dropIndex].trail)
      merges.push({ kept: open[keepIndex].node.text, dropped: open[dropIndex].node.text })
      if (dropIndex === index) break
    }
  }
  return { count: merges.length, merges }
}

/**
 * 按 id 勾选一批叶子条目：语义判重的结果只走这里，调用方已把「本轮新增」的 id 过滤掉。
 * 未完成、存在且是叶子的才勾；父项状态按祖先链重算。
 * @param sessionId - 会话标识。
 * @param ids - 要勾掉的叶子 id。
 * @param reason - 关闭来源，默认 `rule-semantic`。
 * @returns `{ ok, count, texts }`：实际勾掉的条数与被勾掉的原文。
 */
export async function closeMemoItemsByIds(sessionId, ids, reason = 'rule-semantic') {
  if (!isSessionId(sessionId)) return { ok: false, error: 'invalid-session', count: 0, texts: [] }
  const wanted = new Set(Array.isArray(ids) ? ids.filter((id) => typeof id === 'string' && id !== '') : [])
  if (wanted.size === 0) return { ok: true, count: 0, texts: [] }
  const closeReason = closeReasonOf(reason) !== undefined ? reason : 'rule-semantic'
  return withSessionLock(sessionId, async () => {
    const state = await readChecked(sessionId)
    if (!state.ok && state.reason === 'read') return { ok: false, error: 'store-unreadable', count: 0, texts: [] }
    const doc = state.doc
    const texts = []
    const walk = (nodes, trail) => {
      for (const node of nodes) {
        const next = [...trail, node]
        if (node.children.length === 0) {
          if (node.done === true) continue
          if (!wanted.has(node.id)) continue
          node.done = true
          node.closeReason = closeReason
          recomputeTrail(next)
          texts.push(node.text)
          continue
        }
        walk(node.children, next)
      }
    }
    for (const group of doc.groups) walk(group.items, [])
    if (texts.length > 0) await writeDoc(sessionId, doc, state)
    return { ok: true, count: texts.length, texts }
  })
}

/**
 * 在会话锁内完成「读 → 复查去重 → 写回」：调用方不要自己 read + write，避免中间被别的写入插队。
 * 读失败时不做任何写入。
 * @param sessionId - 会话标识。
 * @returns `{ ok, count, merges }`。
 */
export async function dedupeStoredMemo(sessionId) {
  if (!isSessionId(sessionId)) return { ok: false, error: 'invalid-session', count: 0, merges: [] }
  return withSessionLock(sessionId, async () => {
    const state = await readChecked(sessionId)
    if (!state.ok && state.reason === 'read') return { ok: false, error: 'store-unreadable', count: 0, merges: [] }
    const doc = state.doc
    const result = dedupeMemoItems(doc)
    if (result.count > 0) await writeDoc(sessionId, doc, state)
    return { ok: true, count: result.count, merges: result.merges }
  })
}

/** 明确的完成说法：只有这些才算「这条已经不需要跟了」。 */
const DONE_SIGNALS = ['已修复', '已修好', '已改正', '已解决', '已处理', '已更新', '已补齐', '已补上', '已通过', '修复完成', '验证通过', 'fixed', 'resolved', 'verified', '✅', '✔', '✓']
/** 同一行里的否定写法：否定优先，不按完成处理。 */
const NOT_DONE = /(?:未|没|尚未|仍未|不需|不用)(?:修复|解决|完成|通过|处理|更新|补上|补齐|验证)/

/** 命中位置所在的一行：完成信号与条目原文必须落在同一行才算数。 */
function lineAt(text, index) {
  const start = text.lastIndexOf('\n', index - 1) + 1
  const end = text.indexOf('\n', index)
  return text.slice(start, end < 0 ? text.length : end)
}

/** 在回复里找到条目原文所在的那一行；先按保存的原文摘录，再退回条目正文。 */
function confirmLineOf(reply, node) {
  const candidates = [node.quote, node.text]
  for (const value of candidates) {
    if (typeof value !== 'string' || value === '') continue
    const at = reply.indexOf(value)
    if (at >= 0) return lineAt(reply, at)
  }
  return ''
}

function saysDone(line) {
  if (line === '') return false
  if (NOT_DONE.test(line)) return false
  const lower = line.toLowerCase()
  return DONE_SIGNALS.some((signal) => lower.includes(signal))
}

/**
 * 回合结束的确定性确认：本轮回复里点到某条未完成条目的原文、且同一行写明「已修复 / 已通过」这类说法，
 * 就把它标为完成（关闭来源 `rule-confirmed`）。不需要模型判断，也不改任何文本。
 * 只在同一作用域内生效：主会话回复不动子代理记录，子代理回复只回收它自己名下的条目。
 * @param doc - 备忘录文档（就地修改）。
 * @param options - `reply` 本轮回复全文；`scope` 空串表示主会话，否则是子代理节点标题。
 * @returns `{ count, pairs }`：确认条数与每对的原文短引（供日志审计）。
 */
export function confirmResolvedItems(doc, options) {
  const source = options !== null && options !== undefined ? options : {}
  const reply = typeof source.reply === 'string' ? source.reply : ''
  const scope = typeof source.scope === 'string' ? source.scope : ''
  if (reply === '') return { count: 0, pairs: [] }
  let count = 0
  const pairs = []
  const walk = (nodes, trail, leafScope) => {
    for (const node of nodes) {
      const nodeScope = node.subagent === true ? node.text : leafScope
      const next = [...trail, node]
      if (node.children.length === 0) {
        if (node.done === true) continue
        if (nodeScope !== scope) continue
        if (!saysDone(confirmLineOf(reply, node))) continue
        node.done = true
        node.closeReason = 'rule-confirmed'
        recomputeTrail(next)
        count += 1
        if (pairs.length < 3) pairs.push(node.text)
        continue
      }
      walk(node.children, next, nodeScope)
    }
  }
  for (const group of doc.groups) walk(group.items, [], '')
  return { count, pairs }
}

/**
 * 在会话锁内完成「读 → 确认已修复 → 写回」。
 * @param sessionId - 会话标识。
 * @param options - 见 `confirmResolvedItems`。
 * @returns `{ ok, count, pairs }`。
 */
export async function confirmStoredMemo(sessionId, options) {
  if (!isSessionId(sessionId)) return { ok: false, error: 'invalid-session', count: 0, pairs: [] }
  return withSessionLock(sessionId, async () => {
    const state = await readChecked(sessionId)
    if (!state.ok && state.reason === 'read') return { ok: false, error: 'store-unreadable', count: 0, pairs: [] }
    const doc = state.doc
    const result = confirmResolvedItems(doc, options)
    if (result.count > 0) await writeDoc(sessionId, doc, state)
    return { ok: true, count: result.count, pairs: result.pairs }
  })
}

/**
 * 勾选或取消勾选已有条目：优先按 id 精确定位，其次按文本相似匹配叶子；父项状态随之推导。
 * 只改状态，不新增条目；匹配不到时原样返回给 Agent 判断。
 * @param sessionId - 会话标识。
 * @param options - `items` 每项为 `{ id?, text?, done?, reason? }`；`done` 缺省为 true，
 *   `reason` 取 `done`（默认）/`obsolete`/`duplicate`，落库成对应的 `agent-*` 关闭来源。
 * @returns 更新条数、已是最新状态条数、未匹配文本与总数、计数、未完成总数与未完成清单。
 */
export async function updateMemoItems(sessionId, options) {
  if (!isSessionId(sessionId)) return { ok: false, error: 'invalid-session', updated: 0, unchanged: 0, unmatched: [], unmatchedTotal: 0, open: [], openTotal: 0 }
  return withSessionLock(sessionId, () => updateMemoItemsLocked(sessionId, options))
}

/** 把 Agent 给出的理由映射成落库的关闭来源；未知值按「完成」处理。 */
function agentCloseReason(value) {
  if (value === 'obsolete') return 'agent-obsolete'
  if (value === 'duplicate') return 'agent-duplicate'
  return 'agent-done'
}

/** 找到 id 对应的叶子及其祖先链；命中父项或找不到时返回 null。 */
function leafTrailOfId(nodes, nodeId, trail = []) {
  for (const node of nodes) {
    const next = [...trail, node]
    if (node.id === nodeId) return node.children.length === 0 ? next : null
    const nested = leafTrailOfId(node.children, nodeId, next)
    if (nested !== null) return nested
  }
  return null
}

async function updateMemoItemsLocked(sessionId, { items }) {
  const state = await readChecked(sessionId)
  if (!state.ok && state.reason === 'read') {
    const counts = countMemo(state.doc)
    return {
      ok: false,
      error: 'store-unreadable',
      doc: state.doc,
      updated: 0,
      unchanged: 0,
      unmatched: [],
      unmatchedTotal: 0,
      ...counts,
      openTotal: counts.unfinished,
      open: openMemoItems(state.doc),
    }
  }
  const doc = state.doc
  let updated = 0
  let unchanged = 0
  const unmatched = []
  for (const raw of Array.isArray(items) ? items : []) {
    const entry = raw !== null && raw !== undefined && typeof raw === 'object' ? raw : { text: raw }
    const id = typeof entry.id === 'string' ? entry.id : ''
    const text = typeof entry.text === 'string' ? entry.text : ''
    if (id === '' && text.trim() === '') continue
    const wantDone = entry.done !== false
    const reason = agentCloseReason(typeof entry.reason === 'string' ? entry.reason : '')
    let trails = []
    if (id !== '') {
      for (const group of doc.groups) {
        const trail = leafTrailOfId(group.items, id)
        if (trail !== null) {
          trails = [trail]
          break
        }
      }
    }
    // id 失配时回退到文本：条目在写入过程中被更全的写法替换过，id 可能已经转移。
    if (trails.length === 0 && text.trim() !== '') {
      for (const group of doc.groups) trails.push(...leafTrailsOf(group.items, text))
    }
    // 短引兜底：不足 8 个字符的引文不做包含匹配，只在全表恰好一条包含它时命中。
    if (trails.length === 0 && text.trim() !== '') {
      const unique = uniqueShortQuoteTrail(doc, text)
      if (unique !== null) trails = [unique]
    }
    if (trails.length === 0) {
      unmatched.push(text.trim() !== '' ? text : id)
      continue
    }
    let touched = 0
    for (const trail of trails) {
      const leaf = trail[trail.length - 1]
      if (leaf.done === wantDone) continue
      leaf.done = wantDone
      if (wantDone) leaf.closeReason = reason
      else delete leaf.closeReason
      recomputeTrail(trail)
      touched += 1
    }
    if (touched === 0) unchanged += 1
    else updated += touched
  }
  const saved = updated > 0 ? await writeDoc(sessionId, doc, state) : doc
  const counts = countMemo(saved)
  return {
    ok: true,
    doc: saved,
    updated,
    unchanged,
    unmatched: unmatched.slice(0, 8),
    unmatchedTotal: unmatched.length,
    ...counts,
    openTotal: counts.unfinished,
    open: openMemoItems(saved),
  }
}

/** 整棵子树的叶子是否全部完成。 */
function allLeavesDone(node) {
  if (node.children.length === 0) return node.done === true
  return node.children.every(allLeavesDone)
}

/** 把整棵子树的每个节点设为同一个完成状态。 */
function setSubtreeDone(node, done) {
  node.done = done
  for (const child of node.children) setSubtreeDone(child, done)
}

/** 面板勾选产生的关闭来源：勾上记 `user`，取消时清空；父项状态继续由子树推导。 */
function applyUserClose(node, done) {
  if (node.children.length > 0) {
    for (const child of node.children) applyUserClose(child, done)
    return
  }
  if (done) node.closeReason = 'user'
  else delete node.closeReason
}

/** 收集一棵树的所有叶子文本。 */
function leafTextsOf(node, texts = []) {
  if (typeof node === 'string') {
    if (node !== '') texts.push(node)
    return texts
  }
  if (node === null || node === undefined) return texts
  if (node.children.length === 0) {
    if (typeof node.text === 'string' && node.text !== '') texts.push(node.text)
    return texts
  }
  for (const child of node.children) leafTextsOf(child, texts)
  return texts
}

/**
 * 新写法取代旧写法：更早轮次里与本轮写入叶子「几乎逐字且不比新写法更全」的未完成叶子自动标为完成。
 * - 只比较叶子：旧条目的裸标题不会因为同名新标题就被整组勾掉；
 * - 方向性判定：新写法更短时不算取代，避免短版清掉细节；
 * - 只在本轮写入的同作用域里取代：主会话写主会话的，子代理写它自己名下的，互不越界；
 * - 勾完叶子后按祖先链重算父项状态。
 * @param current - 当前轮次的分组（同组跳过）。
 * @param doc - 备忘录文档。
 * @param incoming - 本轮写入的条目。
 * @param scope - 空串表示主会话；否则是子代理节点的标题，只看同名子代理子树。
 * @returns 被勾掉的叶子数。
 */
function supersedeEarlier(current, doc, incoming, scope) {
  const texts = []
  for (const item of incoming) leafTextsOf(item, texts)
  if (texts.length === 0) return 0
  let count = 0
  for (const group of doc.groups) {
    if (group === current) continue
    if (group.turn > current.turn) continue
    const walk = (nodes, trail, leafScope) => {
      for (const node of nodes) {
        const nodeScope = node.subagent === true ? node.text : leafScope
        const next = [...trail, node]
        if (node.children.length === 0) {
          if (node.done === true) continue
          if (nodeScope !== scope) continue
          if (!texts.some((text) => supersedesMemoText(node.text, text))) continue
          node.done = true
          node.closeReason = 'rule-superseded'
          recomputeTrail(next)
          count += 1
          continue
        }
        walk(node.children, next, nodeScope)
      }
    }
    walk(group.items, [], '')
  }
  return count
}

/**
 * 勾选一个节点：叶子节点翻转自身；有子节点的节点整组切换——整组已完成时全部取消完成，否则整组标记完成。
 * @param sessionId - 会话标识。
 * @param nodeId - 目标节点 id。
 * @returns 写入后的文档与计数；找不到节点时返回错误码。
 */
export async function toggleMemoNode(sessionId, nodeId) {
  if (!isSessionId(sessionId)) return { ok: false, error: 'invalid-session' }
  return withSessionLock(sessionId, () => toggleMemoNodeLocked(sessionId, nodeId))
}

async function toggleMemoNodeLocked(sessionId, nodeId) {
  const state = await readChecked(sessionId)
  if (!state.ok && state.reason === 'read') return { ok: false, error: 'store-unreadable' }
  const doc = state.doc
  for (const group of doc.groups) {
    const trail = trailOf(group.items, nodeId)
    if (trail === null) continue
    const target = trail[trail.length - 1]
    if (target.children.length > 0) {
      const next = !allLeavesDone(target)
      setSubtreeDone(target, next)
      applyUserClose(target, next)
    } else {
      const next = target.done !== true
      target.done = next
      applyUserClose(target, next)
    }
    // 自底向上重算祖先的推导状态。
    for (let index = trail.length - 2; index >= 0; index -= 1) {
      trail[index].done = trail[index].children.every((child) => child.done === true)
    }
    const saved = await writeDoc(sessionId, doc, state)
    return { ok: true, doc: saved, ...countMemo(saved) }
  }
  return { ok: false, error: 'node-not-found' }
}

/**
 * 按给定 id 顺序重排一轮里的顶层条目：未列出的条目排在最后并保持原有相对顺序。
 * 回合结束时用它把「模型写入、规则兜底、子代理汇总」混在一起的条目按回复原文位置摆正。
 * @param sessionId - 会话标识。
 * @param options - `turn` 目标轮次，`orderedIds` 期望的顶层条目 id 顺序。
 * @returns `{ ok, moved }`：`moved` 是位置发生变化（或不在期望顺序里）的条目数。
 */
export async function reorderMemoGroup(sessionId, options) {
  if (!isSessionId(sessionId)) return { ok: false, error: 'invalid-session', moved: 0 }
  return withSessionLock(sessionId, () => reorderMemoGroupLocked(sessionId, options))
}

async function reorderMemoGroupLocked(sessionId, { turn, orderedIds }) {
  const state = await readChecked(sessionId)
  if (!state.ok && state.reason === 'read') return { ok: false, error: 'store-unreadable', moved: 0 }
  const doc = state.doc
  const group = doc.groups.find((entry) => entry.turn === positiveInt(turn))
  if (group === undefined) return { ok: true, moved: 0 }
  const rank = new Map()
  for (const id of Array.isArray(orderedIds) ? orderedIds : []) {
    if (typeof id === 'string' && !rank.has(id)) rank.set(id, rank.size)
  }
  const before = group.items.map((node) => node.id)
  const ordered = group.items
    .map((node, index) => ({ node, index, at: rank.has(node.id) ? rank.get(node.id) : Number.POSITIVE_INFINITY }))
    .sort((left, right) => (left.at === right.at ? left.index - right.index : left.at - right.at))
    .map((entry) => entry.node)
  let moved = 0
  for (let index = 0; index < ordered.length; index += 1) {
    if (before[index] !== ordered[index].id) moved += 1
  }
  if (moved === 0) return { ok: true, moved: 0 }
  group.items = ordered
  await writeDoc(sessionId, doc, state)
  return { ok: true, moved }
}

/** 分叉复制：目标已有数据时保持不变（幂等，重复调用无害）。 */
export async function copyMemo(fromSessionId, toSessionId) {
  if (!isSessionId(fromSessionId) || !isSessionId(toSessionId)) return { ok: false, error: 'invalid-session' }
  return withSessionLock(toSessionId, async () => {
    const target = await readChecked(toSessionId)
    if (!target.ok && target.reason === 'read') return { ok: false, error: 'store-unreadable' }
    const existing = target.doc
    if (existing.groups.length > 0) return { ok: true, copied: false, doc: existing, ...countMemo(existing) }
    const sourceState = await readChecked(fromSessionId)
    if (!sourceState.ok && sourceState.reason === 'read') return { ok: false, error: 'store-unreadable' }
    const source = sourceState.doc
    if (source.groups.length === 0) return { ok: true, copied: false, doc: existing, ...countMemo(existing) }
    const saved = await writeDoc(toSessionId, { ...source, sessionId: toSessionId }, target)
    return { ok: true, copied: true, doc: saved, ...countMemo(saved) }
  })
}


