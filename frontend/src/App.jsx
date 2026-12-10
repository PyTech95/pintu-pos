import { Component, useCallback, useEffect, useRef, useState } from 'react'
import { Navigate, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { api, session } from './api'
import { AppCtx, Field, Loading, Modal, useToast } from './components/ui'
import { printKOTs } from './print'
import { beep, can } from './utils'
import { printerConfig } from './printerConfig'
import CashRegister from './pages/CashRegister'
import Customers from './pages/Customers'
import Dashboard from './pages/Dashboard'
import Expenses from './pages/Expenses'
import Inventory from './pages/Inventory'
import Kitchen from './pages/Kitchen'
import Login from './pages/Login'
import MenuPage from './pages/Menu'
import Online from './pages/Online'
import Orders from './pages/Orders'
import POS from './pages/POS'
import Purchase from './pages/Purchase'
import Reports from './pages/Reports'
import SettingsPage from './pages/Settings'
import Staff from './pages/Staff'
import Tables from './pages/Tables'

const NAV = [
  { to: '/dashboard', label: 'Dashboard', icon: '📊', perm: 'reports' },
  { to: '/pos', label: 'Billing (POS)', icon: '🧾', perm: 'billing' },
  { to: '/tables', label: 'Tables', icon: '🪑', perm: 'billing' },
  { to: '/kitchen', label: 'Kitchen / KOT', icon: '👨‍🍳', perm: 'kitchen' },
  { to: '/online', label: 'Swiggy / Zomato', icon: '🛵', perm: 'online', badge: 'online' },
  { to: '/orders', label: 'Orders & Bills', icon: '📜', perm: 'billing' },
  { to: '/customers', label: 'Customers', icon: '👥', perm: 'billing' },
  { to: '/cash', label: 'Day End / Cash', icon: '💰', perm: 'settle' },
  { to: '/menu', label: 'Menu', icon: '📋', perm: 'menu' },
  { to: '/inventory', label: 'Inventory', icon: '📦', perm: 'inventory' },
  { to: '/purchase', label: 'Purchase', icon: '🚚', perm: 'purchase' },
  { to: '/expenses', label: 'Expenses', icon: '💸', perm: 'expense' },
  { to: '/reports', label: 'Reports', icon: '📈', perm: 'reports' },
  { to: '/staff', label: 'Staff & Users', icon: '🧑‍💼', perm: 'staff' },
  { to: '/settings', label: 'Settings', icon: '⚙️', perm: 'settings' },
]

function KotAutoPrinter({ user, settings }) {
  const busy = useRef(false)
  const toast = useToast()
  const run = useCallback(async () => {
    if (busy.current || !settings || !settings.auto_print_kot) return
    const cfg = printerConfig(user.outlet_id, user)
    if (!cfg.enabled) return
    busy.current = true
    try {
      const list = await api.get('/api/kots/unprinted', { stations: (cfg.stations || []).join(',') })
      const mine = []
      for (const k of list) {
        const r = await api.post(`/api/kots/${k.id}/claim-print`)
        if (r.claimed) mine.push(r.kot)
      }
      if (mine.length) await printKOTs(mine, settings)
    } catch (e) { if (e.status !== 401) toast.err('KOT print: ' + e.message) } finally { busy.current = false }
  }, [user, settings, toast])
  useEffect(() => {
    run()
    const t = setInterval(() => !document.hidden && run(), 4000)
    const h = () => setTimeout(run, 150)
    window.addEventListener('rp-kots', h)
    return () => { clearInterval(t); window.removeEventListener('rp-kots', h) }
  }, [run])
  return null
}

class ErrorBoundary extends Component {
  constructor(p) { super(p); this.state = { err: null } }
  static getDerivedStateFromError(err) { return { err } }
  componentDidUpdate(prev) { if (prev.path !== this.props.path && this.state.err) this.setState({ err: null }) }
  render() {
    if (this.state.err) return <div className="empty"><div className="ei">⚠️</div><div>Is screen mein error aaya: {String(this.state.err.message || this.state.err)}</div>
      <button className="btn primary" style={{ marginTop: 10 }} onClick={() => window.location.reload()}>Reload</button></div>
    return this.props.children
  }
}

function useOnlineAlerts(user) {
  const [pending, setPending] = useState(0)
  const seen = useRef(null)
  useEffect(() => {
    if (!can(user, 'online')) return
    let stop = false
    const tick = async () => {
      try {
        const list = await api.get('/api/online/orders')
        const placed = list.filter(o => o.online && o.online.status === 'placed')
        const ids = new Set(placed.map(o => o.id))
        if (seen.current && [...ids].some(id => !seen.current.has(id))) beep(3)
        seen.current = ids
        if (!stop) setPending(placed.length)
      } catch { /* ignore */ }
    }
    tick()
    const t = setInterval(() => !document.hidden && tick(), 8000)
    const h = () => tick()
    window.addEventListener('rp-online', h)
    return () => { stop = true; clearInterval(t); window.removeEventListener('rp-online', h) }
  }, [user])
  return pending
}

function ChangePassword({ onClose }) {
  const [f, setF] = useState({ old_password: '', new_password: '' })
  const toast = useToast()
  return (
    <Modal title="Password badlein" onClose={onClose} width={380} footer={<>
      <button className="btn" onClick={onClose}>Cancel</button>
      <button className="btn primary" onClick={async () => {
        try { await api.post('/api/auth/change-password', f); toast.ok('Password badal gaya'); onClose() } catch (e) { toast.err(e) }
      }}>Save</button></>}>
      <Field label="Purana password"><input className="input" type="password" value={f.old_password} onChange={e => setF({ ...f, old_password: e.target.value })} /></Field>
      <Field label="Naya password"><input className="input" type="password" value={f.new_password} onChange={e => setF({ ...f, new_password: e.target.value })} /></Field>
    </Modal>
  )
}

function Shell({ user, settings, setOutlet, logout, reloadSettings, reloadUser }) {
  const pending = useOnlineAlerts(user)
  const [menuOpen, setMenuOpen] = useState(false)
  const [pw, setPw] = useState(false)
  const loc = useLocation()
  useEffect(() => setMenuOpen(false), [loc.pathname])
  const nav = NAV.filter(n => can(user, n.perm))
  const home = can(user, 'reports') ? '/dashboard' : can(user, 'billing') ? '/pos' : can(user, 'kitchen') ? '/kitchen' : nav[0]?.to || '/pos'
  const ctx = { user, settings, reloadSettings, reloadUser }
  const pcfg = printerConfig(user.outlet_id, user)
  return (
    <AppCtx.Provider value={ctx}>
      <KotAutoPrinter user={user} settings={settings} />
      <div className={'shell' + (menuOpen ? ' open' : '')}>
        <aside className="side">
          <div className="brand"><span className="logo">P</span><div><b>Pintu</b><small>{settings.restaurant_name}</small></div></div>
          <nav>
            {nav.map(n => (
              <NavLink key={n.to} to={n.to} className={({ isActive }) => 'nav' + (isActive ? ' on' : '')}>
                <span className="ni">{n.icon}</span><span>{n.label}</span>
                {n.badge === 'online' && pending > 0 && <span className="nbadge">{pending}</span>}
              </NavLink>
            ))}
          </nav>
          <div className="side-foot">
            <div className="who"><b>{user.name}</b><small>{user.role_label}</small></div>
            <button className="btn sm ghost" onClick={() => setPw(true)}>Password</button>
            <button className="btn sm ghost" onClick={logout}>Logout</button>
          </div>
        </aside>
        <div className="scrim" onClick={() => setMenuOpen(false)} />
        <main className="main">
          <header className="top">
            <button className="burger" onClick={() => setMenuOpen(true)} aria-label="Menu">☰</button>
            {user.outlet_list && user.outlet_list.length > 1 ? (
              <select className="input outlet-sel" value={user.outlet_id} onChange={e => setOutlet(e.target.value)} aria-label="Outlet">
                {user.outlet_list.map(o => <option key={o.id} value={o.id}>🏪 {o.name}</option>)}
              </select>
            ) : <div className="outlet-name">🏪 {settings.restaurant_name}</div>}
            <div className="top-r">
              {pending > 0 && <NavLink to="/online" className="pill hot">🛵 {pending} new online</NavLink>}
              <NavLink to="/kitchen" className={'pill' + (pcfg.enabled && settings.auto_print_kot ? ' ok' : '')} title="Is device par KOT auto-print">
                🖨 KOT {pcfg.enabled && settings.auto_print_kot ? 'ON' : 'OFF'}
              </NavLink>
            </div>
          </header>
          <div className="page">
            <ErrorBoundary path={loc.pathname}>
            <Routes>
              <Route path="/" element={<Navigate to={home} replace />} />
              {can(user, 'reports') && <Route path="/dashboard" element={<Dashboard />} />}
              {can(user, 'billing') && <Route path="/pos" element={<POS />} />}
              {can(user, 'billing') && <Route path="/tables" element={<Tables />} />}
              {can(user, 'kitchen') && <Route path="/kitchen" element={<Kitchen />} />}
              {can(user, 'online') && <Route path="/online" element={<Online />} />}
              {can(user, 'billing') && <Route path="/orders" element={<Orders />} />}
              {can(user, 'billing') && <Route path="/customers" element={<Customers />} />}
              {can(user, 'settle') && <Route path="/cash" element={<CashRegister />} />}
              {can(user, 'menu') && <Route path="/menu" element={<MenuPage />} />}
              {can(user, 'inventory') && <Route path="/inventory" element={<Inventory />} />}
              {can(user, 'purchase') && <Route path="/purchase" element={<Purchase />} />}
              {can(user, 'expense') && <Route path="/expenses" element={<Expenses />} />}
              {can(user, 'reports') && <Route path="/reports" element={<Reports />} />}
              {can(user, 'staff') && <Route path="/staff" element={<Staff />} />}
              {can(user, 'settings') && <Route path="/settings" element={<SettingsPage />} />}
              <Route path="*" element={<Navigate to={home} replace />} />
            </Routes>
            </ErrorBoundary>
          </div>
        </main>
      </div>
      {pw && <ChangePassword onClose={() => setPw(false)} />}
    </AppCtx.Provider>
  )
}

export default function App() {
  const [user, setUser] = useState(null)
  const [settings, setSettings] = useState(null)
  const [booting, setBooting] = useState(true)
  const [ver, setVer] = useState(0)
  const navigate = useNavigate()
  const toast = useToast()

  const loadAll = useCallback(async () => {
    const me = await api.get('/api/auth/me')
    session.outlet = me.outlet_id || ''
    const s = await api.get('/api/settings')
    setUser(me)
    setSettings(s)
  }, [])

  useEffect(() => {
    const msg = (e) => toast.info(e.detail)
    window.addEventListener('rp-native-msg', msg)
    let sub
    const cap = window.Capacitor
    if (cap && cap.isNativePlatform && cap.isNativePlatform() && cap.Plugins && cap.Plugins.App) {
      // Android back button: go back inside the app, exit only from the first screen
      Promise.resolve(cap.Plugins.App.addListener('backButton', ({ canGoBack }) => {
        if (document.querySelector('.modal-bg')) window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
        else if (canGoBack && window.history.length > 1) window.history.back()
        else cap.Plugins.App.exitApp()
      })).then(h => { sub = h })
    }
    return () => { window.removeEventListener('rp-native-msg', msg); sub && sub.remove && sub.remove() }
  }, [toast])

  useEffect(() => {
    (async () => {
      if (session.token) { try { await loadAll() } catch { session.token = '' } }
      setBooting(false)
    })()
    const out = () => { setUser(null); setSettings(null) }
    window.addEventListener('rp-logout', out)
    return () => window.removeEventListener('rp-logout', out)
  }, [loadAll])

  const onLogin = async (token, u) => {
    session.token = token
    if (!u.outlet_list?.some(o => o.id === session.outlet)) session.outlet = u.outlet_id || ''
    try { await loadAll(); navigate('/') } catch (e) { toast.err(e) }
  }
  const logout = () => { session.token = ''; setUser(null); setSettings(null); navigate('/') }
  const setOutlet = async (id) => {
    session.outlet = id
    try { await loadAll(); setVer(v => v + 1); toast.ok('Outlet badal gaya') } catch (e) { toast.err(e) }
  }
  const reloadSettings = async () => setSettings(await api.get('/api/settings'))

  if (booting) return <Loading />
  if (!user || !settings) return <Login onLogin={onLogin} />
  return <Shell key={user.outlet_id + ':' + ver} user={user} settings={settings} setOutlet={setOutlet} logout={logout}
    reloadSettings={reloadSettings} reloadUser={loadAll} />
}
