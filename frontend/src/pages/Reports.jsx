import { useState } from 'react'
import { api } from '../api'
import { BarList, ColumnChart } from '../components/Charts'
import { DateRange, Empty, Loading, Stat, Tabs, useApp, useLoad } from '../components/ui'
import { printReportHTML } from '../print'
import { downloadCSV, fmtDate, fmtDT, inr, money, num, todayISO } from '../utils'

const TABS = [['summary', 'Day-end summary'], ['outlets', 'Outlet comparison'], ['items', 'Item-wise'], ['categories', 'Category-wise'], ['daywise', 'Day-wise'],
  ['hourly', 'Hourly'], ['online', 'Swiggy / Zomato'], ['tax', 'GST'], ['staff', 'Staff'], ['cancelled', 'Cancel / Void'], ['stock', 'Stock'],
  ['purchases', 'Purchase'], ['expenses', 'Expense'], ['activity', 'Activity log']]

export default function Reports() {
  const { user, settings: s } = useApp()
  const multi = (user.outlet_list || []).length > 1
  const [tab, setTab] = useState('summary')
  const [range, setRange] = useState({ frm: todayISO(), to: todayISO() })
  const [scope, setScope] = useState('')
  const tabs = TABS.filter(t => t[0] !== 'outlets' || multi).map(([key, label]) => ({ key, label }))
  const url = tab === 'activity' ? '/api/activity' : tab === 'outlets' ? '/api/reports/outlets' : `/api/reports/${tab}`
  const key = [tab, range.frm, range.to, scope].join('|')
  const { data: res, loading } = useLoad(async () => ({ key, d: await api.get(url, { ...range, outlet: scope, limit: 2000 }) }), [key])
  const data = res && res.key === key ? res.d : null
  const ctx = { data, s, range, scope }
  return (
    <div>
      <div className="page-h"><h2>Reports</h2><DateRange value={range} onChange={setRange} />
        {multi && tab !== 'outlets' && <div className="seg"><button className={!scope ? 'on' : ''} onClick={() => setScope('')}>Yeh outlet</button><button className={scope === 'all' ? 'on' : ''} onClick={() => setScope('all')}>Sabhi outlets</button></div>}
      </div>
      <Tabs value={tab} onChange={setTab} tabs={tabs} />
      {loading || !data ? <Loading /> : (
        <div className="report">
          {tab === 'summary' && <Summary {...ctx} />}
          {tab === 'outlets' && <Outlets {...ctx} />}
          {tab === 'items' && <Simple {...ctx} name="item-wise" rows={data.rows} cols={[['name', 'Item'], ['variation', 'Variation'], ['category', 'Category'], ['qty', 'Qty', 'n'], ['amount', 'Amount', '₹'], ['share_pct', 'Share %', '%']]} />}
          {tab === 'categories' && <><div className="card pad"><BarList rows={data.rows.map(r => ({ label: r.category, amount: r.amount }))} format={v => inr(v)} /></div>
            <Simple {...ctx} name="category-wise" rows={data.rows} cols={[['category', 'Category'], ['items', 'Items', 'n'], ['qty', 'Qty', 'n'], ['amount', 'Amount', '₹']]} /></>}
          {tab === 'daywise' && <><div className="card pad"><ColumnChart data={data.rows.map(r => ({ label: r.date.slice(8), tip: fmtDate(r.date), value: r.total, sub: `${r.orders} orders` }))} format={v => inr(v)} title="Day-wise sales" /></div>
            <Simple {...ctx} name="day-wise" rows={data.rows} cols={[['date', 'Date', 'd'], ['orders', 'Orders', 'n'], ['gross', 'Gross', '₹'], ['discount', 'Discount', '₹'], ['tax', 'GST', '₹'], ['total', 'Total', '₹'], ['expenses', 'Expenses', '₹']]} total /></>}
          {tab === 'hourly' && <><div className="card pad"><ColumnChart data={data.rows.map(r => ({ label: r.label, value: r.amount, sub: `${r.orders} orders` }))} format={v => inr(v)} title="Hourly sales" /></div>
            <Simple {...ctx} name="hourly" rows={data.rows} cols={[['label', 'Hour'], ['orders', 'Orders', 'n'], ['amount', 'Amount', '₹']]} /></>}
          {tab === 'online' && <>
            <div className="muted sm pad-x">Commission % Settings → Online Integration se aata hai. "Net receivable" ko Swiggy/Zomato payout se milaayein (reconciliation).</div>
            <Simple {...ctx} name="online-summary" rows={data.rows} cols={[['platform', 'Platform'], ['orders', 'Delivered', 'n'], ['amount', 'Order value', '₹'], ['tax', 'GST', '₹'], ['packaging', 'Packaging', '₹'], ['commission', 'Commission', '₹'], ['net_receivable', 'Net receivable', '₹'], ['rejected', 'Rejected/cancelled', 'n']]} />
            <Simple {...ctx} name="online-orders" rows={data.orders.map(o => ({ date: o.business_date, platform: o.source, id: o.online.platform_order_id, status: o.status === 'settled' ? 'delivered' : o.online.status, amount: o.totals.grand_total, commission: o.status === 'settled' ? o.totals.grand_total * (o.online.commission_pct || 0) / 100 : 0 }))}
              cols={[['date', 'Date', 'd'], ['platform', 'Platform'], ['id', 'Order ID'], ['status', 'Status'], ['amount', 'Amount', '₹'], ['commission', 'Commission', '₹']]} /></>}
          {tab === 'tax' && <Simple {...ctx} name="gst" rows={data.rows} cols={[['rate', 'GST rate %', 'n'], ['taxable', 'Taxable value', '₹'], ['cgst', 'CGST', '₹'], ['sgst', 'SGST', '₹'], ['tax', 'Total GST', '₹']]} total />}
          {tab === 'staff' && <Simple {...ctx} name="staff" rows={data.rows} cols={[['name', 'Staff'], ['orders_taken', 'Orders liye', 'n'], ['orders_amount', 'Order value', '₹'], ['bills_settled', 'Bills settle', 'n'], ['settled_amount', 'Collected', '₹'], ['discounts', 'Discounts', 'n'], ['discount_amount', 'Discount ₹', '₹'], ['cancellations', 'Cancels', 'n']]} />}
          {tab === 'cancelled' && <>
            <h4>Cancelled / void bills</h4><Simple {...ctx} name="cancelled-orders" rows={data.orders} cols={[['at', 'Time', 't'], ['label', 'Order'], ['bill_no', 'Bill'], ['was', 'Status pehle'], ['amount', 'Amount', '₹'], ['reason', 'Reason'], ['by', 'By']]} />
            <h4>Cancelled items (KOT ke baad)</h4><Simple {...ctx} name="cancelled-items" rows={data.items} cols={[['at', 'Time', 't'], ['label', 'Order'], ['item', 'Item'], ['qty', 'Qty', 'n'], ['amount', 'Amount', '₹'], ['reason', 'Reason'], ['by', 'By']]} /></>}
          {tab === 'stock' && <><div className="muted pad-x">Stock value: <b>{inr(data.total_value)}</b></div><Simple {...ctx} name="stock" rows={data.rows} cols={[['name', 'Material'], ['unit', 'Unit'], ['stock', 'Closing stock', 'n'], ['purchased', 'Purchased', 'n'], ['consumed', 'Consumed (sale)', 'n'], ['wastage', 'Wastage', 'n'], ['adjusted', 'Adjusted', 'n'], ['value', 'Value', '₹']]} /></>}
          {tab === 'purchases' && <><Simple {...ctx} name="purchase-vendor" rows={data.by_vendor} cols={[['vendor', 'Vendor'], ['bills', 'Bills', 'n'], ['amount', 'Amount', '₹'], ['paid', 'Paid', '₹'], ['due', 'Due', '₹']]} total />
            <Simple {...ctx} name="purchases" rows={data.rows.map(p => ({ ...p, items_txt: p.items.map(i => `${i.name} ${num(i.qty)}${i.unit}`).join(', ') }))} cols={[['date', 'Date', 'd'], ['vendor_name', 'Vendor'], ['invoice_no', 'Invoice'], ['items_txt', 'Items'], ['total', 'Total', '₹'], ['paid_amount', 'Paid', '₹']]} /></>}
          {tab === 'expenses' && <><div className="card pad"><BarList rows={data.by_category.map(r => ({ label: r.category, amount: r.amount }))} format={v => inr(v)} /></div>
            <Simple {...ctx} name="expenses" rows={data.rows} cols={[['date', 'Date', 'd'], ['category', 'Category'], ['paid_to', 'Paid to'], ['mode', 'Mode'], ['note', 'Note'], ['amount', 'Amount', '₹']]} total /></>}
          {tab === 'activity' && <Simple {...ctx} name="activity" rows={data} cols={[['created_at', 'Time', 't'], ...(scope ? [['outlet_name', 'Outlet']] : []), ['user_name', 'User'], ['action', 'Action'], ['details', 'Details']]} />}
        </div>
      )}
    </div>
  )
}

