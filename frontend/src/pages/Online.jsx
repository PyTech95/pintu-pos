import { useState } from 'react'
import { api } from '../api'
import { Badge, Empty, Loading, Toggle, useApp, useLoad, useToast } from '../components/ui'
import { printBill } from '../print'
import { can, fmtTime, inr, minsAgo, num } from '../utils'

const COLS = [['placed', 'New'], ['accepted', 'Preparing'], ['ready', 'Ready for pickup']]
const PL = { swiggy: 'Swiggy', zomato: 'Zomato' }

export default function Online() {
  const { user, settings: s, reloadSettings } = useApp()
  const toast = useToast()
  const [scope, setScope] = useState('active')
  const { data, loading, reload } = useLoad(() => api.get('/api/online/orders', { scope }), [scope], 6000)
  const [prep, setPrep] = useState({})
  const act = async (fn, msg) => {
    try { const r = await fn(); msg && toast.ok(msg); if (r && r.kots && r.kots.length) window.dispatchEvent(new Event('rp-kots')); reload(true); window.dispatchEvent(new Event('rp-online')) } catch (e) { toast.err(e) }
  }
  const reject = async (o) => {
    const reason = await toast.confirm({ title: 'Order reject', message: `${o.label} reject karein?`, input: true, options: ['Item not available', 'Kitchen busy', 'Store closing'], ok: 'Reject', danger: true })
    if (reason === null) return
    act(() => api.post(`/api/online/orders/${o.id}/reject`, { reason }), 'Order reject kiya')
  }
  const store = (p, open) => act(async () => { await api.post('/api/online/store-status', { platform: p, open }); await reloadSettings() }, `${PL[p]} store ${open ? 'OPEN' : 'CLOSED'}`)

  return (
    <div>
      <div className="page-h">
        <h2>Swiggy / Zomato orders</h2>
        <div className="seg"><button className={scope === 'active' ? 'on' : ''} onClick={() => setScope('active')}>Live</button>
          <button className={scope === 'today' ? 'on' : ''} onClick={() => setScope('today')}>Aaj ke sabhi</button></div>
        <div className="grow" />
        {['swiggy', 'zomato'].map(p => (
          <div key={p} className={'store-tog ' + p}>
            <b>{PL[p]}</b><Toggle on={s.online?.[p]?.store_open} onChange={v => store(p, v)} label={s.online?.[p]?.store_open ? 'Open' : 'Closed'} />
          </div>
        ))}
      </div>
      <div className="note-bar">
        Swiggy/Zomato ke orders yahan apne aap aate hain (webhook se — Settings → Online Integration). Accept karte hi KOT kitchen mein print hota hai.
        {can(user, 'online') && <> Training/demo ke liye: <button className="btn sm" onClick={() => act(() => api.post('/api/online/simulate/swiggy'), 'Test Swiggy order aaya')}>+ Test Swiggy order</button>
          <button className="btn sm" onClick={() => act(() => api.post('/api/online/simulate/zomato'), 'Test Zomato order aaya')}>+ Test Zomato order</button></>}
      </div>
      {loading && !data ? <Loading /> : scope === 'today' ? (
        <div className="card"><table className="tbl">
          <thead><tr><th>Time</th><th>Platform</th><th>Order</th><th>Items</th><th>Status</th><th className="r">Amount</th></tr></thead>
          <tbody>{data.map(o => <tr key={o.id}><td>{fmtTime(o.created_at)}</td><td><span className={'plat ' + o.source}>{PL[o.source]}</span></td>
            <td>{o.online.platform_order_id}</td><td>{o.items.map(l => `${num(l.qty)}× ${l.name}`).join(', ')}</td>
            <td><Badge tone={o.status === 'cancelled' ? 'red' : o.status === 'settled' ? 'green' : 'orange'}>{o.status === 'settled' ? 'Delivered' : o.online.status}</Badge></td>
            <td className="r">{inr(o.totals.grand_total)}</td></tr>)}</tbody></table>{!data.length && <Empty>Aaj koi online order nahi</Empty>}</div>
      ) : (
        <div className="kanban">
          {COLS.map(([st, label]) => {
            const list = data.filter(o => o.online.status === st)
            return (
              <div key={st} className="kcol">
                <div className="kcol-h">{label} <span className="count">{list.length}</span></div>
                {!list.length && <div className="muted sm kempty">—</div>}
                {list.map(o => (
                  <div key={o.id} className={'oo-card ' + o.source + (st === 'placed' ? ' new' : '')}>
                    <div className="oo-h"><span className={'plat ' + o.source}>{PL[o.source]}</span><b>#{o.online.platform_order_id}</b>
                      <span className="muted sm">{minsAgo(o.created_at)} ago</span></div>
                    <div className="sm">{o.customer?.name}{o.online.payment === 'cod' && <Badge tone="orange">COD</Badge>}</div>
                    <ul className="oo-items">{o.items.map(l => <li key={l.line_id}><b>{num(l.qty)}×</b> {l.name}{l.variation && ` (${l.variation})`}{l.unmapped && <Badge tone="red">not in menu</Badge>}</li>)}</ul>
                    {o.note && <div className="knote">» {o.note}</div>}
                    <div className="oo-f"><b>{inr(o.totals.grand_total)}</b>
                      {o.online.prep_time && st !== 'placed' && <span className="muted sm">Prep {o.online.prep_time} min</span>}</div>
                    {st === 'placed' && <div className="oo-act">
                      <select className="input sm" value={prep[o.id] || s.online?.[o.source]?.default_prep_time || 20} onChange={e => setPrep({ ...prep, [o.id]: Number(e.target.value) })}>
                        {[10, 15, 20, 25, 30, 40, 45].map(m => <option key={m} value={m}>{m} min</option>)}</select>
                      <button className="btn sm danger-o" onClick={() => reject(o)}>Reject</button>
                      <button className="btn sm pay" onClick={() => act(() => api.post(`/api/online/orders/${o.id}/accept`, { prep_time: prep[o.id] || s.online?.[o.source]?.default_prep_time || 20 }), 'Accept — KOT bheja')}>Accept</button>
                    </div>}
                    {st === 'accepted' && <div className="oo-act"><button className="btn sm primary" onClick={() => act(() => api.post(`/api/online/orders/${o.id}/status`, { status: 'ready' }), 'Food ready')}>Food Ready</button></div>}
                    {st === 'ready' && <div className="oo-act">
                      <button className="btn sm ghost" onClick={() => printBill(o, s)}>🖨 Bill</button>
                      <button className="btn sm pay" onClick={() => act(() => api.post(`/api/online/orders/${o.id}/status`, { status: 'picked_up' }), 'Rider ko diya — order complete')}>Picked up</button></div>}
                  </div>
                ))}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
