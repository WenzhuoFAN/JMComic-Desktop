// Run against a pristine development or packaged app. No remote requests.
const { _electron } = require('playwright')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const { randomUUID, createHash } = require('node:crypto')
const { Resvg } = require('@resvg/resvg-js')

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'jm-smoke-'))
const executablePath = process.argv[2] ? path.resolve(process.argv[2]) : undefined
const file = path.join(data, 'tasks.json')

async function launch(test) {
  const args = ['--user-data-dir=' + data]
  if (!executablePath) args.push('.')
  const app = await _electron.launch({ args, executablePath, timeout: 60000 })
  const errors = []
  try {
    const page = await app.firstWindow()
    page.setDefaultTimeout(12000)
    page.on('pageerror', e => errors.push(e.message))
    await page.locator('h1').waitFor()
    assert.equal(fs.realpathSync(await app.evaluate(({ app }) => app.getPath('userData'))), fs.realpathSync(data))
    assert.match(await page.evaluate(() => window.jm.check()), /^\d+\.\d+\.\d+/)
    await test(page, app)
    assert.deepEqual(errors, [])
  } finally { await app.close() }
}

async function checkEmpty(page, app) {
  await page.getByText('还没有下载任务').waitFor()
  await page.evaluate(() => document.fonts.ready)
  if (process.env.JM_SCREENSHOT) await page.screenshot({ path: process.env.JM_SCREENSHOT, scale: 'css' })
  await page.getByText('批量添加').click()
  await page.locator('textarea').fill('abc')
  await page.locator('dialog .primary').click()
  await page.getByText(/无法识别/).waitFor()
  await page.keyboard.press('Escape')
  await page.getByTitle('切换深色模式').click()
  await page.locator('html[data-theme=dark]').waitFor()
  await page.getByText('设置', { exact: true }).click()
  await page.getByText(/自检通过/).waitFor()
  await checkUpdates(page, app)
  await page.getByLabel('图片格式').selectOption('webp')
  await page.getByLabel('并行任务').selectOption('1')
  await page.waitForFunction(async () => (await window.jm.state()).settings.parallel === 1)
  const win = await app.browserWindow(page)
  await win.evaluate(window => window.setSize(920, 650))
  await page.getByText('下载中心', { exact: true }).first().click()
  await page.locator('.hero').waitFor()
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector('.page').scrollHeight <= innerHeight))
}

async function checkUpdates(page, app) {
  const body = 'offline test package'
  const digest = 'sha256:' + createHash('sha256').update(body).digest('hex')
  const suffix = process.platform === 'win32' ? 'Windows-x64-Setup.exe' : 'macOS-' + process.arch + '.dmg'
  await app.evaluate(({ app, dialog }, { data, body, digest, suffix }) => {
    app.setPath('temp', data)
    const repo = 'https://github.com/WenzhuoFAN/JMComic-Desktop/releases'
    const name = 'JMComic-9999.0.0-' + suffix
    const download = repo + '/download/v9999.0.0/' + name
    let checked = false
    globalThis.fetch = async url => {
      if (String(url) === download) return new Response(body, { headers: { 'content-length': String(body.length) } })
      if (!String(url).endsWith('/JMComic-Desktop/releases/latest')) throw Error('unexpected request')
      const tag = checked ? 'v9999.0.0' : 'v' + app.getVersion()
      checked = true
      return Response.json({
        draft: false, prerelease: false, tag_name: tag, html_url: repo + '/tag/' + tag, body: '离线测试版本',
        assets: [{ name, state: 'uploaded', size: body.length, digest, browser_download_url: download }],
      })
    }
    // No installer is launched in the test.
    dialog.showMessageBox = async () => { globalThis.installPrompt = true; return { response: 1 } }
  }, { data, body, digest, suffix })
  await page.getByText('检查更新', { exact: true }).click()
  await page.getByText('已是最新版本').waitFor()
  await page.getByText('检查更新', { exact: true }).click()
  await page.getByText('离线测试版本').waitFor()
  await page.getByText('下载更新', { exact: true }).click()
  await page.getByText(/安装包已通过 SHA-256 校验/).waitFor()
  await page.getByText('安装更新', { exact: true }).click()
  await page.locator('.update-details button:enabled').waitFor()
  assert(await app.evaluate(() => globalThis.installPrompt))
}

