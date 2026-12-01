/**
 * 备忘录的模型侧工具：`memo_operation`。
 *
 * 一次调用可以带多个操作，按数组顺序执行：`add` 写入、`update` 勾选或取消勾选、`read` 只读查看。
 * 同一个调用里看不到中间结果，需要按 `read` 的结果决定勾哪几条时要分成两次调用。
 *
 * 会话归属：取调用方 Agent 的会话；子代理经 `subagents.rootOf` 归到根会话，用户只需看一个面板。
 * 轮次与提示词来自会话日志的只读扫描（见 `turn.js`），读不到时按未识别轮次记录。
 */
import { join } from 'node:path'
import { addMemoItems, countMemo, flattenMemoItems, memoRoot, openMemoItems, readExtractLog, readMemo, updateMemoItems } from './store.js'
import { readTurn } from './turn.js'

export const MEMO_TOOL_NAME = 'memo_operation'

const CALLOUT_ENUM = ['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION']
const REASON_ENUM = ['done', 'obsolete', 'duplicate']
const OPEN_TEXT_LIMIT = 200
const ROW_TEXT_LIMIT = 200

const DESCRIPTION = [
  '读写本会话的备忘录（Memo panel）：一次调用按顺序执行多个操作。',
  'add：写入条目，text 必须是本轮回复里的逐字原文，可带 callout 与子任务。',
  'update：按 id 或原文摘用勾选/取消勾选已有叶子条目；短引至少 8 个字符，更短的只在全表恰好一条包含它时命中；reason 取 done / obsolete / duplicate，用来记录关闭原因。',
  'read：只读查看条目明细与提取日志尾部；默认只返回未勾选的条目，includeDone 为 true 时才返回已完成；明细行带 id 与 [子代理] 标记。',
  '返回里的 open 只含主会话待办，子代理记录另给 subagentOpenTotal；收尾前按这份清单核对。',
].join(' ')

/** 子任务 schema：可以是纯文本，也可以是带 callout 与更下一层子任务的节点。 */
function childSchema(depth) {
  const asString = { type: 'string', description: 'A subtask title; verbatim from the reply.' }
  if (depth <= 0) return asString
  return {
    oneOf: [
      asString,
      {
        type: 'object',
        additionalProperties: false,
        required: ['text'],
        properties: {
          text: { type: 'string', description: 'A subtask title; verbatim from the reply.' },
          callout: {
            type: 'string',
            enum: CALLOUT_ENUM,
            description: 'Optional callout kind; only when the original text is a callout block.',
          },
          children: {
            type: 'array',
            description: 'Nested subtasks of this subtask, in order.',
            items: childSchema(depth - 1),
          },
        },
      },
    ],
  }
}

const ADD_ITEM = {
  type: 'object',
  additionalProperties: false,
  required: ['text'],
  properties: {
    text: {
      type: 'string',
      description: 'One reminder or follow-up, copied verbatim from the reply excerpt.',
    },
    callout: {
      type: 'string',
      enum: CALLOUT_ENUM,
      description: 'Only when the item is itself a callout block.',
    },
    children: {
      type: 'array',
      description: 'Optional subtasks, in order; they may nest through their own children.',
      items: childSchema(2),
    },
  },
}

const UPDATE_ITEM = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', description: 'Item id returned by read; takes precedence over text.' },
    text: { type: 'string', description: 'Quoted text of the leaf item; used when id is absent or does not match. Quote at least 8 characters: a shorter quote only matches when exactly one item contains it.' },
    done: { type: 'boolean', description: 'true (default) ticks it off; false reopens it.' },
    reason: {
      type: 'string',
      enum: REASON_ENUM,
      description: 'Why it is closed: done (default), obsolete, or duplicate.',
    },
  },
}

