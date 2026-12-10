import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { api } from '../api'
import { Badge, Empty, Field, Loading, Modal, VegDot, useApp, useToast } from '../components/ui'
import { billText, printBill } from '../print'
import { can, computeTotals, inr, minsAgo, money, num, waLink } from '../utils'

const TYPES = [['dine_in', 'Dine-in'], ['takeaway', 'Takeaway'], ['delivery', 'Delivery']]

export default function POS() {
  const { user, settings: s } = useApp()
  const toast = useToast()
  const nav = useNavigate()
  const [params] = useSearchParams()
  const [menu, setMenu] = useState(null)
  const [tables, setTables] = useState({ areas: [], tables: [] })
  const [type, setType] = useState('dine_in')
  const [tableId, setTableId] = useState('')
  const [order, setOrder] = useState(null)
  const [cart, setCart] = useState([])
  const [customer, setCustomer] = useState({})
  const [pax, setPax] = useState('')
  const [cat, setCat] = useState('all')
  const [q, setQ] = useState('')
  const [pick, setPick] = useState(null)
  const [modal, setModal] = useState(null)
  const [cancelLine, setCancelLine] = useState(null)
  const [done, setDone] = useState(null)
  const [busy, setBusy] = useState(false)
  const [toggleMode, setToggleMode] = useState(false)
  const [cartOpen, setCartOpen] = useState(false)
  const searchRef = useRef()

  const loadMenu = async () => setMenu(await api.get('/api/menu'))
  const loadTables = async () => { const t = await api.get('/api/tables/status'); setTables(t); return t }

  const reset = (ty = type, tid = '') => {
    setOrder(null); setCart([]); setCustomer({}); setPax(''); setType(ty); setTableId(tid); setCartOpen(false)
  }
  const loadOrder = (o) => {
    setOrder(o); setType(o.type); setTableId(o.table_id || ''); setCustomer(o.customer || {}); setPax(o.pax || ''); setCart([])
  }

  useEffect(() => { loadMenu().catch(toast.err); loadTables().catch(() => {}) }, []) // eslint-disable-line
  useEffect(() => {
    const t = params.get('table'), o = params.get('order'), ty = params.get('type')
    ;(async () => {
      if (o) loadOrder((await api.get('/api/orders/' + o)).order)
      else if (t) {
        const st = await loadTables()
        const tb = st.tables.find(x => x.id === t)
        if (tb && tb.order) loadOrder((await api.get('/api/orders/' + tb.order.id)).order)
        else reset('dine_in', t)
      } else if (ty) reset(ty)
    })().catch(toast.err)
  }, [params]) // eslint-disable-line

  const catName = useMemo(() => Object.fromEntries((menu?.categories || []).map(c => [c.id, c.name])), [menu])
  const items = useMemo(() => {
    if (!menu) return []
    const ql = q.trim().toLowerCase()
    return menu.items.filter(i => (cat === 'all' || i.category_id === cat) &&
      (!ql || i.name.toLowerCase().includes(ql) || (i.short_code || '').toLowerCase().startsWith(ql)))
  }, [menu, cat, q])

  const table = tables.tables.find(t => t.id === tableId)
  const isOnline = order && order.type === 'online'
  const sentLines = (order?.items || [])
  const draft = {
    service_charge_pct: type === 'dine_in' ? s.service_charge_pct : 0,
    packaging_charge: type !== 'dine_in' ? s.packaging_charge : 0,
    delivery_charge: 0,
    ...(order || {}),
    items: [...sentLines, ...cart.map(l => ({ ...l, status: 'active' }))],
  }
  const totals = computeTotals(draft, s)
  const unsentServer = sentLines.filter(l => l.status !== 'cancelled' && !l.kot_no)

  // ------------------------------------------------------------ cart
  async function toggleItem(item) {
    try {
      await api.post('/api/menu/items/toggle', { field: 'available', value: !item.available, item_ids: [item.id] })
      toast.ok(`${item.name} ${item.available ? 'OFF' : 'ON'}`)
      loadMenu()
    } catch (e) { toast.err(e) }
  }
  function addItem(item, opts) {
    if (toggleMode) return toggleItem(item)
    if (isOnline) return toast.err('Online order mein item add nahi hota')
    if (!item.available) return toast.err(`${item.name} abhi OFF hai`)
    if (!opts && ((item.variations || []).length || (item.addons || []).length)) return setPick({ item, variation: item.variations?.[0]?.name || null, addons: [], qty: 1, note: '' })
    const o = opts || { qty: 1, addons: [], note: '' }
    const v = (item.variations || []).find(x => x.name === o.variation) || (item.variations || [])[0]
    const ad = (item.addons || []).filter(a => (o.addons || []).includes(a.name))
    const unit = (v ? v.price : item.price) + ad.reduce((a, x) => a + x.price, 0)
    const key = [item.id, v?.name || '', ad.map(a => a.name).join(','), o.note || ''].join('|')
    setCart(c => {
      const ex = c.find(l => l.key === key)
      if (ex) return c.map(l => l.key === key ? { ...l, qty: l.qty + (o.qty || 1) } : l)
      return [...c, { key, item_id: item.id, name: item.name, veg: item.veg, variation: v?.name || null, addons: ad,
        qty: o.qty || 1, note: o.note || '', price: unit, tax_rate: item.gst_rate ?? s.default_gst, station: item.station }]
    })
  }
  const setQty = (key, qty) => setCart(c => qty <= 0 ? c.filter(l => l.key !== key) : c.map(l => l.key === key ? { ...l, qty } : l))
  const setNote = (key, note) => setCart(c => c.map(l => l.key === key ? { ...l, note } : l))

  async function pushCart(kot = true) {
    const body = cart.map(l => ({ item_id: l.item_id, variation: l.variation, addons: l.addons.map(a => a.name), qty: l.qty, note: l.note }))
    let r
    if (!order) {
      if (!body.length) throw new Error('Pehle item add karein')
      if (type === 'dine_in' && !tableId) { setModal('table'); throw new Error('Table chuniye') }
      const cust = customer.phone || customer.name ? customer : null
      try {
        r = await api.post('/api/orders', { type, table_id: type === 'dine_in' ? tableId : null, items: body, kot, customer: cust, pax: pax ? Number(pax) : null })
      } catch (e) {
        if (e.status === 409 && e.data && e.data.order_id) {
          const ex = await api.get('/api/orders/' + e.data.order_id)
          loadOrder(ex.order)
          throw new Error('Is table par pehle se order hai — wahi khola gaya. Items dobara add karein.')
        }
        throw e
      }
    } else if (body.length) {
      r = await api.post(`/api/orders/${order.id}/add-items`, { items: body, kot })
    } else if (kot && order.items.some(l => l.status !== 'cancelled' && !l.kot_no)) {
      r = await api.post(`/api/orders/${order.id}/kot`)
    } else return { order, kots: [] }
    setOrder(r.order); setCart([])
    kotsSent(r.kots)
    return r
  }
  function kotsSent(kots) {
    if (kots && kots.length) {
      window.dispatchEvent(new Event('rp-kots'))
      toast.ok('KOT ' + kots.map(k => `#${k.kot_no} (${k.station})`).join(', ') + ' kitchen bheja')
    }
  }
  const run = async (fn) => {
    if (busy) return
    setBusy(true)
    try { await fn() } catch (e) { toast.err(e) } finally { setBusy(false) }
  }

  const doKOT = () => run(async () => {
    if (!cart.length && !unsentServer.length) throw new Error('Koi naya item nahi hai')
    await pushCart(true)
    if (type === 'dine_in') { reset('dine_in'); nav('/tables') }
    else reset(type)
  })
  const doBill = () => run(async () => {
    let cur = order
    if (cart.length || !cur) cur = (await pushCart(true)).order
    const b = await api.post(`/api/orders/${cur.id}/bill`)
    kotsSent(b.kots)
    setOrder(b.order)
    await printBill(b.order, s)
    toast.ok(`Bill ${b.order.bill_no} print`)
  })
  const openSettle = () => run(async () => {
    if (cart.length || !order) await pushCart(true)
    setModal('settle')
  })
  const openDiscount = () => run(async () => {
    if (!order) await pushCart(false)
    else if (cart.length) await pushCart(true)
    setModal('discount')
  })
  const cancelOrder = () => run(async () => {
    const sent = order.items.some(l => l.kot_no && l.status !== 'cancelled')
    let reason = ''
    if (sent) {
      reason = await toast.confirm({ title: 'Order cancel', message: `${order.label} poora cancel karein? Kitchen ko cancel KOT jayega.`, input: true, options: s.cancel_reasons, placeholder: 'Reason', ok: 'Cancel order', danger: true })
      if (reason === null) return
    } else if (!(await toast.confirm({ title: 'Order hatayein?', message: 'Yeh order hata diya jayega.', ok: 'Haan', danger: true }))) return
    const r = await api.post(`/api/orders/${order.id}/cancel`, { reason })
    window.dispatchEvent(new Event('rp-kots'))
    toast.ok(`${r.order.label} cancel ho gaya`)
    reset(type)
    loadTables()
  })

  // keyboard: Enter in search adds the best match
  const onSearchKey = (e) => {
    if (e.key === 'Enter') {
      const code = q.trim().toUpperCase()
      const exact = menu.items.find(i => (i.short_code || '') === code) || items[0]
      if (exact) { addItem(exact); setQ('') }
    } else if (e.key === 'Escape') setQ('')
  }
  useEffect(() => {
    const h = (e) => { if (e.key === '/' && document.activeElement.tagName !== 'INPUT' && document.activeElement.tagName !== 'TEXTAREA') { e.preventDefault(); searchRef.current?.focus() } }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [])

  if (!menu) return <Loading />
  const freeTables = tables.tables.filter(t => !t.order)
  const lineCount = cart.length + sentLines.filter(l => l.status !== 'cancelled').length

  return (
    <div className="pos">
      <section className="pos-menu">
        <div className="pos-top">
          <input ref={searchRef} className="input search" placeholder="Item ka naam ya short code (press / ) — Enter se add" value={q}
            onChange={e => setQ(e.target.value)} onKeyDown={onSearchKey} />
          <button className={'btn' + (toggleMode ? ' warn' : '')} onClick={() => setToggleMode(!toggleMode)} title="Item ON/OFF karne ke liye">
            {toggleMode ? '✔ ON/OFF mode' : 'Item ON/OFF'}</button>
          <button className="btn" onClick={() => setModal('running')}>Running orders</button>
        </div>
        {toggleMode && <div className="note-bar">Item par click karke usko ON/OFF karein (stock khatam ho to OFF). Mode band karne ke liye button dabayein.</div>}
        <div className="cats">
          <button className={'cat' + (cat === 'all' ? ' on' : '')} onClick={() => setCat('all')}>All</button>
          {menu.categories.filter(c => c.active !== false).map(c => (
            <button key={c.id} className={'cat' + (cat === c.id ? ' on' : '')} onClick={() => setCat(c.id)}>{c.name}</button>
          ))}
        </div>
        <div className="items-grid">
          {items.map(i => (
            <button key={i.id} className={'item-card' + (!i.available ? ' off' : '') + (toggleMode ? ' tmode' : '')} onClick={() => addItem(i)}>
              <div className="ic-top"><VegDot veg={i.veg} />{i.short_code && <span className="code">{i.short_code}</span>}</div>
              <div className="ic-name">{i.name}</div>
              <div className="ic-price">{(i.variations || []).length ? i.variations.map(v => inr(v.price)).join(' / ') : inr(i.price)}</div>
              {!i.available && <span className="off-tag">OFF</span>}
            </button>
          ))}
          {!items.length && <Empty>Koi item nahi mila</Empty>}
        </div>
      </section>

      <section className={'pos-cart' + (cartOpen ? ' open' : '')}>
        <div className="cart-head">
          {!order ? (
            <div className="seg">{TYPES.map(([k, l]) => <button key={k} className={type === k ? 'on' : ''} onClick={() => { setType(k); if (k !== 'dine_in') setTableId('') }}>{l}</button>)}</div>
          ) : (
            <div className="order-title">
              <b>{order.label}</b>
              <Badge tone={order.status === 'billed' ? 'blue' : 'orange'}>{order.status === 'billed' ? 'Bill printed' : 'Running'}</Badge>
              {order.bill_no && <span className="muted">{order.bill_no}</span>}
              <span className="muted">· {minsAgo(order.created_at)}</span>
            </div>
          )}
          <div className="cart-meta">
            {type === 'dine_in' && !order && (
              <button className={'chip' + (tableId ? ' on' : ' warn')} onClick={() => { loadTables(); setModal('table') }}>{table ? `Table ${table.name}` : 'Table chuniye'}</button>
            )}
            {type === 'dine_in' && <input className="input xs" style={{ width: 70 }} placeholder="Pax" value={pax} inputMode="numeric"
              onChange={e => setPax(e.target.value.replace(/\D/g, ''))}
              onBlur={() => order && pax && api.patch(`/api/orders/${order.id}`, { pax: Number(pax) }).then(r => setOrder(r.order)).catch(() => {})} />}
            <button className="chip" onClick={() => setModal('customer')}>👤 {customer.name || customer.phone || 'Customer'}</button>
            {order && (
              <button className="chip" onClick={() => reset(type)} title="Naya order">＋ New</button>
            )}
          </div>
        </div>

        <div className="cart-lines">
          {!lineCount && <Empty icon="🛒">Menu se items add karein</Empty>}
          {sentLines.filter(l => l.status !== 'cancelled').map(l => (
            <div key={l.line_id} className="line sent">
              <div className="ln"><VegDot veg={l.veg} /> <b>{l.name}</b>{l.variation && <span className="muted"> ({l.variation})</span>}
                {l.addons?.length > 0 && <div className="muted sm">+ {l.addons.map(a => a.name).join(', ')}</div>}
                {l.note && <div className="muted sm">» {l.note}</div>}
              </div>
              <div className="lq">{num(l.qty)} × {num(l.price)}</div>
              <div className="la">{num(l.qty * l.price)}</div>
              <div className="lx">
                {l.kot_no ? <span className="kot-tag">KOT {l.kot_no}</span> : <span className="kot-tag pending">Not sent</span>}
                {!isOnline && order.status !== 'settled' && <button className="icon-btn" title="Cancel" onClick={() => setCancelLine(l)}>✕</button>}
              </div>
            </div>
          ))}
          {cart.map(l => (
            <div key={l.key} className="line new">
              <div className="ln"><VegDot veg={l.veg} /> <b>{l.name}</b>{l.variation && <span className="muted"> ({l.variation})</span>}
                {l.addons.length > 0 && <div className="muted sm">+ {l.addons.map(a => a.name).join(', ')}</div>}
                <input className="note-in" placeholder="Note (e.g. less spicy)" value={l.note} onChange={e => setNote(l.key, e.target.value)} />
              </div>
              <div className="qty">
                <button onClick={() => setQty(l.key, l.qty - 1)}>−</button>
                <span>{num(l.qty)}</span>
                <button onClick={() => setQty(l.key, l.qty + 1)}>+</button>
              </div>
              <div className="la">{num(l.qty * l.price)}</div>
              <div className="lx"><span className="kot-tag new">New</span></div>
            </div>
          ))}
          {sentLines.filter(l => l.status === 'cancelled').length > 0 && (
            <div className="muted sm cancelled-note">Cancelled: {sentLines.filter(l => l.status === 'cancelled').map(l => `${num(l.qty)}× ${l.name}`).join(', ')}</div>
          )}
        </div>

        <div className="cart-foot">
          <div className="tot">
            <div><span>Sub total</span><span>{money(totals.subtotal)}</span></div>
            {totals.discount > 0 && <div className="disc"><span>Discount{order?.discount?.type === 'percent' ? ` (${order.discount.value}%)` : ''}</span><span>−{money(totals.discount)}</span></div>}
            {totals.service_charge > 0 && <div><span>Service charge</span><span>{money(totals.service_charge)}</span></div>}
            {totals.packaging_charge > 0 && <div><span>Packaging</span><span>{money(totals.packaging_charge)}</span></div>}
            <div><span>GST (CGST+SGST)</span><span>{money(totals.tax)}</span></div>
            {totals.round_off !== 0 && <div className="muted"><span>Round off</span><span>{money(totals.round_off)}</span></div>}
            <div className="grand"><span>Total</span><span>{inr(totals.grand_total)}</span></div>
          </div>
          {isOnline ? (
            <div className="muted sm">Online order — status Swiggy/Zomato page se update karein.</div>
          ) : (
            <>
              <div className="act-row">
                {can(user, 'discount') && <button className="btn" disabled={busy || !lineCount} onClick={openDiscount}>% Discount</button>}
                {order && type === 'dine_in' && <button className="btn" disabled={busy} onClick={() => { loadTables(); setModal('move') }}>Shift / Merge</button>}
                {order && <button className="btn danger-o" disabled={busy} onClick={cancelOrder}>Cancel</button>}
              </div>
              <div className="act-main">
                <button className="btn kot" disabled={busy || (!cart.length && !unsentServer.length)} onClick={doKOT}>KOT</button>
                <button className="btn bill" disabled={busy || !lineCount} onClick={doBill}>Print Bill</button>
                {can(user, 'settle') && <button className="btn pay" disabled={busy || !lineCount} onClick={openSettle}>Pay {inr(totals.grand_total)}</button>}
              </div>
            </>
          )}
        </div>
      </section>
      <button className="cart-fab" onClick={() => setCartOpen(!cartOpen)}>{cartOpen ? '← Menu' : `🛒 ${lineCount} items · ${inr(totals.grand_total)}`}</button>

      {pick && <ItemOptions pick={pick} setPick={setPick} onAdd={(o) => { addItem(pick.item, o); setPick(null) }} />}
      {modal === 'table' && (
        <Modal title="Table chuniye" onClose={() => setModal(null)} width={720}>
          {tables.areas.map(a => (
            <div key={a.id} className="tsel-area">
              <h4>{a.name}</h4>
              <div className="tsel">
                {tables.tables.filter(t => t.area_id === a.id).map(t => (
                  <button key={t.id} className={'tbtn' + (t.order ? ' busy' : '') + (t.id === tableId ? ' on' : '')} onClick={async () => {
                    setModal(null)
                    if (t.order) loadOrder((await api.get('/api/orders/' + t.order.id)).order)
                    else setTableId(t.id)
                  }}>{t.name}{t.order && <small>{inr(t.order.amount)}</small>}</button>
                ))}
              </div>
            </div>
          ))}
        </Modal>
      )}
      {modal === 'customer' && <CustomerModal customer={customer} onClose={() => setModal(null)} onSave={async (c) => {
        setCustomer(c); setModal(null)
        if (order) { try { setOrder((await api.patch(`/api/orders/${order.id}`, { customer: c })).order) } catch (e) { toast.err(e) } }
      }} />}
      {modal === 'discount' && order && <DiscountModal order={order} reasons={s.discount_reasons} onClose={() => setModal(null)} onDone={(o) => { setOrder(o); setModal(null) }} />}
      {modal === 'running' && <RunningModal onClose={() => setModal(null)} onPick={(o) => { loadOrder(o); setModal(null) }} />}
      {modal === 'move' && order && (
        <Modal title={`${order.label} — Shift / Merge`} onClose={() => setModal(null)} width={640}>
          <h4>Khali table par shift karein</h4>
          <div className="tsel">{freeTables.map(t => <button key={t.id} className="tbtn" onClick={() => run(async () => {
            const r = await api.post(`/api/orders/${order.id}/move-table`, { table_id: t.id })
            setOrder(r.order); setTableId(t.id); setModal(null); toast.ok(`Table ${t.name} par shift ho gaya`); loadTables()
          })}>{t.name}</button>)}</div>
          <h4>Doosri running table mein merge karein</h4>
          <div className="tsel">{tables.tables.filter(t => t.order && t.order.id !== order.id).map(t => <button key={t.id} className="tbtn busy" onClick={() => run(async () => {
            const r = await api.post(`/api/orders/${order.id}/merge`, { target_order_id: t.order.id })
            loadOrder(r.order); setModal(null); toast.ok(`Table ${t.name} mein merge ho gaya`); loadTables()
          })}>{t.name}<small>{inr(t.order.amount)}</small></button>)}</div>
        </Modal>
      )}
      {cancelLine && <CancelLineModal line={cancelLine} reasons={s.cancel_reasons} onClose={() => setCancelLine(null)} onSubmit={(qty, reason) => run(async () => {
        const r = await api.post(`/api/orders/${order.id}/cancel-item`, { line_id: cancelLine.line_id, qty, reason })
        setOrder(r.order); kotsSent(r.kots); setCancelLine(null)
      })} />}
      {modal === 'settle' && order && <SettleModal order={order} settings={s} onClose={() => setModal(null)} onDone={(o) => {
        setModal(null); setDone(o); reset(type); loadTables()
      }} />}
      {done && <DoneModal order={done} settings={s} onClose={() => { setDone(null); if (done.type === 'dine_in') nav('/tables') }} />}
    </div>
  )
}

function ItemOptions({ pick, setPick, onAdd }) {
  const { item } = pick
  const v = (item.variations || []).find(x => x.name === pick.variation)
  const unit = (v ? v.price : item.price) + (item.addons || []).filter(a => pick.addons.includes(a.name)).reduce((a, x) => a + x.price, 0)
  return (
    <Modal title={item.name} onClose={() => setPick(null)} width={460} footer={<>
      <div className="qty big">
        <button onClick={() => setPick({ ...pick, qty: Math.max(1, pick.qty - 1) })}>−</button><span>{pick.qty}</span>
        <button onClick={() => setPick({ ...pick, qty: pick.qty + 1 })}>+</button>
      </div>
      <button className="btn primary" onClick={() => onAdd(pick)}>Add · {inr(unit * pick.qty)}</button></>}>
      {(item.variations || []).length > 0 && <>
        <div className="fl">Size / Variation</div>
        <div className="opt-list">{item.variations.map(x => (
          <button key={x.name} className={'opt' + (pick.variation === x.name ? ' on' : '')} onClick={() => setPick({ ...pick, variation: x.name })}>
            <span>{x.name}</span><b>{inr(x.price)}</b></button>))}</div>
      </>}
      {(item.addons || []).length > 0 && <>
        <div className="fl" style={{ marginTop: 12 }}>Add-ons</div>
        <div className="opt-list">{item.addons.map(a => {
          const on = pick.addons.includes(a.name)
          return <button key={a.name} className={'opt' + (on ? ' on' : '')} onClick={() => setPick({ ...pick, addons: on ? pick.addons.filter(x => x !== a.name) : [...pick.addons, a.name] })}>
            <span>{on ? '☑' : '☐'} {a.name}</span><b>+{inr(a.price)}</b></button>
        })}</div>
      </>}
      <Field label="Note for kitchen"><input className="input" value={pick.note} onChange={e => setPick({ ...pick, note: e.target.value })} placeholder="e.g. less spicy, no onion" /></Field>
    </Modal>
  )
}

function CustomerModal({ customer, onClose, onSave }) {
  const [c, setC] = useState({ phone: '', name: '', address: '', ...customer })
  const [info, setInfo] = useState(null)
  useEffect(() => {
    const p = (c.phone || '').replace(/\D/g, '')
    if (p.length < 10) { setInfo(null); return }
    const t = setTimeout(async () => {
      try {
        const r = await api.get('/api/customers', { q: p })
        const m = r.find(x => x.phone === p)
        setInfo(m || 'new')
        if (m && !c.name) setC(x => ({ ...x, name: m.name || '', address: x.address || m.address || '' }))
      } catch { /* ignore */ }
    }, 300)
    return () => clearTimeout(t)
  }, [c.phone]) // eslint-disable-line
  return (
    <Modal title="Customer details" onClose={onClose} width={420} footer={<>
      <button className="btn" onClick={onClose}>Cancel</button>
      <button className="btn primary" onClick={() => onSave({ ...c, phone: (c.phone || '').replace(/\D/g, '') })}>Save</button></>}>
      <Field label="Mobile number"><input className="input" inputMode="tel" autoFocus value={c.phone} onChange={e => setC({ ...c, phone: e.target.value })} /></Field>
      {info && info !== 'new' && <div className="cust-info">🎁 Points: <b>{num(info.points, 0)}</b> · Visits: {info.visits} · Spent: {inr(info.total_spent)}{info.due > 0 && <> · <span className="red">Due: {inr(info.due)}</span></>}</div>}
      {info === 'new' && <div className="muted sm">Naya customer</div>}
      <Field label="Name"><input className="input" value={c.name} onChange={e => setC({ ...c, name: e.target.value })} /></Field>
      <Field label="Address (delivery)"><input className="input" value={c.address} onChange={e => setC({ ...c, address: e.target.value })} /></Field>
    </Modal>
  )
}

function DiscountModal({ order, reasons, onClose, onDone }) {
  const [d, setD] = useState({ type: order.discount?.type || 'percent', value: order.discount?.value || '', reason: order.discount?.reason || '' })
  const toast = useToast()
  const save = async (remove) => {
    try {
      const r = await api.patch(`/api/orders/${order.id}`, remove ? { remove_discount: true } : { discount: { ...d, value: Number(d.value) } })
      onDone(r.order)
    } catch (e) { toast.err(e) }
  }
  return (
    <Modal title="Discount" onClose={onClose} width={420} footer={<>
      {order.discount && <button className="btn danger-o" onClick={() => save(true)}>Hatayein</button>}
      <button className="btn" onClick={onClose}>Cancel</button>
      <button className="btn primary" disabled={!d.value} onClick={() => save(false)}>Apply</button></>}>
      <div className="seg">{[['percent', '% Percent'], ['flat', '₹ Flat']].map(([k, l]) => <button key={k} className={d.type === k ? 'on' : ''} onClick={() => setD({ ...d, type: k })}>{l}</button>)}</div>
      <div className="chips" style={{ margin: '10px 0' }}>{(d.type === 'percent' ? [5, 10, 15, 20] : [50, 100, 200]).map(v =>
        <button key={v} className={'chip' + (Number(d.value) === v ? ' on' : '')} onClick={() => setD({ ...d, value: v })}>{d.type === 'percent' ? v + '%' : '₹' + v}</button>)}</div>
      <Field label="Value"><input className="input" inputMode="decimal" value={d.value} onChange={e => setD({ ...d, value: e.target.value })} /></Field>
      <Field label="Reason">
        <select className="input" value={d.reason} onChange={e => setD({ ...d, reason: e.target.value })}>
          <option value="">— chuniye —</option>{(reasons || []).map(r => <option key={r}>{r}</option>)}
        </select>
      </Field>
    </Modal>
  )
}

function CancelLineModal({ line, reasons, onClose, onSubmit }) {
  const [qty, setQty] = useState(line.qty)
  const [reason, setReason] = useState('')
  return (
    <Modal title={`Cancel: ${line.name}`} onClose={onClose} width={420} footer={<>
      <button className="btn" onClick={onClose}>Back</button>
      <button className="btn danger" disabled={line.kot_no && !reason} onClick={() => onSubmit(qty, reason)}>Cancel item</button></>}>
      {line.qty > 1 && <Field label={`Kitni quantity cancel karni hai (max ${num(line.qty)})`}>
        <div className="qty big"><button onClick={() => setQty(Math.max(1, qty - 1))}>−</button><span>{num(qty)}</span><button onClick={() => setQty(Math.min(line.qty, qty + 1))}>+</button></div>
      </Field>}
      {line.kot_no ? <>
        <div className="muted sm">KOT ho chuka hai — kitchen ko cancel KOT jayega aur report mein dikhega.</div>
        <div className="chips" style={{ margin: '10px 0' }}>{(reasons || []).map(r => <button key={r} className={'chip' + (reason === r ? ' on' : '')} onClick={() => setReason(r)}>{r}</button>)}</div>
        <input className="input" placeholder="Reason" value={reason} onChange={e => setReason(e.target.value)} />
      </> : <div className="muted">Yeh item abhi kitchen nahi gaya.</div>}
    </Modal>
  )
}

function RunningModal({ onClose, onPick }) {
  const [list, setList] = useState(null)
  useEffect(() => { api.get('/api/orders', { status: 'open,billed', type: 'takeaway,delivery,dine_in' }).then(setList).catch(() => setList([])) }, [])
  return (
    <Modal title="Running orders" onClose={onClose} width={560}>
      {!list ? <Loading /> : !list.length ? <Empty>Koi running order nahi</Empty> : (
        <div className="list">{list.map(o => (
          <button key={o.id} className="list-row" onClick={() => onPick(o)}>
            <b>{o.label}</b><span className="muted">{minsAgo(o.created_at)} · {o.totals.item_count} items</span>
            <Badge tone={o.status === 'billed' ? 'blue' : 'orange'}>{o.status === 'billed' ? 'Billed' : 'Running'}</Badge>
            <b>{inr(o.totals.grand_total)}</b>
          </button>))}</div>
      )}
    </Modal>
  )
}

export function SettleModal({ order, settings: s, onClose, onDone }) {
  const toast = useToast()
  const total = order.totals.grand_total
  const modes = [...(s.payment_modes || ['Cash', 'Card', 'UPI', 'Due'])]
  const [mode, setMode] = useState('Cash')
  const [split, setSplit] = useState([{ mode: 'Cash', amount: '' }, { mode: 'UPI', amount: '' }])
  const [received, setReceived] = useState('')
  const [cust, setCust] = useState({ phone: '', name: '', ...(order.customer || {}) })
  const [info, setInfo] = useState(null)
  const [printIt, setPrintIt] = useState(true)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const p = (cust.phone || '').replace(/\D/g, '')
    if (p.length < 10) { setInfo(null); return }
    api.get('/api/customers', { q: p }).then(r => setInfo(r.find(x => x.phone === p) || null)).catch(() => {})
  }, [cust.phone])
  const points = Math.floor(info?.points || 0)
  const allModes = points > 0 ? [...modes, 'Points'] : modes
  const splitSum = split.reduce((a, x) => a + Number(x.amount || 0), 0)
  const change = mode === 'Cash' && Number(received) > total ? Number(received) - total : 0
  const submit = async () => {
    let payments
    if (mode === 'Split') payments = split.filter(x => Number(x.amount) > 0).map(x => ({ mode: x.mode, amount: Number(x.amount) }))
    else if (mode === 'Cash') payments = [{ mode: 'Cash', amount: Math.max(total, Number(received || total)) }]
    else if (mode === 'Points') payments = [{ mode: 'Points', amount: Math.min(points, total) }, ...(total > points ? [{ mode: 'Cash', amount: total - points }] : [])]
    else payments = [{ mode, amount: total }]
    setBusy(true)
    try {
      const c = { ...cust, phone: (cust.phone || '').replace(/\D/g, '') }
      const r = await api.post(`/api/orders/${order.id}/settle`, { payments, customer: c.phone || c.name ? c : null })
      if (r.kots?.length) window.dispatchEvent(new Event('rp-kots'))
      if (printIt) await printBill(r.order, s)
      onDone(r.order)
    } catch (e) { toast.err(e) } finally { setBusy(false) }
  }
  return (
    <Modal title={`Payment — ${order.label}`} onClose={onClose} width={520} footer={<>
      <label className="chk"><input type="checkbox" checked={printIt} onChange={e => setPrintIt(e.target.checked)} /> Bill print karein</label>
      <button className="btn" onClick={onClose}>Back</button>
      <button className="btn pay" disabled={busy || (mode === 'Split' && splitSum + 0.01 < total)} onClick={submit}>{busy ? '…' : `Settle ${inr(total)}`}</button></>}>
      <div className="pay-total">{inr(total)}</div>
      <div className="pay-modes">{[...allModes, 'Split'].map(m => <button key={m} className={'pm' + (mode === m ? ' on' : '')} onClick={() => setMode(m)}>{m === 'Due' ? 'Due (Udhaar)' : m === 'Points' ? `Points (${points})` : m}</button>)}</div>
      {mode === 'Cash' && <>
        <Field label="Customer ne diya (₹)"><input className="input lg" inputMode="decimal" autoFocus value={received} placeholder={String(total)} onChange={e => setReceived(e.target.value)} /></Field>
        <div className="chips">{[total, ...[100, 200, 500, 1000, 2000].filter(v => v > total).slice(0, 3)].map(v => <button key={v} className="chip" onClick={() => setReceived(String(v))}>{inr(v)}</button>)}</div>
        {change > 0 && <div className="change">Wapas dena hai: <b>{inr(change)}</b></div>}
      </>}
      {mode === 'Split' && <div className="split">
        {split.map((x, i) => <div key={i} className="split-row">
          <select className="input" value={x.mode} onChange={e => setSplit(split.map((y, j) => j === i ? { ...y, mode: e.target.value } : y))}>{allModes.map(m => <option key={m}>{m}</option>)}</select>
          <input className="input" inputMode="decimal" placeholder="Amount" value={x.amount} onChange={e => setSplit(split.map((y, j) => j === i ? { ...y, amount: e.target.value } : y))} />
          <button className="btn sm" onClick={() => setSplit(split.map((y, j) => j === i ? { ...y, amount: String(Math.max(0, total - splitSum + Number(y.amount || 0))) } : y))}>Baaki</button>
        </div>)}
        <button className="btn sm" onClick={() => setSplit([...split, { mode: 'Card', amount: '' }])}>+ Mode</button>
        <div className={splitSum + 0.01 < total ? 'red' : 'green'}>Mila: {inr(splitSum)} / {inr(total)} {splitSum + 0.01 < total && `(baaki ${inr(total - splitSum)})`}</div>
      </div>}
      {mode === 'Points' && <div className="muted">1 point = ₹1. {points >= total ? 'Poora bill points se.' : `${points} points + ${inr(total - points)} cash.`}</div>}
      <div className="cust-box">
        <div className="fl">Customer (loyalty points / due ke liye)</div>
        <div className="row2">
          <input className="input" inputMode="tel" placeholder="Mobile" value={cust.phone || ''} onChange={e => setCust({ ...cust, phone: e.target.value })} />
          <input className="input" placeholder="Name" value={cust.name || ''} onChange={e => setCust({ ...cust, name: e.target.value })} />
        </div>
        {info && <div className="cust-info">🎁 {num(info.points, 0)} points · {info.visits} visits{info.due > 0 && <span className="red"> · Due {inr(info.due)}</span>}</div>}
        {s.loyalty_enabled && <div className="muted sm">Is bill par ~{Math.floor(total * (s.loyalty_earn_pct || 0) / 100)} points milenge</div>}
      </div>
    </Modal>
  )
}

export function DoneModal({ order, settings: s, onClose }) {
  const phone = (order.customer || {}).phone
  return (
    <Modal title="Bill settle ho gaya ✅" onClose={onClose} width={420} footer={<>
      <button className="btn" onClick={() => printBill(order, s)}>🖨 Print again</button>
      {phone && <a className="btn wa" href={waLink(phone, billText(order, s))} target="_blank" rel="noreferrer">WhatsApp e-bill</a>}
      <button className="btn primary" onClick={onClose}>Naya order</button></>}>
      <div className="done">
        <div className="pay-total">{inr(order.totals.grand_total)}</div>
        <div>Bill <b>{order.bill_no}</b> · {order.label}</div>
        <div className="muted">{(order.payments || []).map(p => `${p.mode} ${inr(p.amount)}`).join(' + ')}</div>
        {order.change > 0 && <div className="change">Change wapas: <b>{inr(order.change)}</b></div>}
        {order.loyalty?.earned > 0 && <div className="green">🎁 {order.loyalty.earned} loyalty points mile</div>}
      </div>
    </Modal>
  )
}
