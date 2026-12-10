export const inr = (n, dec) => {
  const v = Number(n || 0)
  const d = dec ?? (Math.abs(v - Math.round(v)) < 0.005 ? 0 : 2)
  return '₹' + v.toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d })
}
// true inside the Pintu Android app (Capacitor WebView)
export const isNative = () => !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform())

export const money = (n) => '₹' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
export const num = (n, d = 2) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: d })

export const todayISO = () => {
  const d = new Date(Date.now() - 4 * 3600 * 1000) // business day closes 4 AM
  return d.toLocaleDateString('en-CA')
}
export const addDays = (iso, n) => {
  const d = new Date(iso + 'T12:00:00')
  d.setDate(d.getDate() + n)
  return d.toLocaleDateString('en-CA')
}
export const fmtDate = (iso) => {
  if (!iso) return ''
  const d = new Date(iso.length <= 10 ? iso + 'T12:00:00' : iso)
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
}
export const fmtTime = (iso) => iso ? new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : ''
export const fmtDT = (iso) => iso ? `${fmtDate(iso)} ${fmtTime(iso)}` : ''
export const minsAgo = (iso) => {
  if (!iso) return ''
  const m = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60000))
  if (m < 60) return `${m}m`
  return `${Math.floor(m / 60)}h ${m % 60}m`
}

export const TYPE_LABEL = { dine_in: 'Dine-in', takeaway: 'Takeaway', delivery: 'Delivery', online: 'Online' }
export const SRC_LABEL = { pos: 'POS', swiggy: 'Swiggy', zomato: 'Zomato' }

export function downloadCSV(filename, rows, cols) {
  if (!rows || !rows.length) return
  if (isNative()) { window.dispatchEvent(new CustomEvent('rp-native-msg', { detail: 'Excel/CSV download computer se karein (mobile app mein nahi hota)' })); return }
  cols = cols || Object.keys(rows[0]).map(k => ({ key: k, label: k }))
  const esc = (v) => {
    if (v === null || v === undefined) return ''
    const s = typeof v === 'object' ? JSON.stringify(v) : String(v)
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s
  }
  const lines = [cols.map(c => esc(c.label)).join(',')]
  rows.forEach(r => lines.push(cols.map(c => esc(c.value ? c.value(r) : r[c.key])).join(',')))
  const blob = new Blob(['﻿' + lines.join('\n')], { type: 'text/csv;charset=utf-8' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = filename.endsWith('.csv') ? filename : filename + '.csv'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 2000)
}

let audioCtx
export function beep(times = 1) {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)()
    for (let i = 0; i < times; i++) {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain()
      o.type = 'sine'; o.frequency.value = 880
      o.connect(g); g.connect(audioCtx.destination)
      const t = audioCtx.currentTime + i * 0.35
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.4, t + 0.02)
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.28)
      o.start(t); o.stop(t + 0.3)
    }
  } catch { /* audio blocked until user interacts */ }
}

export const can = (user, perm) => !!user && (user.role === 'admin' || (user.perms || []).includes(perm))

export function waLink(phone, text) {
  let p = String(phone || '').replace(/\D/g, '')
  if (p.length === 10) p = '91' + p
  return `https://wa.me/${p}?text=${encodeURIComponent(text)}`
}

// Same maths as the server (backend/app/core.py compute_totals) — used for the live cart preview.
export function computeTotals(order, s) {
  const r2 = (x) => Math.round((Number(x) || 0) * 100 + 1e-9) / 100
  const lines = (order.items || []).filter(l => l.status !== 'cancelled')
  const incl = !!s.prices_include_tax
  const def = Number(s.default_gst ?? 5)
  const subtotal = lines.reduce((a, l) => a + l.price * l.qty, 0)
  const d = order.discount || {}
  const dv = Number(d.value || 0)
  const discount = d.type === 'percent' ? subtotal * Math.min(dv, 100) / 100 : Math.min(dv, subtotal)
  let itemTax = 0
  lines.forEach(l => {
    const amt = l.price * l.qty
    const net = amt - (subtotal ? amt / subtotal * discount : 0)
    const rate = Number(l.tax_rate ?? def)
    itemTax += incl ? net - net / (1 + rate / 100) : net * rate / 100
  })
  const after = subtotal - discount
  const sc = after * Number(order.service_charge_pct || 0) / 100
  const pk = lines.length ? Number(order.packaging_charge || 0) : 0, dl = lines.length ? Number(order.delivery_charge || 0) : 0
  const charges = sc + pk + dl
  const ctax = charges * def / 100
  const tax = itemTax + ctax
  const total = incl ? after + charges + ctax : after + itemTax + charges + ctax
  const grand = s.round_off !== false ? Math.floor(total + 0.5 + 1e-9) : r2(total)
  return { subtotal: r2(subtotal), discount: r2(discount), service_charge: r2(sc), packaging_charge: r2(pk),
    delivery_charge: r2(dl), tax: r2(tax), cgst: r2(tax / 2), sgst: r2(tax / 2), round_off: r2(grand - total),
    grand_total: r2(grand), item_count: lines.reduce((a, l) => a + Number(l.qty), 0) }
}
