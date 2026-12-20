const { createHash } = require('node:crypto')
const { constants } = require('node:fs')
const fs = require('node:fs/promises')
const path = require('node:path')

const repo = 'WenzhuoFAN/JMComic-Desktop'
const releases = 'https://github.com/' + repo + '/releases'
const latest = 'https://api.github.com/repos/' + repo + '/releases/latest'
const versionPattern = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/
const assetPattern = /^JMComic-(\d+\.\d+\.\d+)-(?:macOS-(?:arm64|x64)\.dmg|Windows-x64-Setup\.exe)$/
const cdnHosts = new Set(['release-assets.githubusercontent.com', 'objects.githubusercontent.com', 'github-releases.githubusercontent.com'])
class UpdateError extends Error {}

function failure(error, fallback) {
  if (error instanceof UpdateError) return error
  if (error?.code === 'ENOSPC') return new UpdateError('磁盘空间不足，无法下载更新')
  if (error?.name === 'TimeoutError') return new UpdateError('连接 GitHub 超时，请检查网络后重试')
  return new UpdateError(fallback)
}

function newer(candidate, current) {
  const left = candidate.split('.').map(BigInt)
  const right = current.split('.').map(BigInt)
  for (let i = 0; i < 3; i++) {
    if (left[i] !== right[i]) return left[i] > right[i]
  }
  return false
}

function filename(version, platform, arch) {
  const prefix = 'JMComic-' + version + '-'
  if (!['x64', 'arm64'].includes(arch)) return null
  if (platform === 'darwin') return prefix + 'macOS-' + arch + '.dmg'
  if (platform === 'win32') return prefix + 'Windows-x64-Setup.exe'
  return null
}

function trustedAsset(asset) {
  const { name, url, size, digest } = asset || {}
  const version = typeof name === 'string' && assetPattern.exec(name)?.[1]
  if (!version || !versionPattern.test(version) ||
      url !== releases + '/download/v' + version + '/' + name ||
      !Number.isSafeInteger(size) || size <= 0 ||
      typeof digest !== 'string' || !/^sha256:[a-fA-F0-9]{64}$/.test(digest)) return null
  return { name, url, size, digest: digest.toLowerCase() }
}

async function checkUpdate(currentVersion, platform, arch, fetcher = fetch) {
  if (typeof currentVersion !== 'string' || !versionPattern.test(currentVersion)) throw new UpdateError('当前应用版本号无效')
  let release
  try {
    const response = await fetcher(latest, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'JMComic-Desktop' },
      redirect: 'error', signal: AbortSignal.timeout(15000)
    })
    if (response.status === 404) throw new UpdateError('尚未发布正式版，请稍后再试')
    if (response.status === 403 || response.status === 429) throw new UpdateError('GitHub 暂时限制了请求，请稍后再试')
    if (!response.ok || response.redirected) throw new UpdateError('暂时无法获取版本信息，请稍后再试')
    release = await response.json()
  } catch (error) {
    throw failure(error, '连接 GitHub 失败，请检查网络后重试')
  }
  if (release?.draft || release?.prerelease) {
    return { available: false, version: currentVersion, notes: '', url: releases, asset: null }
  }
  const tag = release?.tag_name
  if (typeof tag !== 'string' || !tag.startsWith('v') || !versionPattern.test(tag.slice(1))) {
    throw new UpdateError('无法识别正式版本号')
  }
  const version = tag.slice(1)
  const url = releases + '/tag/' + tag
  if (release.html_url !== url) throw new UpdateError('版本发布地址不符合预期')
  const available = newer(version, currentVersion)
  const name = filename(version, platform, arch)
  const asset = available && name && Array.isArray(release.assets)
    ? release.assets.find(item => item?.name === name) : null
  return {
    available, version, url, notes: typeof release.body === 'string' ? release.body : '',
    asset: asset ? trustedAsset({ ...asset, url: asset.browser_download_url }) : null
  }
}

