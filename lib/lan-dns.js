/**
 * 局域网机器名发现：mDNS（<主机名>.local）与 LLMNR（<主机名>）。
 *
 * - 只应答本机主机名的 A 记录，地址取自当前局域网 IPv4；
 * - 零第三方依赖，直接编解码 DNS 报文；
 * - 5353 / 5355 端口被系统服务占用时使用 reuseAddr 复用绑定，绑定失败只降级发现，
 *   不影响 DSH 页面与局域网 IP 访问。
 */
import { createSocket } from 'node:dgram'

const MDNS_GROUP = '224.0.0.251'
const MDNS_PORT = 5353
const LLMNR_GROUP = '224.0.0.252'
const LLMNR_PORT = 5355

const TYPE_A = 1
const TYPE_AAAA = 28
const TYPE_ANY = 255

/** 机器名比较口径：小写、去掉末尾点。 */
export function normalizeDnsName(name) {
  return String(name ?? '').trim().toLowerCase().replace(/\.+$/, '')
}

/** 把点分域名编码成 DNS 标签序列。 */
export function encodeDnsName(name) {
  const clean = normalizeDnsName(name)
  const parts = []
  if (clean !== '') {
    for (const label of clean.split('.')) {
      if (label === '') continue
      const bytes = Buffer.from(label, 'ascii')
      if (bytes.length > 63) throw new Error('dns label too long')
      parts.push(Buffer.from([bytes.length]), bytes)
    }
  }
  parts.push(Buffer.from([0]))
  return Buffer.concat(parts)
}

/** 从 offset 读一个域名（支持压缩指针），返回 { name, next }。 */
function readDnsName(buf, offset) {
  const labels = []
  let pos = offset
  let next = offset
  let jumped = false
  let guard = 0
  while (pos < buf.length && guard < 128) {
    guard += 1
    const len = buf[pos]
    if (len === 0) {
      if (!jumped) next = pos + 1
      return { name: labels.join('.'), next }
    }
    if ((len & 0xc0) === 0xc0) {
      if (pos + 1 >= buf.length) return undefined
      const pointer = ((len & 0x3f) << 8) | buf[pos + 1]
      if (pointer >= buf.length) return undefined
      if (!jumped) next = pos + 2
      jumped = true
      pos = pointer
      continue
    }
    if ((len & 0xc0) !== 0) return undefined
    pos += 1
    if (pos + len > buf.length) return undefined
    labels.push(buf.slice(pos, pos + len).toString('ascii'))
    pos += len
  }
  return undefined
}

/** 解析 DNS 查询：返回 id、flags 与问题列表；不解析回答段。 */
export function parseDnsQuery(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return undefined
  const id = buf.readUInt16BE(0)
  const flags = buf.readUInt16BE(2)
  const qdcount = buf.readUInt16BE(4)
  if (qdcount > 32) return undefined
  let offset = 12
  const questions = []
  for (let i = 0; i < qdcount; i += 1) {
    const name = readDnsName(buf, offset)
    if (name === undefined) return undefined
    offset = name.next
    if (offset + 4 > buf.length) return undefined
    const type = buf.readUInt16BE(offset)
    const cls = buf.readUInt16BE(offset + 2)
    offset += 4
    questions.push({ name: normalizeDnsName(name.name), type, cls })
  }
  return { id, flags, questions }
}

/** 组装 DNS 响应；answers 为 [{ name, address, ttl, flush }]。 */
export function buildDnsResponse({ id = 0, flags = 0x8400, questions = [], answers = [] }) {
  const header = Buffer.alloc(12)
  header.writeUInt16BE(id & 0xffff, 0)
  header.writeUInt16BE(flags & 0xffff, 2)
  header.writeUInt16BE(questions.length, 4)
  header.writeUInt16BE(answers.length, 6)
  header.writeUInt16BE(0, 8)
  header.writeUInt16BE(0, 10)
  const chunks = [header]
  for (const question of questions) {
    chunks.push(encodeDnsName(question.name))
    const tail = Buffer.alloc(4)
    tail.writeUInt16BE(question.type === undefined ? TYPE_A : question.type, 0)
    tail.writeUInt16BE((question.cls === undefined ? 1 : question.cls) & 0x7fff, 2)
    chunks.push(tail)
  }
  for (const answer of answers) {
    chunks.push(encodeDnsName(answer.name))
    const octets = String(answer.address).split('.').map((part) => Number(part))
    if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) continue
    const rec = Buffer.alloc(10 + 4)
    rec.writeUInt16BE(TYPE_A, 0)
    rec.writeUInt16BE(answer.flush === true ? 0x8001 : 0x0001, 2)
    rec.writeUInt32BE((answer.ttl ?? 120) >>> 0, 4)
    rec.writeUInt16BE(4, 8)
    rec[10] = octets[0]
    rec[11] = octets[1]
    rec[12] = octets[2]
    rec[13] = octets[3]
    chunks.push(rec)
  }
  // 回答段在组装时可能因地址非法被跳过，回填实际条数。
  const body = Buffer.concat(chunks)
  const answerCount = answers.filter((answer) => {
    const octets = String(answer.address).split('.').map((part) => Number(part))
    return octets.length === 4 && octets.every((part) => Number.isInteger(part) && part >= 0 && part <= 255)
  }).length
  body.writeUInt16BE(answerCount, 6)
  return body
}

