import { useMemo, useState } from 'react'
import { api } from '../api'
import { Badge, Empty, Field, Loading, Modal, Tabs, Toggle, VegDot, useApp, useLoad, useToast } from '../components/ui'
import { downloadCSV, inr, num } from '../utils'

export default function MenuPage() {
  const [tab, setTab] = useState('items')
  const { data, loading, reload } = useLoad(() => api.get('/api/menu'), [])
  if (loading && !data) return <Loading />
  return (
    <div>
      <div className="page-h"><h2>Menu</h2></div>
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'items', label: `Items (${data.items.length})` }, { key: 'cats', label: 'Categories' },
        { key: 'bulk', label: 'Price hike / reduce' }, { key: 'cost', label: 'Food cost %' }]} />
      {tab === 'items' && <Items menu={data} reload={reload} />}
      {tab === 'cats' && <Categories menu={data} reload={reload} />}
      {tab === 'bulk' && <BulkPrice menu={data} reload={reload} />}
      {tab === 'cost' && <FoodCost />}
    </div>
  )
}

function Items({ menu, reload }) {
  const toast = useToast()
  const [cat, setCat] = useState('')
  const [q, setQ] = useState('')
  const [sel, setSel] = useState([])
  const [edit, setEdit] = useState(null)
  const catName = Object.fromEntries(menu.categories.map(c => [c.id, c.name]))
  const rows = menu.items.filter(i => (!cat || i.category_id === cat) && (!q || i.name.toLowerCase().includes(q.toLowerCase()) || (i.short_code || '').toLowerCase().includes(q.toLowerCase())))
  const toggle = async (ids, field, value) => {
    try { await api.post('/api/menu/items/toggle', { item_ids: ids, field, value }); toast.ok(`${ids.length} item ${value ? 'ON' : 'OFF'}`); reload(true) } catch (e) { toast.err(e) }
  }
  const del = async (i) => {
    if (!(await toast.confirm({ title: 'Item delete', message: `"${i.name}" menu se hata dein?`, ok: 'Delete', danger: true }))) return
    try { await api.del('/api/menu/items/' + i.id); toast.ok('Delete ho gaya'); reload(true) } catch (e) { toast.err(e) }
  }
  const allSel = rows.length && rows.every(r => sel.includes(r.id))
  return (
    <>
      <div className="toolbar">
        <select className="input sm" value={cat} onChange={e => setCat(e.target.value)}><option value="">All categories</option>{menu.categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        <input className="input sm" placeholder="Search" value={q} onChange={e => setQ(e.target.value)} />
        {sel.length > 0 && <>
          <span className="muted">{sel.length} selected:</span>
          <button className="btn sm" onClick={() => toggle(sel, 'available', true)}>POS ON</button>
          <button className="btn sm" onClick={() => toggle(sel, 'available', false)}>POS OFF</button>
          <button className="btn sm" onClick={() => toggle(sel, 'online_available', true)}>Online ON</button>
          <button className="btn sm" onClick={() => toggle(sel, 'online_available', false)}>Online OFF</button>
        </>}
        <div className="grow" />
        <button className="btn" onClick={() => downloadCSV('menu', menu.items, [{ label: 'Name', key: 'name' }, { label: 'Category', value: r => catName[r.category_id] },
          { label: 'Code', key: 'short_code' }, { label: 'Price', key: 'price' }, { label: 'Online price', key: 'online_price' },
          { label: 'Variations', value: r => (r.variations || []).map(v => v.name + ':' + v.price).join(' | ') }, { label: 'Veg', key: 'veg' }, { label: 'POS on', key: 'available' }, { label: 'Online on', key: 'online_available' }])}>⬇ CSV</button>
        <button className="btn primary" onClick={() => setEdit({})} disabled={!menu.categories.length}>+ New item</button>
      </div>
      {!menu.categories.length && <div className="note-bar">Pehle "Categories" tab mein category banayein.</div>}
      <div className="card"><table className="tbl">
        <thead><tr><th><input type="checkbox" checked={!!allSel} onChange={e => setSel(e.target.checked ? rows.map(r => r.id) : [])} /></th>
          <th>Item</th><th>Category</th><th>Code</th><th className="r">Price</th><th className="r">Online price</th><th>GST</th><th>POS</th><th>Swiggy/Zomato</th><th /></tr></thead>
        <tbody>{rows.map(i => (
          <tr key={i.id} className={!i.available ? 'dim' : ''}>
            <td><input type="checkbox" checked={sel.includes(i.id)} onChange={e => setSel(e.target.checked ? [...sel, i.id] : sel.filter(x => x !== i.id))} /></td>
            <td><VegDot veg={i.veg} /> <b>{i.name}</b>{!i.recipe?.length && !(i.variations || []).some(v => v.recipe?.length) && <Badge tone="">no recipe</Badge>}</td>
            <td>{catName[i.category_id]}</td><td>{i.short_code}</td>
            <td className="r">{(i.variations || []).length ? i.variations.map(v => `${v.name} ${inr(v.price)}`).join(' / ') : inr(i.price)}</td>
            <td className="r">{i.online_price ? inr(i.online_price) : <span className="muted">same</span>}</td>
            <td>{i.gst_rate ?? 'default'}{i.gst_rate != null && '%'}</td>
            <td><Toggle on={i.available} onChange={v => toggle([i.id], 'available', v)} /></td>
            <td><Toggle on={i.online_available} onChange={v => toggle([i.id], 'online_available', v)} /></td>
            <td className="nowrap"><button className="btn sm" onClick={() => setEdit(i)}>Edit</button> <button className="icon-btn" onClick={() => del(i)} title="Delete">🗑</button></td>
          </tr>))}</tbody>
      </table>{!rows.length && <Empty>Koi item nahi</Empty>}</div>
      {edit && <ItemEditor item={edit} menu={menu} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(true) }} />}
    </>
  )
}

