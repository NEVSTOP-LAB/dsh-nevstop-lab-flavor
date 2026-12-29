/**
 * frpc 二进制的内置准备：固定版本、官方 SHA-256 校验、按平台解压缓存。
 *
 * 下载优先走镜像站，镜像不可用或校验失败时回退 GitHub 官方地址；
 * 任何来源的压缩包都必须匹配内置校验值，校验通过后才写入缓存。
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { get as httpGet } from 'node:http'
import { get as httpsGet } from 'node:https'
import { basename, dirname, join } from 'node:path'
import { gunzipSync, inflateRawSync } from 'node:zlib'

export const FRP_VERSION = '0.72.1'

/** 官方 release 资产与 frpc 的 SHA-256。 */
export const FRP_RELEASES = {
  'win32-x64': {
    asset: 'windows_amd64.zip',
    binary: 'frpc.exe',
    sha256: 'a84999c49c57a6a984b294b569b4432529a526d3772e213da21eb8a2802f4e25',
  },
  'linux-x64': {
    asset: 'linux_amd64.tar.gz',
    binary: 'frpc',
    sha256: '2cd1ea94ad059d457d52a74a5346fa7807ed196187405e834f5547df20ee4394',
  },
  'linux-arm64': {
    asset: 'linux_arm64.tar.gz',
    binary: 'frpc',
    sha256: '3e871c34999cc25a20078fe3ccd3e58c6bdd339abe7a07320c5431cb08f0ce2d',
  },
  'darwin-x64': {
    asset: 'darwin_amd64.tar.gz',
    binary: 'frpc',
    sha256: '01fd607f73775a79dc7dd4288413b5e0f8efcf790182f05b6ea979e7d88ae039',
  },
  'darwin-arm64': {
    asset: 'darwin_arm64.tar.gz',
    binary: 'frpc',
    sha256: '05b04f1b23ada78c1bd683f510914e4631e8726a3c069a2ab0327600b0aea6cc',
  },
}

const DEFAULT_MIRRORS = ['https://gh-proxy.com/', '']
const MAX_ARCHIVE_BYTES = 128 * 1024 * 1024

function sha256(data) {
  return createHash('sha256').update(data).digest('hex')
}

function frpcError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

/**
 * 读取一个 HTTP(S) 地址的完整响应体，自动跟随重定向。
 * @param {string} url
 * @param {{ redirects?: number, timeoutMs?: number }} [options]
 */
export function downloadBytes(url, options = {}) {
  const redirects = options.redirects ?? 5
  const timeoutMs = options.timeoutMs ?? 120000
  return new Promise((resolve, reject) => {
    let parsed
    try {
      parsed = new URL(url)
    } catch {
      reject(frpcError('FRPC_DOWNLOAD_FAILED', `invalid download url: ${url}`))
      return
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      reject(frpcError('FRPC_DOWNLOAD_FAILED', `unsupported download protocol: ${parsed.protocol}`))
      return
    }
    const get = parsed.protocol === 'https:' ? httpsGet : httpGet
    const request = get(parsed, { headers: { 'user-agent': 'dsh-nevstop-lab-flavor/frpc' }, timeout: timeoutMs }, (response) => {
      const status = response.statusCode ?? 0
      if (status >= 300 && status < 400 && typeof response.headers.location === 'string') {
        response.resume()
        if (redirects <= 0) {
          reject(frpcError('FRPC_DOWNLOAD_FAILED', 'too many redirects'))
          return
        }
        downloadBytes(new URL(response.headers.location, parsed).toString(), { ...options, redirects: redirects - 1 })
          .then(resolve, reject)
        return
      }
      if (status !== 200) {
        response.resume()
        reject(frpcError('FRPC_DOWNLOAD_FAILED', `download failed with HTTP ${status}`))
        return
      }
      const chunks = []
      let total = 0
      response.on('data', (chunk) => {
        total += chunk.length
        if (total > MAX_ARCHIVE_BYTES) {
          request.destroy()
          reject(frpcError('FRPC_DOWNLOAD_FAILED', 'download is too large'))
          return
        }
        chunks.push(chunk)
      })
      response.on('end', () => resolve(Buffer.concat(chunks)))
      response.on('error', (error) => reject(frpcError('FRPC_DOWNLOAD_FAILED', error?.message ?? String(error))))
    })
    request.on('timeout', () => {
      request.destroy()
      reject(frpcError('FRPC_DOWNLOAD_FAILED', 'download timeout'))
    })
    request.on('error', (error) => reject(frpcError('FRPC_DOWNLOAD_FAILED', error?.message ?? String(error))))
  })
}

