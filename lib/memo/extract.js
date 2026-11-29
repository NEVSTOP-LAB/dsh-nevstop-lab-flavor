/**
 * 轻量提醒提取器：用一次小模型调用，从「本轮用户提示 + 最终回复 + 当前未完成条目」里挑出值得记住的提醒，
 * 同时回收本轮已经处理掉或过时的旧条目。
 *
 * - 输入只有这几段文本，不带历史、不建会话、不写会话日志；
 * - 输出是严格 JSON：`{ items: [{ text, callout?, children? }], resolved: string[] }`；
 * - 任何失败（无模型、超时、格式错）都返回空结果，由调用方回退到 callout 规则提取。
 */
import { memoTextMatch } from './merge.js'

/** 自动回收的匹配门槛：比跨轮取代松一点，宁可多勾同义改写。 */
const RECLAIM_COVERAGE = 0.8

const MAX_INPUT = 12000
const MAX_TEXT = 400
const MAX_OPEN_TEXT = 200
const MIN_REPLY = 2000
const CALLOUTS = ['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION']

/**
 * 内置提取指令；设置里的自定义提示词留空时使用它，分成「新增」与「审查」两段，判断逻辑用清单表达。
 *
 * 新增条目只允许逐字摘用输入里的原文：不改写、不缩写、不总结。宿主会按原文定位校验，
 * 定位不到的条目直接丢弃，因此指令与校验是同一套约束的两侧。
 */
export const DEFAULT_PROMPT = [
  '你是编码会话的备忘录提取器。输入是：本会话当前未完成的条目清单、本轮用户提示、助手最终回复。只输出 JSON，不要说明文字。',
  '',
  '## 输出格式',
  '- {"items":[{"text":"...","callout":"NOTE|TIP|IMPORTANT|WARNING|CAUTION","children":["..."]}],"resolved":["已有条目的原文开头"],"duplicates":["重复旧条目的原文开头"]}',
  '- text 只能是从「用户提示」或「助手最终回复」里逐字复制的连续原文：不改写、不缩写、不总结、不翻译、不补标点、不加引号或括号、不调整语序',
  '- 复制时只允许去掉行首的列表符号、编号、引用符号与粗体/代码记号；其余字符必须与原文完全一致',
  '- 格式也照原文：原文是 Callout 块的整块收，原文是清单的整段收（触发句作父项、每一项作子项），原文是一句的就收那句；不要自行归类、合段或包装',
  '- children 的元素同样只能是逐字原文，最多嵌套 3 层',
  '- 没有可记内容时返回 {"items":[],"resolved":[],"duplicates":[]}',
  '',
  '## 新增（items）：这轮要新记什么',
  '- 只收本轮真正新增、用户之后必须处理或记住的内容；能并进同一条就并，一轮通常 0–3 条',
  '- 自指的过程说明不要收：你下回合要做什么、你建议怎么改、你给的选项菜单、你在等你上一条的回复——这些都不是用户待办',
  '- 先问「谁来做」：只收用户要记住或动手的事。助手自述的后续动作一律不收，即使写在 callout 或清单里：下一轮我会看日志、等 reviewer 的结论、拿到 PASS 我再更新 PR、验证计划「如果……就说明……」、「下一轮观察 X」这类观察项',
  '- 但需要用户拍板或回答的问题要收：直接摘用回复里那句提问或结论本身，不要改写成「等用户决定 X」',
  '- 用户要记住的限制、要用户后续确认或执行的决策，各成一条',
  '- 只有原文本身是 Callout 块时才填 callout：整块正文全文照抄，类型照它的标记；普通句子、普通引用、普通清单一律不填 callout，也不要加原文里没有的标题、前缀或格式',
  '- 回复里的待办清单整段收录：清单上方那句触发句的原文作父项，清单的每一项原文各成一个子项，不挑选、不合并、不删减；父项必须能在原文里逐字找到，找不到就不设父项、把清单项直接列成条目；「宁少勿多」不适用于这类清单',
  '- 每条 text 必须能在输入里原样找到；找不到就不要输出——宿主会丢弃定位不到原文的条目',
  '- 条目顺序与原文中首次出现的顺序一致：不按类型分组、不按重要性重排、不把 callout 挪到一端',
  '- 同一段原文只输出一条，留信息最全的那条；已写成父项带子任务的，不要再单独输出它的子项',
  '- 排除三类：过程叙述、对已改代码的复述、与本轮已列条目重复的说法（同一段原文、它的子集或相邻句都算重复）',
  '',
  '## 审查（resolved）：哪些旧条目该勾掉',
  '- 候选只来自输入的「未完成条目清单」，不要凭空造条目',
  '- 只放本轮回复里明确写了「已完成 / 验证通过 / 已被新结论取代 / 明确不需要再做」的条目',
  '- Callout 卡片同样是候选：被明确解除、已失效、或已被新结论取代时可以放',
  '- 填该条目的原文开头，照抄便于宿主对上',
  '- 宁缺勿滥：回复没有明确表态、只是提到、或你在两可之间，就不要放——漏勾可以接受，错勾不行',
  '',
  '## 去重（duplicates）：清单里哪些旧条目是重复的',
  '- 只看输入的「未完成条目清单」：如果多条在说同一件事（措辞完全不同也算），把其中**较旧的**放进 duplicates，每组只保留最新的一条',
  '- 只放比要保留那条更旧的条目，绝不能反过来把较新的放进 duplicates',
  '- 填那条旧条目的原文开头，照抄便于宿主对上',
  '- 只是相关、相近或互相补充的不算重复；判断不清就不放',
].join('\n')

