import { useEffect, useState } from 'react'
import { api } from '../api'
import { useToast } from '../components/ui'


export default function Login({ onLogin }) {
  const [f, setF] = useState({ username: '', password: '' })
  const [busy, setBusy] = useState(false)
  const [DEMO, setDemo] = useState(false)
  const toast = useToast()
  useEffect(() => { api.get('/api/health').then(r => setDemo(!!r.demo)).catch(() => {}) }, [])
  const submit = async (e) => {
    e && e.preventDefault()
    setBusy(true)
    try {
      const r = await api.post('/api/auth/login', f)
      await onLogin(r.token, r.user)
    } catch (err) { toast.err(err) } finally { setBusy(false) }
  }
  const fill = (u, p) => setF({ username: u, password: p })
  return (
    <div className="login-wrap">
      <form className="login" onSubmit={submit}>
        <div className="login-brand"><span className="logo big">P</span><div><h1>Pintu</h1><p>Billing · KOT · Inventory · Swiggy/Zomato</p></div></div>
        <label className="field"><span className="fl">Username</span>
          <input className="input lg" autoFocus autoCapitalize="none" value={f.username} onChange={e => setF({ ...f, username: e.target.value })} /></label>
        <label className="field"><span className="fl">Password</span>
          <input className="input lg" type="password" value={f.password} onChange={e => setF({ ...f, password: e.target.value })} /></label>
        <button className="btn primary lg block" disabled={busy || !f.username || !f.password}>{busy ? 'Login ho raha hai…' : 'Login'}</button>
        {DEMO && (
          <div className="demo">
            <div className="muted">Demo logins (click karein):</div>
            <div className="chips">
              <button type="button" className="chip" onClick={() => fill('admin', 'admin123')}>Owner</button>
              <button type="button" className="chip" onClick={() => fill('manager', '1234')}>Manager</button>
              <button type="button" className="chip" onClick={() => fill('cashier', '1234')}>Cashier</button>
              <button type="button" className="chip" onClick={() => fill('captain', '1234')}>Captain</button>
              <button type="button" className="chip" onClick={() => fill('kitchen', '1234')}>Kitchen</button>
            </div>
          </div>
        )}
      </form>
    </div>
  )
}