const OPERATION = {
  oneOf: [
    {
      type: 'object',
      additionalProperties: false,
      required: ['op', 'items'],
      properties: {
        op: { type: 'string', enum: ['add'], description: 'Append new items.' },
        items: { type: 'array', description: 'Items to append, in reply order.', items: ADD_ITEM },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['op', 'items'],
      properties: {
        op: { type: 'string', enum: ['update'], description: 'Tick existing leaf items off or back on.' },
        items: { type: 'array', description: 'Items to change; every match in the session is updated.', items: UPDATE_ITEM },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['op'],
      properties: {
        op: { type: 'string', enum: ['read'], description: 'Read items and the extract log tail.' },
        includeDone: { type: 'boolean', description: 'Include finished items; default false (only open items).' },
        limit: { type: 'integer', description: 'Max rows returned; default 40, max 400, 0 for counts only.' },
        turn: { type: 'integer', description: 'Only rows recorded under this turn.' },
        logLines: { type: 'integer', description: 'Trailing extract-log lines to include; max 200.' },
      },
    },
  ],
}

const RESULT = {
  type: 'object',
  additionalProperties: false,
  required: ['index', 'op'],
  properties: {
    index: { type: 'integer' },
    op: { type: 'string', enum: ['add', 'update', 'read'] },
    error: { type: 'string' },
    turn: { type: 'integer' },
    added: { type: 'integer' },
    skipped: { type: 'integer' },
    superseded: { type: 'integer' },
    updated: { type: 'integer' },
    unchanged: { type: 'integer' },
    unmatched: { type: 'array', items: { type: 'string' } },
    unmatchedTotal: { type: 'integer' },
    rows: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['turn', 'id', 'text', 'done', 'depth'],
        properties: {
          turn: { type: 'integer' },
          id: { type: 'string' },
          text: { type: 'string' },
          done: { type: 'boolean' },
          depth: { type: 'integer' },
          newTurn: { type: 'boolean' },
          subagent: { type: 'boolean' },
          callout: { type: 'string', enum: CALLOUT_ENUM },
          closeReason: { type: 'string' },
        },
      },
    },
    rowTotal: { type: 'integer' },
    logPath: { type: 'string' },
    log: { type: 'array', items: { type: 'string' } },
  },
}

/** 回灌给模型的清单只留短引：条目全部列出，但每条不占太多上下文。 */
function clipMemoText(value, limit = OPEN_TEXT_LIMIT) {
  const text = typeof value === 'string' ? value : ''
  if (text.length <= limit) return text
  return text.slice(0, limit - 1).trimEnd() + '…'
}

function owningSession(agent, subagents) {
  const own = agent !== null && agent !== undefined && agent.session ? agent.session : undefined
  if (subagents === null || subagents === undefined || agent === null || agent === undefined) return own
  try {
    const root = subagents.rootOf(agent)
    if (root !== null && root !== undefined && root.session) return root.session
  } catch {
    // 拿不到根代理时退回调用方自己的会话。
  }
  return own
}

/** 执行前的整批校验：任一操作不合法则整批不执行，避免半执行。 */
function validateOperations(value) {
  if (!Array.isArray(value) || value.length === 0) throw new Error('operations must be a non-empty array')
  if (value.length > 20) throw new Error('operations must contain at most 20 entries')
  value.forEach((entry, index) => {
    const where = 'operations[' + index + ']'
    if (entry === null || entry === undefined || typeof entry !== 'object') throw new Error(where + ' must be an object')
    if (entry.op !== 'add' && entry.op !== 'update' && entry.op !== 'read') throw new Error(where + '.op must be add, update or read')
    if (entry.op === 'read') {
      if (entry.limit !== undefined && !Number.isFinite(Number(entry.limit))) throw new Error(where + '.limit must be a number')
      if (entry.turn !== undefined && !Number.isFinite(Number(entry.turn))) throw new Error(where + '.turn must be a number')
      if (entry.logLines !== undefined && !Number.isFinite(Number(entry.logLines))) throw new Error(where + '.logLines must be a number')
      return
    }
    if (!Array.isArray(entry.items) || entry.items.length === 0) throw new Error(where + '.items must be a non-empty array')
    if (entry.op === 'update') {
      entry.items.forEach((item, itemIndex) => {
        const id = item !== null && item !== undefined && typeof item.id === 'string' ? item.id : ''
        const text = item !== null && item !== undefined && typeof item.text === 'string' ? item.text : ''
        if (id === '' && text.trim() === '') throw new Error(where + '.items[' + itemIndex + '] needs an id or a text')
        if (item !== null && item !== undefined && item.done !== undefined && typeof item.done !== 'boolean') {
          throw new Error(where + '.items[' + itemIndex + '].done must be a boolean')
        }
        if (item !== null && item !== undefined && item.reason !== undefined && !REASON_ENUM.includes(item.reason)) {
          throw new Error(where + '.items[' + itemIndex + '].reason must be done, obsolete or duplicate')
        }
      })
      return
    }
    entry.items.forEach((item, itemIndex) => {
      const text = item !== null && item !== undefined && typeof item.text === 'string' ? item.text : ''
      if (text.trim() === '') throw new Error(where + '.items[' + itemIndex + '].text must be a non-empty string')
    })
  })
  return value
}

