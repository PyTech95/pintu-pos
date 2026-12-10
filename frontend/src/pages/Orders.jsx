import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '../api'
import { Badge, DateRange, Empty, Loading, Modal, useApp, useLoad, useToast } from '../components/ui'
import { billText, printBill, printKOTs } from '../print'
import { can, downloadCSV, fmtDT, inr, money, num, SRC_LABEL, todayISO, TYPE_LABEL, waLink } from '../utils'

const ST = { open: ['Running', 'orange'], billed: ['Billed', 'blue'], settled: ['Settled', 'green'], cancelled: ['Cancelled', 'red'], merged: ['Merged', ''] }

export default function Orders() {
  const { user, settings: s } = useApp()
  const toast = useToast()
  const nav = useNavigate()
  const [range, setRange] = useState({ frm: todayISO(), to: todayISO() })
  const [status, setStatus] = useState('')
  const [q, setQ] = useState('')
  const [view, setView] = useState(null)
  const { data, loading, reload } = useLoad(() => api.get('/api/orders', { ...range, status, q, limit: 1000 }), [range, status, q])
  const open = async (o) => { try { setView(await api.get('/api/orders/' + o.id)) } catch (e) { toast.err(e) } }
  const voidBill = async (o) => {
    const reason = await toast.confirm({ title: 'Bill cancel / void', message: `${o.bill_no || o.label} (${inr(o.totals.grand_total)}) cancel karein? Stock wapas aa jayega aur report mein dikhega.`, input: true, options: s.cancel_reasons, ok: 'Void bill', danger: true })
    if (reason === null) return
    try { await api.post(`/api/orders/${o.id}/cancel`, { reason }); toast.ok('Bill cancel ho gaya'); setView(null); reload() } catch (e) { toast.err(e) }
  }
  const rows = data || []
  const total = rows.filter(o => o.status === 'settled').reduce((a, o) => a + o.totals.grand_total, 0)
  return (
    <div>
      <div className="page-h">
        <h2>Orders & Bills</h2>
        <DateRange value={range} onChange={setRange} />
        <select className="input sm" value={status} onChange={e => setStatus(e.target.value)}>
          <option value="">All status</option><option value="open,billed">Running</option><option value="settled">Settled</option><option value="cancelled">Cancelled</option>
        </select>
        <input className="input sm" placeholder="Bill no / phone / table" value={q} onChange={e => setQ(e.target.value)} />
        <div className="grow" />
        <span className="muted">{rows.length} orders · settled {inr(total)}</span>
        <button className="btn" onClick={() => downloadCSV('orders', rows, [
          { label: 'Date', key: 'business_date' }, { label: 'Bill', key: 'bill_no' }, { label: 'Order', key: 'label' },
          { label: 'Type', value: r => TYPE_LABEL[r.type] }, { label: 'Source', value: r => SRC_LABEL[r.source] },
          { label: 'Status', key: 'status' }, { label: 'Subtotal', value: r => r.totals.subtotal }, { label: 'Discount', value: r => r.totals.discount },
          { label: 'GST', value: r => r.totals.tax }, { label: 'Total', value: r => r.totals.grand_total },
          { label: 'Payment', value: r => (r.payments || []).map(p => p.mode + ' ' + p.amount).join(' + ') },
          { label: 'Customer', value: r => (r.customer || {}).phone || '' }])}>⬇ CSV</button>
      </div>
      {loading && !data ? <Loading /> : !rows.length ? <Empty>Is date mein koi order nahi</Empty> : (
        <div className="card"><table className="tbl hover">
          <thead><tr><th>Time</th><th>Bill no</th><th>Order</th><th>Source</th><th>Items</th><th>Payment</th><th>Status</th><th className="r">Amount</th></tr></thead>
          <tbody>{rows.map(o => (
            <tr key={o.id} onClick={() => open(o)}>
              <td>{fmtDT(o.created_at)}</td><td><b>{o.bill_no || '—'}</b></td><td>{o.label}</td><td>{SRC_LABEL[o.source]}</td>
              <td>{num(o.totals.item_count)}</td><td className="sm">{(o.payments || []).map(p => p.mode).join(' + ')}</td>
              <td><Badge tone={ST[o.status]?.[1]}>{ST[o.status]?.[0] || o.status}</Badge></td>
              <td className="r"><b>{inr(o.totals.grand_total)}</b></td>
            </tr>))}</tbody>
        </table></div>
      )}
      {view && (
        <Modal title={`${view.order.label} ${view.order.bill_no ? '· ' + view.order.bill_no : ''}`} onClose={() => setView(null)} width={640} footer={<>
          {view.order.status !== 'cancelled' && view.order.status !== 'merged' && <button className="btn" onClick={() => printBill(view.order, s)}>🖨 Bill</button>}
          {view.kots.length > 0 && <button className="btn" onClick={() => printKOTs(view.kots, s)}>🖨 KOTs</button>}
          {view.order.customer?.phone && view.order.status === 'settled' && <a className="btn wa" target="_blank" rel="noreferrer" href={waLink(view.order.customer.phone, billText(view.order, s))}>WhatsApp</a>}
          {['open', 'billed'].includes(view.order.status) && view.order.type !== 'online' && <button className="btn primary" onClick={() => nav('/pos?order=' + view.order.id)}>Open in POS</button>}
          {view.order.status === 'settled' && can(user, 'cancel') && <button className="btn danger-o" onClick={() => voidBill(view.order)}>Void bill</button>}
        </>}>
          <OrderDetail o={view.order} kots={view.kots} />
        </Modal>
      )}
    </div>
  )
}

