import { useState } from 'react'
import { api } from '../api'
import { DateRange, Empty, Field, Loading, Modal, useApp, useLoad, useToast } from '../components/ui'
import { BarList } from '../components/Charts'
import { downloadCSV, fmtDate, inr, todayISO } from '../utils'

export default function Expenses() {
  const { settings: s } = useApp()
  const toast = useToast()
  const [range, setRange] = useState({ frm: todayISO().slice(0, 8) + '01', to: todayISO() })
  const [cat, setCat] = useState('')
  const { data, loading, reload } = useLoad(() => api.get('/api/expenses', { ...range, category: cat }), [range, cat])
  const [edit, setEdit] = useState(null)
  const rows = data || []
  const byCat = Object.entries(rows.reduce((a, e) => ({ ...a, [e.category]: (a[e.category] || 0) + e.amount }), {}))
    .map(([label, amount]) => ({ label, amount })).sort((a, b) => b.amount - a.amount)
  const save = async () => {
    const body = { ...edit, amount: Number(edit.amount) }
    try { if (edit.id) await api.put('/api/expenses/' + edit.id, body); else await api.post('/api/expenses', body); toast.ok('Expense save'); setEdit(null); reload(true) } catch (e) { toast.err(e) }
  }
  const del = async (e) => {
    if (!(await toast.confirm({ title: 'Delete', message: `${e.category} ${inr(e.amount)} delete karein?`, ok: 'Delete', danger: true }))) return
    try { await api.del('/api/expenses/' + e.id); setEdit(null); reload(true) } catch (err) { toast.err(err) }
  }
  return (
    <div>
      <div className="page-h"><h2>Expenses</h2><DateRange value={range} onChange={setRange} />
        <select className="input sm" value={cat} onChange={e => setCat(e.target.value)}><option value="">All categories</option>{(s.expense_categories || []).map(c => <option key={c}>{c}</option>)}</select>
        <div className="grow" />
        <button className="btn" onClick={() => downloadCSV('expenses', rows, [{ label: 'Date', key: 'date' }, { label: 'Category', key: 'category' }, { label: 'Amount', key: 'amount' },
          { label: 'Mode', key: 'mode' }, { label: 'Paid to', key: 'paid_to' }, { label: 'Note', key: 'note' }, { label: 'By', key: 'created_by' }])}>⬇ CSV</button>
        <button className="btn primary" onClick={() => setEdit({ date: todayISO(), category: (s.expense_categories || [])[0], amount: '', mode: 'Cash', paid_to: '', note: '' })}>+ Expense</button></div>
      {loading && !data ? <Loading /> : (
        <div className="two-col">
          <div className="card"><table className="tbl hover"><thead><tr><th>Date</th><th>Category</th><th>Paid to / note</th><th>Mode</th><th className="r">Amount</th></tr></thead>
            <tbody>{rows.map(e => <tr key={e.id} onClick={() => setEdit(e)}><td>{fmtDate(e.date)}</td><td>{e.category}</td><td className="sm">{e.paid_to} {e.note}</td><td>{e.mode}</td><td className="r"><b>{inr(e.amount)}</b></td></tr>)}</tbody></table>
            {!rows.length && <Empty icon="💸">Is period mein koi expense nahi</Empty>}</div>
          <div className="card pad"><h4 style={{ marginTop: 0 }}>Category-wise · {inr(rows.reduce((a, e) => a + e.amount, 0))}</h4><BarList rows={byCat} format={v => inr(v)} /></div>
        </div>
      )}
      {edit && <Modal title={edit.id ? 'Expense edit' : 'Naya expense'} onClose={() => setEdit(null)} width={460} footer={<>
        {edit.id && <button className="btn danger-o" onClick={() => del(edit)}>Delete</button>}<button className="btn" onClick={() => setEdit(null)}>Cancel</button>
        <button className="btn primary" disabled={!Number(edit.amount)} onClick={save}>Save</button></>}>
        <div className="form-grid">
          <Field label="Date"><input className="input" type="date" value={edit.date} onChange={e => setEdit({ ...edit, date: e.target.value })} /></Field>
          <Field label="Category"><select className="input" value={edit.category} onChange={e => setEdit({ ...edit, category: e.target.value })}>{(s.expense_categories || []).map(c => <option key={c}>{c}</option>)}</select></Field>
          <Field label="Amount (₹)"><input className="input" autoFocus inputMode="decimal" value={edit.amount} onChange={e => setEdit({ ...edit, amount: e.target.value })} /></Field>
          <Field label="Mode" hint="Cash expense day-end cash se minus hoga"><select className="input" value={edit.mode} onChange={e => setEdit({ ...edit, mode: e.target.value })}>{['Cash', 'UPI', 'Bank', 'Card'].map(m => <option key={m}>{m}</option>)}</select></Field>
          <Field label="Paid to" className="span2"><input className="input" value={edit.paid_to} onChange={e => setEdit({ ...edit, paid_to: e.target.value })} /></Field>
          <Field label="Note" className="span2"><input className="input" value={edit.note} onChange={e => setEdit({ ...edit, note: e.target.value })} /></Field>
        </div>
      </Modal>}
    </div>
  )
}
