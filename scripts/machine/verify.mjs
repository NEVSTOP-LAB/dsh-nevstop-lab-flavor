#!/usr/bin/env node
/**
 * 本机标识 Host 侧校验：配置归一化、首选 IP、CPU/内存/磁盘采样与 machineInfo 形状。
 *
 * 只依赖 Node 内置模块；临时目录位于 `.tmp/machine-verify`，跑完清理。
 */
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULTS, MACHINE_ITEM_KEYS, MACHINE_METRIC_KEYS, normalizeConfig } from '../../lib/config.js'
import { pickPrimaryIp, readPrimaryIp } from '../../lib/machine-network.js'
import { createUsageSampler } from '../../lib/machine-usage.js'
import { machineInfo } from '../../lib/machine-info.js'

const failures = []
const check = (value, message) => {
  if (!value) failures.push(message)
}

try {
  // ---------- config normalization ----------
  const defaults = normalizeConfig({})
  check(
    defaults.machine.items.hostname === true &&
      defaults.machine.items.ip === false &&
      defaults.machine.items.version === true &&
      defaults.machine.items.profile === true &&
      defaults.machine.items.cpu === true &&
      defaults.machine.items.memory === true &&
      defaults.machine.items.disk === false,
    '默认显示主机名、版本、profile、CPU、内存，不显示 IP 与磁盘',
  )
  check(
    JSON.stringify(defaults.machine.thresholds) ===
      JSON.stringify({ cpu: { warn: 60, danger: 85 }, memory: { warn: 60, danger: 85 }, disk: { warn: 80, danger: 90 } }),
    '默认阈值 CPU/内存 60/85、磁盘 80/90',
  )
  check(defaults.machine.maxLines === 2, '默认最多两行')
  check(MACHINE_ITEM_KEYS.join(',') === 'hostname,ip,version,profile,cpu,memory,disk', '显示项键顺序固定')
  check(MACHINE_METRIC_KEYS.join(',') === 'cpu,memory,disk', '阈值指标键顺序固定')

  const legacy = normalizeConfig({ machine: { label: '办公室' } })
  check(legacy.machine.label === '办公室' && legacy.machine.items.cpu === true && legacy.machine.maxLines === 2, '旧配置只有 label 时补齐新字段默认值')

  const custom = normalizeConfig({
    machine: {
      label: '  lab  ',
      items: { hostname: false, ip: true, version: false, profile: false, cpu: false, memory: true, disk: true },
      thresholds: { cpu: { warn: 20, danger: 70 }, memory: { warn: 50, danger: 90 }, disk: { warn: 60, danger: 80 } },
      maxLines: 4,
    },
  })
  check(custom.machine.label === 'lab' && custom.machine.items.ip === true && custom.machine.items.hostname === false && custom.machine.items.disk === true, '自定义显示项与标签保留')
  check(custom.machine.thresholds.cpu.warn === 20 && custom.machine.thresholds.cpu.danger === 70 && custom.machine.thresholds.memory.warn === 50 && custom.machine.thresholds.disk.danger === 80, '自定义阈值保留')
  check(custom.machine.maxLines === 4, '自定义行数保留')

  const bad = normalizeConfig({
    machine: {
      label: 42,
      items: 'x',
      thresholds: { cpu: { warn: 90, danger: 50 }, memory: { warn: 'abc', danger: 999 }, disk: null },
      maxLines: 99,
    },
  })
  check(bad.machine.label === '' && bad.machine.items.ip === false && bad.machine.items.hostname === true, '非法标签与显示项回落默认')
  check(bad.machine.thresholds.cpu.danger === 50 && bad.machine.thresholds.cpu.warn === 49, '黄色阈值不小于红色阈值时压到红色阈值前一位')
  check(bad.machine.thresholds.memory.danger === 100 && bad.machine.thresholds.memory.warn === 60, '非法阈值字段回落并裁剪范围')
  check(bad.machine.thresholds.disk.warn === 80 && bad.machine.thresholds.disk.danger === 90, '缺失阈值对象回落默认')
  check(bad.machine.maxLines === 6, '行数上限 6')
  check(normalizeConfig({ machine: { maxLines: 0 } }).machine.maxLines === 1, '行数下限 1')
  check(normalizeConfig({ machine: { maxLines: '3' } }).machine.maxLines === 3, '数字字符串行数可归一化')
  check(normalizeConfig({ machine: { maxLines: 'abc' } }).machine.maxLines === 2, '非法行数回落默认 2')
  const unknown = normalizeConfig({ machine: { items: { unknown: true }, thresholds: { gpu: { warn: 1, danger: 2 } } } })
  check(!('unknown' in unknown.machine.items) && !('gpu' in unknown.machine.thresholds), '未知显示项与指标不进入配置')

  // ---------- primary IP ----------
  check(pickPrimaryIp(null) === '' && pickPrimaryIp({}) === '', '无网络接口时 IP 为空')
  check(
    pickPrimaryIp({
      lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
      lo6: [{ address: '::1', family: 'IPv6', internal: true }],
    }) === '',
    '只有回环地址时 IP 为空',
  )
  check(pickPrimaryIp({ '以太网': [{ address: '192.168.1.20', family: 'IPv4', internal: false }] }) === '192.168.1.20', '本地化接口名也能选出 IPv4')
  check(
    pickPrimaryIp({
      '以太网': [
        { address: 'fe80::1', family: 'IPv6', internal: false },
        { address: '192.168.1.20', family: 'IPv4', internal: false },
      ],
    }) === '192.168.1.20',
    '跳过链路本地 IPv6 后选择 IPv4',
  )
  check(
    pickPrimaryIp({
      '以太网': [{ address: '2001:db8::1', family: 'IPv6', internal: false }],
      'vEthernet (WSL)': [{ address: '172.20.0.1', family: 'IPv4', internal: false }],
    }) === '2001:db8::1',
    '物理网卡 IPv6 优先于虚拟网卡 IPv4',
  )
  check(
    pickPrimaryIp({
      '以太网': [{ address: '169.254.1.2', family: 'IPv4', internal: false }],
      Docker0: [{ address: '172.17.0.1', family: 'IPv4', internal: false }],
    }) === '172.17.0.1',
    '跳过 APIPA 地址后回退虚拟网卡',
  )
  check(
    pickPrimaryIp({
      'Wi-Fi': [{ address: '10.0.0.8', family: 4, internal: false }],
      Ethernet: [{ address: '10.0.0.9', family: 4, internal: false }],
    }) === '10.0.0.8',
    '同级候选保持系统返回顺序',
  )
  check(
    pickPrimaryIp({
      Ethernet: [
        { address: '0.0.0.0', family: 'IPv4', internal: false },
        { address: '10.0.0.9', family: 'IPv4', internal: false },
      ],
    }) === '10.0.0.9',
    '跳过 0.0.0.0',
  )
  check(typeof readPrimaryIp() === 'string', 'readPrimaryIp 返回字符串')

  // ---------- usage sampler ----------
  const total = 8 * 1024 * 1024 * 1024
  const linuxCpu = [
    [{ times: { user: 100, nice: 0, sys: 0, idle: 900, irq: 0 } }],
    [{ times: { user: 200, nice: 0, sys: 0, idle: 1800, irq: 0 } }],
  ]
  let cpuIndex = 0
  let readFileCalls = 0
  const linux = createUsageSampler({
    minIntervalMs: 0,
    cpus: () => linuxCpu[Math.min(cpuIndex++, linuxCpu.length - 1)],
    platform: () => 'linux',
    totalmem: () => total,
    freemem: () => total / 4,
    readFile: async () => {
      readFileCalls += 1
      return 'MemTotal: 8388608 kB\nMemAvailable: 2097152 kB\n'
    },
    statfs: async () => ({ bsize: 4096, blocks: 1000, bfree: 400, bavail: 300 }),
    homedir: () => '/home/test',
    diskPath: () => '/home/test/.dsh',
  })
  const first = await linux.read()
  check(
    first.cpu === null &&
      first.memory.total === total &&
      first.memory.free === total / 4 &&
      first.memory.used === (total * 3) / 4 &&
      first.memory.ratio === 0.75,
    'Linux 首次采样使用 MemAvailable 计算内存',
  )
  check(
    first.disk !== null &&
      first.disk.total === 4096 * 1000 &&
      first.disk.used === 4096 * 600 &&
      first.disk.free === 4096 * 300 &&
      first.disk.ratio === 0.6,
    '磁盘按 statfs 块计数换算总量/已用/可用/比例',
  )
  const second = await linux.read()
  check(second.cpu !== null && Math.abs(second.cpu - 0.1) < 1e-9, 'CPU 用两次 os.cpus 累计时间差计算占用')
  check(readFileCalls === 2, 'Linux 每次真实采样读取 /proc/meminfo')

  const win = createUsageSampler({
    minIntervalMs: 0,
    cpus: () => [{ times: { user: 0, nice: 0, sys: 0, idle: 100, irq: 0 } }],
    platform: () => 'win32',
    totalmem: () => total,
    freemem: () => total / 2,
    readFile: async () => {
      throw new Error('should not read /proc on Windows')
    },
    statfs: async () => ({ bsize: 4096, blocks: 1000, bfree: 500, bavail: 500 }),
    homedir: () => 'C:\\Users\\test',
    diskPath: () => 'C:\\Users\\test\\.dsh',
  })
  const winFirst = await win.read()
  check(winFirst.memory.free === total / 2 && winFirst.memory.used === total / 2 && winFirst.memory.ratio === 0.5, 'Windows 内存使用 os.freemem 回退')
  check(winFirst.disk !== null && winFirst.disk.ratio === 0.5, 'Windows 磁盘同样使用 statfs')

  const calls = []
  const fallback = createUsageSampler({
    minIntervalMs: 0,
    cpus: () => [{ times: { user: 0, nice: 0, sys: 0, idle: 100, irq: 0 } }],
    platform: () => 'linux',
    totalmem: () => total,
    freemem: () => total / 4,
    readFile: async () => {
      throw new Error('no proc')
    },
    statfs: async (path) => {
      calls.push(path)
      if (path === '/missing') throw new Error('ENOENT')
      return { bsize: 4096, blocks: 100, bfree: 25, bavail: 25 }
    },
    homedir: () => '/home/test',
    diskPath: () => '/missing',
  })
  const fb = await fallback.read()
  check(fb.memory.free === total / 4 && fb.memory.ratio === 0.75, 'Linux 读不到 /proc/meminfo 时回退 os.freemem')
  check(calls.join(',') === '/missing,/home/test' && fb.disk !== null && fb.disk.ratio === 0.75, 'DSH_HOME 不可用时磁盘回退用户目录')

  const noDisk = createUsageSampler({
    minIntervalMs: 0,
    cpus: () => [{ times: { user: 0, nice: 0, sys: 0, idle: 100, irq: 0 } }],
    platform: () => 'win32',
    totalmem: () => total,
    freemem: () => total / 2,
    statfs: async () => {
      throw new Error('no disk')
    },
    homedir: () => 'C:\\Users\\test',
    diskPath: () => 'C:\\Users\\test\\.dsh',
  })
  const nd = await noDisk.read()
  check(nd.disk === null && nd.memory.ratio === 0.5, 'statfs 失败时磁盘为空而不影响 CPU/内存')

  let cacheCpuCalls = 0
  const cached = createUsageSampler({
    minIntervalMs: 1000,
    cpus: () => {
      cacheCpuCalls += 1
      return [{ times: { user: 0, nice: 0, sys: 0, idle: 100, irq: 0 } }]
    },
    platform: () => 'win32',
    totalmem: () => total,
    freemem: () => total / 2,
    statfs: async () => ({ bsize: 4096, blocks: 100, bfree: 25, bavail: 25 }),
    homedir: () => 'C:\\Users\\test',
    diskPath: () => 'C:\\Users\\test\\.dsh',
  })
  const c1 = await cached.read()
  const c2 = await cached.read()
  check(c1 === c2 && cacheCpuCalls === 1, '最短采样间隔内复用上一次结果')

  // ---------- machineInfo shape ----------
  const tempRoot = join(process.cwd(), '.tmp', 'machine-verify')
  rmSync(tempRoot, { recursive: true, force: true })
  mkdirSync(tempRoot, { recursive: true })
  const previousDshHome = process.env.DSH_HOME
  process.env.DSH_HOME = tempRoot
  const info = await machineInfo(DEFAULTS)
  check(typeof info.hostname === 'string' && typeof info.ip === 'string' && typeof info.pluginVersion === 'string', 'machineInfo 返回主机名、IP 与插件版本')
  check(info.usage !== null && typeof info.usage === 'object' && 'disk' in info.usage, 'machineInfo 的 usage 包含磁盘字段')
  check(info.usage.disk === null || (typeof info.usage.disk.ratio === 'number' && info.usage.disk.total > 0), '真实磁盘采样返回有效比例或空')
  rmSync(tempRoot, { recursive: true, force: true })
  if (previousDshHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousDshHome
} catch (error) {
  failures.push('verify threw: ' + (error && error.stack ? error.stack : String(error)))
}

if (failures.length > 0) {
  console.error('machine verify failed:\n- ' + failures.join('\n- '))
  process.exit(1)
}
console.log('machine verified')
