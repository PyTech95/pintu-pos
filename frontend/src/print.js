// Thermal printing (58/80mm) through a hidden iframe.
// Tip: start Chrome with --kiosk-printing on the counter/kitchen PC to print without the dialog.
import QRCode from 'qrcode'
import { fmtDT, isNative, money, num, TYPE_LABEL } from './utils'

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))

function css(width) {
  const w = width === '58' ? '54mm' : '76mm'
  return `@page{size:${width === '58' ? '58mm' : '80mm'} auto;margin:2mm}
  *{box-sizing:border-box}body{margin:0;font-family:'Courier New',monospace;font-size:12px;color:#000;width:${w}}
  .c{text-align:center}.r{text-align:right}.b{font-weight:bold}.big{font-size:16px}.xl{font-size:20px}
  hr{border:0;border-top:1px dashed #000;margin:4px 0}table{width:100%;border-collapse:collapse}
  td{vertical-align:top;padding:1px 0}.sm{font-size:10px}.qr{width:120px;height:120px}
  .kot-item{font-size:15px;font-weight:bold}.note{font-size:12px;font-style:italic}`
}

export function printHTML(html, width = '80', copies = 1) {
  if (isNative()) {
    window.dispatchEvent(new CustomEvent('rp-native-msg', { detail: 'Mobile app se print nahi hota — counter PC se print karein ya WhatsApp e-bill bhejein' }))
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    const f = document.createElement('iframe')
    f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden'
    document.body.appendChild(f)
    const body = Array.from({ length: Math.max(1, copies) }, () => html).join('<div style="page-break-after:always"></div>')
    const doc = f.contentWindow.document
    doc.open()
    doc.write(`<!doctype html><html><head><meta charset="utf-8"><style>${css(width)}</style></head><body>${body}</body></html>`)
    doc.close()
    const go = () => {
      try { f.contentWindow.focus(); f.contentWindow.print() } catch { /* ignore */ }
      setTimeout(() => { f.remove(); resolve() }, 1500)
    }
    const imgs = doc.images
    if (imgs.length) {
      let n = imgs.length
      Array.from(imgs).forEach(img => { if (img.complete) { if (--n === 0) go() } else img.onload = img.onerror = () => { if (--n === 0) go() } })
    } else setTimeout(go, 150)
  })
}

export function kotHTML(k, s = {}) {
  const items = (k.items || []).map(i => `
    <tr><td class="kot-item" style="width:38px">${num(i.qty)}</td><td class="kot-item">${esc(i.name)}${i.variation ? ' (' + esc(i.variation) + ')' : ''}
      ${i.addons && i.addons.length ? `<div class="sm">+ ${esc(i.addons.join(', '))}</div>` : ''}
      ${i.note ? `<div class="note">» ${esc(i.note)}</div>` : ''}</td></tr>`).join('')
  return `<div>
    <div class="c b big">${k.kind === 'cancel' ? '*** CANCEL KOT ***' : 'KOT'} - ${esc(k.station)}</div>
    <div class="c sm">${esc(s.restaurant_name || '')}</div><hr>
    <table><tr><td class="b">KOT #${k.kot_no}</td><td class="r">${fmtDT(k.created_at)}</td></tr>
    <tr><td class="b xl" colspan="2">${esc(k.label)}</td></tr>
    <tr><td colspan="2" class="sm">${esc(TYPE_LABEL[k.type] || k.type)} · By: ${esc(k.created_by || '')}</td></tr></table><hr>
    <table>${items}</table>
    ${k.order_note ? `<hr><div class="note">Note: ${esc(k.order_note)}</div>` : ''}<hr>
    <div class="c sm">${k.print_count > 1 ? 'REPRINT' : ''}</div></div>`
}

async function upiQR(s, amount, billNo) {
  if (!s.upi_id || !s.show_qr_on_bill) return ''
  const uri = `upi://pay?pa=${encodeURIComponent(s.upi_id)}&pn=${encodeURIComponent(s.upi_name || s.restaurant_name || '')}&am=${Number(amount).toFixed(2)}&cu=INR&tn=${encodeURIComponent('Bill ' + (billNo || ''))}`
  try { return await QRCode.toDataURL(uri, { margin: 1, width: 240 }) } catch { return '' }
}