function cell(v, t) {
  if (t === '₹') return inr(v)
  if (t === 'n') return num(v)
  if (t === '%') return num(v) + '%'
  if (t === 'd') return fmtDate(v)
  if (t === 't') return fmtDT(v)
  return v ?? ''
}

function Simple({ rows, cols, name, total, range }) {
  if (!rows || !rows.length) return <Empty>Is period mein koi data nahi</Empty>
  const totals = total ? Object.fromEntries(cols.filter(c => c[2] === '₹' || c[2] === 'n').map(c => [c[0], rows.reduce((a, r) => a + Number(r[c[0]] || 0), 0)])) : null
  return (
    <div className="card">
      <div className="row-end pad-s"><button className="btn sm" onClick={() => downloadCSV(`${name}_${range.frm}_${range.to}`, rows, cols.map(c => ({ key: c[0], label: c[1] })))}>⬇ CSV / Excel</button></div>
      <div className="tbl-wrap"><table className="tbl compact">
        <thead><tr>{cols.map(c => <th key={c[0]} className={c[2] && c[2] !== 'd' && c[2] !== 't' ? 'r' : ''}>{c[1]}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}>{cols.map(c => <td key={c[0]} className={c[2] && c[2] !== 'd' && c[2] !== 't' ? 'r' : ''}>{cell(r[c[0]], c[2])}</td>)}</tr>)}</tbody>
        {totals && <tfoot><tr>{cols.map((c, i) => <td key={c[0]} className={c[2] && c[2] !== 'd' && c[2] !== 't' ? 'r' : ''}><b>{i === 0 ? 'Total' : c[0] in totals && c[0] !== 'rate' ? cell(totals[c[0]], c[2]) : ''}</b></td>)}</tr></tfoot>}
      </table></div>
    </div>
  )
}

