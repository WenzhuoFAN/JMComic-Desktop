import React, { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  FolderOpen, ArrowDownToLine, LibraryBig, Heart, History, Settings, Moon, Sun,
  HardDrive, CircleCheck, CircleAlert, ChevronRight, Folder, ListChecks, Palette, Info, Eye, EyeOff, FolderInput, ArrowDown,
} from 'lucide-react'
import mark from '../assets/mark.svg'
import { AppContext, useApp, jm, IconButton, Select, bytes, Dialog } from './shared'
import Downloads from './downloads'
import { Library, Reader } from './library'
import { Updates, useUpdates } from './updates'
import './style.css'

const nav = [
  ['downloads', ArrowDownToLine, '下载中心'],
  ['shelf', LibraryBig, '我的书架'],
  ['favorites', Heart, '我的收藏'],
  ['history', History, '阅读历史'],
  ['settings', Settings, '设置'],
]
const platforms = { darwin: 'mac', win32: 'win' }
document.documentElement.className = platforms[jm.platform] || ''

function MoveFolder() {
  const { run, notify } = useApp()
  const [plan, setPlan] = useState(null)
  const [progress, setProgress] = useState(null)
  const [preparing, setPreparing] = useState(false)
  const busy = progress !== null
  const prepare = () => run(async () => {
    setPreparing(true)
    try { setPlan(await jm.prepareMove()) }
    finally { setPreparing(false) }
  })
  const confirm = () => run(async () => {
    const cancel = jm.onProgress(setProgress)
    setProgress(0)
    try {
      const { retained } = await jm.move(plan.token)
      notify(retained ? '目录已更新，有文件仍保留在原位置，请检查' : '移动完成，下载目录已更新', retained)
    } finally {
      cancel()
      setPlan(null)
      setProgress(null)
    }
  })
  return <>
    <button className="move-folder" onClick={prepare} disabled={preparing}>
      <FolderInput size={16} />{preparing ? '正在检查目录…' : '移动文件夹'}
    </button>
    {plan && <Dialog busy={busy} onClose={() => setPlan(null)} title={busy ? '正在移动文件夹' : '移动下载文件夹'}>
      <div className="move-summary">
        <div>当前位置<strong>{plan.source}</strong></div>
        <ArrowDown size={16} />
        <div>移动到<strong>{plan.destination}</strong></div>
      </div>
      <p>共 {plan.count} 个作品文件夹，{bytes(plan.bytes)}。移动后，书架和下载目录将同步更新。
        {!plan.whole && '其他文件会保留在原目录。'}</p>
      {busy ? <div className="progress-line">
        <div className="bar"><b style={{ width: progress + '%' }} /></div>
        <span>{progress < 100 ? progress + '%' : '正在完成迁移…'}</span>
      </div> : <div className="dialog-actions">
        <button className="secondary" onClick={() => setPlan(null)}>取消</button>
        <button className="primary" onClick={confirm}>确认移动</button>
      </div>}
    </Dialog>}
  </>
}

function Sidebar({ view, navigate, disk }) {
  const { tasks, settings, run } = useApp()
  const active = tasks.filter(t => ['running', 'queued'].includes(t.status)).length
  function button([id, Icon, name]) {
    return <button key={id} onClick={() => navigate(id)} className={id === view ? 'selected' : ''}>
      <Icon size={19} />{name}{id === 'downloads' && !!active && <b>{active}</b>}
    </button>
  }
  return <aside>
    <div className="brand"><img src={mark} draggable="false" alt="" />JMComic</div>
    <nav>{nav.slice(0, 4).map(button)}</nav>
    <div className="space" />
    {disk && disk.total > 0 && <button className="storage" title={settings.folder} onClick={() => run(() => jm.open())}>
      <div className="line"><HardDrive size={16} />本地存储<ChevronRight size={14} /></div>
      <div className="bar"><b style={{ width: (1 - disk.free / disk.total) * 100 + '%' }}/></div>
      <span>可用 {bytes(disk.free)}</span>
    </button>}
    <MoveFolder />
    <nav className="bottom-nav">{button(nav[4])}</nav>
  </aside>
}

