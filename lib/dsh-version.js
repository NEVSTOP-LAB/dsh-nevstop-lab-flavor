/**
 * 读取当前 DSH 版本。
 *
 * CLI 由 `DSH_INSTALL_DIR/package.json` 提供；桌面版插件运行在 Electron 进程里，
 * 宿主环境不一定带 `DSH_INSTALL_DIR`，因此还尝试 Electron 资源目录、
 * 可执行文件旁的 `resources` 与进程参数中出现的 asar 路径。
 */
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

let cachedVersion = null

/** 依次返回可能包含 DSH 版本号的 package.json 路径。 */
function versionFiles() {
  const files = []
  const add = (file) => {
    if (typeof file === 'string' && file !== '' && !files.includes(file)) files.push(file)
  }
  const installDir = process.env.DSH_INSTALL_DIR
  if (typeof installDir === 'string' && installDir !== '') {
    add(join(installDir, 'package.json'))
    add(join(installDir, '..', '..', '..', 'package.json'))
    add(join(installDir, '..', '..', '..', '..', 'package.json'))
  }
  const resources = process.resourcesPath
  if (typeof resources === 'string' && resources !== '') {
    add(join(resources, 'app.asar', 'dsh', 'package.json'))
    add(join(resources, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
    add(join(resources, 'app', 'dsh', 'package.json'))
  }
  if (typeof process.execPath === 'string' && process.execPath !== '') {
    const resourcesDir = join(dirname(process.execPath), 'resources')
    add(join(resourcesDir, 'app.asar', 'dsh', 'package.json'))
    add(join(resourcesDir, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
    add(join(resourcesDir, 'app', 'dsh', 'package.json'))
  }
  for (const arg of process.argv.slice(1)) {
    if (typeof arg !== 'string') continue
    const index = arg.toLowerCase().indexOf('.asar')
    if (index < 0) continue
    add(join(arg.slice(0, index + 5), 'dsh', 'package.json'))
  }
  return files
}

/** 读取 DSH 版本；全部候选不可读时返回空串。 */
export async function readDshVersion() {
  if (cachedVersion !== null) return cachedVersion
  cachedVersion = ''
  for (const file of versionFiles()) {
    try {
      const parsed = JSON.parse(await readFile(file, 'utf8'))
      if (parsed !== null && typeof parsed === 'object' && typeof parsed.version === 'string' && parsed.version.trim() !== '') {
        cachedVersion = parsed.version.trim()
        break
      }
    } catch {
      // 换下一个候选路径。
    }
  }
  return cachedVersion
}