function Summary({ data: d, s, range }) {
  const print = () => printReportHTML(`Sales summary ${fmtDate(range.frm)}${range.to !== range.frm ? ' - ' + fmtDate(range.to) : ''}`, `<table>
    ${[['Bills', d.orders, 1], ['Gross sale', d.gross], ['Discount', -d.discount], ['Service charge', d.service_charge], ['Packaging', d.packaging_charge], ['CGST', d.cgst], ['SGST', d.sgst], ['Round off', d.round_off]]
      .map(([l, v, n]) => `<tr><td>${l}</td><td class="r">${n ? v : money(v)}</td></tr>`).join('')}
    <tr class="b big"><td>TOTAL</td><td class="r">${money(d.total)}</td></tr></table><hr><div class="b">Payment modes</div><table>
    ${d.by_payment.map(p => `<tr><td>${p.mode}</td><td class="r">${money(p.amount)}</td></tr>`).join('')}</table><hr><div class="b">Order types</div><table>
    ${d.by_type.map(p => `<tr><td>${p.type} (${p.orders})</td><td class="r">${money(p.amount)}</td></tr>`).join('')}</table><hr><table>
    <tr><td>Cancelled bills</td><td class="r">${d.cancelled_orders} / ${money(d.cancelled_amount)}</td></tr>
    <tr><td>Cancelled items</td><td class="r">${d.cancelled_items} / ${money(d.cancelled_items_amount)}</td></tr>
    <tr><td>Expenses</td><td class="r">${money(d.expense_total)}</td></tr></table>`, s)
  return (
    <>
      <div className="row-end"><button className="btn" onClick={print}>🖨 Print (thermal)</button></div>
      <div className="stats">
        <Stat label="Total sale" value={inr(d.total)} sub={`${d.orders} bills · avg ${inr(d.avg_order)}`} />
        <Stat label="Net sale (excl. GST)" value={inr(d.net_sales)} />
        <Stat label="GST collected" value={inr(d.tax)} sub={`CGST ${inr(d.cgst)} + SGST ${inr(d.sgst)}`} />
        <Stat label="Discount" value={inr(d.discount)} />
        <Stat label="Food cost (recipe se)" value={inr(d.food_cost)} sub={d.net_sales ? `${num(d.food_cost / d.net_sales * 100, 1)}% of net sale` : ''} />
        <Stat label="Online commission" value={inr(d.online_commission)} />
        <Stat label="Expenses" value={inr(d.expense_total)} sub={`Purchase ${inr(d.purchase_total)}`} />
        <Stat label="Estimated profit" value={inr(d.net_profit)} tone={d.net_profit < 0 ? 'bad' : 'good'} sub="Net sale − food cost − commission − expenses − wastage" />
      </div>
      <div className="grid-2">
        <div className="card pad"><h4>Payment mode</h4><BarList rows={d.by_payment.map(r => ({ label: r.mode, amount: r.amount }))} format={v => inr(v)} /></div>
        <div className="card pad"><h4>Channel</h4><BarList rows={d.by_source.map(r => ({ label: `${r.source} (${r.orders})`, amount: r.amount }))} format={v => inr(v)} />
          <h4>Order type</h4><BarList rows={d.by_type.map(r => ({ label: `${r.type} (${r.orders})`, amount: r.amount }))} format={v => inr(v)} /></div>
        <div className="card pad"><h4>Bill breakup</h4><div className="ledger-sum">
          <div><span>Gross (items)</span><span>{money(d.gross)}</span></div><div className="red"><span>− Discount</span><span>{money(d.discount)}</span></div>
          <div><span>+ Service charge</span><span>{money(d.service_charge)}</span></div><div><span>+ Packaging</span><span>{money(d.packaging_charge)}</span></div>
          <div><span>+ GST</span><span>{money(d.tax)}</span></div><div><span>Round off</span><span>{money(d.round_off)}</span></div>
          <div className="grand"><span>Total</span><span>{money(d.total)}</span></div></div></div>
        <div className="card pad"><h4>Leakage check</h4><div className="ledger-sum">
          <div><span>Cancelled bills</span><span>{d.cancelled_orders} · {money(d.cancelled_amount)}</span></div>
          <div><span>Cancelled items (after KOT)</span><span>{d.cancelled_items} · {money(d.cancelled_items_amount)}</span></div>
          <div><span>Wastage value</span><span>{money(d.wastage_value)}</span></div>
          <div><span>Expenses by category</span><span /></div>
          {d.expense_by_category.map(e => <div key={e.category} className="muted"><span>— {e.category}</span><span>{money(e.amount)}</span></div>)}</div></div>
      </div>
    </>
  )
}