function clip(value, limit) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (text.length <= limit) return text
  return text.slice(0, limit - 1).trimEnd() + '…'
}

/** 递归解析一个条目：字符串按叶子，对象可带 callout 与更下一层 children。 */
function parseNode(entry, depth) {
  if (typeof entry === 'string') {
    const value = clip(entry, MAX_TEXT)
    return value === '' ? null : { text: value }
  }
  if (entry === null || typeof entry !== 'object') return null
  const text = clip(entry.text, MAX_TEXT)
  if (text === '') return null
  const node = { text }
  const callout = typeof entry.callout === 'string' ? entry.callout.toUpperCase() : ''
  if (CALLOUTS.includes(callout)) node.callout = callout
  if (depth < 3 && Array.isArray(entry.children)) {
    const children = entry.children.map((child) => parseNode(child, depth + 1)).filter(Boolean).slice(0, 8)
    if (children.length > 0) node.children = children
  }
  return node
}

/**
 * 拼装一次提取的输入：本会话未完成条目 + 本轮提示 + 最终回复。
 * 未完成清单完整给出，不按条数截断；回复超出预算时保留「开头 + 结尾」，
 * 因为结尾往往是「还没做 / 下一步」清单，也是回收旧条目的主要依据。
 * @param prompt - 本轮用户提示。
 * @param reply - 助手最终回复。
 * @param open - 本会话当前未完成的条目（`{ turn, text }`）。
 */
export function extractionInput(prompt, reply, open) {
  const list = Array.isArray(open) ? open : []
  const lines = list.map((item) => {
    const turn = Number.isFinite(Number(item.turn)) ? Number(item.turn) : 0
    const label = item.newTurn === true ? '(新一轮) ' : ''
    return '- [' + label + turn + '] ' + clip(String(item.text ?? ''), MAX_OPEN_TEXT)
  })
  const promptBlock = 'User prompt:\n' + clip(prompt, 2000) + '\n\nAssistant reply:\n'
  const openBudget = Math.max(0, MAX_INPUT - promptBlock.length - MIN_REPLY)
  const openBlock = lines.length === 0 ? '' : clipBlock('Open memo items in this session:\n' + lines.join('\n') + '\n\n', openBudget)
  const budget = Math.max(MIN_REPLY, MAX_INPUT - openBlock.length - promptBlock.length)
  return clipReply(openBlock + promptBlock, reply, budget)
}