function isMatch(questions, names, allowTypes) {
  return questions.some((q) => names.has(normalizeDnsName(q.name)) && allowTypes.has(q.type))
}

function normalizeNames(values) {
  return new Set((Array.isArray(values) ? values : []).map(normalizeDnsName).filter((name) => name !== ''))
}

function closeQuietly(socket) {
  if (socket === undefined || socket === null) return
  try {
    socket.close()
  } catch {
    /* 已关闭 */
  }
}

function sendMulticast(socket, buf, port, group, address, onError) {
  try {
    if (address !== undefined) socket.setMulticastInterface(address)
  } catch {
    /* 多网卡发送失败时仍按系统默认出口尝试 */
  }
  try {
    socket.send(buf, port, group, (error) => {
      if (error !== undefined && error !== null && onError !== undefined) onError(error)
    })
  } catch (error) {
    if (onError !== undefined) onError(error)
  }
}

/**
 * 创建 mDNS 响应器。
 * @param {{ names: string[], addresses: string[], log?: (message: string) => void }} options
 */
export function createMdnsResponder({ names, addresses, log = () => {}, port = MDNS_PORT, group = MDNS_GROUP, multicast = true }) {
  const wanted = normalizeNames(names)
  const plain = [...wanted]
  const ips = [...new Set((addresses ?? []).filter((value) => typeof value === 'string' && value !== ''))]
  const status = { listening: false, error: '' }
  let socket
  let closed = false
  let announceTimer

  function answerFor(parsed, rinfo) {
    const matching = parsed.questions.filter((q) => wanted.has(normalizeDnsName(q.name)))
    if (matching.length === 0) return
    const asksAddress = matching.some((q) => q.type === TYPE_A || q.type === TYPE_ANY)
    const asksOther = matching.some((q) => q.type === TYPE_AAAA)
    if (!asksAddress && !asksOther) return
    const records = asksAddress
      ? ips.map((address) => ({ name: `${plain[0] ?? 'localhost'}`, address, ttl: 120, flush: true }))
      : []
    if (asksAddress && records.length === 0) return
    // 用问题里的原始域名为准，避免大小写或尾点差异。
    const answerName = parsed.questions.find((q) => wanted.has(normalizeDnsName(q.name)))?.name
    for (const record of records) record.name = answerName ?? record.name
    const response = buildDnsResponse({ id: parsed.id, flags: 0x8400, questions: parsed.questions, answers: records })
    if (rinfo.port !== port || !multicast) {
      try {
        socket.send(response, rinfo.port, rinfo.address)
      } catch (error) {
        log(`lan-access: mDNS 单播应答失败 ${error.code ?? error.message}`)
      }
      return
    }
    for (const address of ips) {
      sendMulticast(socket, response, port, group, address, (error) => {
        log(`lan-access: mDNS 组播应答失败 ${error.code ?? error.message}`)
      })
    }
  }

  function announce() {
    if (closed || !multicast || ips.length === 0 || plain.length === 0) return
    for (const name of plain) {
      const answers = ips.map((address) => ({ name, address, ttl: 120, flush: true }))
      const packet = buildDnsResponse({ id: 0, flags: 0x8400, questions: [], answers })
      for (const address of ips) {
        sendMulticast(socket, packet, port, group, address, (error) => {
          log(`lan-access: mDNS 宣告失败 ${error.code ?? error.message}`)
        })
      }
    }
  }

  try {
    socket = createSocket({ type: 'udp4', reuseAddr: true })
    socket.on('error', (error) => {
      status.error = error.code ?? error.message
      status.listening = false
      log(`lan-access: mDNS 不可用（${status.error}），机器名解析回退到系统已有服务`)
      closeQuietly(socket)
    })
    socket.on('message', (message, rinfo) => {
      const parsed = parseDnsQuery(message)
      if (parsed === undefined || (parsed.flags & 0x8000) !== 0) return
      answerFor(parsed, rinfo)
    })
    socket.bind(port, '0.0.0.0', () => {
      status.listening = true
      if (multicast) {
        for (const address of ips) {
          try {
            socket.addMembership(group, address)
          } catch (error) {
            log(`lan-access: mDNS 无法加入 ${address} 的组播组（${error.code ?? error.message}）`)
          }
        }
      }
      try {
        socket.setMulticastTTL(255)
        socket.setMulticastLoopback(true)
      } catch {
        /* 平台不支持时忽略 */
      }
      try {
        socket.unref()
      } catch {
        /* 忽略 */
      }
      announce()
      announceTimer = setTimeout(() => announce(), 1000)
      announceTimer.unref?.()
    })
  } catch (error) {
    status.error = error.code ?? error.message
  }

  return {
    close() {
      closed = true
      if (announceTimer !== undefined) clearTimeout(announceTimer)
      closeQuietly(socket)
    },
    status,
  }
}

