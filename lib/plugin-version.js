import { readFile } from 'node:fs/promises'

const PACKAGE_URL = new URL('../package.json', import.meta.url)

/**
 * 读取当前加载的插件包版本。
 * @param packageUrl - 插件 package.json 的 file URL，默认取本模块所在安装目录。
 * @returns 版本号；文件不可读、包名不符或版本为空时返回空串。
 */
export async function readPluginVersion(packageUrl = PACKAGE_URL) {
  try {
    const parsed = JSON.parse(await readFile(packageUrl, 'utf8'))
    if (parsed === null || typeof parsed !== 'object') return ''
    if (parsed.name !== 'dsh-nevstop-lab-flavor') return ''
    return typeof parsed.version === 'string' ? parsed.version.trim() : ''
  } catch {
    return ''
  }
}