/** 清单超长时保留首尾条目、中间省略：不按条数截断，只保证整体长度可传。 */
function clipBlock(text, limit) {
  if (limit <= 0) return ''
  if (text.length <= limit) return text
  const head = Math.max(0, Math.floor(limit * 0.5) - 1)
  const tail = Math.max(0, limit - head - 3)
  return text.slice(0, head) + '\n…\n' + text.slice(text.length - tail)
}

/** 回复超出预算时保留开头与结尾，中间用省略号连接。 */
function clipReply(prefix, reply, budget) {
  const value = typeof reply === 'string' ? reply : ''
  if (value.length <= budget) return prefix + value
  const head = Math.max(0, Math.floor(budget * 0.6) - 1)
  const tail = Math.max(0, budget - head - 1)
  return prefix + value.slice(0, head).trimEnd() + '…' + value.slice(value.length - tail).trimStart()
}

/**
 * 解析模型输出：条目与「已处理掉的旧条目」两张表。
 * @param raw - 模型完整文本。
 * @returns `{ items, resolved, duplicates }`；无法解析时三项都为空。
 */
export function parseExtractionResult(raw) {
  const empty = { items: [], resolved: [], duplicates: [] }
  if (typeof raw !== 'string' || raw.trim() === '') return empty
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) return empty
  let parsed
  try {
    parsed = JSON.parse(raw.slice(start, end + 1))
  } catch {
    return empty
  }
  const source = parsed !== null && typeof parsed === 'object' ? parsed : {}
  const items = []
  for (const entry of Array.isArray(source.items) ? source.items : []) {
    const node = parseNode(entry, 0)
    if (node === null) continue
    items.push(node)
  }
  const resolved = []
  for (const entry of Array.isArray(source.resolved) ? source.resolved : []) {
    const value = clip(entry, MAX_TEXT)
    if (value === '') continue
    resolved.push(value)
  }
  const duplicates = []
  for (const entry of Array.isArray(source.duplicates) ? source.duplicates : []) {
    const value = clip(entry, MAX_TEXT)
    if (value === '') continue
    duplicates.push(value)
  }
  return { items, resolved, duplicates }
}

/**
 * 解析模型输出里的提醒条目。
 * @param raw - 模型完整文本。
 * @returns 合法条目数组；无法解析时为空数组。
 */
export function parseExtraction(raw) {
  return parseExtractionResult(raw).items
}

const ZERO_WIDTH = /[\u200b-\u200d\ufeff]/g
const QUOTE_MARK = /[*_~`#|]/g
/** 行首允许去掉的标记：引用符号、列表符号或编号、任务框。 */
const LEAD_MARK = /^\s*(?:>\s*)*(?:(?:[-*+]|\d{1,2}[.)])\s+)?(?:\[[ xX]\]\s+)?/
const TRAIL_MARK = /[。．.!！?？,，;；:：\s]+$/

/** 原文检索键：去掉行首列表/引用标记、callout 标记、Markdown 记号与全部空白，保留标点。 */
export function memoQuoteKey(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(ZERO_WIDTH, '')
    .replace(/^\s{0,3}(?:>\s*)*(?:(?:[-*+]|\d{1,2}[.)])\s+)?(?:\[[ xX]\]\s+)?/gm, '')
    .replace(/\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/gi, '')
    .replace(QUOTE_MARK, '')
    .replace(/\s+/g, '')
    .toLowerCase()
}

/**
 * 把原文投影成检索键，并记下每个键字符对应的原文位置。
 * 行首的列表/引用编号整段跳过（`-` 只在行首当标记，正文里的连字符保留），
 * 其余只跳过 Markdown 记号与空白；跳转时前端用同一套规则在聊天文本里定位。
 */
function quoteProjection(source) {
  let text = ''
  const positions = []
  let index = 0
  while (index < source.length) {
    if (index === 0 || source[index - 1] === '\n') {
      const match = LEAD_MARK.exec(source.slice(index))
      if (match !== null && match[0] !== '') {
        index += match[0].length
        continue
      }
    }
    const ch = source[index]
    if (ch === '\n' || ch === '\u200b' || ch === '\u200c' || ch === '\u200d' || ch === '\ufeff') {
      index += 1
      continue
    }
    if (/^[*_~`#|]$/.test(ch) || /\s/.test(ch)) {
      index += 1
      continue
    }
    text += ch.toLowerCase()
    positions.push(index)
    index += 1
  }
  return { text, positions }
}