async function fetchInstaller(asset, fetcher) {
  let url = asset.url
  const signal = AbortSignal.timeout(30 * 60 * 1000)
  for (let count = 0; count <= 5; count++) {
    const response = await fetcher(url, { redirect: 'manual', signal })
    if (response.redirected || (response.url && response.url !== url)) {
      throw new UpdateError('安装包下载地址发生了意外变更')
    }
    if (response.status === 200 && response.body) return response.body
    await response.body?.cancel()
    if (![301, 302, 303, 307, 308].includes(response.status)) {
      throw new UpdateError('无法获取安装包，请稍后重试')
    }
    const target = URL.parse(response.headers.get('location'))
    if (!target || target.protocol !== 'https:' || target.username || target.password ||
        target.port || !cdnHosts.has(target.hostname)) {
      throw new UpdateError('安装包重定向地址不受信任')
    }
    url = target.href
  }
  throw new UpdateError('下载地址重定向次数过多')
}

async function verifyBytes(asset, file) {
  const info = await fs.lstat(file)
  if (!info.isFile()) throw new UpdateError('安装包路径无效')
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const opened = await handle.stat()
    if (!opened.isFile() || opened.dev !== info.dev || opened.ino !== info.ino) throw new UpdateError('安装包已被替换')
    if (opened.size !== asset.size) throw new UpdateError('安装包大小不符，请重新下载')
    const hash = createHash('sha256')
    for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk)
    if ('sha256:' + hash.digest('hex') !== asset.digest) {
      throw new UpdateError('安装包 SHA-256 校验失败，请重新下载')
    }
  } finally {
    await handle.close()
  }
}

async function verifyUpdate(asset, absoluteFile) {
  const checked = trustedAsset(asset)
  if (!checked || typeof absoluteFile !== 'string' || !path.isAbsolute(absoluteFile) ||
      path.basename(absoluteFile) !== checked.name) throw new UpdateError('安装包信息或路径无效')
  try {
    if (!(await fs.lstat(path.dirname(absoluteFile))).isDirectory()) throw new UpdateError('安装包路径无效')
    await verifyBytes(checked, absoluteFile)
  } catch (error) {
    throw failure(error, '无法读取安装包，请重新下载')
  }
}

async function downloadUpdate(asset, directory, onProgress = () => {}, fetcher = fetch) {
  const checked = trustedAsset(asset)
  if (!checked) throw new UpdateError('缺少可信的安装包信息，请重新检查更新')
  if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw new UpdateError('更新目录路径无效')
  let staging
  try {
    await fs.mkdir(directory, { recursive: true, mode: 0o700 })
    if (!(await fs.lstat(path.resolve(directory))).isDirectory()) throw new UpdateError('更新目录路径无效')
    // Keep each attempt private and never replace a pre-existing installer.
    staging = await fs.mkdtemp(path.join(directory, 'jm-update-'))
    const partial = path.join(staging, 'installer.part')
    const target = path.join(staging, checked.name)
    onProgress(0)
    const handle = await fs.open(partial, 'wx', 0o600)
    try {
      const body = await fetchInstaller(checked, fetcher)
      let bytes = 0
      let progress = 0
      for await (const chunk of body) {
        bytes += chunk.byteLength
        if (bytes > checked.size) throw new UpdateError('安装包大小不符，请重新下载')
        await handle.writeFile(chunk)
        const percent = Math.min(99, Math.floor(bytes * 100 / checked.size))
        if (percent > progress) {
          progress = percent
          onProgress(progress)
        }
      }
      await handle.sync()
    } finally {
      await handle.close()
    }
    await verifyBytes(checked, partial)
    await fs.rename(partial, target)
    onProgress(100)
    return target
  } catch (error) {
    if (staging) await fs.rm(staging, { recursive: true, force: true }).catch(() => {})
    throw failure(error, '下载更新失败，请检查网络和目录权限后重试')
  }
}

module.exports = { checkUpdate, downloadUpdate, verifyUpdate }
