import React, { createContext, useContext, useEffect, useRef, useState } from 'react'
import { X, ChevronDown } from 'lucide-react'

export const AppContext = createContext(null)
export const useApp = () => useContext(AppContext)
export const jm = window.jm

export function bytes(size) {
  if (size == null) return '—'
  const i = Math.min(4, Math.max(0, Math.floor(Math.log(size || 1) / Math.log(1024))))
  return (size / 1024 ** i).toFixed(i ? 1 : 0) + ' ' + ['B', 'KB', 'MB', 'GB', 'TB'][i]
}
export const taskTitle = item => item.title || (item.kind === 'album' ? 'JM' : '章节 ') + item.id
export function match(item, query) {
  return [item.title, item.author, 'JM' + item.id].join(' ').toLowerCase().includes(query.trim().toLowerCase())
}
export function date(value) {
  return new Date(value).toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })
}

export function IconButton({ icon: Icon, label, className = '', size = 18, ...props }) {
  return <button className={'icon ' + className} type="button" title={label} aria-label={label} {...props}><Icon size={size} /></button>
}

export function Select({ value, options, onChange, label, className = '' }) {
  return <label className={'select ' + className}>
    <select value={value} onChange={event => onChange(event.target.value)} aria-label={label}>
      {options.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
    </select>
    <ChevronDown size={14} />
  </label>
}

export function Cover({ item }) {
  const [firstPage, setFirstPage] = useState(false)
  if (item.private || (!item.cover && item.status !== 'done')) return null
  return <img loading="lazy" src={'jm-page://' + item.key + (firstPage ? '/0' : '/cover')} alt=""
    onError={event => {
      if (!firstPage && item.status === 'done') setFirstPage(true)
      else event.target.hidden = true
    }} />
}

export function Dialog({ title, children, onClose, busy = false }) {
  const ref = useRef(null)
  useEffect(() => {
    const element = ref.current
    element.showModal()
    return () => element.close()
  }, [])
  return <dialog ref={ref} aria-label={title} onCancel={e => busy ? e.preventDefault() : onClose()} onClick={e => {
    if (!busy && e.target === ref.current) onClose()
  }}>
    <section className="dialog-body">
      <div className="line"><h2>{title}</h2>{!busy && <IconButton icon={X} label="关闭" onClick={onClose} />}</div>
      {children}
    </section>
  </dialog>
}

export function Empty({ icon: Icon, title, detail, children }) {
  return <div className="empty">
    {Icon ? <div className="empty-symbol"><Icon size={38} /></div> : children}
    <h3>{title}</h3>
    <p>{detail}</p>
  </div>
}