function RecipeEditor({ recipe, setRecipe, mats }) {
  const mat = Object.fromEntries(mats.map(m => [m.id, m]))
  const cost = recipe.reduce((a, r) => a + Number(r.qty || 0) * (mat[r.material_id]?.cost_per_unit || 0), 0)
  return (
    <div className="recipe">
      {recipe.map((r, i) => (
        <div key={i} className="rrow">
          <select className="input sm" value={r.material_id} onChange={e => setRecipe(recipe.map((x, j) => j === i ? { ...x, material_id: e.target.value } : x))}>
            <option value="">— raw material —</option>{mats.map(m => <option key={m.id} value={m.id}>{m.name} ({m.unit})</option>)}</select>
          <input className="input sm" style={{ width: 90 }} inputMode="decimal" placeholder="Qty" value={r.qty} onChange={e => setRecipe(recipe.map((x, j) => j === i ? { ...x, qty: e.target.value } : x))} />
          <span className="muted sm">{mat[r.material_id]?.unit}</span>
          <button className="icon-btn" onClick={() => setRecipe(recipe.filter((_, j) => j !== i))}>✕</button>
        </div>))}
      <div className="row-between"><button className="btn sm" onClick={() => setRecipe([...recipe, { material_id: '', qty: '' }])}>+ Raw material</button>
        <span className="muted sm">Recipe cost: <b>{inr(cost, 2)}</b></span></div>
    </div>
  )
}

