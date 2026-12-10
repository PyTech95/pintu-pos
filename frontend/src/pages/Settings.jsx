import { useState } from 'react'
import { api } from '../api'
import { Badge, Field, Loading, Modal, Tabs, Toggle, useApp, useLoad, useToast } from '../components/ui'
import { fmtDT } from '../utils'

function Tags({ value = [], onChange, placeholder }) {
  const [t, setT] = useState('')
  const add = () => { const v = t.trim(); if (v && !value.includes(v)) onChange([...value, v]); setT('') }
  return (
    <div className="tags">
      {value.map(v => <span key={v} className="chip on">{v} <button className="icon-btn" onClick={() => onChange(value.filter(x => x !== v))}>✕</button></span>)}
      <input className="input sm" value={t} placeholder={placeholder || 'Add + Enter'} onChange={e => setT(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); add() } }} onBlur={add} />
    </div>
  )
}

export default function SettingsPage() {
  const { user, settings, reloadSettings, reloadUser } = useApp()
  const toast = useToast()
  const [tab, setTab] = useState('restaurant')
  const [f, setF] = useState(settings)
  const [dirty, setDirty] = useState(false)
  const set = (k, v) => { setF({ ...f, [k]: v }); setDirty(true) }
  const setOnline = (p, k, v) => { setF({ ...f, online: { ...f.online, [p]: { ...f.online[p], [k]: v } } }); setDirty(true) }
  const save = async () => {
    try { const r = await api.put('/api/settings', f); setF(r); setDirty(false); await reloadSettings(); toast.ok('Settings save ho gayi') } catch (e) { toast.err(e) }
  }
  const tabs = [['restaurant', 'Restaurant & Bill'], ['billing', 'Tax & Billing'], ['printing', 'Printing & KOT'], ['online', 'Swiggy / Zomato'], ['other', 'Inventory & CRM'],
    ...(user.role === 'admin' ? [['outlets', 'Outlets (branches)']] : [])].map(([key, label]) => ({ key, label }))
  const num = (k) => <input className="input" inputMode="decimal" value={f[k] ?? ''} onChange={e => set(k, e.target.value)} />
  const txt = (k, ph) => <input className="input" value={f[k] ?? ''} placeholder={ph} onChange={e => set(k, e.target.value)} />
  const apiBase = (import.meta.env.VITE_API_URL || window.location.origin).replace(/\/$/, '')
  const webhook = (p) => `${apiBase}/api/online/webhook/${user.outlet_id}/${p}?key=${f.webhook_secret}`
  return (
    <div>
      <div className="page-h"><h2>Settings</h2><span className="muted">Outlet: <b>{settings.restaurant_name}</b></span><div className="grow" />
        {tab !== 'outlets' && <button className="btn primary" disabled={!dirty} onClick={save}>{dirty ? 'Save changes' : 'Saved'}</button>}</div>
      <Tabs value={tab} onChange={setTab} tabs={tabs} />
      {tab === 'restaurant' && <div className="card pad"><div className="form-grid">
        <Field label="Restaurant / outlet naam" className="span2">{txt('restaurant_name')}</Field>
        <Field label="Address" className="span2">{txt('address')}</Field>
        <Field label="Phone">{txt('phone')}</Field><Field label="Email">{txt('email')}</Field>
        <Field label="GSTIN">{txt('gstin')}</Field><Field label="FSSAI license no">{txt('fssai')}</Field>
        <Field label="Bill number prefix" hint="Har outlet ka alag rakhein, e.g. SG29-">{txt('bill_prefix')}</Field>
        <Field label="Bill footer" className="span2">{txt('bill_footer', 'Thank you! Visit again.')}</Field>
      </div></div>}
      {tab === 'billing' && <div className="card pad"><div className="form-grid">
        <Field label="Default GST %" hint="Restaurant: aam taur par 5%">{num('default_gst')}</Field>
        <Field label="Service charge % (dine-in)" hint="0 = band">{num('service_charge_pct')}</Field>
        <Field label="Packaging charge ₹ (takeaway/delivery)">{num('packaging_charge')}</Field>
        <Field label="Business day kab khatam ho (hour)" hint="4 = raat 4 baje tak ka bill usi din mein">{num('day_start_hour')}</Field>
        <div className="field span2"><Toggle on={f.prices_include_tax} onChange={v => set('prices_include_tax', v)} label="Menu price mein GST shamil hai (inclusive)" />
          <Toggle on={f.round_off} onChange={v => set('round_off', v)} label="Bill ko poore rupaye mein round off karein" /></div>
        <Field label="Payment modes" className="span2"><Tags value={f.payment_modes} onChange={v => set('payment_modes', v)} /></Field>
        <Field label="Discount reasons" className="span2"><Tags value={f.discount_reasons} onChange={v => set('discount_reasons', v)} /></Field>
        <Field label="Cancel reasons" className="span2"><Tags value={f.cancel_reasons} onChange={v => set('cancel_reasons', v)} /></Field>
        <Field label="Cash shortage alert (₹)" hint="Day-close par itna ya zyada kam ho to alert">{num('cash_short_alert')}</Field>
      </div></div>}
      {tab === 'printing' && <div className="card pad"><div className="form-grid">
        <Field label="Printer paper"><select className="input" value={f.paper_width} onChange={e => set('paper_width', e.target.value)}><option value="80">80 mm (3 inch)</option><option value="58">58 mm (2 inch)</option></select></Field>
        <Field label="KOT copies">{num('kot_copies')}</Field>
        <div className="field span2">
          <Toggle on={f.auto_print_kot} onChange={v => set('auto_print_kot', v)} label="KOT automatic print karein" />
          <Toggle on={f.kot_on_bill} onChange={v => set('kot_on_bill', v)} label="Bill/Pay dabane par bache items ka KOT apne aap jaye" />
        </div>
        <Field label="Kitchen stations (har station ka alag KOT)" className="span2" hint="e.g. Kitchen, Tandoor, Bar, Chinese — category/item ko station assign karein"><Tags value={f.stations} onChange={v => set('stations', v)} /></Field>
        <Field label="UPI ID (bill par QR ke liye)" hint="e.g. yourname@okhdfcbank">{txt('upi_id')}</Field>
        <Field label="UPI naam">{txt('upi_name')}</Field>
        <div className="field span2"><Toggle on={f.show_qr_on_bill} onChange={v => set('show_qr_on_bill', v)} label="Bill par UPI QR (amount ke saath) print karein" /></div>
      </div>
        <div className="help">
          <b>Automatic printing kaise set karein</b>
          <ol>
            <li>Thermal printer ko counter/kitchen PC par install karke usko <b>default printer</b> banayein.</li>
            <li>Chrome shortcut mein <code>--kiosk-printing</code> jodein (Properties → Target ke end mein). Isse print dialog nahi aata, seedha print hota hai.</li>
            <li>Us PC par login karke <b>Kitchen / KOT</b> page par "Is device se KOT auto-print" ON karein aur stations chunein. Captain mobile se order daalega to KOT yahin apne aap print hoga.</li>
            <li>Bar ka printer alag PC/tablet par ho to us device par sirf "Bar" station chunein.</li>
          </ol>
        </div>
      </div>}
      {tab === 'online' && <OnlineSettings f={f} setOnline={setOnline} webhook={webhook} />}
      {tab === 'other' && <div className="card pad"><div className="form-grid">
        <div className="field span2"><Toggle on={f.auto_off_on_stockout} onChange={v => set('auto_off_on_stockout', v)} label="Raw material khatam hone par us recipe wale items apne aap OFF (POS + Swiggy/Zomato)" /></div>
        <div className="field span2"><Toggle on={f.loyalty_enabled} onChange={v => set('loyalty_enabled', v)} label="Loyalty points chalu" /></div>
        <Field label="Har bill par points (% of bill)" hint="5 = ₹1000 ke bill par 50 points (1 point = ₹1)">{num('loyalty_earn_pct')}</Field>
        <Field label="Expense categories" className="span2"><Tags value={f.expense_categories} onChange={v => set('expense_categories', v)} /></Field>
      </div></div>}
      {tab === 'outlets' && <Outlets user={user} reloadUser={reloadUser} />}
    </div>
  )
}