export function OrderDetail({ o, kots = [] }) {
  const t = o.totals
  return (
    <div className="od">
      <div className="od-meta">
        <span>{TYPE_LABEL[o.type]} · {SRC_LABEL[o.source]}</span><span>{fmtDT(o.created_at)}</span>
        <span>By {o.created_by_name}</span>{o.settled_by_name && <span>Settled by {o.settled_by_name}</span>}
        {o.customer?.phone && <span>👤 {o.customer.name} {o.customer.phone}</span>}
      </div>
      <table className="tbl compact"><thead><tr><th>Item</th><th className="r">Qty</th><th className="r">Rate</th><th className="r">Amount</th><th>KOT</th></tr></thead>
        <tbody>{o.items.map(l => (
          <tr key={l.line_id} className={l.status === 'cancelled' ? 'strike' : ''}>
            <td>{l.name}{l.variation && ` (${l.variation})`}{l.addons?.length > 0 && <div className="muted sm">+{l.addons.map(a => a.name).join(', ')}</div>}
              {l.status === 'cancelled' && <div className="red sm">Cancelled: {l.cancel_reason} ({l.cancelled_by})</div>}</td>
            <td className="r">{num(l.qty)}</td><td className="r">{num(l.price)}</td><td className="r">{num(l.qty * l.price)}</td><td>{l.kot_no || '—'}</td>
          </tr>))}</tbody></table>
      <div className="od-tot">
        <div><span>Sub total</span><span>{money(t.subtotal)}</span></div>
        {t.discount > 0 && <div><span>Discount {o.discount?.reason && `(${o.discount.reason}, by ${o.discount.by})`}</span><span>−{money(t.discount)}</span></div>}
        {t.service_charge > 0 && <div><span>Service charge</span><span>{money(t.service_charge)}</span></div>}
        {t.packaging_charge > 0 && <div><span>Packaging</span><span>{money(t.packaging_charge)}</span></div>}
        <div><span>CGST + SGST</span><span>{money(t.tax)}</span></div>
        <div><span>Round off</span><span>{money(t.round_off)}</span></div>
        <div className="grand"><span>Total</span><span>{money(t.grand_total)}</span></div>
        {(o.payments || []).map((p, i) => <div key={i} className="muted"><span>Paid — {p.mode}</span><span>{money(p.amount)}</span></div>)}
      </div>
      {o.status === 'cancelled' && <div className="red">Cancelled by {o.cancelled_by}: {o.cancel_reason}</div>}
      {kots.length > 0 && <div className="muted sm">KOTs: {kots.map(k => `#${k.kot_no} ${k.station}${k.kind === 'cancel' ? ' (cancel)' : ''}`).join(', ')}</div>}
    </div>
  )
}