function ItemEditor({ item, menu, onClose, onSaved }) {
  const { settings: s } = useApp()
  const toast = useToast()
  const { data: mats } = useLoad(() => api.get('/api/inventory/materials'), [])
  const [f, setF] = useState({
    name: '', category_id: menu.categories[0]?.id || '', price: '', online_price: '', short_code: '', veg: 'veg', gst_rate: '', station: '',
    variations: [], addons: [], recipe: [], description: '', online_code: '', available: true, online_available: true, ...item,
  })
  const [openRecipe, setOpenRecipe] = useState(null)
  const set = (k, v) => setF({ ...f, [k]: v })
  const save = async () => {
    const body = {
      ...f, price: Number(f.price || 0), online_price: f.online_price === '' || f.online_price == null ? null : Number(f.online_price),
      gst_rate: f.gst_rate === '' || f.gst_rate == null ? null : Number(f.gst_rate), station: f.station || null,
      variations: f.variations.filter(v => v.name).map(v => ({ ...v, price: Number(v.price || 0), recipe: (v.recipe || []).map(r => ({ ...r, qty: Number(r.qty || 0) })) })),
      addons: f.addons.filter(a => a.name).map(a => ({ ...a, price: Number(a.price || 0) })),
      recipe: f.recipe.map(r => ({ ...r, qty: Number(r.qty || 0) })),
    }
    delete body.id
    try {
      if (item.id) await api.put('/api/menu/items/' + item.id, body); else await api.post('/api/menu/items', body)
      toast.ok('Item save ho gaya'); onSaved()
    } catch (e) { toast.err(e) }
  }
  return (
    <Modal title={item.id ? `Edit: ${item.name}` : 'Naya item'} onClose={onClose} width={760} footer={<>
      <button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!f.name || !f.category_id} onClick={save}>Save</button></>}>
      <div className="form-grid">
        <Field label="Item name *" className="span2"><input className="input" autoFocus value={f.name} onChange={e => set('name', e.target.value)} /></Field>
        <Field label="Category *"><select className="input" value={f.category_id} onChange={e => set('category_id', e.target.value)}>{menu.categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
        <Field label="Short code" hint="Fast billing ke liye (e.g. PBM)"><input className="input" value={f.short_code} onChange={e => set('short_code', e.target.value.toUpperCase())} /></Field>
        <Field label="Veg / Non-veg"><select className="input" value={f.veg} onChange={e => set('veg', e.target.value)}><option value="veg">Veg</option><option value="nonveg">Non-veg</option><option value="egg">Egg</option></select></Field>
        <Field label={f.variations.length ? 'Base price (variations use karein)' : 'Price (₹) *'}><input className="input" inputMode="decimal" value={f.price} onChange={e => set('price', e.target.value)} /></Field>
        <Field label="Online price (Swiggy/Zomato)" hint="Khali = same price"><input className="input" inputMode="decimal" value={f.online_price ?? ''} onChange={e => set('online_price', e.target.value)} /></Field>
        <Field label="GST %" hint={`Khali = default ${s.default_gst}%`}><input className="input" inputMode="decimal" value={f.gst_rate ?? ''} onChange={e => set('gst_rate', e.target.value)} /></Field>
        <Field label="Kitchen station" hint="Khali = category wala"><select className="input" value={f.station || ''} onChange={e => set('station', e.target.value)}><option value="">(category default)</option>{(s.stations || []).map(x => <option key={x}>{x}</option>)}</select></Field>
        <Field label="Aggregator item code" hint="Swiggy/Zomato mapping ke liye"><input className="input" value={f.online_code} onChange={e => set('online_code', e.target.value)} /></Field>
        <div className="field"><span className="fl">Availability</span><Toggle on={f.available} onChange={v => set('available', v)} label="POS" /><Toggle on={f.online_available} onChange={v => set('online_available', v)} label="Online" /></div>
      </div>

      <h4>Variations (Half / Full, Small / Large)</h4>
      {f.variations.map((v, i) => (
        <div key={i} className="vrow">
          <input className="input sm" placeholder="Name (e.g. Half)" value={v.name} onChange={e => set('variations', f.variations.map((x, j) => j === i ? { ...x, name: e.target.value } : x))} />
          <input className="input sm" placeholder="Price" inputMode="decimal" value={v.price} onChange={e => set('variations', f.variations.map((x, j) => j === i ? { ...x, price: e.target.value } : x))} />
          <button className="btn sm" onClick={() => setOpenRecipe(openRecipe === i ? null : i)}>Recipe ({(v.recipe || []).length})</button>
          <button className="icon-btn" onClick={() => set('variations', f.variations.filter((_, j) => j !== i))}>✕</button>
          {openRecipe === i && mats && <div className="full"><RecipeEditor mats={mats} recipe={v.recipe || []} setRecipe={r => set('variations', f.variations.map((x, j) => j === i ? { ...x, recipe: r } : x))} /></div>}
        </div>))}
      <button className="btn sm" onClick={() => set('variations', [...f.variations, { name: '', price: '', recipe: [] }])}>+ Variation</button>

      <h4>Add-ons (Extra cheese, Extra butter…)</h4>
      {f.addons.map((a, i) => (
        <div key={i} className="vrow">
          <input className="input sm" placeholder="Name" value={a.name} onChange={e => set('addons', f.addons.map((x, j) => j === i ? { ...x, name: e.target.value } : x))} />
          <input className="input sm" placeholder="Price" inputMode="decimal" value={a.price} onChange={e => set('addons', f.addons.map((x, j) => j === i ? { ...x, price: e.target.value } : x))} />
          <button className="icon-btn" onClick={() => set('addons', f.addons.filter((_, j) => j !== i))}>✕</button>
        </div>))}
      <button className="btn sm" onClick={() => set('addons', [...f.addons, { name: '', price: '' }])}>+ Add-on</button>

      <h4>Recipe (bikne par stock se apne aap katega)</h4>
      {f.variations.length > 0 && <div className="muted sm">Variation ki apni recipe na ho to yeh recipe use hogi.</div>}
      {mats ? <RecipeEditor mats={mats} recipe={f.recipe} setRecipe={r => set('recipe', r)} /> : <Loading />}
    </Modal>
  )
}