/** 从 zip 压缩包中取出指定 basename 的文件（支持 store 与 deflate）。 */
export function extractFromZip(buffer, wantedName) {
  let eocd = -1
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd === -1) throw frpcError('FRPC_ARCHIVE_INVALID', 'zip end-of-central-directory not found')
  const count = buffer.readUInt16LE(eocd + 10)
  let offset = buffer.readUInt32LE(eocd + 16)
  for (let index = 0; index < count; index += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw frpcError('FRPC_ARCHIVE_INVALID', 'zip central directory is corrupt')
    const method = buffer.readUInt16LE(offset + 10)
    const compressedSize = buffer.readUInt32LE(offset + 20)
    const uncompressedSize = buffer.readUInt32LE(offset + 24)
    const nameLength = buffer.readUInt16LE(offset + 28)
    const extraLength = buffer.readUInt16LE(offset + 30)
    const commentLength = buffer.readUInt16LE(offset + 32)
    const localOffset = buffer.readUInt32LE(offset + 42)
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength)
    offset += 46 + nameLength + extraLength + commentLength
    if (basename(name) !== wantedName) continue
    if (buffer.readUInt32LE(localOffset) !== 0x04034b50) throw frpcError('FRPC_ARCHIVE_INVALID', 'zip local header is corrupt')
    const localNameLength = buffer.readUInt16LE(localOffset + 26)
    const localExtraLength = buffer.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + localNameLength + localExtraLength
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize)
    let data
    if (method === 0) data = Buffer.from(compressed)
    else if (method === 8) data = inflateRawSync(compressed)
    else throw frpcError('FRPC_ARCHIVE_INVALID', `unsupported zip compression method ${method}`)
    if (data.length !== uncompressedSize) throw frpcError('FRPC_ARCHIVE_INVALID', 'zip entry size mismatch')
    return data
  }
  throw frpcError('FRPC_ARCHIVE_INVALID', `zip does not contain ${wantedName}`)
}

/** 从 tar.gz 压缩包中取出指定 basename 的文件。 */
export function extractFromTarGz(buffer, wantedName) {
  let tar
  try {
    tar = gunzipSync(buffer)
  } catch {
    throw frpcError('FRPC_ARCHIVE_INVALID', 'gzip stream is invalid')
  }
  let offset = 0
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    let allZero = true
    for (const byte of header) {
      if (byte !== 0) {
        allZero = false
        break
      }
    }
    if (allZero) break
    const name = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '')
    const sizeText = header.subarray(124, 136).toString('utf8').replace(/\0.*$/, '').trim()
    const size = sizeText === '' ? 0 : parseInt(sizeText, 8)
    const type = header[156]
    const dataStart = offset + 512
    if (!Number.isFinite(size) || size < 0 || dataStart + size > tar.length) {
      throw frpcError('FRPC_ARCHIVE_INVALID', 'tar entry size is invalid')
    }
    if ((type === 0 || type === 0x30) && basename(name) === wantedName) {
      return Buffer.from(tar.subarray(dataStart, dataStart + size))
    }
    offset = dataStart + Math.ceil(size / 512) * 512
  }
  throw frpcError('FRPC_ARCHIVE_INVALID', `tar.gz does not contain ${wantedName}`)
}

export function extractFrpcArchive(buffer, asset, binary) {
  if (asset.endsWith('.zip')) return extractFromZip(buffer, binary)
  if (asset.endsWith('.tar.gz')) return extractFromTarGz(buffer, binary)
  throw frpcError('FRPC_ARCHIVE_INVALID', `unsupported archive type: ${asset}`)
}

function releaseAsset(version, release) {
  return `frp_${version}_${release.asset}`
}

