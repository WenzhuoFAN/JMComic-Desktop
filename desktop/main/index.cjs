const { app, BrowserWindow, ipcMain, Menu, dialog, shell, protocol, session, clipboard, nativeTheme } = require('electron')
const fs = require('node:fs/promises')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { Queue, runWorker, checkWorker } = require('./queue.cjs')
const { listPages, readPage, readCover, exportCbz, folderSize } = require('./library.cjs')
const { planMove, moveLibrary } = require('./move.cjs')
const { checkUpdate, downloadUpdate, verifyUpdate } = require('./update.cjs')
const { randomUUID } = require('node:crypto')

const isMac = process.platform === 'darwin'
const isWin = process.platform === 'win32'
const root = app.getAppPath()
const page = pathToFileURL(path.join(root, 'dist/index.html')).href
const data = app.getPath('userData')
const engine = path.join(process.resourcesPath, 'engine')
const worker = app.isPackaged
  ? isWin
    ? { file: path.join(engine, 'python.exe'), args: ['-B', '-X', 'utf8', path.join(engine, 'worker.py')], cwd: engine }
    : { file: path.join(engine, 'jm-worker'), args: [], cwd: engine }
  : {
    file: path.join(root, '.venv', isWin ? 'Scripts/python.exe' : 'bin/python'),
    args: ['-B', '-X', 'utf8', path.join(root, 'desktop/engine/worker.py')], cwd: root,
  }

let win, queue, version
let pendingMove, moving = false
const pages = new Map()
const exportsInProgress = new Set()
if (isWin) app.setAppUserModelId('com.wenzhuofan.jmcomic.desktop')
protocol.registerSchemesAsPrivileged([{ scheme: 'jm-page', privileges: { standard: true, secure: true } }])

function handle(name, fn) {
  ipcMain.handle('jm:' + name, async (event, ...args) => {
    if (event.senderFrame !== win?.webContents.mainFrame || event.senderFrame.url !== page) {
      return { error: '无法识别请求来源' }
    }
    try {
      if (moving && !['disk', 'state', 'check'].includes(name)) throw Error('正在移动文件夹，请稍候')
      return { value: await fn(...args) }
    } catch (err) {
      const messages = {
        ENOENT: '文件或目录不存在，可能已被移动',
        ENOSPC: '磁盘空间不足',
        EACCES: '无法读写该目录，请检查访问权限',
        EPERM: '文件正在使用或没有读写权限',
        EEXIST: '目标位置已有同名文件夹，请选择其他位置',
      }
      return { error: messages[err.code] || err.message || '操作失败，请重试' }
    }
  })
}

async function bookPages(item) {
  if (item.status !== 'done') throw Error('作品尚未下载完成')
  if (!pages.has(item.key)) pages.set(item.key, await listPages(item.directory))
  return pages.get(item.key)
}

async function servePage(request) {
  try {
    const url = new URL(request.url)
    const item = queue.find(url.hostname)
    let image
    if (url.pathname === '/cover') {
      if (queue.state.settings.privacy) throw Error()
      image = await readCover(item.directory)
    } else {
      const files = await bookPages(item)
      const index = Number(url.pathname.slice(1))
      if (!Number.isInteger(index) || !files[index]) throw Error()
      image = await readPage(item.directory, files[index])
    }
    const { data, mime } = image
    return new Response(data, { headers: { 'Content-Type': mime, 'Cache-Control': 'no-store' } })
  } catch {
    return new Response(null, { status: 404 })
  }
}

function checkIdle() {
  if (queue.active.size || queue.state.tasks.some(t => t.status === 'queued')) throw Error('请先暂停所有下载，再继续操作')
  if (exportsInProgress.size) throw Error('请等待导出完成，再继续操作')
}

