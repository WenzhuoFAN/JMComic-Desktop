const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const test = require('node:test')
const { checkUpdate, downloadUpdate, verifyUpdate } = require('../main/update.cjs')

const api = 'https://api.github.com/repos/WenzhuoFAN/JMComic-Desktop/releases/latest'
const releases = 'https://github.com/WenzhuoFAN/JMComic-Desktop/releases'
const version = '1.10.0'
const page = releases + '/tag/v' + version
const content = Buffer.from('Example installer payload')
const digest = 'sha256:' + createHash('sha256').update(content).digest('hex')
const cdn = 'https://release-assets.githubusercontent.com/example?signature=mock'
const makeAsset = suffix => {
  const name = 'JMComic-' + version + '-' + suffix
  return { name, url: releases + '/download/v' + version + '/' + name, size: content.length, digest }
}
const mac = makeAsset('macOS-arm64.dmg')
const intel = makeAsset('macOS-x64.dmg')
const win = makeAsset('Windows-x64-Setup.exe')
const metadata = ({ name, url, size, digest }) => ({ name, browser_download_url: url, size, digest })
const release = {
  tag_name: 'v' + version, html_url: page, body: '修复一处问题', draft: false, prerelease: false,
  assets: [win, intel, mac].map(metadata)
}

async function directory(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jm-更新 测试-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  return dir
}

test('latest stable version uses numeric comparison and exact platform assets', async () => {
  const fetcher = async (url, options) => {
    assert.equal(url, api)
    assert.equal(options.redirect, 'error')
    return Response.json(release)
  }
  for (const [platform, arch, asset] of [
    ['darwin', 'arm64', mac], ['darwin', 'x64', intel], ['win32', 'x64', win],
    ['win32', 'arm64', win], ['win32', 'ia32', null], ['linux', 'x64', null]
  ]) {
    assert.deepEqual(await checkUpdate('1.9.99', platform, arch, fetcher), {
      available: true, version, notes: release.body, url: page, asset
    })
  }
  for (const current of [version, '1.10.1', '1.11.0', '2.0.0']) {
    const result = await checkUpdate(current, 'darwin', 'arm64', fetcher)
    assert.equal(result.available, false)
    assert.equal(result.asset, null)
  }
})

test('drafts and prereleases never offer installation and failures explain the issue', async () => {
  const check = mock => checkUpdate('1.0.0', 'darwin', 'arm64', mock)
  for (const flags of [{ draft: true }, { prerelease: true }]) {
    const result = await check(async () => Response.json({ ...release, ...flags }))
    assert.equal(result.available, false)
    assert.equal(result.asset, null)
  }
  for (const tag of ['v1.2.0-beta', '1.2.3', 'v01.2.3', 'v1.2', 'v1.2.3/path']) {
    await assert.rejects(check(async () => Response.json({ ...release, tag_name: tag })), /版本/)
  }
  await assert.rejects(check(async () => Response.json({ ...release, html_url: page + '/other' })), /地址/)
  await assert.rejects(check(async () => new Response(null, { status: 404 })), /正式版/)
  await assert.rejects(check(async () => new Response(null, { status: 403 })), /稍后/)
  await assert.rejects(check(async () => { throw new TypeError('failed') }), /网络/)
})

test('missing or untrusted metadata keeps the release page but removes installation', async () => {
  for (const change of [
    { digest: null }, { digest: 'sha256:abc' }, { size: 0 }, { size: 1.5 },
    { url: mac.url.replace('WenzhuoFAN', 'someone') }, { url: mac.url + '?other' },
    { url: mac.url.replace('v1.10.0', 'v1.10.1') }, { name: '../' + mac.name }
  ]) {
    const result = await checkUpdate('1.0.0', 'darwin', 'arm64', async () =>
      Response.json({ ...release, assets: [metadata({ ...mac, ...change })] }))
    assert.equal(result.available, true)
    assert.equal(result.url, page)
    assert.equal(result.asset, null)
  }
})

