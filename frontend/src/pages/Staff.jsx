import { useState } from 'react'
import { api } from '../api'
import { Badge, Empty, Field, Loading, Modal, Toggle, useApp, useLoad, useToast } from '../components/ui'
import { fmtDT } from '../utils'

export default function Staff() {
  const { user } = useApp()
  const toast = useToast()
  const { data, loading, reload } = useLoad(() => Promise.all([api.get('/api/users'), api.get('/api/users/meta')]), [])
  const [edit, setEdit] = useState(null)
  if (loading && !data) return <Loading />
  const [users, meta] = data
  const outletName = Object.fromEntries((user.outlet_list || []).map(o => [o.id, o.name]))
  const del = async (u) => {
    if (!(await toast.confirm({ title: 'User delete', message: `${u.name} ko hata dein? (Band karna ho to "Active" off karein)`, ok: 'Delete', danger: true }))) return
    try { await api.del('/api/users/' + u.id); reload(true) } catch (e) { toast.err(e) }
  }
  return (
    <div>
      <div className="page-h"><h2>Staff & Users</h2><div className="grow" /><button className="btn primary" onClick={() => setEdit({ name: '', username: '', password: '', role: 'cashier', phone: '', permissions: meta.presets.cashier, outlet_ids: [user.outlet_id], active: true })}>+ Staff user</button></div>
      <div className="note-bar">Har staff ka alag login banayein — kaun discount de raha hai, kaun bill cancel kar raha hai, sab "Reports → Staff / Activity log" mein dikhega.</div>
      <div className="card"><table className="tbl">
        <thead><tr><th>Naam</th><th>Username</th><th>Role</th><th>Outlets</th><th>Permissions</th><th>Last login</th><th>Active</th><th /></tr></thead>
        <tbody>{users.map(u => <tr key={u.id} className={!u.active ? 'dim' : ''}>
          <td><b>{u.name}</b><div className="muted sm">{u.phone}</div></td><td>{u.username}</td><td>{u.role_label}</td>
          <td className="sm">{u.role === 'admin' ? 'All' : (u.outlet_ids || []).map(o => outletName[o] || '?').join(', ')}</td>
          <td className="sm">{u.role === 'admin' ? 'Sab kuch' : u.perms.join(', ')}</td><td className="sm">{fmtDT(u.last_login)}</td>
          <td>{u.active ? <Badge tone="green">Active</Badge> : <Badge>Off</Badge>}</td>
          <td className="nowrap"><button className="btn sm" onClick={() => setEdit({ ...u, password: '' })}>Edit</button> {u.id !== user.id && <button className="icon-btn" onClick={() => del(u)}>🗑</button>}</td></tr>)}</tbody>
      </table>{!users.length && <Empty>Koi user nahi</Empty>}</div>
      {edit && <UserModal u={edit} meta={meta} me={user} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(true) }} />}
    </div>
  )
}

function UserModal({ u, meta, me, onClose, onSaved }) {
  const toast = useToast()
  const [f, setF] = useState(u)
  const setRole = (role) => setF({ ...f, role, permissions: meta.presets[role] })
  const save = async () => {
    const body = { name: f.name, username: f.username, password: f.password || null, role: f.role, phone: f.phone || '', permissions: f.permissions, outlet_ids: f.outlet_ids || [], active: f.active }
    try { if (u.id) await api.put('/api/users/' + u.id, body); else await api.post('/api/users', body); toast.ok('User save'); onSaved() } catch (e) { toast.err(e) }
  }
  const roles = Object.entries(meta.roles).filter(([k]) => k !== 'admin' || me.role === 'admin')
  return (
    <Modal title={u.id ? `Edit: ${u.name}` : 'Naya staff user'} onClose={onClose} width={640} footer={<><button className="btn" onClick={onClose}>Cancel</button>
      <button className="btn primary" disabled={!f.name || !f.username || (!u.id && !f.password)} onClick={save}>Save</button></>}>
      <div className="form-grid">
        <Field label="Naam"><input className="input" autoFocus value={f.name} onChange={e => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Phone"><input className="input" value={f.phone || ''} onChange={e => setF({ ...f, phone: e.target.value })} /></Field>
        <Field label="Username (login)"><input className="input" autoCapitalize="none" value={f.username} onChange={e => setF({ ...f, username: e.target.value.toLowerCase().replace(/\s/g, '') })} /></Field>
        <Field label={u.id ? 'Naya password (khali = same)' : 'Password'}><input className="input" type="text" value={f.password} onChange={e => setF({ ...f, password: e.target.value })} /></Field>
      </div>
      <Field label="Role"><div className="chips">{roles.map(([k, l]) => <button key={k} className={'chip' + (f.role === k ? ' on' : '')} onClick={() => setRole(k)}>{l}</button>)}</div></Field>
      {f.role !== 'admin' && <>
        <div className="fl">Permissions (role ke hisaab se bhari hain — zarurat ho to badlein)</div>
        <div className="perm-grid">{Object.entries(meta.permissions).map(([k, l]) => <label key={k} className="chk"><input type="checkbox" checked={f.permissions.includes(k)} onChange={e => setF({ ...f, permissions: e.target.checked ? [...f.permissions, k] : f.permissions.filter(x => x !== k) })} /> {l}</label>)}</div>
        {(me.outlet_list || []).length > 1 && <>
          <div className="fl">Kaunse outlet(s) mein kaam karega</div>
          <div className="chips">{me.outlet_list.map(o => { const on = (f.outlet_ids || []).includes(o.id); return <button key={o.id} className={'chip' + (on ? ' on' : '')} onClick={() => setF({ ...f, outlet_ids: on ? f.outlet_ids.filter(x => x !== o.id) : [...(f.outlet_ids || []), o.id] })}>{on ? '✔ ' : ''}{o.name}</button> })}</div>
        </>}
      </>}
      <Toggle on={f.active} onChange={v => setF({ ...f, active: v })} label="Active (login kar sakta hai)" />
    </Modal>
  )
}