function setupUpdates() {
  let release, file, busy = false
  let progress = null
  const publish = value => {
    if (progress === value) return
    progress = value
    if (win && !win.isDestroyed()) win.webContents.send('jm:download-progress', value)
  }
  handle('releases', () => shell.openExternal('https://github.com/WenzhuoFAN/JMComic-Desktop/releases'))
  handle('checkUpdate', async () => {
    if (busy) throw Error('正在处理更新，请稍候')
    busy = true
    try {
      const latest = await checkUpdate(app.getVersion(), process.platform, process.arch)
      if (latest.asset?.digest !== release?.asset?.digest) file = undefined
      release = latest
      return { available: latest.available, version: latest.version, notes: latest.notes,
        size: latest.asset?.size, downloaded: Boolean(file) }
    } finally { busy = false }
  })
  handle('downloadUpdate', async () => {
    if (busy || !release?.available || !release.asset) throw Error('请先检查可用版本')
    busy = true
    publish(0)
    try {
      file = await downloadUpdate(release.asset, path.join(app.getPath('temp'), 'JMComic-updates'), publish)
    } finally { busy = false; publish(null) }
  })
  handle('installUpdate', async () => {
    if (busy || !release?.available || !release.asset || !file) throw Error('请先下载安装包')
    checkIdle()
    busy = true
    try {
      const { response } = await dialog.showMessageBox(win, {
        type: 'question', title: '安装更新', message: '安装 JMComic ' + release.version + '？',
        detail: isMac ? 'JMComic 将退出。请在打开的磁盘映像中，将新版拖入「应用程序」并替换旧版。'
          : 'JMComic 将退出。请按安装向导完成更新。',
        buttons: ['打开安装包并退出', '取消'], cancelId: 1, defaultId: 0,
      })
      if (response !== 0) return
      try { await verifyUpdate(release.asset, file) }
      catch { file = undefined; throw Error('安装包不可用，请重新检查并下载') }
      checkIdle()
      if (moving) throw Error('正在移动文件夹，请稍候')
      if (await shell.openPath(file)) throw Error('无法打开安装包，请从发行页手动下载')
      app.quit()
    } finally { busy = false }
  })
}

function setupMoves() {
  handle('prepareMove', async () => {
    checkIdle()
    pendingMove = null
    const source = queue.state.settings.folder
    const choice = await dialog.showOpenDialog(win, {
      title: '选择用于存放 JMComic 文件夹的位置', buttonLabel: '选择位置',
      defaultPath: path.dirname(source), properties: ['openDirectory', 'createDirectory'],
    })
    if (choice.canceled) return null
    const destination = path.join(choice.filePaths[0], 'JMComic')
    const managed = queue.state.tasks.filter(t => !path.relative(source, path.dirname(t.directory)))
      .map(t => path.basename(t.directory))
    const plan = await planMove(source, destination, managed)
    const token = randomUUID()
    pendingMove = { plan, token }
    return { token, source, destination, count: plan.count, bytes: plan.bytes, whole: plan.whole }
  })
  handle('move', async token => {
    checkIdle()
    if (!pendingMove || pendingMove.token !== token) throw Error('移动计划已失效，请重新选择位置')
    const { plan } = pendingMove
    pendingMove = null
    moving = true
    let last = 0
    try {
      return await moveLibrary(plan, () => {
        queue.relocate(plan.source, plan.destination)
        pages.clear()
      }, (done, total) => {
        if (Date.now() - last < 100 && done < total) return
        last = Date.now()
        win?.webContents.send('jm:move-progress', total ? Math.floor(done * 100 / total) : 100)
      })
    } finally {
      moving = false
      queue.notify(queue.state)
    }
  })
}

function setTheme(theme) {
  nativeTheme.themeSource = theme
  const dark = theme === 'dark'
  if (isWin && win) {
    win.setTitleBarOverlay({ color: dark ? '#161720' : '#f7f8fc', symbolColor: dark ? '#ddddeb' : '#212234' })
  }
}