test('download follows a manual GitHub CDN redirect, reports progress and rechecks bytes', async t => {
  const dir = await directory(t)
  const existing = path.join(dir, win.name)
  await fs.writeFile(existing, 'keep me')
  const calls = []
  const progress = []
  const target = await downloadUpdate(win, dir, percent => progress.push(percent), async (url, options) => {
    calls.push(url)
    assert.equal(options.redirect, 'manual')
    if (url === win.url) return Response.redirect(cdn, 302)
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(content.subarray(0, 6))
        controller.enqueue(content.subarray(6))
        controller.close()
      }
    }))
  })
  assert.deepEqual(calls, [win.url, cdn])
  assert.equal(progress[0], 0)
  assert.ok(progress.some(n => n > 0 && n < 100))
  assert.deepEqual(progress, [...new Set(progress)].sort((a, b) => a - b))
  assert.equal(progress.at(-1), 100)
  assert.equal(path.isAbsolute(target), true)
  assert.equal(path.basename(target), win.name)
  assert.equal(await fs.readFile(existing, 'utf8'), 'keep me')
  assert.deepEqual(await fs.readFile(target), content)
  await verifyUpdate(win, target)
  await fs.writeFile(target, Buffer.alloc(content.length))
  await assert.rejects(verifyUpdate(win, target), /校验/)
  await fs.truncate(target, 2)
  await assert.rejects(verifyUpdate(win, target), /大小/)
  await assert.rejects(verifyUpdate(win, win.name), /路径/)
})

test('reject untrusted origin and redirects before following them', async t => {
  const dir = await directory(t)
  let calls = 0
  const unexpected = async () => { calls++; return new Response(content) }
  for (const changes of [
    { url: mac.url.replace('github.com', 'fake.invalid') }, { name: '../' + mac.name },
    { url: mac.url.replace('Desktop', 'Desktop-other') }, { digest: undefined }
  ]) await assert.rejects(downloadUpdate({ ...mac, ...changes }, dir, () => {}, unexpected))
  assert.equal(calls, 0)
  for (const destination of [
    'http://release-assets.githubusercontent.com/x', 'https://release-assets.githubusercontent.com.invalid/x',
    'https://somebody@objects.githubusercontent.com/x', 'https://github.com/other/repo',
    'https://release-assets.githubusercontent.com:444/x', 'https://example.invalid'
  ]) {
    const requested = []
    await assert.rejects(downloadUpdate(mac, dir, () => {}, async url => {
      requested.push(url)
      return Response.redirect(destination)
    }), /地址/)
    assert.deepEqual(requested, [mac.url])
  }
  assert.deepEqual(await fs.readdir(dir), [])
})

test('installer verification rejects substituted names and linked directories', async t => {
  const dir = await directory(t)
  const folder = path.join(dir, 'updates')
  const link = path.join(dir, 'linked')
  await fs.mkdir(folder)
  await fs.symlink(folder, link, 'junction')
  const file = path.join(folder, mac.name)
  await fs.writeFile(file, content)
  await verifyUpdate(mac, file)
  await assert.rejects(verifyUpdate(intel, file), /路径/)
  await assert.rejects(verifyUpdate(mac, path.join(link, mac.name)), /路径/)
  await assert.rejects(downloadUpdate(mac, link, () => {}, async () => new Response(content)), /目录/)
  assert.deepEqual(await fs.readdir(folder), [mac.name])
})

test('truncated, oversized, corrupted or interrupted downloads leave no package or partial files', async t => {
  const dir = await directory(t)
  await fs.writeFile(path.join(dir, mac.name), 'existing')
  for (const response of [
    new Response(content.subarray(1)), new Response(Buffer.alloc(content.length + 1)),
    new Response(Buffer.alloc(content.length)), new Response(null, { status: 500 }),
    new Response(new ReadableStream({ start(controller) { controller.error(new Error('broken pipe')) } }))
  ]) {
    const progress = []
    await assert.rejects(downloadUpdate(mac, dir, n => progress.push(n), async () => response), /[一-龥]/)
    assert.ok(!progress.includes(100))
    assert.deepEqual(await fs.readdir(dir), [mac.name])
    assert.equal(await fs.readFile(path.join(dir, mac.name), 'utf8'), 'existing')
  }
})