function Categories({ menu, reload }) {
  const { settings: s } = useApp()
  const toast = useToast()
  const [name, setName] = useState('')
  const count = (id) => menu.items.filter(i => i.category_id === id).length
  const save = async (c, patch) => { try { await api.put('/api/menu/categories/' + c.id, { name: c.name, station: c.station, sort: c.sort || 0, active: c.active !== false, ...patch }); reload(true) } catch (e) { toast.err(e) } }
  const allToggle = async (c, field, value) => { try { await api.post('/api/menu/items/toggle', { category_id: c.id, field, value }); toast.ok(`${c.name}: sab items ${value ? 'ON' : 'OFF'}`); reload(true) } catch (e) { toast.err(e) } }
  return (
    <>
      <div className="toolbar">
        <input className="input sm" placeholder="Nayi category (e.g. Soups)" value={name} onChange={e => setName(e.target.value)} />
        <button className="btn primary" disabled={!name} onClick={async () => { try { await api.post('/api/menu/categories', { name, station: (s.stations || [])[0], sort: menu.categories.length }); setName(''); reload(true) } catch (e) { toast.err(e) } }}>+ Add</button>
      </div>
      <div className="card"><table className="tbl">
        <thead><tr><th>Category</th><th>Kitchen station (KOT printer)</th><th>Order</th><th>Items</th><th>Active</th><th>All items</th><th /></tr></thead>
        <tbody>{menu.categories.map(c => (
          <tr key={c.id}>
            <td><input className="input sm" defaultValue={c.name} onBlur={e => e.target.value !== c.name && save(c, { name: e.target.value })} /></td>
            <td><select className="input sm" value={c.station || ''} onChange={e => save(c, { station: e.target.value })}>{(s.stations || []).map(x => <option key={x}>{x}</option>)}</select></td>
            <td><input className="input sm" style={{ width: 64 }} type="number" defaultValue={c.sort || 0} onBlur={e => save(c, { sort: Number(e.target.value) })} /></td>
            <td>{count(c.id)}</td>
            <td><Toggle on={c.active !== false} onChange={v => save(c, { active: v })} /></td>
            <td className="nowrap"><button className="btn sm" onClick={() => allToggle(c, 'available', false)}>All OFF</button> <button className="btn sm" onClick={() => allToggle(c, 'available', true)}>All ON</button></td>
            <td><button className="icon-btn" title="Delete" onClick={async () => { try { await api.del('/api/menu/categories/' + c.id); reload(true) } catch (e) { toast.err(e) } }}>🗑</button></td>
          </tr>))}</tbody></table></div>
    </>
  )
}

