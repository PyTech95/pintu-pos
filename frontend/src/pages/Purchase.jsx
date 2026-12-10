import { useState } from 'react'
import { useLocation } from 'react-router-dom'
import { api } from '../api'
import { Badge, DateRange, Empty, Field, Loading, Modal, Tabs, useLoad, useToast } from '../components/ui'
import { addDays, downloadCSV, fmtDate, inr, num, todayISO } from '../utils'

export default function Purchase() {
  const loc = useLocation()
  const [tab, setTab] = useState('list')
  const [create, setCreate] = useState(loc.state?.prefill ? { items: loc.state.prefill } : null)
  return (
    <div>
      <div className="page-h"><h2>Purchase</h2><div className="grow" /><button className="btn primary" onClick={() => setCreate({})}>+ Purchase entry</button></div>
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'list', label: 'Purchase entries' }, { key: 'vendors', label: 'Vendors / Suppliers' }]} />
      {tab === 'list' ? <List key={create ? 'a' : 'b'} /> : <Vendors />}
      {create && <PurchaseModal init={create} onClose={() => setCreate(null)} />}
    </div>
  )
}

function List() {
  const toast = useToast()
  const [range, setRange] = useState({ frm: addDays(todayISO(), -29), to: todayISO() })
  const { data, loading, reload } = useLoad(() => api.get('/api/purchases', range), [range])
  const [view, setView] = useState(null)
  const pay = async (p) => {
    const amt = await toast.confirm({ title: `Payment — ${p.vendor_name}`, message: `Due: ${inr(p.total - p.paid_amount)}. Kitna pay kiya?`, input: true, value: String(p.total - p.paid_amount), ok: 'Save' })
    if (amt === null || !Number(amt)) return
    try { await api.post(`/api/purchases/${p.id}/pay`, { amount: Number(amt), mode: 'Cash' }); toast.ok('Payment save'); setView(null); reload(true) } catch (e) { toast.err(e) }
  }
  const del = async (p) => {
    if (!(await toast.confirm({ title: 'Purchase delete', message: 'Is entry ka stock bhi wapas kam ho jayega. Delete karein?', ok: 'Delete', danger: true }))) return
    try { await api.del('/api/purchases/' + p.id); setView(null); reload(true) } catch (e) { toast.err(e) }
  }
  const rows = data || []
  return (
    <>
      <div className="toolbar"><DateRange value={range} onChange={setRange} /><div className="grow" />
        <span className="muted">Total {inr(rows.reduce((a, p) => a + p.total, 0))} · Due <span className="red">{inr(rows.reduce((a, p) => a + p.total - p.paid_amount, 0))}</span></span>
        <button className="btn" onClick={() => downloadCSV('purchases', rows, [{ label: 'Date', key: 'date' }, { label: 'No', key: 'purchase_no' }, { label: 'Vendor', key: 'vendor_name' }, { label: 'Invoice', key: 'invoice_no' },
          { label: 'Items', value: r => r.items.map(i => `${i.name} ${i.qty}${i.unit}@${i.rate}`).join('; ') }, { label: 'Total', key: 'total' }, { label: 'Paid', key: 'paid_amount' }])}>⬇ CSV</button></div>
      {loading && !data ? <Loading /> : (
        <div className="card"><table className="tbl hover">
          <thead><tr><th>Date</th><th>No</th><th>Vendor</th><th>Invoice</th><th>Items</th><th className="r">Total</th><th className="r">Paid</th><th>Status</th></tr></thead>
          <tbody>{rows.map(p => <tr key={p.id} onClick={() => setView(p)}><td>{fmtDate(p.date)}</td><td>PUR-{p.purchase_no}</td><td>{p.vendor_name}</td><td>{p.invoice_no}</td>
            <td className="sm">{p.items.map(i => i.name).join(', ')}</td><td className="r">{inr(p.total)}</td><td className="r">{inr(p.paid_amount)}</td>
            <td><Badge tone={p.status === 'paid' ? 'green' : p.status === 'partial' ? 'orange' : 'red'}>{p.status}</Badge></td></tr>)}</tbody>
        </table>{!rows.length && <Empty icon="🚚">Koi purchase nahi</Empty>}</div>
      )}
      {view && (
        <Modal title={`PUR-${view.purchase_no} · ${view.vendor_name}`} onClose={() => setView(null)} width={600} footer={<>
          <button className="btn danger-o" onClick={() => del(view)}>Delete</button>
          {view.total > view.paid_amount && <button className="btn primary" onClick={() => pay(view)}>Payment add</button>}</>}>
          <table className="tbl compact"><thead><tr><th>Item</th><th className="r">Qty</th><th className="r">Rate</th><th className="r">Amount</th></tr></thead>
            <tbody>{view.items.map((i, n) => <tr key={n}><td>{i.name}</td><td className="r">{num(i.qty)} {i.unit}</td><td className="r">{inr(i.rate, 2)}</td><td className="r">{inr(i.amount)}</td></tr>)}</tbody></table>
          <div className="od-tot"><div><span>Tax</span><span>{inr(view.tax_amount)}</span></div><div><span>Other</span><span>{inr(view.other_charges)}</span></div>
            <div className="grand"><span>Total</span><span>{inr(view.total)}</span></div>
            {view.payments.map((p, i) => <div key={i} className="muted"><span>Paid {fmtDate(p.date)} ({p.mode})</span><span>{inr(p.amount)}</span></div>)}
            <div className="red"><span>Due</span><span>{inr(view.total - view.paid_amount)}</span></div></div>
        </Modal>
      )}
    </>
  )
}

