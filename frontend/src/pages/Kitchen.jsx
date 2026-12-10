import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import { Empty, Loading, Toggle, useApp, useLoad, useToast } from '../components/ui'
import { printKOTs } from '../print'
import { beep, minsAgo, num } from '../utils'
import { printerConfig, savePrinterConfig } from '../printerConfig'

const NEXT = { pending: ['preparing', 'Start'], preparing: ['ready', 'Ready ✓'], ready: ['served', 'Served'] }

export default function Kitchen() {
  const { user, settings: s } = useApp()
  const toast = useToast()
  const [station, setStation] = useState('all')
  const [cfg, setCfg] = useState(() => printerConfig(user.outlet_id, user))
  const { data, loading, reload, setData } = useLoad(() => api.get('/api/kots', { station: station === 'all' ? '' : station }), [station], 5000)
  const seen = useRef(null)
  useEffect(() => {
    if (!data) return
    const ids = new Set(data.map(k => k.id))
    if (seen.current && data.some(k => !seen.current.has(k.id))) beep(2)
    seen.current = ids
  }, [data])
  const update = (c) => { setCfg(c); savePrinterConfig(user.outlet_id, c) }
  const setStatus = async (k, status) => {
    try {
      await api.patch(`/api/kots/${k.id}`, { status })
      setData(d => d.map(x => x.id === k.id ? { ...x, status } : x).filter(x => x.status !== 'served'))
    } catch (e) { toast.err(e) }
  }
  const reprint = async (k) => { try { const r = await api.post(`/api/kots/${k.id}/reprint`); await printKOTs([r], s) } catch (e) { toast.err(e) } }
  const stations = s.stations || []
  return (
    <div>
      <div className="page-h">
        <h2>Kitchen display (KOT)</h2>
        <div className="seg">{['all', ...stations].map(st => <button key={st} className={station === st ? 'on' : ''} onClick={() => setStation(st)}>{st === 'all' ? 'All stations' : st}</button>)}</div>
        <div className="grow" />
        <button className="btn" onClick={reload}>↻ Refresh</button>
      </div>
      <div className="printer-box">
        <Toggle on={cfg.enabled} onChange={v => update({ ...cfg, enabled: v })} label="Is device se KOT auto-print karein" />
        {cfg.enabled && <div className="chips">
          <span className="muted">Stations:</span>
          {stations.map(st => {
            const on = !cfg.stations.length || cfg.stations.includes(st)
            return <button key={st} className={'chip' + (on ? ' on' : '')} onClick={() => {
              const all = cfg.stations.length ? cfg.stations : stations
              const next = on ? all.filter(x => x !== st) : [...all, st]
              update({ ...cfg, stations: next.length === stations.length ? [] : next })
            }}>{on ? '✔ ' : ''}{st}</button>
          })}
        </div>}
        {!s.auto_print_kot && <span className="red sm">Settings mein "Auto print KOT" band hai</span>}
        <span className="muted sm">Har station ka printer alag PC/tablet par ho to us device par sirf wahi station chunein.</span>
      </div>
      {loading && !data ? <Loading /> : !data.length ? <Empty icon="👨‍🍳">Koi pending KOT nahi</Empty> : (
        <div className="kot-grid">
          {data.map(k => {
            const age = (Date.now() - new Date(k.created_at).getTime()) / 60000
            return (
              <div key={k.id} className={'kot-card ' + k.status + (k.kind === 'cancel' ? ' cancel' : '') + (age > 20 && k.status !== 'ready' ? ' late' : '')}>
                <div className="kc-h">
                  <div><b>{k.label}</b><div className="muted sm">KOT #{k.kot_no} · {k.station}</div></div>
                  <div className="kc-time">{minsAgo(k.created_at)}</div>
                </div>
                {k.kind === 'cancel' && <div className="cancel-band">CANCEL — mat banayein</div>}
                <ul>{k.items.map((i, n) => <li key={n}><b>{num(i.qty)}×</b> {i.name}{i.variation && ` (${i.variation})`}
                  {i.addons?.length > 0 && <div className="muted sm">+ {i.addons.join(', ')}</div>}
                  {i.note && <div className="knote">» {i.note}</div>}</li>)}</ul>
                {k.order_note && <div className="knote">Note: {k.order_note}</div>}
                <div className="kc-f">
                  <button className="btn sm ghost" onClick={() => reprint(k)}>🖨</button>
                  {k.kind === 'cancel'
                    ? <button className="btn sm" onClick={() => setStatus(k, 'served')}>Dekh liya</button>
                    : NEXT[k.status] && <button className={'btn sm ' + (k.status === 'preparing' ? 'pay' : 'primary')} onClick={() => setStatus(k, NEXT[k.status][0])}>{NEXT[k.status][1]}</button>}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