async function checkBooks(page, app) {
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark')
  await page.waitForFunction(() => document.querySelector('.mini-cover img')?.naturalWidth === 240)
  const target = path.join(data, 'New Folder')
  fs.mkdirSync(target)
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] })
  }, target)
  await page.getByText('移动文件夹', { exact: true }).click()
  await page.getByText('取消', { exact: true }).click()
  assert(!fs.existsSync(path.join(target, 'JMComic')))
  await page.getByText('移动文件夹', { exact: true }).click()
  await page.getByText('确认移动').click()
  await page.getByText('移动完成，下载目录已更新').waitFor()
  const moved = JSON.parse(fs.readFileSync(file))
  assert.equal(moved.settings.folder, path.join(target, 'JMComic'))
  assert.equal(moved.tasks[0].directory, path.join(target, 'JMComic/JM123'))
  assert(!fs.existsSync(path.join(data, '图片 100%/JM123')))
  await page.getByTitle('隐藏作品信息').click()
  await page.locator('.task h3').getByText('JM123').waitFor()
  assert.equal(await page.locator('.task img').count(), 0)
  await page.getByTitle('显示作品信息').click()
  await page.locator('.task h3').getByText('本地测试').waitFor()
  await page.getByTitle('收藏', { exact: true }).click()
  await page.getByText('我的收藏').click()
  await page.waitForFunction(() => document.querySelector('.cover img')?.naturalWidth === 240)
  await page.getByRole('button', { name: '阅读 本地测试' }).click()
  await page.waitForFunction(() => document.querySelector('.canvas img')?.naturalWidth === 128)
  await page.keyboard.press('ArrowRight')
  await page.getByText('2 / 2').waitFor()
  await page.keyboard.press('Escape')
  await page.getByText('阅读历史').click()
  await page.getByText('读到第 2 页').waitFor()
  const output = path.join(data, 'example.cbz')
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath })
  }, output)
  await page.getByTitle('导出 CBZ').click()
  await page.getByText(/已导出 CBZ/).waitFor()
  assert.equal(fs.readFileSync(output).subarray(0, 2).toString(), 'PK')
  await page.getByText('下载中心', { exact: true }).first().click()
  await page.getByTitle('移除任务').click()
  await page.locator('dialog .danger').click()
  await page.getByText('还没有下载任务').waitFor()
}

async function main() {
  await launch(checkEmpty)
  const state = JSON.parse(fs.readFileSync(file))
  assert.equal(state.settings.format, 'webp')
  const directory = path.join(data, '图片 100%', 'JM123')
  state.settings.folder = path.dirname(directory)
  const png = new Resvg(fs.readFileSync('desktop/assets/mark.svg')).render().asPng()
  for (const chapter of ['00001', '00002']) {
    fs.mkdirSync(path.join(directory, chapter), { recursive: true })
    fs.writeFileSync(path.join(directory, chapter, '00001.png'), png)
  }
  const cover = new Resvg(fs.readFileSync('desktop/assets/mark.svg'), { fitTo: { mode: 'width', value: 240 } })
  fs.writeFileSync(path.join(directory, 'cover.jpg'), cover.render().asPng())
  state.tasks.push({
    key: randomUUID(), id: '123', kind: 'album', directory, title: '本地测试', author: 'Test',
    status: 'done', page: 0, created: Date.now(), total: 2, done: 2, chapters: 2, size: png.length * 2,
  })
  fs.writeFileSync(file, JSON.stringify(state))
  await launch(checkBooks)
  assert.equal(JSON.parse(fs.readFileSync(file)).tasks.length, 0)
  assert(fs.existsSync(path.join(data, 'New Folder/JMComic/JM123/00001/00001.png')))
  console.log('OK: startup, engine, batch validation, settings, updates, relocation, covers, privacy, library, reader, CBZ, removal')
}
main().catch(err => { console.error(err); process.exitCode = 1 })
  .finally(() => fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }))