/**
 * 在原文里定位一段引用：先逐字找，再容忍行首标记、Markdown 记号、空白差异与结尾标点。
 * 命中时返回原文切片；返回的 `text` 一定是原文的连续片段。
 * @param text - 待定位的引用（模型输出或规则条目的文本）。
 * @param source - 用户提示或助手回复全文。
 * @returns `{ text, start, end }`；定位不到时为 `null`。
 */
export function locateQuote(text, source) {
  const needle = typeof text === 'string' ? text.trim() : ''
  if (needle === '' || typeof source !== 'string' || source === '') return null
  // 行首的列表/引用标记不属于正文：先去标记再逐字找，引用的 `quote` 里也不带它们。
  const stripped = needle
    .split(/\r?\n/)
    .map((line) => line.replace(LEAD_MARK, ''))
    .join('\n')
    .trim()
  for (const value of [stripped, needle]) {
    if (value === '') continue
    const at = source.indexOf(value)
    if (at >= 0) return { text: value, start: at, end: at + value.length }
  }
  const candidates = []
  const push = (value) => {
    if (value !== '' && !candidates.includes(value)) candidates.push(value)
  }
  push(stripped)
  push(stripped.replace(TRAIL_MARK, ''))
  push(needle)
  push(needle.replace(/…+$/, '').trim())
  const projection = quoteProjection(source)
  for (const candidate of candidates) {
    const key = memoQuoteKey(candidate)
    // 太短的引用会命中无关位置：只认能逐字找到的短文本（上面的 direct 已处理）。
    if (key.length < 4) continue
    const at = projection.text.indexOf(key)
    if (at < 0) continue
    const start = projection.positions[at]
    const end = projection.positions[at + key.length - 1] + 1
    const found = source.slice(start, end).trim()
    if (found === '') continue
    return { text: found, start, end }
  }
  return null
}

const CALLOUT_HEAD = /^\s{0,3}>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i
const CALLOUT_LINE = /^\s{0,3}>\s?(.*)$/

/**
 * 回复里的 callout 块：在原文中的字符范围与正文。
 *
 * 只用它判断「这段引用本身是不是 callout」——普通句子、普通引用与清单一律不算，
 * 避免提取器给原文里不存在的格式套上 callout。
 */
function calloutBlocksOf(source) {
  const lines = []
  let offset = 0
  for (const raw of source.split('\n')) {
    lines.push({ text: raw.replace(/\r$/, ''), start: offset })
    offset += raw.length + 1
  }
  const blocks = []
  for (let index = 0; index < lines.length; index += 1) {
    const head = CALLOUT_HEAD.exec(lines[index].text)
    if (head === null) continue
    const body = []
    if (head[2].trim() !== '') body.push(head[2].trim())
    let last = index
    for (let next = index + 1; next < lines.length; next += 1) {
      const line = CALLOUT_LINE.exec(lines[next].text)
      if (line === null) break
      const content = line[1].trim()
      if (content !== '') body.push(content)
      last = next
    }
    const endLine = lines[last]
    blocks.push({
      kind: head[1].toUpperCase(),
      start: lines[index].start,
      end: endLine.start + endLine.text.length,
      body: body.join('\n'),
    })
    index = last
  }
  return blocks
}