function PurchaseModal({ init, onClose }) {
  const toast = useToast()
  const { data: mats } = useLoad(() => api.get('/api/inventory/materials'), [])
  const { data: vendors } = useLoad(() => api.get('/api/vendors'), [])
  const [f, setF] = useState({ vendor_id: '', invoice_no: '', date: todayISO(), tax_amount: '', other_charges: '', paid_amount: '', payment_mode: 'Cash', note: '',
    items: init.items && init.items.length ? init.items.map(x => ({ ...x, qty: String(x.qty), rate: String(x.rate) })) : [{ material_id: '', qty: '', rate: '' }] })
  const mat = Object.fromEntries((mats || []).map(m => [m.id, m]))
  const sub = f.items.reduce((a, i) => a + Number(i.qty || 0) * Number(i.rate || 0), 0)
  const total = sub + Number(f.tax_amount || 0) + Number(f.other_charges || 0)
  const setItem = (i, k, v) => setF({ ...f, items: f.items.map((x, j) => j === i ? { ...x, [k]: v } : x) })
  const save = async () => {
    try {
      await api.post('/api/purchases', { ...f, vendor_id: f.vendor_id || null, tax_amount: Number(f.tax_amount || 0), other_charges: Number(f.other_charges || 0),
        paid_amount: f.paid_amount === '' ? total : Number(f.paid_amount), items: f.items.filter(i => i.material_id && Number(i.qty) > 0).map(i => ({ material_id: i.material_id, qty: Number(i.qty), rate: Number(i.rate || 0) })) })
      toast.ok('Purchase save — stock badh gaya'); onClose()
    } catch (e) { toast.err(e) }
  }
  if (!mats || !vendors) return <Modal title="Purchase entry" onClose={onClose}><Loading /></Modal>
  return (
    <Modal title="Purchase entry (stock in)" onClose={onClose} width={780} footer={<>
      <span className="grow"><b>Total {inr(total, 2)}</b></span><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!f.items.some(i => i.material_id && Number(i.qty) > 0)} onClick={save}>Save</button></>}>
      <div className="form-grid">
        <Field label="Vendor"><select className="input" value={f.vendor_id} onChange={e => setF({ ...f, vendor_id: e.target.value })}><option value="">Cash purchase (no vendor)</option>{vendors.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}</select></Field>
        <Field label="Vendor bill no"><input className="input" value={f.invoice_no} onChange={e => setF({ ...f, invoice_no: e.target.value })} /></Field>
        <Field label="Date"><input className="input" type="date" value={f.date} onChange={e => setF({ ...f, date: e.target.value })} /></Field>
      </div>
      <table className="tbl compact"><thead><tr><th>Raw material</th><th>Qty</th><th>Rate (₹/unit)</th><th className="r">Amount</th><th /></tr></thead>
        <tbody>{f.items.map((it, i) => <tr key={i}>
          <td><select className="input sm" value={it.material_id} onChange={e => setItem(i, 'material_id', e.target.value)}><option value="">— chuniye —</option>{mats.map(m => <option key={m.id} value={m.id}>{m.name} ({m.unit})</option>)}</select></td>
          <td><input className="input sm" style={{ width: 90 }} inputMode="decimal" value={it.qty} onChange={e => setItem(i, 'qty', e.target.value)} /> <span className="muted sm">{mat[it.material_id]?.unit}</span></td>
          <td><input className="input sm" style={{ width: 100 }} inputMode="decimal" value={it.rate} placeholder={mat[it.material_id] ? String(mat[it.material_id].cost_per_unit) : ''} onChange={e => setItem(i, 'rate', e.target.value)} /></td>
          <td className="r">{inr(Number(it.qty || 0) * Number(it.rate || 0), 2)}</td>
          <td><button className="icon-btn" onClick={() => setF({ ...f, items: f.items.filter((_, j) => j !== i) })}>✕</button></td></tr>)}</tbody></table>
      <button className="btn sm" onClick={() => setF({ ...f, items: [...f.items, { material_id: '', qty: '', rate: '' }] })}>+ Line</button>
      <div className="form-grid" style={{ marginTop: 12 }}>
        <Field label="GST / tax (₹)"><input className="input" inputMode="decimal" value={f.tax_amount} onChange={e => setF({ ...f, tax_amount: e.target.value })} /></Field>
        <Field label="Other charges (₹)"><input className="input" inputMode="decimal" value={f.other_charges} onChange={e => setF({ ...f, other_charges: e.target.value })} /></Field>
        <Field label="Paid amount (₹)" hint="Khali = poora paid; kam daalein to due rahega"><input className="input" inputMode="decimal" value={f.paid_amount} placeholder={total.toFixed(2)} onChange={e => setF({ ...f, paid_amount: e.target.value })} /></Field>
        <Field label="Payment mode"><select className="input" value={f.payment_mode} onChange={e => setF({ ...f, payment_mode: e.target.value })}>{['Cash', 'UPI', 'Bank', 'Card'].map(m => <option key={m}>{m}</option>)}</select></Field>
      </div>
    </Modal>
  )
}

