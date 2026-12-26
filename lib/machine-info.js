/**
 * 本机标识数据：主机名、登录用户、平台、DSH 版本、profile、IP 与用量。
 *
 * 单独成模块，路由与校验脚本共用；不依赖 DSH 运行时 peer。
 */
import { arch, hostname, platform, release, userInfo } from 'node:os'
import { readDshVersion } from './dsh-version.js'
import { readPluginVersion } from './plugin-version.js'
import { readPrimaryIp } from './machine-network.js'
import { createUsageSampler } from './machine-usage.js'
import { text } from './config.js'

let cachedPluginVersion = null
const usageSampler = createUsageSampler()
let currentProfileName = ''

/** 当前宿主加载的 profile 名，由 apply() 从 profileContext 取一次。 */
export function setMachineProfileName(name) {
  currentProfileName = typeof name === 'string' ? name.trim() : ''
}

export async function machineInfo(config) {
  let username = ''
  try {
    username = userInfo().username
  } catch {
    // 取不到用户名时留空。
  }
  const label = config !== null && config !== undefined && config.machine !== null && config.machine !== undefined ? config.machine.label : ''
  if (cachedPluginVersion === null) cachedPluginVersion = await readPluginVersion()
  return {
    hostname: hostname(),
    username,
    platform: platform(),
    release: release(),
    arch: arch(),
    version: await readDshVersion(),
    pluginVersion: cachedPluginVersion,
    profile: currentProfileName,
    ip: readPrimaryIp(),
    label: text(label, ''),
    usage: await usageSampler.read(),
  }
}