const SENTENCE_BREAK = /[。！？；!?;]/

/**
 * 把行内片段扩成所在完整句子：只向两侧补到句末标点或行首/行尾，不加工内容。
 * 跨行定位（整段/整块）保持原样。
 */
function completeQuote(located, source) {
  if (located === null || typeof source !== 'string') return ''
  const value = source.slice(located.start, located.end)
  if (value === '' || value.includes('\n')) return located.text
  const lineStart = source.lastIndexOf('\n', located.start - 1) + 1
  let lineEnd = source.indexOf('\n', located.end)
  if (lineEnd < 0) lineEnd = source.length
  let begin = located.start
  while (begin > lineStart && !SENTENCE_BREAK.test(source[begin - 1])) begin -= 1
  let finish = located.end
  while (finish < lineEnd) {
    const next = source[finish]
    finish += 1
    if (SENTENCE_BREAK.test(next)) break
  }
  const expanded = source.slice(begin, finish)
  // 只去列表/引用/编号/任务框这类结构记号；粗体的 `**` 属于原文内容，不能当列表符号吃掉。
  const prefix = /^[\s>]*(?:[-+*]\s+|\d{1,2}[.)]\s+)?(?:\[[ xX]\]\s+)?/.exec(expanded)
  const text = expanded.slice(prefix[0].length).trim()
  return text === '' ? located.text : text
}

/** 定位结果落在哪个 callout 块里；不在任何块里时返回 null。 */
function calloutAt(located) {
  if (located === null || typeof located.source !== 'string') return null
  for (const block of calloutBlocksOf(located.source)) {
    if (block.body === '') continue
    if (located.start < block.end && located.end > block.start) return block
  }
  return null
}

function locateInSources(text, sources) {
  for (const source of sources) {
    const found = locateQuote(text, source)
    if (found !== null) return { ...found, source }
  }
  return null
}

/**
 * 只保留能在原文里逐字定位的条目，并让格式跟着原文走：
 *
 * - 落在 callout 块里的引用整块收录（正文全文），类型取该块的标记，不接受模型自造的 callout；
 * - 普通句子、普通引用与清单保持原样，不给条目加原文里不存在的格式；
 * - 父项定位不到时提升能定位的子项而不是整棵丢弃，子项文本照原样保留。
 *
 * 完全定位不到的节点文本回到 `dropped` 供日志审计。
 * @param items - 提取器解析出的条目。
 * @param sources - 可定位的原文，按优先级排列（通常回复在前、用户提示在后）。
 * @returns `{ items, dropped }`。
 */
export function enforceVerbatim(items, sources) {
  const list = Array.isArray(sources) ? sources.filter((source) => typeof source === 'string' && source !== '') : []
  const dropped = []
  const anchor = (entry) => {
    const node = typeof entry === 'string' ? { text: entry } : entry
    if (node === null || node === undefined || typeof node.text !== 'string') return []
    const childEntries = Array.isArray(node.children) ? node.children : []
    const located = locateInSources(node.text, list)
    if (located === null) {
      dropped.push(node.text)
      // 父项不是原文时不要连带丢掉整组：子项仍按各自原文收录。
      const promoted = []
      for (const child of childEntries) promoted.push(...anchor(child))
      return promoted
    }
    const block = calloutAt(located)
    if (block !== null) {
      const next = { ...node, text: block.body, quote: block.body, callout: block.kind }
      delete next.children
      return [next]
    }
    // 原文不是 callout：模型自造的 callout 类型与格式一律去掉，半句补成完整句子。
    const complete = completeQuote(located, located.source)
    const next = { ...node, text: complete, quote: complete }
    if (next.callout !== undefined) delete next.callout
    if (childEntries.length > 0) {
      const children = []
      for (const child of childEntries) children.push(...anchor(child))
      if (children.length > 0) next.children = children
      else delete next.children
    }
    return [next]
  }
  const kept = []
  for (const item of Array.isArray(items) ? items : []) kept.push(...anchor(item))
  return { items: kept, dropped }
}

