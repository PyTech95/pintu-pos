import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '../api'
import { Badge, DateRange, Empty, Field, Loading, Modal, Tabs, useLoad, useToast } from '../components/ui'
import { addDays, downloadCSV, fmtDT, inr, num, todayISO } from '../utils'

const UNITS = ['kg', 'g', 'L', 'ml', 'pcs', 'packet', 'box', 'dozen']
const TYPE_L = { sale: 'Sale (auto)', void: 'Bill void', purchase: 'Purchase', purchase_return: 'Purchase delete', wastage: 'Wastage', add: 'Added', reduce: 'Reduced', count: 'Physical count', opening: 'Opening' }

export default function Inventory() {
  const [tab, setTab] = useState('stock')
  return (
    <div>
      <div className="page-h"><h2>Inventory / Stock</h2></div>
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'stock', label: 'Raw material stock' }, { key: 'reorder', label: 'Low stock / Reorder' }, { key: 'ledger', label: 'Stock movement' }]} />
      {tab === 'stock' && <Stock />}
      {tab === 'reorder' && <Reorder />}
      {tab === 'ledger' && <Ledger />}
    </div>
  )
}

function Stock() {
  const toast = useToast()
  const { data, loading, reload } = useLoad(() => api.get('/api/inventory/materials'), [])
  const [edit, setEdit] = useState(null)
  const [adj, setAdj] = useState(null)
  const [q, setQ] = useState('')
  if (loading && !data) return <Loading />
  const rows = data.filter(m => !q || m.name.toLowerCase().includes(q.toLowerCase()))
  const value = data.reduce((a, m) => a + m.value, 0)
  return (
    <>
      <div className="toolbar">
        <input className="input sm" placeholder="Search" value={q} onChange={e => setQ(e.target.value)} />
        <span className="muted">{data.length} items · stock value <b>{inr(value)}</b> · <span className="red">{data.filter(m => m.low).length} low</span></span>
        <div className="grow" />
        <button className="btn" onClick={() => downloadCSV('stock', data, [{ label: 'Material', key: 'name' }, { label: 'Unit', key: 'unit' }, { label: 'Stock', key: 'stock' },
          { label: 'Min', key: 'min_stock' }, { label: 'Cost/unit', key: 'cost_per_unit' }, { label: 'Value', key: 'value' }])}>⬇ CSV</button>
        <button className="btn primary" onClick={() => setEdit({})}>+ Raw material</button>
      </div>
      <div className="card"><table className="tbl">
        <thead><tr><th>Material</th><th className="r">Current stock</th><th className="r">Min level</th><th className="r">Avg cost / unit</th><th className="r">Value</th><th>Status</th><th /></tr></thead>
        <tbody>{rows.map(m => (
          <tr key={m.id}><td><b>{m.name}</b></td><td className="r"><b>{num(m.stock, 3)}</b> {m.unit}</td><td className="r">{num(m.min_stock)} {m.unit}</td>
            <td className="r">{inr(m.cost_per_unit, 2)}</td><td className="r">{inr(m.value)}</td>
            <td>{m.stock <= 0 ? <Badge tone="red">Khatam</Badge> : m.low ? <Badge tone="orange">Low</Badge> : <Badge tone="green">OK</Badge>}</td>
            <td className="nowrap"><button className="btn sm" onClick={() => setAdj(m)}>Adjust / Wastage</button> <button className="btn sm ghost" onClick={() => setEdit(m)}>Edit</button></td></tr>))}</tbody>
      </table>{!rows.length && <Empty icon="📦">Raw material add karein (e.g. Paneer, Chicken, Oil)</Empty>}</div>
      {edit && <MaterialModal m={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(true) }} />}
      {adj && <AdjustModal m={adj} onClose={() => setAdj(null)} onSaved={() => { setAdj(null); reload(true); toast.ok('Stock update') }} />}
    </>
  )
}

function MaterialModal({ m, onClose, onSaved }) {
  const toast = useToast()
  const [f, setF] = useState({ name: '', unit: 'kg', category: '', min_stock: 0, cost_per_unit: 0, opening_stock: '', active: true, ...m })
  const save = async () => {
    const body = { ...f, min_stock: Number(f.min_stock || 0), cost_per_unit: Number(f.cost_per_unit || 0), opening_stock: f.opening_stock === '' ? null : Number(f.opening_stock) }
    try { if (m.id) await api.put('/api/inventory/materials/' + m.id, body); else await api.post('/api/inventory/materials', body); onSaved() } catch (e) { toast.err(e) }
  }
  const del = async () => {
    if (!(await toast.confirm({ title: 'Delete', message: `${m.name} delete karein?`, danger: true, ok: 'Delete' }))) return
    try { await api.del('/api/inventory/materials/' + m.id); onSaved() } catch (e) { toast.err(e) }
  }
  return (
    <Modal title={m.id ? `Edit: ${m.name}` : 'Naya raw material'} onClose={onClose} width={520} footer={<>
      {m.id && <button className="btn danger-o" onClick={del}>Delete</button>}<button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!f.name} onClick={save}>Save</button></>}>
      <div className="form-grid">
        <Field label="Naam" className="span2"><input className="input" autoFocus value={f.name} onChange={e => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Unit"><select className="input" value={f.unit} onChange={e => setF({ ...f, unit: e.target.value })}>{UNITS.map(u => <option key={u}>{u}</option>)}</select></Field>
        <Field label="Minimum level (alert)"><input className="input" inputMode="decimal" value={f.min_stock} onChange={e => setF({ ...f, min_stock: e.target.value })} /></Field>
        <Field label="Cost per unit (₹)"><input className="input" inputMode="decimal" value={f.cost_per_unit} onChange={e => setF({ ...f, cost_per_unit: e.target.value })} /></Field>
        {!m.id && <Field label="Opening stock"><input className="input" inputMode="decimal" value={f.opening_stock} onChange={e => setF({ ...f, opening_stock: e.target.value })} /></Field>}
      </div>
    </Modal>
  )
}

