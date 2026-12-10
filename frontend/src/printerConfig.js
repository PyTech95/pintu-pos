// Per-device KOT printer setting (stored in this browser only).
export function printerConfig(outletId, user) {
  try {
    const raw = localStorage.getItem('rp_kotprinter_' + outletId)
    if (raw) return JSON.parse(raw)
  } catch { /* ignore */ }
  const native = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform())
  const counter = !native && user && ['admin', 'manager', 'cashier'].includes(user.role) && window.innerWidth >= 900
  return { enabled: !!counter, stations: [] } // [] = all stations
}
export function savePrinterConfig(outletId, cfg) {
  localStorage.setItem('rp_kotprinter_' + outletId, JSON.stringify(cfg))
  window.dispatchEvent(new Event('rp-kots'))
}
