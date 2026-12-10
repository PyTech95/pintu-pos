// Tiny API client: adds the login token and the selected outlet to every request.
const BASE = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '')

export const session = {
  get token() { return localStorage.getItem('rp_token') || '' },
  set token(v) { v ? localStorage.setItem('rp_token', v) : localStorage.removeItem('rp_token') },
  get outlet() { return localStorage.getItem('rp_outlet') || '' },
  set outlet(v) { v ? localStorage.setItem('rp_outlet', v) : localStorage.removeItem('rp_outlet') },
}

export class ApiError extends Error {
  constructor(message, status, data) { super(message); this.status = status; this.data = data }
}

async function request(method, path, body, params) {
  let url = BASE + path
  if (params) {
    const q = new URLSearchParams()
    Object.entries(params).forEach(([k, v]) => { if (v !== undefined && v !== null && v !== '') q.append(k, v) })
    const s = q.toString()
    if (s) url += (url.includes('?') ? '&' : '?') + s
  }
  const headers = { 'Content-Type': 'application/json' }
  if (session.token) headers.Authorization = 'Bearer ' + session.token
  if (session.outlet) headers['X-Outlet-Id'] = session.outlet
  let res
  try {
    res = await fetch(url, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined })
  } catch (e) {
    throw new ApiError('Server se connect nahi ho pa raha — internet check karein', 0)
  }
  let data = null
  const text = await res.text()
  try { data = text ? JSON.parse(text) : null } catch { data = text }
  if (!res.ok) {
    let msg = 'Kuch galat hua'
    const d = data && data.detail
    if (typeof d === 'string') msg = d
    else if (d && d.message) msg = d.message
    else if (Array.isArray(d)) msg = d.map(x => (x.loc ? x.loc.slice(-1)[0] + ': ' : '') + x.msg).join(', ')
    if (res.status === 401 && path !== '/api/auth/login') {
      session.token = ''
      window.dispatchEvent(new Event('rp-logout'))
    }
    throw new ApiError(msg, res.status, d)
  }
  return data
}

export const api = {
  get: (p, params) => request('GET', p, undefined, params),
  post: (p, body) => request('POST', p, body ?? {}),
  put: (p, body) => request('PUT', p, body ?? {}),
  patch: (p, body) => request('PATCH', p, body ?? {}),
  del: (p) => request('DELETE', p),
}