/**
 * 创建 LLMNR 响应器（裸机器名，A 记录单播应答）。
 * @param {{ names: string[], addresses: string[], log?: (message: string) => void }} options
 */
export function createLlmnrResponder({ names, addresses, log = () => {}, port = LLMNR_PORT, group = LLMNR_GROUP, multicast = true }) {
  const wanted = normalizeNames(names)
  const ips = [...new Set((addresses ?? []).filter((value) => typeof value === 'string' && value !== ''))]
  const status = { listening: false, error: '' }
  let socket

  function answerFor(parsed, rinfo) {
    const matching = parsed.questions.filter((q) => wanted.has(normalizeDnsName(q.name)))
    if (matching.length === 0 || ips.length === 0) return
    const asksAddress = matching.some((q) => q.type === TYPE_A || q.type === TYPE_ANY)
    if (!asksAddress) return
    const answerName = matching[0].name
    const answers = ips.map((address) => ({ name: answerName, address, ttl: 30, flush: false }))
    const response = buildDnsResponse({ id: parsed.id, flags: 0x8000, questions: parsed.questions, answers })
    try {
      socket.send(response, rinfo.port, rinfo.address)
    } catch (error) {
      log(`lan-access: LLMNR 应答失败 ${error.code ?? error.message}`)
    }
  }

  try {
    socket = createSocket({ type: 'udp4', reuseAddr: true })
    socket.on('error', (error) => {
      status.error = error.code ?? error.message
      status.listening = false
      log(`lan-access: LLMNR 不可用（${status.error}），裸机器名解析回退到系统已有服务`)
      closeQuietly(socket)
    })
    socket.on('message', (message, rinfo) => {
      const parsed = parseDnsQuery(message)
      if (parsed === undefined || (parsed.flags & 0x8000) !== 0) return
      answerFor(parsed, rinfo)
    })
    socket.bind(port, '0.0.0.0', () => {
      status.listening = true
      if (multicast) {
        for (const address of ips) {
          try {
            socket.addMembership(group, address)
          } catch (error) {
            log(`lan-access: LLMNR 无法加入 ${address} 的组播组（${error.code ?? error.message}）`)
          }
        }
      }
      try {
        socket.setMulticastTTL(255)
        socket.setMulticastLoopback(true)
      } catch {
        /* 忽略 */
      }
      try {
        socket.unref()
      } catch {
        /* 忽略 */
      }
    })
  } catch (error) {
    status.error = error.code ?? error.message
  }

  return {
    close() {
      closeQuietly(socket)
    },
    status,
  }
}

/** 同时启动 mDNS 与 LLMNR 响应器，返回可关闭的一组。 */
export function startLanDiscovery({ addresses, hostname, log = () => {} }) {
  const raw = String(hostname ?? '').trim().toLowerCase().replace(/\.+$/, '')
  const short = raw.split('.')[0] ?? ''
  const mdnsNames = short === '' ? [] : [short + '.local']
  const llmnrNames = [...new Set([short, raw].filter((name) => name !== '' && !name.includes('.')))]
  const mdns = createMdnsResponder({ names: mdnsNames, addresses, log })
  const llmnr = createLlmnrResponder({ names: llmnrNames, addresses, log })
  return {
    close() {
      mdns.close()
      llmnr.close()
    },
    status() {
      return { mdns: { ...mdns.status }, llmnr: { ...llmnr.status } }
    },
  }
}