function OnlineSettings({ f, setOnline, webhook }) {
  const toast = useToast()
  const { data: logs } = useLoad(() => api.get('/api/online/logs', { limit: 30 }), [])
  return (
    <>
      <div className="grid-2">
        {['swiggy', 'zomato'].map(p => {
          const c = f.online[p]
          return (
            <div key={p} className={'card pad plat-card ' + p}>
              <h3 style={{ marginTop: 0 }}>{p === 'swiggy' ? 'Swiggy' : 'Zomato'}</h3>
              <Toggle on={c.enabled} onChange={v => setOnline(p, 'enabled', v)} label="Integration chalu" />
              <Toggle on={c.auto_accept} onChange={v => setOnline(p, 'auto_accept', v)} label="Order auto-accept (KOT turant)" />
              <div className="form-grid">
                <Field label="Commission %"><input className="input" inputMode="decimal" value={c.commission_pct} onChange={e => setOnline(p, 'commission_pct', Number(e.target.value) || 0)} /></Field>
                <Field label="Default prep time (min)"><input className="input" inputMode="numeric" value={c.default_prep_time} onChange={e => setOnline(p, 'default_prep_time', Number(e.target.value) || 0)} /></Field>
              </div>
              <Field label="Incoming webhook URL (aggregator ko dein)">
                <div className="copy-row"><input className="input sm" readOnly value={webhook(p)} /><button className="btn sm" onClick={() => { navigator.clipboard?.writeText(webhook(p)); toast.ok('Copy ho gaya') }}>Copy</button></div>
              </Field>
              <Field label="Outbound URL (status / menu / item on-off bhejne ke liye)" hint="Integration partner ka endpoint — khali = sirf log hoga"><input className="input" value={c.outbound_url || ''} onChange={e => setOnline(p, 'outbound_url', e.target.value)} /></Field>
              <Field label="Outbound secret"><input className="input" value={c.outbound_secret || ''} onChange={e => setOnline(p, 'outbound_secret', e.target.value)} /></Field>
            </div>
          )
        })}
      </div>
      <div className="help">
        <b>Live Swiggy/Zomato connection kaise hoga</b>
        <p>Swiggy aur Zomato apna order API sirf approved POS partners ya integration middleware (jaise UrbanPiper) ko dete hain. Restaurant ka account in middleware mein connect karke unhe upar wala <b>webhook URL</b> dein — naye orders yahan apne aap aayenge, aur Accept / Ready / item ON-OFF / store open-close <b>outbound URL</b> par wapas jayenge. Payload format README mein diya hai. Jab tak connection nahi hota, "Swiggy / Zomato" page par <b>Test order</b> button se staff training ho sakti hai.</p>
      </div>
      <div className="card"><div className="pad"><b>Integration log</b> <span className="muted sm">(last 30)</span></div>
        <table className="tbl compact"><thead><tr><th>Time</th><th>Platform</th><th>Direction</th><th>Event</th><th>Status</th></tr></thead>
          <tbody>{(logs || []).map(l => <tr key={l.id}><td>{fmtDT(l.created_at)}</td><td>{l.platform}</td><td>{l.direction === 'in' ? '⬇ in' : '⬆ out'}</td><td>{l.event}</td>
            <td><Badge tone={l.status === 'sent' || l.status === 'received' ? 'green' : l.status === 'failed' ? 'red' : ''}>{l.status}</Badge></td></tr>)}</tbody></table></div>
    </>
  )
}

