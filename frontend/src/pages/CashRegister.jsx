import { useState } from 'react'
import { api } from '../api'
import { Badge, Empty, Field, Loading, Modal, useApp, useLoad, useToast } from '../components/ui'
import { printReportHTML } from '../print'
import { can, fmtDate, fmtTime, inr, money } from '../utils'

export default function CashRegister() {
  const { user, settings: s } = useApp()
  const toast = useToast()
  const { data, loading, reload } = useLoad(() => api.get('/api/cash/today'), [], 15000)
  const { data: hist, reload: reloadHist } = useLoad(() => can(user, 'reports') ? api.get('/api/cash/history') : Promise.resolve([]), [])
  const [entry, setEntry] = useState(null)
  const [opening, setOpening] = useState('')
  const [counted, setCounted] = useState('')
  const [note, setNote] = useState('')
  const [notes, setNotes] = useState({})
  if (loading && !data) return <Loading />
  const sess = data.session
  const c = data.calc
  const closed = sess && sess.status === 'closed'
  const DENOM = [2000, 500, 200, 100, 50, 20, 10, 5, 2, 1]
  const noteTotal = DENOM.reduce((a, d) => a + d * Number(notes[d] || 0), 0)
  const diff = closed ? sess.difference : (counted === '' ? null : Number(counted) - c.expected_cash)
  const act = async (fn, msg) => { try { await fn(); toast.ok(msg); reload(true); reloadHist(true) } catch (e) { toast.err(e) } }
  const printClose = () => printReportHTML(`Day close — ${fmtDate(data.date)}`, `<table>
    ${[['Opening cash', c.opening_cash], ['Cash sales', c.cash_sales], ['Due collected (cash)', c.due_collected_cash], ['Cash in', c.cash_in],
      ['Cash out', -c.cash_out], ['Cash expenses', -c.cash_expenses], ['Cash purchases', -c.cash_purchases]].map(([l, v]) => `<tr><td>${l}</td><td class="r">${money(v)}</td></tr>`).join('')}
    <tr class="b"><td>Expected cash</td><td class="r">${money(c.expected_cash)}</td></tr>
    ${closed ? `<tr class="b"><td>Counted cash</td><td class="r">${money(sess.counted_cash)}</td></tr><tr class="b"><td>Difference</td><td class="r">${money(sess.difference)}</td></tr>` : ''}
    </table><hr><table>${c.by_mode.map(m => `<tr><td>${m.mode}</td><td class="r">${money(m.amount)}</td></tr>`).join('')}
    <tr class="b"><td>Total sales (${c.orders} bills)</td><td class="r">${money(c.total_sales)}</td></tr></table>
    <hr><div class="sm">Closed by: ${closed ? sess.closed_by + ' ' + fmtTime(sess.closed_at) : '-'}</div>`, s)

  return (
    <div>
      <div className="page-h"><h2>Day End / Cash register</h2><span className="muted">Business date: <b>{fmtDate(data.date)}</b></span><div className="grow" />
        <button className="btn" onClick={printClose}>🖨 Print day report</button></div>
      {!sess && (
        <div className="card pad open-reg">
          <h3>Aaj ka register open karein</h3>
          <p className="muted">Galle (drawer) mein shuru mein kitna cash hai? Din ke end mein system batayega kitna cash hona chahiye.</p>
          <div className="row2"><input className="input lg" inputMode="decimal" placeholder="Opening cash ₹" value={opening} onChange={e => setOpening(e.target.value)} />
            <button className="btn primary lg" onClick={() => act(() => api.post('/api/cash/open', { opening_cash: Number(opening || 0) }), 'Register open')}>Open register</button></div>
        </div>
      )}
      <div className="two-col">
        <div className="card pad">
          <h4 style={{ marginTop: 0 }}>Cash ka hisaab {closed && <Badge tone="green">Closed</Badge>}</h4>
          <div className="ledger-sum">
            <div><span>Opening cash</span><span>{money(c.opening_cash)}</span></div>
            <div><span>+ Cash sales</span><span>{money(c.cash_sales)}</span></div>
            <div><span>+ Due collected (cash)</span><span>{money(c.due_collected_cash)}</span></div>
            <div><span>+ Cash in</span><span>{money(c.cash_in)}</span></div>
            <div className="red"><span>− Cash out</span><span>{money(c.cash_out)}</span></div>
            <div className="red"><span>− Cash expenses</span><span>{money(c.cash_expenses)}</span></div>
            <div className="red"><span>− Vendor ko cash payment</span><span>{money(c.cash_purchases)}</span></div>
            <div className="grand"><span>Galle mein hona chahiye</span><span>{money(c.expected_cash)}</span></div>
          </div>
          <h4>Sales by payment mode ({c.orders} bills)</h4>
          <div className="ledger-sum">{c.by_mode.map(m => <div key={m.mode}><span>{m.mode}</span><span>{money(m.amount)}</span></div>)}
            <div className="grand"><span>Total sales</span><span>{money(c.total_sales)}</span></div></div>
          {c.due_collected_other > 0 && <div className="muted sm">Due collected (UPI/Card): {money(c.due_collected_other)}</div>}
        </div>
        <div className="card pad">
          {sess && !closed && <>
            <div className="row-between"><h4 style={{ margin: 0 }}>Cash in / out entries</h4>
              <div><button className="btn sm" onClick={() => setEntry({ type: 'in', amount: '', reason: '' })}>+ Cash in</button> <button className="btn sm" onClick={() => setEntry({ type: 'out', amount: '', reason: '' })}>− Cash out</button></div></div>
            {(sess.entries || []).map((e, i) => <div key={i} className="entry"><span className={e.type === 'in' ? 'green' : 'red'}>{e.type === 'in' ? '+' : '−'}{inr(e.amount)}</span><span>{e.reason}</span><span className="muted sm">{e.by} {fmtTime(e.at)}</span></div>)}
            {!(sess.entries || []).length && <div className="muted sm">Petty cash nikala ya dala ho to yahan likhein.</div>}
            <h4>Day close — cash gin kar daalein</h4>
            {data.running_orders > 0 && <div className="note-bar warn">⚠ {data.running_orders} order abhi running hain — close se pehle settle karein.</div>}
            <div className="denoms">{DENOM.map(d => <label key={d}><span>₹{d} ×</span><input className="input sm" inputMode="numeric" value={notes[d] || ''} onChange={e => { const n = { ...notes, [d]: e.target.value.replace(/\D/g, '') }; setNotes(n); setCounted(String(DENOM.reduce((a, x) => a + x * Number(n[x] || 0), 0))) }} /></label>)}</div>
            <Field label="Counted cash (₹)"><input className="input lg" inputMode="decimal" value={counted} onChange={e => setCounted(e.target.value)} placeholder={noteTotal ? String(noteTotal) : ''} /></Field>
            {diff !== null && <div className={'diff ' + (Math.abs(diff) < 1 ? 'ok' : diff < 0 ? 'short' : 'excess')}>{Math.abs(diff) < 1 ? '✔ Cash barabar hai' : diff < 0 ? `⚠ Cash KAM hai: ${inr(-diff, 2)}` : `Cash zyada hai: ${inr(diff, 2)}`}</div>}
            <Field label="Note"><input className="input" value={note} onChange={e => setNote(e.target.value)} /></Field>
            <button className="btn pay block" disabled={counted === ''} onClick={async () => {
              if (!(await toast.confirm({ title: 'Day close', message: `Counted ${inr(Number(counted), 2)} — expected ${inr(c.expected_cash, 2)}. Aaj ka register close karein?`, ok: 'Close day' }))) return
              act(() => api.post('/api/cash/close', { counted_cash: Number(counted), note }), 'Day close ho gaya')
            }}>Close day</button>
          </>}
          {closed && <div className="closed-box">
            <div className={'diff ' + (Math.abs(sess.difference) < 1 ? 'ok' : sess.difference < 0 ? 'short' : 'excess')}>{Math.abs(sess.difference) < 1 ? '✔ Cash barabar tha' : sess.difference < 0 ? `Cash kam tha: ${inr(-sess.difference, 2)}` : `Cash zyada tha: ${inr(sess.difference, 2)}`}</div>
            <div>Counted: <b>{money(sess.counted_cash)}</b> · Closed by {sess.closed_by} at {fmtTime(sess.closed_at)}</div>{sess.note && <div className="muted">{sess.note}</div>}</div>}
        </div>
      </div>
      {hist && hist.length > 0 && (
        <div className="card"><div className="pad"><b>Pichhle din</b></div><table className="tbl compact">
          <thead><tr><th>Date</th><th>Outlet</th><th className="r">Opening</th><th className="r">Cash sales</th><th className="r">Expected</th><th className="r">Counted</th><th className="r">Difference</th><th>Closed by</th></tr></thead>
          <tbody>{hist.map(h => <tr key={h.id}><td>{fmtDate(h.business_date)}</td><td className="sm">{h.outlet_name}</td><td className="r">{inr(h.opening_cash)}</td>
            <td className="r">{inr(h.calc?.cash_sales)}</td><td className="r">{inr(h.calc?.expected_cash)}</td><td className="r">{h.status === 'closed' ? inr(h.counted_cash) : '—'}</td>
            <td className={'r ' + (h.difference < 0 ? 'red' : h.difference > 0 ? 'green' : '')}>{h.status === 'closed' ? inr(h.difference) : <Badge tone="orange">open</Badge>}</td><td>{h.closed_by}</td></tr>)}</tbody></table></div>
      )}
      {!hist?.length && !can(user, 'reports') && <Empty icon="💰">History sirf Manager/Owner dekh sakte hain</Empty>}
      {entry && <Modal title={entry.type === 'in' ? 'Cash in' : 'Cash out'} onClose={() => setEntry(null)} width={400} footer={<><button className="btn" onClick={() => setEntry(null)}>Cancel</button>
        <button className="btn primary" disabled={!Number(entry.amount) || !entry.reason} onClick={() => act(async () => { await api.post('/api/cash/entry', { ...entry, amount: Number(entry.amount) }); setEntry(null) }, 'Entry save')}>Save</button></>}>
        <Field label="Amount (₹)"><input className="input" autoFocus inputMode="decimal" value={entry.amount} onChange={e => setEntry({ ...entry, amount: e.target.value })} /></Field>
        <Field label="Reason"><input className="input" value={entry.reason} placeholder={entry.type === 'out' ? 'e.g. sabzi, ice, owner ne liya' : 'e.g. change daala'} onChange={e => setEntry({ ...entry, reason: e.target.value })} /></Field>
      </Modal>}
    </div>
  )
}