function BulkPrice({ menu, reload }) {
  const toast = useToast()
  const [f, setF] = useState({ scope: 'all', category_ids: [], item_ids: [], direction: 'increase', mode: 'percent', value: '', apply_to: 'price', include_variations: true, include_addons: false, rounding: 0 })
  const [preview, setPreview] = useState(null)
  const set = (k, v) => { setF({ ...f, [k]: v }); setPreview(null) }
  const body = (p) => ({ ...f, value: Number(f.value), rounding: Number(f.rounding), preview: p })
  const doPreview = async () => { try { setPreview(await api.post('/api/menu/bulk-price', body(true))) } catch (e) { toast.err(e) } }
  const apply = async () => {
    if (!(await toast.confirm({ title: 'Price update', message: `${preview.count} items ki price badal jayegi. Pakka?`, ok: 'Apply' }))) return
    try { const r = await api.post('/api/menu/bulk-price', body(false)); toast.ok(`${r.count} items update`); setPreview(null); reload(true) } catch (e) { toast.err(e) }
  }
  const multi = (k, id) => set(k, f[k].includes(id) ? f[k].filter(x => x !== id) : [...f[k], id])
  return (
    <div className="bulk">
      <div className="card pad">
        <div className="form-grid">
          <Field label="Kin items par"><div className="seg">{[['all', 'Poora menu'], ['categories', 'Categories'], ['items', 'Chune hue items']].map(([k, l]) => <button key={k} className={f.scope === k ? 'on' : ''} onClick={() => set('scope', k)}>{l}</button>)}</div></Field>
          <Field label="Badhana / Ghatana"><div className="seg">{[['increase', '▲ Hike'], ['decrease', '▼ Reduce']].map(([k, l]) => <button key={k} className={f.direction === k ? 'on' : ''} onClick={() => set('direction', k)}>{l}</button>)}</div></Field>
          <Field label="Kaise"><div className="seg">{[['percent', '% Percent'], ['flat', '₹ Flat']].map(([k, l]) => <button key={k} className={f.mode === k ? 'on' : ''} onClick={() => set('mode', k)}>{l}</button>)}</div></Field>
          <Field label={f.mode === 'percent' ? 'Kitna %' : 'Kitne ₹'}><input className="input" inputMode="decimal" value={f.value} onChange={e => set('value', e.target.value)} /></Field>
          <Field label="Kaunsi price"><select className="input" value={f.apply_to} onChange={e => set('apply_to', e.target.value)}><option value="price">Dine-in / counter price</option><option value="online_price">Online (Swiggy/Zomato) price</option><option value="both">Dono</option></select></Field>
          <Field label="Round off"><select className="input" value={f.rounding} onChange={e => set('rounding', e.target.value)}><option value={0}>Nahi</option><option value={1}>₹1</option><option value={5}>₹5</option><option value={10}>₹10</option></select></Field>
          <div className="field"><span className="fl">Saath mein</span>
            <label className="chk"><input type="checkbox" checked={f.include_variations} onChange={e => set('include_variations', e.target.checked)} /> Variations (Half/Full)</label>
            <label className="chk"><input type="checkbox" checked={f.include_addons} onChange={e => set('include_addons', e.target.checked)} /> Add-ons</label></div>
        </div>
        {f.scope === 'categories' && <div className="chips">{menu.categories.map(c => <button key={c.id} className={'chip' + (f.category_ids.includes(c.id) ? ' on' : '')} onClick={() => multi('category_ids', c.id)}>{c.name}</button>)}</div>}
        {f.scope === 'items' && <div className="chips scroll">{menu.items.map(i => <button key={i.id} className={'chip' + (f.item_ids.includes(i.id) ? ' on' : '')} onClick={() => multi('item_ids', i.id)}>{i.name}</button>)}</div>}
        <div className="row-end"><button className="btn primary" disabled={!Number(f.value)} onClick={doPreview}>Preview dekhein</button></div>
      </div>
      {preview && (
        <div className="card">
          <div className="row-between pad"><b>{preview.count} items — pehle preview, phir apply</b><button className="btn pay" onClick={apply}>Apply karein</button></div>
          <table className="tbl compact"><thead><tr><th>Item</th>{f.apply_to !== 'online_price' && <><th className="r">Purani price</th><th className="r">Nayi price</th></>}
            {f.apply_to !== 'price' && <><th className="r">Online purani</th><th className="r">Online nayi</th></>}<th>Variations</th></tr></thead>
            <tbody>{preview.changes.map(c => (
              <tr key={c.id}><td>{c.name}</td>{f.apply_to !== 'online_price' && <><td className="r">{inr(c.old_price)}</td><td className="r"><b>{inr(c.new_price)}</b></td></>}
                {f.apply_to !== 'price' && <><td className="r">{c.old_online_price != null ? inr(c.old_online_price) : '—'}</td><td className="r">{c.new_online_price != null ? <b>{inr(c.new_online_price)}</b> : '—'}</td></>}
                <td className="sm">{c.variations.map(v => `${v.name}: ${num(v.old)}→${num(v.new)}`).join(', ')}</td></tr>))}</tbody></table>
        </div>
      )}
    </div>
  )
}

function FoodCost() {
  const { data, loading } = useLoad(() => api.get('/api/inventory/recipe-cost'), [])
  const rows = useMemo(() => (data || []).slice().sort((a, b) => b.food_cost_pct - a.food_cost_pct), [data])
  if (loading && !data) return <Loading />
  return (
    <div className="card">
      <div className="pad muted sm">Food cost % = recipe ki raw material cost ÷ selling price. Restaurant mein aam taur par 28–35% theek mana jata hai; 40% se upar wale items laal dikhte hain.</div>
      <table className="tbl"><thead><tr><th>Item</th><th>Category</th><th className="r">Price</th><th className="r">Recipe cost</th><th className="r">Food cost %</th><th className="r">Margin</th></tr></thead>
        <tbody>{rows.map((r, i) => (
          <tr key={i}><td>{r.name}{r.variation && ` (${r.variation})`}</td><td>{r.category}</td><td className="r">{inr(r.price)}</td>
            <td className="r">{r.has_recipe ? inr(r.cost, 2) : <span className="muted">no recipe</span>}</td>
            <td className={'r ' + (r.food_cost_pct > 40 ? 'red' : r.food_cost_pct > 0 && r.food_cost_pct <= 35 ? 'green' : '')}>{r.has_recipe ? r.food_cost_pct + '%' : '—'}</td>
            <td className="r">{inr(r.margin)}</td></tr>))}</tbody></table>
    </div>
  )
}
