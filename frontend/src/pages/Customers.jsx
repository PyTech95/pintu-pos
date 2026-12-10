import { useState } from 'react'
import { api } from '../api'
import { Empty, Field, Loading, Modal, useApp, useLoad, useToast } from '../components/ui'
import { can, downloadCSV, fmtDate, inr, num, waLink } from '../utils'

export default function Customers() {
  const { user, settings: s } = useApp()
  const toast = useToast()
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState('all')
  const { data, loading, reload } = useLoad(() => api.get('/api/customers', { q, filter, limit: 500 }), [q, filter])
  const [view, setView] = useState(null)
  const [add, setAdd] = useState(null)
  const open = async (c) => { try { setView(await api.get('/api/customers/' + encodeURIComponent(c.phone))) } catch (e) { toast.err(e) } }
  const collect = async () => {
    const c = view.customer
    const amt = await toast.confirm({ title: `Due collect — ${c.name || c.phone}`, message: `Baaki: ${inr(c.due)}. Kitna mila?`, input: true, value: String(c.due), ok: 'Save' })
    if (amt === null || !Number(amt)) return
    try { setView(await api.post(`/api/customers/${encodeURIComponent(c.phone)}/collect-due`, { amount: Number(amt), mode: 'Cash' })); toast.ok('Due collect ho gaya'); reload(true) } catch (e) { toast.err(e) }
  }
  const rows = data || []
  const totalDue = rows.reduce((a, c) => a + (c.due || 0), 0)
  return (
    <div>
      <div className="page-h"><h2>Customers (CRM)</h2>
        <input className="input sm" placeholder="Phone / naam" value={q} onChange={e => setQ(e.target.value)} />
        <div className="seg"><button className={filter === 'all' ? 'on' : ''} onClick={() => setFilter('all')}>Sabhi</button><button className={filter === 'due' ? 'on' : ''} onClick={() => setFilter('due')}>Udhaar (Due)</button></div>
        <div className="grow" />
        {filter === 'due' && <span className="red">Total due: {inr(totalDue)}</span>}
        <button className="btn" onClick={() => downloadCSV('customers', rows, [{ label: 'Name', key: 'name' }, { label: 'Phone', key: 'phone' }, { label: 'Visits', key: 'visits' },
          { label: 'Total spent', key: 'total_spent' }, { label: 'Points', key: 'points' }, { label: 'Due', key: 'due' }, { label: 'Last visit', key: 'last_visit' }, { label: 'Birthday', key: 'birthday' }])}>⬇ CSV</button>
        <button className="btn primary" onClick={() => setAdd({ name: '', phone: '', address: '', birthday: '', note: '' })}>+ Customer</button>
      </div>
      <div className="note-bar">Har bill par customer ka mobile daalne se {s.loyalty_enabled ? `${s.loyalty_earn_pct}% loyalty points milte hain (1 point = ₹1), jo sabhi outlets mein redeem ho sakte hain` : 'unki history banti hai'}.</div>
      {loading && !data ? <Loading /> : (
        <div className="card"><table className="tbl hover"><thead><tr><th>Customer</th><th>Phone</th><th className="r">Visits</th><th className="r">Total spent</th><th className="r">Points</th><th className="r">Due</th><th>Last visit</th></tr></thead>
          <tbody>{rows.map(c => <tr key={c.id} onClick={() => open(c)}><td><b>{c.name || '—'}</b></td><td>{c.phone}</td><td className="r">{c.visits}</td><td className="r">{inr(c.total_spent)}</td>
            <td className="r">{num(c.points, 0)}</td><td className={'r ' + (c.due > 0 ? 'red' : '')}>{c.due > 0 ? inr(c.due) : '—'}</td><td>{fmtDate(c.last_visit)}</td></tr>)}</tbody></table>
          {!rows.length && <Empty icon="👥">Koi customer nahi mila</Empty>}</div>
      )}
      {view && (
        <Modal title={`${view.customer.name || 'Customer'} · ${view.customer.phone}`} onClose={() => setView(null)} width={680} footer={<>
          <a className="btn wa" target="_blank" rel="noreferrer" href={waLink(view.customer.phone, `Namaste ${view.customer.name || ''}! ${s.restaurant_name} ki taraf se — aapke paas ${num(view.customer.points, 0)} loyalty points hain.` + (view.customer.due > 0 ? ` Baaki due: ₹${num(view.customer.due)}.` : ''))}>WhatsApp</a>
          {view.customer.due > 0 && can(user, 'settle') && <button className="btn primary" onClick={collect}>Due collect karein</button>}</>}>
          <div className="stats4">
            <div className="stat"><div className="sl">Visits</div><div className="sv">{view.customer.visits}</div></div>
            <div className="stat"><div className="sl">Total spent</div><div className="sv">{inr(view.customer.total_spent)}</div></div>
            <div className="stat"><div className="sl">Loyalty points</div><div className="sv">{num(view.customer.points, 0)}</div></div>
            <div className={'stat' + (view.customer.due > 0 ? ' bad' : '')}><div className="sl">Due (udhaar)</div><div className="sv">{inr(view.customer.due)}</div></div>
          </div>
          {view.favourites.length > 0 && <div className="muted">❤️ Pasand: {view.favourites.map(f => `${f.name} (${num(f.qty)})`).join(', ')}</div>}
          <h4>Recent bills</h4>
          <table className="tbl compact"><thead><tr><th>Date</th><th>Outlet</th><th>Bill</th><th>Items</th><th>Payment</th><th className="r">Amount</th></tr></thead>
            <tbody>{view.orders.map(o => <tr key={o.id}><td>{fmtDate(o.date)}</td><td className="sm">{o.outlet}</td><td>{o.bill_no}</td><td className="sm">{o.items}</td><td className="sm">{o.payments.map(p => p.mode).join('+')}</td><td className="r">{inr(o.amount)}</td></tr>)}</tbody></table>
          {view.due_payments.length > 0 && <><h4>Due payments received</h4>{view.due_payments.map(p => <div key={p.id} className="muted sm">{fmtDate(p.created_at)} — {inr(p.amount)} ({p.mode}) by {p.by}</div>)}</>}
        </Modal>
      )}
      {add && <Modal title="Naya customer" onClose={() => setAdd(null)} width={440} footer={<><button className="btn" onClick={() => setAdd(null)}>Cancel</button>
        <button className="btn primary" onClick={async () => { try { await api.post('/api/customers', add); setAdd(null); reload(true); toast.ok('Customer save') } catch (e) { toast.err(e) } }}>Save</button></>}>
        <Field label="Mobile"><input className="input" inputMode="tel" value={add.phone} onChange={e => setAdd({ ...add, phone: e.target.value })} /></Field>
        <Field label="Naam"><input className="input" value={add.name} onChange={e => setAdd({ ...add, name: e.target.value })} /></Field>
        <Field label="Birthday" hint="Birthday offer bhejne ke liye"><input className="input" type="date" value={add.birthday} onChange={e => setAdd({ ...add, birthday: e.target.value })} /></Field>
        <Field label="Address"><input className="input" value={add.address} onChange={e => setAdd({ ...add, address: e.target.value })} /></Field>
      </Modal>}
    </div>
  )
}
