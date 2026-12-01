/**
 * 轻量提醒提取器：用一次小模型调用，从「本轮用户提示 + 最终回复」里摘出值得记住的原文片段。
 *
 * - 输入只有这两段文本，不带历史、不带工具结果、不写会话日志；
 * - 输出是严格 JSON：`{ items: [{ text, callout?, children? }] }`；
 * - 只摘原文：宿主按原文定位校验，定位不到的条目直接丢弃；
 * - 不判断任何旧条目是否完成或过时，也不接收旧条目清单：那是主 Agent 收尾复核的事。
 */

const MAX_INPUT = 12000
const MAX_TEXT = 400
const MIN_REPLY = 2000
const CALLOUTS = ['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION']

/**
 * 内置提取指令；设置里的自定义提示词留空时使用它。
 *
 * 只回答「本轮最终回复里有哪些原文需要记下来」：整句照抄、不做整理、不看旧条目。
 * 宿主会按原文定位校验，定位不到的条目直接丢弃，因此指令与校验是同一套约束的两侧。
 */
export const DEFAULT_PROMPT = [
  '你是编码会话的备忘录提取器。输入是本轮用户提示与助手最终回复。只输出 JSON，不要说明文字。',
  '',
  '## 输入',
  '- User prompt：本轮用户问什么，可作上下文',
  '- Assistant reply：主要提取来源',
  '',
  '## 输出格式',
  '- {"items":[{"text":"...","callout":"NOTE|TIP|IMPORTANT|WARNING|CAUTION","children":["..."]}]}',
  '- text 只能是从「用户提示」或「助手最终回复」里逐字复制的连续原文：不改写、不缩写、不总结、不翻译、不补标点、不加引号或括号、不调整语序',
  '- 复制时只允许去掉行首的列表符号、编号、引用符号与粗体/代码记号；其余字符必须与原文完全一致',
  '- 格式也照原文：原文是 Callout 块的整块收，原文是清单的整段收（触发句作父项、每一项作子项），原文是一句的就收那句；不要自行归类、合段或包装',
  '- children 的元素同样只能是逐字原文，最多嵌套 3 层',
  '- 没有可记内容时返回 {"items":[]}',
  '',
  '## 提取规则',
  '- 不整理：两条原文不合并成一条，一句话不缩短，不要为了「少而整齐」改写措辞',
  '- 先问「谁来做」：只收用户要记住或动手的事。助手自述的后续动作一律不收，即使写在 callout 或清单里：下一轮我会看日志、等 reviewer 的结论、拿到 PASS 我再更新 PR、验证计划「如果……就说明……」、「下一轮观察 X」这类观察项',
  '- 只收需要用户动手、拍板、确认或手动验证的事。判断方法：把这句话单独发给用户，用户是否需要做点什么或回答？不需要就不收',
  '- 不收对已做改动的说明与状态播报：实现方式、参数/上限/超时/输入条数、配置项与开关说明、消耗与成本、生效方式（「重启后生效」「部署后生效」）、已提交/已更新/已打开 PR；这些是陈述，不是提醒',
  '- 不收助手对结果的分析、总结与自评',
  '- 需要用户拍板或回答的事要收：直接摘用回复里那句提问或结论本身，不要改写成「等用户决定 X」',
  '- 只收用户后续要遵守、且会改变用户操作的限制；实现内部的上限（条数、超时、token、截断长度）不收',
  '- 表格、统计与分类结果不收：Markdown 表格行（含 | 分隔或以 | 开头结尾）、结果清单、分类结论即使提到动作，也只是在复述结果，不是提醒',
  '- 只有原文本身是 Callout 块时才填 callout：整块正文全文照抄，类型照它的标记；普通句子、普通引用、普通清单一律不填 callout，也不要加原文里没有的标题、前缀或格式',
  '- 回复里的待办清单整段收录：清单上方那句触发句的原文作父项，清单的每一项原文各成一个子项，不挑选、不合并、不删减；父项必须能在原文里逐字找到，找不到就不设父项、把清单项直接列成条目',
  '- 每条 text 必须能在输入里原样找到；找不到就不要输出——宿主会丢弃定位不到原文的条目',
  '- 条目顺序与原文中首次出现的顺序一致：不按类型分组、不按重要性重排、不把 callout 挪到一端',
  '- 同一段原文只输出一次：它在输出里的子集、相邻句不重复收录',
  '- 不要判断任何条目是否完成或过时：只摘本轮回复里的话',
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
 * 拼装一次提取的输入：本轮用户提示 + 最终回复。
 * 不带未完成清单、不带工具结果；回复超出预算时保留「开头 + 结尾」，
 * 因为结尾往往是「还没做 / 下一步」清单。
 * @param prompt - 本轮用户提示。
 * @param reply - 助手最终回复。
 */
export function extractionInput(prompt, reply) {
  const promptBlock = 'User prompt:\n' + clip(prompt, 2000) + '\n\nAssistant reply:\n'
  const budget = Math.max(MIN_REPLY, MAX_INPUT - promptBlock.length)
  return clipReply(promptBlock, reply, budget)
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
 * 解析模型输出里的条目。
 * @param raw - 模型完整文本。
 * @returns `{ items }`；无法解析时为空。
 */
export function parseExtractionResult(raw) {
  const empty = { items: [] }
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
  return { items }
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
 * @param options - llm 服务、模型选择、本轮用户提示与最终回复、取消信号。
 * @returns `{ items, dropped, failure }`；调用失败或没有模型时都是空结果。
 */
export async function extractReminders(options) {
  const { llm, selection, prompt, reply, sessionId, signal, promptText, onRaw } = options
  const empty = { items: [], dropped: [], failure: '' }
  if (llm === null || llm === undefined || typeof llm.stream !== 'function') return { ...empty, failure: 'llm service unavailable' }
  if (selection === null || selection === undefined) return { ...empty, failure: 'no model selection' }
  const provider = typeof selection.provider === 'string' ? selection.provider : ''
  const model = typeof selection.model === 'string' ? selection.model : ''
  if (provider === '' || model === '') return { ...empty, failure: 'no provider or model' }
  const instruction = typeof promptText === 'string' && promptText.trim() !== '' ? promptText.trim() : DEFAULT_PROMPT
  const input = extractionInput(prompt, reply)
  const stream = llm.stream({
    provider,
    model,
    // 指令走 one-shot 的 system 槽，输入只留本轮用户提示与最终回复：格式遵循更稳，也避免被当成对话历史。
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
    dropped: verbatim.dropped,
    failure,
  }
}