export async function billHTML(o, s = {}) {
  const t = o.totals || {}
  const lines = (o.items || []).filter(l => l.status !== 'cancelled')
  const rows = lines.map(l => `<tr><td>${esc(l.name)}${l.variation ? ' (' + esc(l.variation) + ')' : ''}${l.addons && l.addons.length ? `<div class="sm">+${esc(l.addons.map(a => a.name).join(', '))}</div>` : ''}</td>
    <td class="r">${num(l.qty)}</td><td class="r">${num(l.price)}</td><td class="r">${num(l.price * l.qty)}</td></tr>`).join('')
  const taxRows = (t.tax_breakup || []).filter(b => b.tax > 0).map(b =>
    `<tr><td>CGST @${b.rate / 2}%</td><td class="r">${money(b.tax / 2)}</td></tr><tr><td>SGST @${b.rate / 2}%</td><td class="r">${money(b.tax / 2)}</td></tr>`).join('')
  const qr = o.status !== 'settled' ? await upiQR(s, t.grand_total, o.bill_no) : ''
  const pay = (o.payments || []).map(p => `${esc(p.mode)}: ${money(p.amount)}`).join(' · ')
  const cust = o.customer || {}
  return `<div>
    <div class="c b big">${esc(s.restaurant_name || '')}</div>
    ${s.address ? `<div class="c sm">${esc(s.address)}</div>` : ''}
    ${s.phone ? `<div class="c sm">Ph: ${esc(s.phone)}</div>` : ''}
    ${s.gstin ? `<div class="c sm">GSTIN: ${esc(s.gstin)}</div>` : ''}
    ${s.fssai ? `<div class="c sm">FSSAI: ${esc(s.fssai)}</div>` : ''}
    <hr><div class="c b">TAX INVOICE</div>
    <table><tr><td>Bill: <b>${esc(o.bill_no || '-')}</b></td><td class="r">${fmtDT(o.settled_at || o.updated_at || o.created_at)}</td></tr>
    <tr><td>${esc(o.label)}</td><td class="r">${o.pax ? 'Pax: ' + o.pax : ''}</td></tr>
    ${cust.name || cust.phone ? `<tr><td colspan="2">Cust: ${esc(cust.name || '')} ${esc(cust.phone || '')}</td></tr>` : ''}
    <tr><td colspan="2" class="sm">By: ${esc(o.settled_by_name || o.created_by_name || '')}</td></tr></table><hr>
    <table><tr class="b"><td>Item</td><td class="r">Qty</td><td class="r">Rate</td><td class="r">Amt</td></tr>${rows}</table><hr>
    <table>
      <tr><td>Sub Total</td><td class="r">${money(t.subtotal)}</td></tr>
      ${t.discount ? `<tr><td>Discount${o.discount && o.discount.type === 'percent' ? ' (' + o.discount.value + '%)' : ''}</td><td class="r">-${money(t.discount)}</td></tr>` : ''}
      ${t.service_charge ? `<tr><td>Service Charge</td><td class="r">${money(t.service_charge)}</td></tr>` : ''}
      ${t.packaging_charge ? `<tr><td>Packaging</td><td class="r">${money(t.packaging_charge)}</td></tr>` : ''}
      ${t.delivery_charge ? `<tr><td>Delivery</td><td class="r">${money(t.delivery_charge)}</td></tr>` : ''}
      ${s.prices_include_tax ? '<tr><td colspan="2" class="sm">(Prices inclusive of GST)</td></tr>' : ''}
      ${taxRows}
      ${t.round_off ? `<tr><td>Round Off</td><td class="r">${money(t.round_off)}</td></tr>` : ''}
    </table><hr>
    <table><tr class="b big"><td>GRAND TOTAL</td><td class="r">${money(t.grand_total)}</td></tr></table>
    ${pay ? `<div class="sm">Paid: ${pay}${o.change ? ' · Change: ' + money(o.change) : ''}</div>` : ''}
    ${o.loyalty && o.loyalty.earned ? `<div class="sm">Loyalty points earned: ${o.loyalty.earned}</div>` : ''}
    ${qr ? `<hr><div class="c sm">Scan & pay with any UPI app</div><div class="c"><img class="qr" src="${qr}"></div>` : ''}
    <hr><div class="c">${esc(s.bill_footer || '')}</div>
    ${(o.print_count || 0) > 1 ? '<div class="c sm">DUPLICATE COPY</div>' : ''}</div>`
}

export async function printBill(o, s) {
  return printHTML(await billHTML(o, s), s.paper_width || '80')
}

export function printKOTs(kots, s = {}) {
  if (!kots || !kots.length) return
  return printHTML(kots.map(k => kotHTML(k, s)).join('<div style="page-break-after:always"></div>'), s.paper_width || '80', s.kot_copies || 1)
}

export function billText(o, s = {}) {
  const t = o.totals || {}
  const lines = (o.items || []).filter(l => l.status !== 'cancelled')
    .map(l => `${num(l.qty)} x ${l.name}${l.variation ? ' (' + l.variation + ')' : ''} = ₹${num(l.price * l.qty)}`)
  return [`*${s.restaurant_name || ''}*`, `Bill: ${o.bill_no || ''} | ${fmtDT(o.settled_at || o.created_at)}`, '',
    ...lines, '', `Sub total: ₹${num(t.subtotal)}`,
    t.discount ? `Discount: -₹${num(t.discount)}` : null,
    t.tax ? `GST: ₹${num(t.tax)}` : null,
    `*Total: ₹${num(t.grand_total)}*`,
    o.loyalty && o.loyalty.earned ? `Points earned: ${o.loyalty.earned}` : null,
    '', s.bill_footer || 'Thank you!'].filter(x => x !== null).join('\n')
}

export function printReportHTML(title, html, s = {}) {
  return printHTML(`<div class="c b big">${esc(s.restaurant_name || '')}</div><div class="c b">${esc(title)}</div><hr>${html}`, s.paper_width || '80')
}