function setup() {
  const folder = path.join(app.getPath('downloads'), 'JMComic')
  queue = new Queue({
    file: path.join(data, 'tasks.json'), folder, size: folderSize,
    run: (...args) => runWorker(worker, ...args),
    notify(state) {
      if (!win || win.isDestroyed()) return
      win.webContents.send('jm:state', state)
      const jobs = state.tasks.filter(t => t.status === 'running')
      const total = jobs.reduce((s, t) => s + t.total, 0)
      win.setProgressBar(!jobs.length ? -1 : total ? jobs.reduce((s, t) => s + t.done, 0) / total : 2)
    },
  })
  protocol.handle('jm-page', servePage)
  setupMoves()
  setupUpdates()
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback) => callback(false))
  handle('state', () => ({ ...queue.state, version: app.getVersion() }))
  handle('check', async () => {
    try { return (version ||= await checkWorker(worker)) }
    catch { throw Error('下载组件自检失败，请重新安装应用') }
  })
  handle('add', (text, kind) => queue.add(text, kind))
  handle('action', (name, key, value) => {
    if (name === 'remove') pages.delete(key)
    queue.action(name, key, value)
  })
  handle('settings', patch => {
    queue.settings(patch)
    setTheme(queue.state.settings.theme)
  })
  handle('disk', async () => {
    let dir = queue.state.settings.folder
    while (true) {
      try {
        const stat = await fs.statfs(dir)
        return { free: stat.bavail * stat.bsize, total: stat.blocks * stat.bsize }
      } catch (err) {
        if (err.code !== 'ENOENT' || path.dirname(dir) === dir) return null
        dir = path.dirname(dir)
      }
    }
  })
  handle('paste', () => clipboard.readText().slice(0, 32769))
  handle('pick', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: '选择下载目录', defaultPath: queue.state.settings.folder,
      properties: ['openDirectory', 'createDirectory'],
    })
    if (canceled) return false
    queue.state.settings.folder = filePaths[0]
    queue.save()
    return true
  })
  handle('open', async key => {
    const target = key ? queue.find(key).directory : queue.state.settings.folder
    if (!key) await fs.mkdir(target, { recursive: true })
    const stat = await fs.lstat(target)
    if (!stat.isDirectory()) throw Error('下载目录无效')
    if (await shell.openPath(target)) throw Error('无法打开目录，请检查它是否存在')
  })
  handle('pages', async key => {
    const item = queue.find(key)
    pages.delete(key)
    const files = await bookPages(item)
    if (!files?.length) throw Error('找不到已下载的图片，请检查文件是否被移动')
    return files.map(name => name.split('/')[0])
  })
  handle('export', async key => {
    const item = queue.find(key)
    if (item.status !== 'done') throw Error('请等待下载完成')
    if (exportsInProgress.has(key)) throw Error('正在导出该作品')
    exportsInProgress.add(key)
    try {
      const picked = await dialog.showSaveDialog(win, {
        title: '导出漫画', defaultPath: item.directory + '.cbz',
        filters: [{ name: 'Comic Book ZIP', extensions: ['cbz'] }],
      })
      if (picked.canceled) return false
      if (!picked.filePath.toLowerCase().endsWith('.cbz')) throw Error('请使用 .cbz 扩展名')
      return await exportCbz(item.directory, picked.filePath)
    } finally {
      exportsInProgress.delete(key)
    }
  })
}

function createWindow() {
  win = new BrowserWindow({
    width: 1190, height: 798, minWidth: 920, minHeight: 650,
    show: false, title: 'JMComic',
    titleBarStyle: 'hidden', ...(isMac ? { trafficLightPosition: { x: 20, y: 19 } } : { titleBarOverlay: { height: 36 } }),
    ...(isMac ? { vibrancy: 'sidebar', visualEffectState: 'active', backgroundColor: '#00000000' }
      : { backgroundColor: queue.state.settings.theme === 'dark' ? '#161720' : '#f7f8fc' }),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true, nodeIntegration: false, contextIsolation: true },
  })
  setTheme(queue.state.settings.theme)
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', event => event.preventDefault())
  win.webContents.on('context-menu', (event, params) => {
    if (params.isEditable) Menu.buildFromTemplate([
      { role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' },
      { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
    ]).popup({ window: win })
  })
  win.once('ready-to-show', () => win?.show())
  win.on('close', event => { if (moving) event.preventDefault() })
  win.on('closed', () => { win = null })
  win.loadURL(page)
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => {
    if (!win && queue) createWindow()
    if (win?.isMinimized()) win.restore()
    win?.show()
  })
  app.whenReady().then(async () => {
    await fs.mkdir(data, { recursive: true })
    Menu.setApplicationMenu(isMac ? Menu.buildFromTemplate([
      { role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' },
    ]) : null)
    setup()
    createWindow()
    app.on('activate', () => { if (!win) createWindow() })
  }).catch(err => {
    dialog.showErrorBox('JMComic 无法启动', err.message + '\n数据目录 ' + data)
    app.quit()
  })
  app.on('window-all-closed', () => { if (!isMac) app.quit() })
  app.on('before-quit', event => {
    if (moving) event.preventDefault()
    else queue?.shutdown()
  })
}