function Outlets({ user, reloadUser }) {
  const toast = useToast()
  const { data, loading, reload } = useLoad(() => api.get('/api/outlets'), [])
  const [edit, setEdit] = useState(null)
  if (loading && !data) return <Loading />
  const save = async () => {
    try {
      if (edit.id) await api.put('/api/outlets/' + edit.id, { name: edit.name, code: edit.code || '', address: edit.address || '', phone: edit.phone || '', active: edit.active !== false, sort: edit.sort || 0 })
      else await api.post('/api/outlets', { name: edit.name, address: edit.address || '', phone: edit.phone || '', copy_from: edit.copy_from || null, copy_what: edit.copy_what || [] })
      toast.ok('Outlet save'); setEdit(null); reload(true); reloadUser()
    } catch (e) { toast.err(e) }
  }
  const COPY = [['menu', 'Menu + recipes'], ['tables', 'Tables & areas'], ['materials', 'Raw materials (stock 0)'], ['settings', 'Tax / printing settings']]
  return (
    <>
      <div className="note-bar">Ek hi software mein client ke saare restaurants/branches. Har outlet ka menu, price, tables, stock, bills aur staff alag; Owner upar se outlet badal sakta hai aur Reports mein "Sabhi outlets" dekh sakta hai.</div>
      <div className="toolbar"><div className="grow" /><button className="btn primary" onClick={() => setEdit({ name: '', address: '', phone: '', copy_from: user.outlet_id, copy_what: ['menu', 'tables', 'materials', 'settings'] })}>+ Naya outlet</button></div>
      <div className="card"><table className="tbl"><thead><tr><th>Outlet</th><th>Address</th><th>Status</th><th /></tr></thead>
        <tbody>{data.map(o => <tr key={o.id}><td><b>{o.name}</b>{o.id === user.outlet_id && <Badge tone="blue">current</Badge>}</td><td className="sm">{o.address}</td>
          <td>{o.active ? <Badge tone="green">Active</Badge> : <Badge>Band</Badge>}</td><td><button className="btn sm" onClick={() => setEdit(o)}>Edit</button></td></tr>)}</tbody></table></div>
      {edit && <Modal title={edit.id ? 'Outlet edit' : 'Naya outlet'} onClose={() => setEdit(null)} width={520} footer={<><button className="btn" onClick={() => setEdit(null)}>Cancel</button><button className="btn primary" disabled={!edit.name} onClick={save}>Save</button></>}>
        <Field label="Outlet naam"><input className="input" autoFocus value={edit.name} onChange={e => setEdit({ ...edit, name: e.target.value })} /></Field>
        <Field label="Address"><input className="input" value={edit.address || ''} onChange={e => setEdit({ ...edit, address: e.target.value })} /></Field>
        <Field label="Phone"><input className="input" value={edit.phone || ''} onChange={e => setEdit({ ...edit, phone: e.target.value })} /></Field>
        {edit.id ? <Toggle on={edit.active !== false} onChange={v => setEdit({ ...edit, active: v })} label="Active" /> : <>
          <Field label="Kis outlet se copy karein"><select className="input" value={edit.copy_from || ''} onChange={e => setEdit({ ...edit, copy_from: e.target.value })}><option value="">Kuch copy na karein (khali)</option>{data.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}</select></Field>
          {edit.copy_from && <div className="perm-grid">{COPY.map(([k, l]) => <label key={k} className="chk"><input type="checkbox" checked={edit.copy_what.includes(k)} onChange={e => setEdit({ ...edit, copy_what: e.target.checked ? [...edit.copy_what, k] : edit.copy_what.filter(x => x !== k) })} /> {l}</label>)}</div>}
        </>}
      </Modal>}
    </>
  )
}