function candidateUrls(version, release, mirror) {
  const official = `https://github.com/fatedier/frp/releases/download/v${version}/${releaseAsset(version, release)}`
  const configured = mirror !== undefined
    ? mirror
    : (process.env.DSH_FRP_MIRROR !== undefined && process.env.DSH_FRP_MIRROR.trim() !== '' ? process.env.DSH_FRP_MIRROR.trim() : '')
  const bases = configured !== '' ? configured.split(',').map((item) => item.trim()).filter(Boolean) : DEFAULT_MIRRORS
  const urls = []
  for (const base of bases) {
    const url = base === '' ? official : `${base.replace(/\/+$/, '')}/${official}`
    if (!urls.includes(url)) urls.push(url)
  }
  return urls
}

/**
 * 确保 frpc 可用：优先使用配置的本地路径，否则下载并校验固定版本到缓存目录。
 * @param {{
 *   cacheDir: string,
 *   platform?: string,
 *   arch?: string,
 *   configuredPath?: string,
 *   mirror?: string,
 *   version?: string,
 *   releases?: Record<string, {asset:string,binary:string,sha256:string}>,
 *   download?: (url: string) => Promise<Buffer>,
 *   log?: (message: string) => void,
 * }} options
 */
export async function ensureFrpcBinary(options) {
  const platform = options.platform ?? process.platform
  const arch = options.arch ?? process.arch
  const version = options.version ?? FRP_VERSION
  const releases = options.releases ?? FRP_RELEASES
  const log = options.log ?? (() => {})
  const download = options.download ?? downloadBytes
  const configuredPath = typeof options.configuredPath === 'string' ? options.configuredPath.trim() : ''
  if (configuredPath !== '') {
    if (!existsSync(configuredPath)) throw frpcError('FRPC_NOT_FOUND', `frpc binary not found: ${configuredPath}`)
    return { path: configuredPath, version: 'custom', source: 'configured' }
  }
  const release = releases[`${platform}-${arch}`]
  if (release === undefined) {
    throw frpcError('FRPC_UNSUPPORTED_PLATFORM', `frpc is not bundled for ${platform}-${arch}`)
  }
  mkdirSync(options.cacheDir, { recursive: true })
  const target = join(options.cacheDir, release.binary)
  const metaPath = target + '.meta.json'
  if (existsSync(target)) {
    try {
      const meta = JSON.parse(readFileSync(metaPath, 'utf8'))
      if (meta.archiveSha256 === release.sha256 && meta.version === version && sha256(readFileSync(target)) === meta.binarySha256) {
        return { path: target, version, source: 'cache', sha256: release.sha256 }
      }
    } catch {
      /* 重新下载 */
    }
  }
  const urls = candidateUrls(version, release, options.mirror)
  let lastError
  for (const url of urls) {
    log(`frp-access: 下载 frpc ${version} (${platform}-${arch})`)
    try {
      const archive = await download(url)
      const actual = sha256(archive)
      if (actual !== release.sha256) {
        throw frpcError('FRPC_CHECKSUM_MISMATCH', `frpc archive checksum mismatch (${actual})`)
      }
      const binary = extractFrpcArchive(archive, release.asset, release.binary)
      if (binary.length === 0) throw frpcError('FRPC_ARCHIVE_INVALID', 'frpc binary is empty')
      const binarySha256 = sha256(binary)
      const tmp = `${target}.tmp-${process.pid}-${Date.now()}`
      try {
        writeFileSync(tmp, binary, { mode: 0o755 })
        try { rmSync(target, { force: true }) } catch { /* 覆盖前清理 */ }
        renameSync(tmp, target)
        mkdirSync(dirname(metaPath), { recursive: true })
        writeFileSync(metaPath, JSON.stringify({ version, archiveSha256: release.sha256, binarySha256 }) + '\n', { mode: 0o600 })
      } finally {
        try { rmSync(tmp, { force: true }) } catch { /* 已重命名 */ }
      }
      return { path: target, version, source: 'downloaded', sha256: release.sha256 }
    } catch (error) {
      lastError = error
      log(`frp-access: frpc 下载源失败 ${url} (${error?.message ?? error})`)
    }
  }
  if (lastError instanceof Error && typeof lastError.code === 'string') throw lastError
  throw frpcError('FRPC_DOWNLOAD_FAILED', lastError?.message ?? 'frpc download failed')
}
