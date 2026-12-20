import React, { useEffect, useState } from 'react'
import { ArrowUpRight, CircleCheck, Download, RefreshCcw } from 'lucide-react'
import { bytes, jm, useApp } from './shared'

export function useUpdates() {
  const [info, setInfo] = useState(null)
  const [pending, setPending] = useState('')
  const [percent, setPercent] = useState(null)
  const [error, setError] = useState('')
  useEffect(() => jm.onDownload(setPercent), [])
  async function request(step) {
    setError('')
    setPending(step)
    try {
      if (step === 'check') setInfo(await jm.checkUpdate())
      if (step === 'download') {
        await jm.downloadUpdate()
        setInfo(previous => ({ ...previous, downloaded: true }))
      }
      if (step === 'install') await jm.installUpdate()
    } catch (e) {
      if (step === 'check' || step === 'install') setInfo(null)
      setError(e.message)
    } finally { setPending('') }
  }
  return { info, pending, percent, error, request }
}

export function Updates() {
  const { version, updates, run } = useApp()
  const { info, pending, percent, error, request } = updates
  return <>
    <h2><RefreshCcw size={18} />软件更新</h2>
    <div className="panel updates">
      <div className="setting">
        <div>
          <h3>当前版本 v{version}</h3>
          <p aria-live="polite" className={error ? 'update-error' : ''}>
            {error || (pending === 'check' ? '正在查询 GitHub Releases…'
              : !info ? '从 GitHub 获取最新正式版'
              : info.available ? '发现新版本 v' + info.version : '已是最新版本')}
          </p>
        </div>
        <div className="update-tools">
          <button className="release-page" onClick={() => run(() => jm.releases())}>发行记录<ArrowUpRight size={15} /></button>
          <button className="secondary" disabled={!!pending} onClick={() => request('check')}>
            {pending === 'check' ? '检查中…' : '检查更新'}
          </button>
        </div>
      </div>
      {info?.available && <div className="update-details">
        {info.notes && <p className="notes">{info.notes}</p>}
        {pending === 'download' ? <div className="progress-line">
          <div className="bar"><b style={{ width: (percent ?? 0) + '%' }}/></div>
          <span>{percent === 100 ? '正在校验…' : '正在下载 ' + (percent ?? 0) + '%'}</span>
        </div> : !info.size ? <p>暂无适合本机且带校验值的安装包，请查看发行记录。</p>
          : <div className="line">
            <span>{info.downloaded ? <><CircleCheck size={16} />安装包已通过 SHA-256 校验</> : '安装包大小 ' + bytes(info.size)}</span>
            <button className="primary" disabled={!!pending} onClick={() => request(info.downloaded ? 'install' : 'download')}>
              <Download size={16} />{info.downloaded ? '安装更新' : '下载更新'}
            </button>
          </div>}
      </div>}
    </div>
  </>
}