function Vendors() {
  const toast = useToast()
  const { data, loading, reload } = useLoad(() => api.get('/api/vendors'), [])
  const [edit, setEdit] = useState(null)
  if (loading && !data) return <Loading />
  const save = async () => { try { if (edit.id) await api.put('/api/vendors/' + edit.id, edit); else await api.post('/api/vendors', edit); setEdit(null); reload(true) } catch (e) { toast.err(e) } }
  return (
    <>
      <div className="toolbar"><div className="grow" /><button className="btn primary" onClick={() => setEdit({ name: '', phone: '', gstin: '', address: '', note: '' })}>+ Vendor</button></div>
      <div className="card"><table className="tbl"><thead><tr><th>Vendor</th><th>Phone</th><th>GSTIN</th><th className="r">Purchase (is outlet)</th><th className="r">Due</th><th /></tr></thead>
        <tbody>{data.map(v => <tr key={v.id}><td><b>{v.name}</b><div className="muted sm">{v.address}</div></td><td>{v.phone}</td><td>{v.gstin}</td>
          <td className="r">{inr(v.total_purchase)}</td><td className={'r ' + (v.due > 0 ? 'red' : '')}>{inr(v.due)}</td>
          <td className="nowrap"><button className="btn sm" onClick={() => setEdit(v)}>Edit</button> <button className="icon-btn" onClick={async () => { try { await api.del('/api/vendors/' + v.id); reload(true) } catch (e) { toast.err(e) } }}>🗑</button></td></tr>)}</tbody></table>
        {!data.length && <Empty>Vendor add karein</Empty>}</div>
      {edit && <Modal title={edit.id ? 'Vendor edit' : 'Naya vendor'} onClose={() => setEdit(null)} width={480} footer={<><button className="btn" onClick={() => setEdit(null)}>Cancel</button><button className="btn primary" disabled={!edit.name} onClick={save}>Save</button></>}>
        {['name', 'phone', 'gstin', 'address', 'note'].map(k => <Field key={k} label={{ name: 'Naam', phone: 'Phone', gstin: 'GSTIN', address: 'Address', note: 'Note' }[k]}><input className="input" value={edit[k] || ''} onChange={e => setEdit({ ...edit, [k]: e.target.value })} /></Field>)}
      </Modal>}
    </>
  )
}