function AdjustModal({ m, onClose, onSaved }) {
  const toast = useToast()
  const [f, setF] = useState({ type: 'wastage', qty: '', note: '' })
  const after = f.type === 'count' ? Number(f.qty || 0) : f.type === 'add' ? m.stock + Number(f.qty || 0) : m.stock - Number(f.qty || 0)
  return (
    <Modal title={`${m.name} — stock adjust`} onClose={onClose} width={480} footer={<>
      <button className="btn" onClick={onClose}>Cancel</button>
      <button className="btn primary" disabled={f.qty === ''} onClick={async () => { try { await api.post('/api/inventory/adjust', { material_id: m.id, ...f, qty: Number(f.qty) }); onSaved() } catch (e) { toast.err(e) } }}>Save</button></>}>
      <div className="muted">Abhi system mein: <b>{num(m.stock, 3)} {m.unit}</b></div>
      <div className="seg" style={{ margin: '10px 0' }}>{[['wastage', 'Wastage'], ['count', 'Physical count'], ['add', '+ Add'], ['reduce', '− Reduce']].map(([k, l]) => <button key={k} className={f.type === k ? 'on' : ''} onClick={() => setF({ ...f, type: k })}>{l}</button>)}</div>
      <Field label={f.type === 'count' ? `Gin kar kitna hai (${m.unit})` : `Quantity (${m.unit})`}><input className="input" inputMode="decimal" autoFocus value={f.qty} onChange={e => setF({ ...f, qty: e.target.value })} /></Field>
      <Field label="Note"><input className="input" value={f.note} placeholder={f.type === 'wastage' ? 'e.g. kharab ho gaya' : ''} onChange={e => setF({ ...f, note: e.target.value })} /></Field>
      {f.qty !== '' && <div>Adjust ke baad: <b>{num(after, 3)} {m.unit}</b> ({after - m.stock >= 0 ? '+' : ''}{num(after - m.stock, 3)})</div>}
    </Modal>
  )
}

function Reorder() {
  const nav = useNavigate()
  const { data, loading } = useLoad(() => api.get('/api/inventory/reorder'), [])
  if (loading && !data) return <Loading />
  if (!data.length) return <Empty icon="✅">Sab stock theek hai — koi item minimum level se neeche nahi</Empty>
  return (
    <div className="card">
      <div className="row-between pad"><span>{data.length} items minimum level se neeche hain</span>
        <button className="btn primary" onClick={() => nav('/purchase', { state: { prefill: data.map(m => ({ material_id: m.id, qty: m.suggested_qty, rate: m.cost_per_unit })) } })}>Purchase entry banayein →</button></div>
      <table className="tbl"><thead><tr><th>Material</th><th className="r">Stock</th><th className="r">Min</th><th className="r">Suggested order</th><th className="r">Approx cost</th></tr></thead>
        <tbody>{data.map(m => <tr key={m.id}><td><b>{m.name}</b></td><td className="r red">{num(m.stock, 3)} {m.unit}</td><td className="r">{num(m.min_stock)} {m.unit}</td>
          <td className="r"><b>{num(m.suggested_qty)} {m.unit}</b></td><td className="r">{inr(m.suggested_qty * m.cost_per_unit)}</td></tr>)}</tbody></table>
    </div>
  )
}

function Ledger() {
  const [range, setRange] = useState({ frm: addDays(todayISO(), -6), to: todayISO() })
  const [type, setType] = useState('')
  const { data, loading } = useLoad(() => api.get('/api/inventory/ledger', { ...range, type, limit: 3000 }), [range, type])
  return (
    <>
      <div className="toolbar">
        <DateRange value={range} onChange={setRange} />
        <select className="input sm" value={type} onChange={e => setType(e.target.value)}><option value="">All types</option>{Object.entries(TYPE_L).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <div className="grow" />
        <button className="btn" onClick={() => downloadCSV('stock-movement', data || [], [{ label: 'Time', key: 'created_at' }, { label: 'Material', key: 'material_name' }, { label: 'Type', key: 'type' },
          { label: 'Change', key: 'change' }, { label: 'Unit', key: 'unit' }, { label: 'Value', key: 'value' }, { label: 'Ref', key: 'ref' }, { label: 'Note', key: 'note' }, { label: 'User', key: 'user' }])}>⬇ CSV</button>
      </div>
      {loading && !data ? <Loading /> : (
        <div className="card"><table className="tbl compact">
          <thead><tr><th>Time</th><th>Material</th><th>Type</th><th className="r">Change</th><th className="r">Value</th><th>Ref / note</th><th>User</th></tr></thead>
          <tbody>{data.map(l => <tr key={l.id}><td className="nowrap">{fmtDT(l.created_at)}</td><td>{l.material_name}</td><td>{TYPE_L[l.type] || l.type}</td>
            <td className={'r ' + (l.change < 0 ? 'red' : 'green')}>{l.change > 0 ? '+' : ''}{num(l.change, 3)} {l.unit}</td><td className="r">{inr(l.value)}</td>
            <td className="sm">{l.ref} {l.note}</td><td>{l.user}</td></tr>)}</tbody>
        </table>{!data.length && <Empty>Koi movement nahi</Empty>}</div>
      )}
    </>
  )
}
