import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { addDays, todayISO } from '../utils'

export const AppCtx = createContext(null)
export const useApp = () => useContext(AppCtx)

// ---------------------------------------------------------------- toasts & confirm
const ToastCtx = createContext(null)
export const useToast = () => useContext(ToastCtx)

export function ToastProvider({ children }) {
  const [items, setItems] = useState([])
  const [dlg, setDlg] = useState(null)
  const push = useCallback((msg, type = 'ok', ms = 3200) => {
    const id = Math.random()
    setItems(x => [...x, { id, msg, type }])
    setTimeout(() => setItems(x => x.filter(i => i.id !== id)), ms)
  }, [])
  const api = useRef(null)
  api.current = {
    ok: (m) => push(m, 'ok'),
    err: (m) => push(typeof m === 'string' ? m : (m && m.message) || 'Error', 'err', 5000),
    info: (m) => push(m, 'info'),
    confirm: (opts) => new Promise(res => setDlg({ ...opts, res })),
  }
  const close = (val) => { dlg && dlg.res(val); setDlg(null) }
  return (
    <ToastCtx.Provider value={api.current}>
      {children}
      <div className="toasts">{items.map(t => <div key={t.id} className={'toast ' + t.type}>{t.msg}</div>)}</div>
      {dlg && (
        <Modal title={dlg.title || 'Confirm'} onClose={() => close(null)} width={420}
          footer={<>
            <button className="btn" onClick={() => close(null)}>Back</button>
            <button className={'btn ' + (dlg.danger ? 'danger' : 'primary')}
              onClick={() => close(dlg.input ? (dlg.value ?? '') : true)}>{dlg.ok || 'OK'}</button>
          </>}>
          <p style={{ marginTop: 0 }}>{dlg.message}</p>
          {dlg.input && (
            <>
              {dlg.options && <div className="chips">{dlg.options.map(o =>
                <button key={o} className={'chip' + (dlg.value === o ? ' on' : '')} onClick={() => setDlg({ ...dlg, value: o })}>{o}</button>)}</div>}
              <input autoFocus className="input" placeholder={dlg.placeholder || ''} value={dlg.value || ''}
                onChange={e => setDlg({ ...dlg, value: e.target.value })}
                onKeyDown={e => e.key === 'Enter' && close(dlg.value || '')} />
            </>
          )}
        </Modal>
      )}
    </ToastCtx.Provider>
  )
}

// ---------------------------------------------------------------- basics
export function Modal({ title, onClose, children, footer, width = 560, className = '' }) {
  useEffect(() => {
    const h = (e) => e.key === 'Escape' && onClose && onClose()
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [onClose])
  return (
    <div className="modal-bg" onMouseDown={e => e.target === e.currentTarget && onClose && onClose()}>
      <div className={'modal ' + className} style={{ maxWidth: width }} role="dialog" aria-label={title}>
        <div className="modal-h"><h3>{title}</h3>{onClose && <button className="x" onClick={onClose} aria-label="Close">×</button>}</div>
        <div className="modal-b">{children}</div>
        {footer && <div className="modal-f">{footer}</div>}
      </div>
    </div>
  )
}

export function Toggle({ on, onChange, label, disabled }) {
  return (
    <label className={'toggle' + (on ? ' on' : '') + (disabled ? ' dis' : '')}>
      <input type="checkbox" checked={!!on} disabled={disabled} onChange={e => onChange(e.target.checked)} />
      <span className="track"><span className="knob" /></span>{label && <span className="tl">{label}</span>}
    </label>
  )
}

export function Tabs({ tabs, value, onChange }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map(t => {
        const k = typeof t === 'string' ? t : t.key
        const l = typeof t === 'string' ? t : t.label
        return <button key={k} role="tab" aria-selected={value === k} className={'tab' + (value === k ? ' on' : '')} onClick={() => onChange(k)}>{l}</button>
      })}
    </div>
  )
}

export function Field({ label, children, hint, className = '' }) {
  return <label className={'field ' + className}><span className="fl">{label}</span>{children}{hint && <span className="hint">{hint}</span>}</label>
}

export function Empty({ children = 'Kuch nahi mila', icon = '🍽️' }) {
  return <div className="empty"><div className="ei">{icon}</div><div>{children}</div></div>
}

export function Stat({ label, value, sub, tone }) {
  return <div className={'stat' + (tone ? ' ' + tone : '')}><div className="sl">{label}</div><div className="sv">{value}</div>{sub && <div className="ss">{sub}</div>}</div>
}

export function Loading() { return <div className="loading"><span className="spin" /> Loading…</div> }

export function useLoad(fn, deps = [], interval = 0) {
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(true)
  const fnRef = useRef(fn)
  fnRef.current = fn
  const reload = useCallback(async (silent) => {
    if (!silent) setLoading(true)
    try { setData(await fnRef.current()); setError(null) } catch (e) { setError(e) } finally { setLoading(false) }
  }, [])
  useEffect(() => {
    reload()
    if (interval) {
      const t = setInterval(() => !document.hidden && reload(true), interval)
      return () => clearInterval(t)
    }
  }, deps) // eslint-disable-line
  return { data, setData, error, loading, reload }
}

const PRESETS = [
  ['today', 'Today', () => [todayISO(), todayISO()]],
  ['yesterday', 'Yesterday', () => [addDays(todayISO(), -1), addDays(todayISO(), -1)]],
  ['7d', 'Last 7 days', () => [addDays(todayISO(), -6), todayISO()]],
  ['month', 'This month', () => [todayISO().slice(0, 8) + '01', todayISO()]],
  ['30d', 'Last 30 days', () => [addDays(todayISO(), -29), todayISO()]],
]

export function DateRange({ value, onChange }) {
  const [preset, setPreset] = useState('today')
  return (
    <div className="daterange">
      <select className="input sm" value={preset} onChange={e => {
        setPreset(e.target.value)
        const p = PRESETS.find(x => x[0] === e.target.value)
        if (p) { const [f, t] = p[2](); onChange({ frm: f, to: t }) }
      }}>
        {PRESETS.map(p => <option key={p[0]} value={p[0]}>{p[1]}</option>)}
        <option value="custom">Custom…</option>
      </select>
      <input type="date" className="input sm" value={value.frm} onChange={e => { setPreset('custom'); onChange({ ...value, frm: e.target.value }) }} />
      <span className="muted">to</span>
      <input type="date" className="input sm" value={value.to} onChange={e => { setPreset('custom'); onChange({ ...value, to: e.target.value }) }} />
    </div>
  )
}

export function VegDot({ veg }) {
  return <span className={'vd ' + (veg || 'veg')} title={veg === 'nonveg' ? 'Non-veg' : veg === 'egg' ? 'Egg' : 'Veg'}><i /></span>
}

export function Badge({ children, tone = '' }) { return <span className={'badge ' + tone}>{children}</span> }