function Outlets({ data }) {
  const cols = [['outlet', 'Outlet'], ['orders', 'Bills', 'n'], ['sales', 'Total sale', '₹'], ['net_sales', 'Net sale', '₹'], ['avg_order', 'Avg bill', '₹'], ['online_sales', 'Online sale', '₹'],
    ['online_commission', 'Commission', '₹'], ['food_cost', 'Food cost', '₹'], ['food_cost_pct', 'Food cost %', '%'], ['expenses', 'Expenses', '₹'], ['cancelled_orders', 'Cancelled', 'n'], ['profit', 'Est. profit', '₹']]
  return (
    <>
      <div className="card pad"><h4>Outlet-wise sale</h4><BarList rows={data.rows.map(r => ({ label: r.outlet, amount: r.sales }))} format={v => inr(v)} /></div>
      <div className="card"><div className="tbl-wrap"><table className="tbl compact">
        <thead><tr>{cols.map(c => <th key={c[0]} className={c[2] ? 'r' : ''}>{c[1]}</th>)}</tr></thead>
        <tbody>{data.rows.map(r => <tr key={r.outlet_id}>{cols.map(c => <td key={c[0]} className={(c[2] ? 'r ' : '') + (c[0] === 'profit' && r.profit < 0 ? 'red' : '')}>{cell(r[c[0]], c[2])}</td>)}</tr>)}</tbody>
        <tfoot><tr>{cols.map((c, i) => <td key={c[0]} className={c[2] ? 'r' : ''}><b>{i === 0 ? 'All outlets' : data.total[c[0]] !== undefined ? cell(data.total[c[0]], c[2]) : ''}</b></td>)}</tr></tfoot>
      </table></div></div>
    </>
  )
}
