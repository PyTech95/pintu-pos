import { useState } from 'react'

// Single-series column chart: thin columns, 4px rounded tops anchored to the baseline,
// recessive grid, per-bar hover tooltip, no legend (one series).
export function ColumnChart({ data, valueKey = 'value', labelKey = 'label', format = (v) => v, height = 200, title }) {
  const [hover, setHover] = useState(null)
  const W = 640, H = height, padL = 52, padB = 26, padT = 10, padR = 8
  const max = Math.max(1, ...data.map(d => Number(d[valueKey]) || 0))
  const nice = niceMax(max)
  const n = Math.max(1, data.length)
  const slot = (W - padL - padR) / n
  const bw = Math.min(24, slot * 0.6)
  const y = (v) => padT + (H - padT - padB) * (1 - v / nice)
  const ticks = [0, 0.25, 0.5, 0.75, 1].map(f => f * nice)
  return (
    <div className="chart" aria-label={title} role="img">
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ display: 'block', maxHeight: height + 40 }}>
        {ticks.map((t, i) => (
          <g key={i}>
            <line x1={padL} x2={W - padR} y1={y(t)} y2={y(t)} className="grid" />
            <text x={padL - 6} y={y(t) + 4} textAnchor="end" className="axis">{short(t)}</text>
          </g>
        ))}
        {data.map((d, i) => {
          const v = Number(d[valueKey]) || 0
          const x = padL + slot * i + (slot - bw) / 2
          const top = y(v), base = y(0)
          const h = Math.max(0, base - top)
          const r = Math.min(4, h, bw / 2)
          const path = h > 0 ? `M${x},${base} L${x},${top + r} Q${x},${top} ${x + r},${top} L${x + bw - r},${top} Q${x + bw},${top} ${x + bw},${top + r} L${x + bw},${base} Z` : ''
          return (
            <g key={i} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <rect x={padL + slot * i} y={padT} width={slot} height={H - padT - padB} fill="transparent" />
              {path && <path d={path} className={'bar' + (hover === i ? ' hot' : '')} />}
              <text x={x + bw / 2} y={H - 8} textAnchor="middle" className="axis">{d[labelKey]}</text>
            </g>
          )
        })}
      </svg>
      {hover !== null && data[hover] && (
        <div className="tip" style={{ left: `${((padL + slot * hover + slot / 2) / W) * 100}%` }}>
          <b>{data[hover].tip || data[hover][labelKey]}</b><br />{format(data[hover][valueKey])}
          {data[hover].sub && <><br /><span className="muted">{data[hover].sub}</span></>}
        </div>
      )}
    </div>
  )
}

// Horizontal bars for a ranked list (one series, values labelled at the bar end).
export function BarList({ rows, valueKey = 'amount', labelKey = 'label', format = (v) => v }) {
  const max = Math.max(1, ...rows.map(r => Number(r[valueKey]) || 0))
  return (
    <div className="barlist">
      {rows.map((r, i) => (
        <div className="bl-row" key={i} title={`${r[labelKey]}: ${format(r[valueKey])}`}>
          <div className="bl-label">{r[labelKey]}</div>
          <div className="bl-track"><div className="bl-fill" style={{ width: `${(Number(r[valueKey]) / max) * 100}%` }} /></div>
          <div className="bl-val">{format(r[valueKey])}</div>
        </div>
      ))}
    </div>
  )
}

function niceMax(v) {
  const p = Math.pow(10, Math.floor(Math.log10(v)))
  const m = v / p
  const step = m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10
  return step * p
}
function short(v) {
  if (v >= 100000) return (v / 100000).toFixed(v % 100000 ? 1 : 0) + 'L'
  if (v >= 1000) return (v / 1000).toFixed(v % 1000 ? 1 : 0) + 'k'
  return String(Math.round(v))
}