function Setting({ title, text, children }) {
  return <div className="setting">
    <div><h3>{title}</h3><p title={text}>{text}</p></div>
    {children}
  </div>
}
function SettingsPage() {
  const { settings, update, run, notify, version, engine } = useApp()
  const count = (max, key, label) => <Select label={label} value={settings[key]}
    options={Array.from({ length: max }, (_, i) => [i + 1, i + 1 + ' ' + (key === 'threads' ? '线程' : '个任务')])}
    onChange={v => update({ [key]: Number(v) })} />
  return <section className="settings">
    <Updates />
    <h2><Folder size={18} />文件保存</h2>
    <div className="panel">
      <Setting title="下载目录" text={settings.folder}>
        <button className="secondary" onClick={() => run(async () => { if (await jm.pick()) notify('新任务将保存到所选目录') })}>更改目录</button>
      </Setting>
      <Setting title="图片格式" text="仅对新任务生效，GIF 动图保留原格式">
        <Select label="图片格式" value={settings.format} options={[['original', '原图格式'], ['jpg', 'JPG'], ['png', 'PNG'], ['webp', 'WebP']]} onChange={format => update({ format })} />
      </Setting>
    </div>
    <h2><ListChecks size={18} />下载选项</h2>
    <div className="panel">
      <Setting title="并行任务" text="同时下载的作品数量">{count(3, 'parallel', '并行任务')}</Setting>
      <Setting title="图片线程" text="每个任务同时下载的图片数量">{count(8, 'threads', '图片线程')}</Setting>
      <Setting title="下载接口" text="遇到网络错误时，可切换接口后重试">
        <Select label="下载接口" value={settings.client} options={[['api', '移动端 API'], ['html', '网页端']]} onChange={client => update({ client })} />
      </Setting>
    </div>
    <h2><Palette size={18} />外观</h2>
    <div className="panel"><Setting title="配色模式" text="切换整个应用的界面颜色">
      <Select label="配色模式" value={settings.theme} options={[['light', '浅色'], ['dark', '深色']]} onChange={theme => update({ theme })} />
    </Setting></div>
    <h2><Info size={18} />关于</h2>
    <div className="panel about">
      <h3>JMComic {version}</h3>
      <p>{engine === false ? '下载组件自检失败，请重新安装应用' : engine ? '下载组件 jmcomic ' + engine + ' · 自检通过' : '正在检查下载组件…'}</p>
      <p>基于 hect0x7 / JMComic-Crawler-Python 开发，遵循 MIT 许可。仅下载你有权保存的作品。</p>
    </div>
  </section>
}

function App() {
  const [state, setState] = useState(null)
  const [disk, setDisk] = useState(null)
  const [engine, setEngine] = useState('')
  const [view, setView] = useState('downloads')
  const [reader, setReader] = useState(null)
  const [toast, setToast] = useState(null)
  const updates = useUpdates()
  const timer = useRef(null)
  const notify = (message, error = false) => {
    clearTimeout(timer.current)
    setToast({ message, error })
    timer.current = setTimeout(() => setToast(null), error ? 4500 : 2700)
  }
  const run = async fn => {
    try { return await fn() }
    catch (err) { notify(err.message, true) }
  }
  useEffect(() => {
    const cancel = jm.onUpdate(next => {
      setState(previous => ({ ...previous, ...next }))
      if (next.warning) notify(next.warning, true)
    })
    run(async () => setState(await jm.state()))
    jm.check().then(setEngine).catch(err => { setEngine(false); notify(err.message, true) })
    return cancel
  }, [])
  useEffect(() => {
    const refresh = () => run(async () => setDisk(await jm.disk()))
    refresh()
    const interval = setInterval(refresh, 30000)
    return () => clearInterval(interval)
  }, [state?.settings.folder])
  useEffect(() => { document.documentElement.dataset.theme = state?.settings.theme || 'light' }, [state?.settings.theme])
  if (!state) return <div className="loading">{toast?.message || '正在启动 JMComic…'}</div>
  const { settings } = state
  const dark = settings.theme === 'dark'
  const value = {
    ...state, run, notify, engine, updates,
    tasks: settings.privacy ? state.tasks.map(t => ({ ...t, title: '', author: '', private: true })) : state.tasks,
    action: (...args) => run(() => jm.action(...args)),
    update: patch => run(() => jm.settings(patch)),
    read: item => run(async () => setReader({ item, chapters: await jm.pages(item.key) })),
    exportBook: item => run(async () => {
      const count = await jm.export(item.key)
      if (count) notify('已导出 CBZ，共 ' + count + ' 页')
    }),
  }
  const ToastIcon = toast?.error ? CircleAlert : CircleCheck
  return <AppContext.Provider value={value}>
    <div className="shell" inert={!!reader}>
      <Sidebar view={view} navigate={setView} disk={disk} />
      <main>
        <header className="top">
          <h1>{nav.find(t => t[0] === view)[2]}</h1>
          <div className="top-actions">
            <button className="secondary" title={settings.folder} onClick={() => run(() => jm.open())}><FolderOpen size={17} />打开下载目录</button>
            <IconButton icon={settings.privacy ? EyeOff : Eye} label={settings.privacy ? '显示作品信息' : '隐藏作品信息'}
              onClick={() => value.update({ privacy: !settings.privacy })} />
            <IconButton icon={dark ? Sun : Moon} label={dark ? '切换浅色模式' : '切换深色模式'} size={18}
              onClick={() => value.update({ theme: dark ? 'light' : 'dark' })} />
          </div>
        </header>
        <div className="page" key={view}>
          {view === 'downloads' ? <Downloads /> : view === 'settings' ? <SettingsPage /> : <Library view={view} />}
        </div>
      </main>
    </div>
    {reader && <Reader {...reader} close={() => setReader(null)} />}
    {toast && <div className={'toast' + (toast.error ? ' problem' : '')} role="status"><ToastIcon size={18}/>{toast.message}</div>}
  </AppContext.Provider>
}

createRoot(document.getElementById('root')).render(<App />)
