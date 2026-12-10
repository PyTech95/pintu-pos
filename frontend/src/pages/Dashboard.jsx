import { useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../api'
import { BarList, ColumnChart } from '../components/Charts'
import { Empty, Loading, Stat, useApp, useLoad } from '../components/ui'
import { fmtDate, fmtTime, inr, num } from '../utils'

export default function Dashboard() {
  const { user } = useApp()
  const multi = (user.outlet_list || []).length > 1
  const [scope, setScope] = useState('')
  const { data: d, loading } = useLoad(() => api.get('/api/dashboard', { outlet: scope }), [scope], 30000)
  if (loading && !d) return <Loading />
  const week = d.week.map(r => ({ label: new Date(r.date + 'T12:00:00').toLocaleDateString('en-IN', { weekday: 'short' }), value: r.total, tip: fmtDate(r.date), sub: `${r.orders} orders` }))
  return (
    <div>
      <div className="page-h"><h2>Aaj ka dashboard</h2><span className="muted">{fmtDate(d.date)}</span><div className="grow" />
        {multi && <div className="seg"><button className={!scope ? 'on' : ''} onClick={() => setScope('')}>Yeh outlet</button><button className={scope === 'all' ? 'on' : ''} onClick={() => setScope('all')}>Sabhi outlets ({user.outlet_list.length})</button></div>}
      </div>
      <div className="stats">
        <Stat label="Aaj ki sale" value={inr(d.total)} sub={`${d.orders} bills · avg ${inr(d.avg_order)}`} />
        <Stat label="Net sale (GST ke bina)" value={inr(d.net_sales)} sub={`GST ${inr(d.tax)} · discount ${inr(d.discount)}`} />
        <Stat label="Running orders" value={d.running_orders} sub={`${inr(d.running_amount)} pending`} />
        <Stat label="Online pending" value={d.pending_online} tone={d.pending_online ? 'warn' : ''} sub={<Link to="/online">Swiggy / Zomato →</Link>} />
        <Stat label="Aaj ke expenses" value={inr(d.expenses_today)} />
        <Stat label="Low stock" value={d.low_stock.length} tone={d.low_stock.length ? 'bad' : ''} sub={`${d.items_off} menu items OFF`} />
      </div>
      {d.cash_short.length > 0 && <div className="note-bar warn">⚠ Cash shortage: {d.cash_short.map(c => `${fmtDate(c.date)}${scope ? ' ' + c.outlet : ''} ${inr(-c.difference)} kam`).join(' · ')} — <Link to="/reports">Day-end report dekhein</Link></div>}
      <div className="grid-2">
        <div className="card pad"><h4>Pichhle 7 din ki sale</h4><ColumnChart data={week} format={v => inr(v)} title="Sales, last 7 days" /></div>
        <div className="card pad"><h4>Aaj — payment mode</h4>{d.by_payment.length ? <BarList rows={d.by_payment.map(r => ({ label: r.mode, amount: r.amount }))} format={v => inr(v)} /> : <Empty>Abhi koi bill nahi</Empty>}
          <h4>Aaj — channel</h4>{d.by_source.length ? <BarList rows={d.by_source.map(r => ({ label: r.source, amount: r.amount }))} format={v => inr(v)} /> : null}</div>
        <div className="card pad"><h4>Aaj ke top items</h4>{d.top_items.length ? <table className="tbl compact"><tbody>{d.top_items.map((r, i) => <tr key={i}><td>{r.name}{r.variation && ` (${r.variation})`}</td><td className="r">{num(r.qty)}</td><td className="r">{inr(r.amount)}</td></tr>)}</tbody></table> : <Empty>Abhi koi sale nahi</Empty>}</div>
        <div className="card pad"><h4>Low stock alert</h4>{d.low_stock.length ? <table className="tbl compact"><tbody>{d.low_stock.slice(0, 8).map(m => <tr key={m.id}><td>{m.name}{scope && <div className="muted sm">{m.outlet_name}</div>}</td><td className="r red">{num(m.stock, 2)} {m.unit}</td><td className="r muted">min {num(m.min_stock)}</td></tr>)}</tbody></table> : <Empty icon="✅">Sab stock theek</Empty>}
          {d.low_stock.length > 0 && <Link className="btn sm" to="/inventory">Reorder list →</Link>}</div>
        <div className="card pad span2"><h4>Recent activity</h4>{d.activity.map(a => <div key={a.id} className="act-row-i"><span className="muted sm">{fmtTime(a.created_at)}</span><b>{a.user_name}</b><span>{a.details}</span>{scope && <span className="muted sm">{a.outlet_name}</span>}</div>)}</div>
      </div>
    </div>
  )
}
