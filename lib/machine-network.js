/**
 * 本机首选 IP 地址。
 *
 * - 浏览器侧只能看到隧道或 127.0.0.1，因此由 Host 从 os.networkInterfaces() 读取；
 * - Windows 与 Linux 的接口名都可能是本地化名称或驱动命名，不能按名称白名单选择；
 * - 跳过 loopback、链路本地地址与 IPv6 临时地址，优先物理网卡的 IPv4，再回退到 IPv6；
 * - 虚拟网卡（Docker、WSL、Hyper-V、VPN 等）只在没有物理网卡地址时回退使用。
 */
import { networkInterfaces } from 'node:os'

const VIRTUAL_INTERFACE = /(docker|veth|^br-|virbr|vmnet|vboxnet|vethernet|hyper-v|wsl|tailscale|zerotier|^zt|^tun|^tap|^wg|loopback)/i

function isUsableAddress(entry) {
  if (entry === null || typeof entry !== 'object' || entry.internal === true) return false
  if (typeof entry.address !== 'string' || entry.address.trim() === '') return false
  const address = entry.address.trim()
  const family = entry.family === 4 || entry.family === 'IPv4' ? 4 : entry.family === 6 || entry.family === 'IPv6' ? 6 : 0
  if (family === 0) return false
  const lower = address.toLowerCase()
  if (address === '0.0.0.0' || address === '::' || lower.startsWith('fe80:') || lower === '::1') return false
  if (family === 4) {
    const first = Number(address.split('.')[0])
    if (first === 127 || address.startsWith('169.254.')) return false
  }
  return true
}

function familyOf(entry) {
  return entry.family === 4 || entry.family === 'IPv4' ? 4 : 6
}

/**
 * 根据 networkInterfaces() 的结果挑选一个用于显示的非回环地址。
 * 物理网卡优先于虚拟网卡，IPv4 优先于 IPv6，同级保持系统返回顺序。
 */
export function pickPrimaryIp(interfaces = networkInterfaces()) {
  const candidates = []
  if (interfaces === null || typeof interfaces !== 'object') return ''
  let order = 0
  for (const [name, entries] of Object.entries(interfaces)) {
    if (!Array.isArray(entries)) continue
    for (const entry of entries) {
      if (!isUsableAddress(entry)) continue
      const family = familyOf(entry)
      const virtual = VIRTUAL_INTERFACE.test(String(name))
      const score = (virtual ? 2 : 0) + (family === 4 ? 0 : 1)
      candidates.push({ address: entry.address.trim(), score, order })
      order += 1
    }
  }
  candidates.sort((left, right) => left.score - right.score || left.order - right.order)
  return candidates.length > 0 ? candidates[0].address : ''
}

/** 读取当前机器的首选 IP；枚举失败时返回空字符串。 */
export function readPrimaryIp() {
  try {
    return pickPrimaryIp(networkInterfaces())
  } catch {
    return ''
  }
}