/**
 * 给已经确定的条目回填原文定位（不修改 `text`）：规则兜底条目取自回复但去掉了记号，
 * 跳转仍需要一个能定位到聊天原文的 `quote`。已有 `quote` 的条目保持原样。
 * @param items - 条目数组。
 * @param sources - 可定位的原文。
 */
export function anchorQuotes(items, sources) {
  const list = Array.isArray(sources) ? sources.filter((source) => typeof source === 'string' && source !== '') : []
  const walk = (nodes) => nodes.map((entry) => {
    const node = typeof entry === 'string' ? { text: entry } : entry
    if (node === null || typeof node !== 'object' || typeof node.text !== 'string') return entry
    const next = { ...node }
    if (typeof next.quote !== 'string' || next.quote === '') {
      const located = locateInSources(next.text, list)
      if (located !== null) next.quote = located.text
    }
    if (Array.isArray(node.children) && node.children.length > 0) next.children = walk(node.children)
    return next
  })
  return walk(Array.isArray(items) ? items : [])
}

/**
 * 把模型给出的「已处理」文本对齐到真实存在的未完成条目：取最佳命中（逐字 > 包含 > 模糊），
 * 不是先到先得，避免精确文本被更早出现的包含项遮蔽。
 * 匹配用严格判定（换措辞不算）；返回命中的条目 id 与原文，落地时按 id 精确勾选。
 * @param resolved - 模型给出的已处理文本。
 * @param open - 提取前读到的未完成条目。
 * @param threshold - 覆盖率门槛：自动回收 0.8，模型判定的重复 0.88。
 * @returns `{ id, text }[]`，按首次命中顺序、按 id 去重。
 */
export function matchResolved(resolved, open, threshold = RECLAIM_COVERAGE) {
  const list = Array.isArray(open) ? open : []
  const found = []
  for (const text of Array.isArray(resolved) ? resolved : []) {
    let best = null
    for (const item of list) {
      const match = memoTextMatch(item.text, text, threshold)
      if (match === null) continue
      if (best === null || match.rank > best.match.rank || (match.rank === best.match.rank && match.quality > best.match.quality)) {
        best = { item, match }
      }
    }
    if (best === null) continue
    if (found.some((entry) => entry.id === best.item.id)) continue
    found.push({ id: best.item.id, text: best.item.text })
  }
  return found
}

/**
 * 从流式分片里取出文本，并带出终止分片里的失败原因。
 *
 * 优先用 `text-delta` 增量；增量全空时回落到 `block-end` 里的完整文本块，
 * 兼容只发完整块、不发增量的适配器。终止分片是 `{ type: 'finish', reason }`：
 * `reason.kind` 为 `stop` / `max-tokens` / `error` / `aborted`，失败原因在 `reason.failure`，
 * 它不会抛异常，只能从分片里读出来，否则调用方只会看到空文本。
 * @param stream - `llm.stream()` 返回的异步可迭代流。
 * @returns `{ text, failure }`；`failure` 为空串表示正常结束。
 */
export async function collectText(stream) {
  let text = ''
  const blocks = []
  let failure = ''
  for await (const chunk of stream) {
    if (chunk === null || chunk === undefined) continue
    // 终止分片是 { type: 'finish', reason }：reason.kind 为 stop / max-tokens / error / aborted。
    if (chunk.type === 'finish') {
      const reason = chunk.reason !== null && chunk.reason !== undefined && typeof chunk.reason === 'object' ? chunk.reason : {}
      if (reason.kind === 'error' || reason.kind === 'aborted') {
        const detail = reason.failure !== null && reason.failure !== undefined && typeof reason.failure === 'object' ? reason.failure : {}
        const code = typeof detail.code === 'string' ? detail.code : ''
        const message = typeof detail.message === 'string' ? detail.message : ''
        failure = [reason.kind, code, message].filter((part) => part !== '').join(' ')
      } else if (reason.kind === 'max-tokens') {
        failure = 'max-tokens'
      }
      continue
    }
    if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
      text += chunk.text
      continue
    }
    if (chunk.type === 'block-end' && chunk.block !== null && chunk.block !== undefined) {
      if (chunk.block.type === 'text' && typeof chunk.block.text === 'string') blocks.push(chunk.block.text)
    }
  }
  return { text: text.trim() !== '' ? text : blocks.join('\n'), failure }
}