/** 把一次 read 操作变成结果行。 */
async function readOperation(sessionId, entry, turn) {
  const doc = await readMemo(sessionId)
  const includeDone = entry.includeDone === true
  const limit = Number.isFinite(Number(entry.limit)) ? Math.min(400, Math.max(0, Math.round(Number(entry.limit)))) : 40
  const turnFilter = Number.isFinite(Number(entry.turn)) ? Number(entry.turn) : null
  const logLines = Number.isFinite(Number(entry.logLines)) ? Number(entry.logLines) : 0
  const rows = flattenMemoItems(doc).filter(
    (row) => (turnFilter === null || row.turn === turnFilter) && (includeDone || row.done !== true),
  )
  const log = await readExtractLog(logLines)
  return {
    turn,
    doc,
    rows: rows.slice(0, limit).map((row) => ({ ...row, text: clipMemoText(row.text, ROW_TEXT_LIMIT) })),
    rowTotal: rows.length,
    logPath: join(memoRoot(), '_extract.log'),
    log,
  }
}

/**
 * 构造工具定义。
 * @param options - `subagents` 用于把子代理的调用归到根会话；`onOperation` 在每次操作执行后回调（供宿主记日志）。
 * @returns 注册到 `ctx.tools` 的定义对象。
 */
export function createMemoOperationTool(options) {
  const subagents = options !== null && options !== undefined ? options.subagents : undefined
  const onOperation = options !== null && options !== undefined && typeof options.onOperation === 'function' ? options.onOperation : undefined
  return {
    name: MEMO_TOOL_NAME,
    description: DESCRIPTION,
    // 这里是注册表直接校验的原始 JSON Schema（不是作者 DSL）：必填项放在 required 数组里。
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['operations'],
      properties: {
        operations: {
          type: 'array',
          description: 'Operations to run in order.',
          minItems: 1,
          maxItems: 20,
          items: OPERATION,
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['ok', 'executed', 'openTotal', 'open', 'results'],
        properties: {
          ok: { type: 'boolean' },
          executed: { type: 'integer', description: 'How many operations ran without an execution error.' },
          openTotal: { type: 'integer' },
          subagentOpenTotal: { type: 'integer', description: 'Open items under subagent work logs; not part of openTotal.' },
          open: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['turn', 'id', 'text'],
              properties: {
                turn: { type: 'integer' },
                id: { type: 'string' },
                text: { type: 'string' },
                newTurn: { type: 'boolean' },
                subagent: { type: 'boolean' },
              },
            },
          },
          results: { type: 'array', items: RESULT },
        },
      },
      render: (_args, value) => {
        const lines = []
        for (const result of Array.isArray(value.results) ? value.results : []) {
          const prefix = '[' + result.index + '] ' + result.op + '：'
          if (typeof result.error === 'string' && result.error !== '') {
            lines.push(prefix + '失败，' + result.error)
            continue
          }
          if (result.op === 'add') {
            const parts = ['记录 ' + result.added + ' 条']
            if (result.skipped > 0) parts.push('跳过 ' + result.skipped + ' 条重复')
            if (result.superseded > 0) parts.push('取代 ' + result.superseded + ' 条旧写法')
            lines.push(prefix + parts.join('，'))
            continue
          }
          if (result.op === 'update') {
            const parts = ['勾选 ' + result.updated + ' 条']
            if (result.unchanged > 0) parts.push(result.unchanged + ' 条已是最新状态')
            if (Array.isArray(result.unmatched) && result.unmatched.length > 0) {
              const rest = result.unmatchedTotal - result.unmatched.length
              parts.push('没对上：' + result.unmatched.join('；') + (rest > 0 ? ' 等 ' + result.unmatchedTotal + ' 条' : ''))
            }
            lines.push(prefix + parts.join('，'))
            continue
          }
          const rows = Array.isArray(result.rows) ? result.rows : []
          lines.push(prefix + '显示 ' + rows.length + '/' + result.rowTotal + ' 行')
          for (const row of rows) {
            const mark = row.done === true ? '[x]' : '[ ]'
            const indent = '  '.repeat(Math.min(3, row.depth))
            const owner = row.subagent === true ? '[子代理] ' : ''
            const callout = row.callout !== undefined ? ' <' + row.callout + '>' : ''
            const closed = row.closeReason !== undefined ? ' {' + row.closeReason + '}' : ''
            lines.push(indent + mark + ' ' + owner + '(' + row.id + ') ' + row.text + callout + closed)
          }
          if (result.rowTotal > rows.length) lines.push('… 还有 ' + (result.rowTotal - rows.length) + ' 行未显示')
          if (Array.isArray(result.log) && result.log.length > 0) {
            lines.push('日志：')
            for (const line of result.log) lines.push('  ' + line)
          }
        }
        lines.push('备忘：' + value.open.length + '/' + value.openTotal + ' 条未完成的主会话条目随返回给出。')
        let currentTurn = null
        for (const item of value.open) {
          if (item.turn !== currentTurn) {
            currentTurn = item.turn
            lines.push(item.newTurn === true ? '[新一轮]' : '[第 ' + currentTurn + ' 轮]')
          }
          lines.push('  [ ] (' + item.id + ') ' + item.text)
        }
        if (Number(value.subagentOpenTotal) > 0) {
          lines.push('另有子代理记录 ' + value.subagentOpenTotal + ' 条未完成：read 的明细行带 [子代理] 标记，按 id 同样能勾。')
        }
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args, exec) {
      const operations = validateOperations(args !== null && args !== undefined ? args.operations : undefined)
      const agent = exec !== null && exec !== undefined ? exec.agent : undefined
      if (agent === null || agent === undefined) throw new Error('memo_operation requires an owning agent session')
      const session = owningSession(agent, subagents)
      const sessionId = session !== null && session !== undefined && typeof session.id === 'string' ? session.id : ''
      if (sessionId === '') throw new Error('memo_operation requires a session id')
      const { turn, prompt } = readTurn(session)
      const results = []
      let doc = null
      for (let index = 0; index < operations.length; index += 1) {
        const entry = operations[index]
        try {
          if (entry.op === 'add') {
            const added = await addMemoItems(sessionId, { turn, prompt, items: entry.items })
            doc = added.doc
            results.push({ index, op: 'add', turn: added.turn, added: added.added, skipped: added.skipped, superseded: added.superseded })
          } else if (entry.op === 'update') {
            const updated = await updateMemoItems(sessionId, { items: entry.items })
            if (updated.doc !== undefined) doc = updated.doc
            const result = {
              index,
              op: 'update',
              turn,
              updated: updated.updated,
              unchanged: updated.unchanged,
              unmatched: updated.unmatched,
              unmatchedTotal: updated.unmatchedTotal,
            }
            if (updated.ok === false) result.error = typeof updated.error === 'string' ? updated.error : 'update failed'
            results.push(result)
            if (updated.ok === false) break
          } else {
            const read = await readOperation(sessionId, entry, turn)
            doc = read.doc
            results.push({
              index,
              op: 'read',
              turn,
              rows: read.rows,
              rowTotal: read.rowTotal,
              logPath: read.logPath,
              log: read.log,
            })
          }
        } catch (error) {
          const message = error !== null && error !== undefined && typeof error.message === 'string' ? error.message : String(error)
          results.push({ index, op: entry.op, error: message })
          break
        }
        if (onOperation !== undefined) {
          const last = results[results.length - 1]
          try {
            onOperation({
              sessionId,
              turn,
              op: last.op,
              added: last.added,
              skipped: last.skipped,
              updated: last.updated,
              unchanged: last.unchanged,
              unmatchedTotal: last.unmatchedTotal,
            })
          } catch {
            // 回调失败不影响工具结果。
          }
        }
      }
      const finalDoc = doc !== null ? doc : await readMemo(sessionId)
      const counts = countMemo(finalDoc)
      return {
        ok: results.every((result) => result.error === undefined),
        executed: results.filter((result) => result.error === undefined).length,
        openTotal: counts.unfinished,
        subagentOpenTotal: counts.subagentUnfinished,
        open: openMemoItems(finalDoc, { includeSubagents: false }).map((item) => {
          const row = { turn: item.turn, id: item.id, text: clipMemoText(item.text) }
          if (item.newTurn === true) row.newTurn = true
          if (item.subagent === true) row.subagent = true
          return row
        }),
        results,
      }
    },
    presentCall: (args) => ({ card: 'generic', title: 'Memo operation', kind: 'other', rawInput: args !== null && args !== undefined ? args.operations : undefined }),
  }
}
