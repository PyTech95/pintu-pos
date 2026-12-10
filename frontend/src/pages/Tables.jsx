import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '../api'
import { Empty, Field, Loading, Modal, Tabs, useApp, useLoad, useToast } from '../components/ui'
import { can, inr, minsAgo } from '../utils'

export default function Tables() {
  const { user } = useApp()
  const nav = useNavigate()
  const { data, loading, reload } = useLoad(() => api.get('/api/tables/status'), [], 6000)
  const [area, setArea] = useState('all')
  const [manage, setManage] = useState(false)
  if (loading && !data) return <Loading />
  const { areas, tables } = data
  const shown = tables.filter(t => area === 'all' || t.area_id === area)
  const running = tables.filter(t => t.order)
  const amount = running.reduce((a, t) => a + t.order.amount, 0)
  return (
    <div>
      <div className="page-h">
        <h2>Tables</h2>
        <div className="legend"><span className="lgd free" /> Khali <span className="lgd run" /> Running (KOT) <span className="lgd billed" /> Bill printed</div>
        <div className="grow" />
        <span className="muted">{running.length} running · {inr(amount)}</span>
        <button className="btn" onClick={() => nav('/pos?type=takeaway')}>+ Takeaway</button>
        <button className="btn" onClick={() => nav('/pos?type=delivery')}>+ Delivery</button>
        {can(user, 'settings') && <button className="btn" onClick={() => setManage(true)}>Manage tables</button>}
      </div>
      <Tabs value={area} onChange={setArea} tabs={[{ key: 'all', label: 'All' }, ...areas.map(a => ({ key: a.id, label: a.name }))]} />
      {!tables.length && <Empty icon="🪑">Abhi koi table nahi hai — "Manage tables" se add karein</Empty>}
      {areas.filter(a => area === 'all' || a.id === area).map(a => {
        const ts = shown.filter(t => t.area_id === a.id)
        if (!ts.length) return null
        return (
          <div key={a.id} className="area-block">
            {area === 'all' && <h4>{a.name}</h4>}
            <div className="table-grid">
              {ts.map(t => {
                const o = t.order
                const st = !o ? 'free' : o.status === 'billed' ? 'billed' : 'run'
                return (
                  <button key={t.id} className={'table-card ' + st} onClick={() => nav('/pos?table=' + t.id)}>
                    <div className="tn">{t.name}</div>
                    {o ? <>
                      <div className="ta">{inr(o.amount)}</div>
                      <div className="tm">{minsAgo(o.since)}{o.pax ? ` · ${o.pax} pax` : ''}</div>
                      <div className="tm">{o.captain}</div>
                    </> : <div className="tm">{t.capacity} seats</div>}
                  </button>
                )
              })}
            </div>
          </div>
        )
      })}
      {manage && <ManageTables areas={areas} tables={tables} onClose={() => { setManage(false); reload() }} reload={reload} />}
    </div>
  )
}

function ManageTables({ areas, tables, onClose, reload }) {
  const toast = useToast()
  const [areaName, setAreaName] = useState('')
  const [bulk, setBulk] = useState({ area_id: areas[0]?.id || '', prefix: 'T', start: 1, end: 10, capacity: 4 })
  const run = async (fn, msg) => { try { await fn(); msg && toast.ok(msg); reload() } catch (e) { toast.err(e) } }
  return (
    <Modal title="Tables & Areas manage karein" onClose={onClose} width={720}>
      <h4>Area (section) add karein</h4>
      <div className="row2">
        <input className="input" placeholder="e.g. AC Hall, Rooftop" value={areaName} onChange={e => setAreaName(e.target.value)} />
        <button className="btn primary" disabled={!areaName} onClick={() => run(async () => { await api.post('/api/areas', { name: areaName, sort: areas.length }); setAreaName('') }, 'Area add ho gaya')}>Add area</button>
      </div>
      <h4>Ek saath kai tables banayein</h4>
      <div className="form-grid">
        <Field label="Area"><select className="input" value={bulk.area_id} onChange={e => setBulk({ ...bulk, area_id: e.target.value })}>{areas.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></Field>
        <Field label="Prefix"><input className="input" value={bulk.prefix} onChange={e => setBulk({ ...bulk, prefix: e.target.value })} /></Field>
        <Field label="From"><input className="input" type="number" value={bulk.start} onChange={e => setBulk({ ...bulk, start: Number(e.target.value) })} /></Field>
        <Field label="To"><input className="input" type="number" value={bulk.end} onChange={e => setBulk({ ...bulk, end: Number(e.target.value) })} /></Field>
        <Field label="Seats"><input className="input" type="number" value={bulk.capacity} onChange={e => setBulk({ ...bulk, capacity: Number(e.target.value) })} /></Field>
      </div>
      <button className="btn primary" disabled={!bulk.area_id} onClick={() => run(async () => {
        const r = await api.post('/api/tables/bulk', bulk); toast.ok(`${r.created} tables bani`)
      })}>Create {bulk.prefix}{bulk.start} – {bulk.prefix}{bulk.end}</button>
      <h4>Existing</h4>
      {areas.map(a => (
        <div key={a.id} className="manage-area">
          <div className="row-between"><b>{a.name}</b>
            <button className="btn sm danger-o" onClick={() => run(() => api.del('/api/areas/' + a.id), 'Area delete')}>Delete area</button></div>
          <div className="chips">{tables.filter(t => t.area_id === a.id).map(t => (
            <span key={t.id} className="chip">{t.name} <button className="icon-btn" title="Delete" onClick={() => run(() => api.del('/api/tables/' + t.id), `${t.name} delete`)}>✕</button></span>
          ))}</div>
        </div>
      ))}
    </Modal>
  )
}