/**
 * 按文中首次出现位置排序；任何一条找不到原文时保持模型给出的顺序。
 * @param items - 解析后的条目。
 * @param reply - 助手回复全文。
 * @returns 排序后的条目（不修改入参）。
 */
export function orderByAppearance(items, reply) {
  if (!Array.isArray(items) || items.length < 2 || typeof reply !== 'string' || reply === '') return items
  const positions = items.map((item) => reply.indexOf(item.text))
  if (positions.some((position) => position < 0)) return items
  return items
    .map((item, index) => ({ item, index, position: positions[index] }))
    .sort((left, right) => left.position - right.position || left.index - right.index)
    .map((entry) => entry.item)
}

/**
 * 执行一次提取调用。
 * @param options - llm 服务、模型选择、本轮提示词与回复文本、当前未完成条目、取消信号。
 * @returns `{ items, resolved, duplicates, failure }`；调用失败或没有模型时三项都为空。
 */
export async function extractReminders(options) {
  const { llm, selection, prompt, reply, open, sessionId, signal, promptText, onRaw } = options
  const empty = { items: [], resolved: [], duplicates: [], dropped: [], failure: '' }
  if (llm === null || llm === undefined || typeof llm.stream !== 'function') return { ...empty, failure: 'llm service unavailable' }
  if (selection === null || selection === undefined) return { ...empty, failure: 'no model selection' }
  const provider = typeof selection.provider === 'string' ? selection.provider : ''
  const model = typeof selection.model === 'string' ? selection.model : ''
  if (provider === '' || model === '') return { ...empty, failure: 'no provider or model' }
  const instruction = typeof promptText === 'string' && promptText.trim() !== '' ? promptText.trim() : DEFAULT_PROMPT
  const input = extractionInput(prompt, reply, open)
  const stream = llm.stream({
    provider,
    model,
    // 指令走 one-shot 的 system 槽，输入只留本轮文本与未完成清单：格式遵循更稳，也避免被当成对话历史。
    system: instruction,
    messages: [{ role: 'user', content: [{ type: 'text', text: input }] }],
    // 部分供应商（如 opencode-go）要求带会话标识做路由，缺了会被 400 拒绝。
    ...(typeof sessionId === 'string' && sessionId !== '' ? { sessionId } : {}),
    maxTokens: 3000,
    signal,
  })
  const collected = await collectText(stream)
  if (typeof onRaw === 'function') onRaw(collected.text)
  if (collected.text.trim() === '') return { ...empty, failure: collected.failure !== '' ? collected.failure : 'empty reply' }
  const parsed = parseExtractionResult(collected.text)
  // 只保留能逐字定位到原文的条目：模型改写、总结或自造标题的一律丢弃。
  const verbatim = enforceVerbatim(parsed.items, [reply, prompt])
  let failure = collected.failure
  if (failure === '' && parsed.items.length > 0 && verbatim.items.length === 0) {
    // 模型有输出但全部不是原文：按提取失败处理，交给 callout 与清单规则兜底。
    failure = 'items not verbatim'
  }
  return {
    items: orderByAppearance(verbatim.items, reply),
    resolved: parsed.resolved,
    duplicates: parsed.duplicates,
    dropped: verbatim.dropped,
    failure,
  }
}





