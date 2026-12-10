# Pintu — Restaurant POS (Petpooja jaisa)

React (Vite) frontend + Python (FastAPI) backend + MongoDB.
Ek client ko ek software — uske jitne bhi restaurants/branches hon, sab isi mein **outlets** ki tarah add hote hain.

## Features

| Module | Kya karta hai |
|---|---|
| **Billing / POS** | Dine-in, Takeaway, Delivery · short code se fast billing (`/` dabakar search, Enter se add) · variations (Half/Full) + add-ons · item note · discount (% / flat, reason ke saath) · service charge, packaging · GST (CGST/SGST, inclusive/exclusive) · round off · Cash/UPI/Card/Due/Points/Split payment · change calculation · bill reprint (DUPLICATE) · UPI QR bill par (amount ke saath) · WhatsApp e-bill |
| **KOT** | Station-wise KOT (Kitchen / Tandoor / Bar…) · **automatic print** (counter/kitchen device par) · cancel KOT · kitchen display (Start → Ready → Served) · late KOT laal · naye KOT par sound |
| **Tables** | Area-wise floor view (khali / running / bill printed) · table shift · table merge · pax · bulk table create |
| **Swiggy / Zomato** | Webhook se orders aate hain · Accept (prep time) / Reject / Food Ready / Picked up · accept par KOT auto · store open/close · item ON/OFF aur price sync events · commission reconciliation report · test order button (training) |
| **Menu** | Category / item add-edit-delete · item **ON/OFF** (POS aur Online alag) · bulk ON/OFF · **price hike/reduce % ya flat** (poora menu / category / chune items, dine-in ya online price, variations/add-ons, round to ₹1/5/10, pehle preview) · food cost % |
| **Inventory** | Raw materials · recipe (item aur variation-wise) · **bill settle par stock apne aap katta hai** · bill void par wapas · wastage / physical count / add / reduce · low stock alert · reorder list → purchase · stock movement ledger · (optional) stock khatam hone par item auto OFF |
| **Purchase & Expense** | Vendors · purchase entry (stock badhta hai, weighted avg cost) · vendor due / payment · expenses category-wise |
| **Reports** | Day-end summary (thermal print) · outlet comparison · item-wise · category-wise · day-wise · hourly · Swiggy/Zomato · GST · staff · cancel/void · stock · purchase · expense · activity log · sab CSV/Excel mein |
| **Staff & Users** | Roles: Owner, Manager, Cashier, Captain, Kitchen · permission checkboxes · outlet-wise access · har action ka log |
| **Extra (research ke baad jode gaye)** | Day-end cash closing (expected vs counted, shortage alert) · customer CRM + loyalty points (sabhi outlets mein) · udhaar (due) khata + collection · food cost % · WhatsApp e-bill · UPI QR |

## Local chalana

```bash
# 1) Backend
cd backend
pip install -r requirements.txt
cp .env.example .env          # MONGO_URL, SECRET_KEY set karein
uvicorn app.main:app --reload --port 8000

# 2) Frontend (dusre terminal mein)
cd frontend
npm install
npm run dev                   # http://localhost:5173  (/api backend par proxy hota hai)
```

MongoDB ke bina jaldi demo dekhna ho: `.env` mein `MONGO_URL=mongomock://` (data memory mein rehta hai, restart par reset).

**Pehli baar start hone par** (database khali ho to):
- `SEED_DEMO=1` → 2 demo outlets, menu, recipes, tables, 7 din ki sale, staff. Logins: `admin/admin123`, `manager/1234`, `cashier/1234`, `captain/1234`, `kitchen/1234`, `cashier2/1234`.
- `SEED_DEMO=0` (client ke liye) → sirf ek outlet (`RESTAURANT_NAME`) aur Owner login `admin` / `ADMIN_PASSWORD`. Login ke baad password badlein.

Tests: `cd backend && python tests/test_flow.py` (in-memory DB par poora flow).

## Deploy

### Render — ek hi web service (sabse aasaan)
`frontend/dist` repo mein commit hai, isliye ek Python web service hi poora app chala deti hai:
- Build command: `pip install -r backend/requirements.txt`
- Start command: `cd backend && uvicorn app.main:app --host 0.0.0.0 --port $PORT`
- Env: `MONGO_URL`, `SECRET_KEY`, `SEED_DEMO`, `ADMIN_PASSWORD`
Frontend badalne par `cd frontend && npm run build` karke `dist` bhi commit karein.
Free plan 15 minute idle hone par so jata hai — pehla load ~1 minute le sakta hai. `MONGO_URL=mongomock://` par data restart ke saath reset ho jata hai (sirf demo ke liye); asli use ke liye MongoDB Atlas URL daalein.

### Render — alag frontend + backend (blueprint)
`render.yaml` blueprint repo ke root mein hai:
1. Code GitHub par push karein → Render → New → Blueprint → repo chunein.
2. `pintu-api` (Python web service) ke env: `MONGO_URL` (MongoDB Atlas), `SECRET_KEY`, `SEED_DEMO`, `ADMIN_PASSWORD`, `CORS_ORIGINS` (frontend URL).
3. `pintu-web` (static site) ke env: `VITE_API_URL` = backend ka URL (e.g. `https://pintu-api.onrender.com`).

### VPS (ek hi service)
```bash
cd frontend && npm ci && npm run build      # frontend/dist banega
cd ../backend && pip install -r requirements.txt
uvicorn app.main:app --host 0.0.0.0 --port 8000 --workers 2
```
Backend `frontend/dist` ko khud serve karta hai, to ek hi domain par poora app chalega. Nginx se HTTPS lagayein.
Asli MongoDB ke saath kai workers chal sakte hain (bill/KOT counters atomic hain); `mongomock://` sirf 1 worker ke saath.

## Android app (APK)
`mobile/` folder mein Capacitor app hai jo hosted Pintu (`capacitor.config.json` → `server.url`) kholta hai — captain, owner aur kitchen ke phone/tablet ke liye.
- `mobile/` mein kuch bhi badalne par GitHub Actions (`.github/workflows/android-apk.yml`) APK banata hai aur Release mein daalta hai:
  `https://github.com/PyTech95/pintu-pos/releases/latest/download/Pintu-POS.apk`
- Server URL badle to sirf `mobile/capacitor.config.json` mein `server.url` badal kar push karein.
- Web app ka koi bhi update APK dobara banaye bina phone par apne aap dikhta hai.
- Mobile se printing nahi hoti (Android WebView ki seema) — KOT/bill counter PC se print hote hain; mobile par WhatsApp e-bill bhej sakte hain.
- APK ek stable debug key se sign hota hai (naya APK purane ke upar install hota hai). Play Store ke liye apni release key banayein.
- Local build (Android Studio ho to): `cd mobile && npm ci && npx cap sync android && npx cap open android`.

## Automatic KOT printing
1. Thermal printer (80mm/58mm) PC par install karke **default printer** banayein.
2. Chrome shortcut mein `--kiosk-printing` jodein → print dialog nahi aata.
3. Us PC par login → **Kitchen / KOT** → "Is device se KOT auto-print" ON → stations chunein.
4. Captain mobile se order daale ya Swiggy order accept ho — KOT us PC par apne aap print hoga (har KOT sirf ek baar; `claim-print` atomic hai).
5. Alag station ke printer alag PC/tablet par ho to wahan sirf wahi station chunein.

## Swiggy / Zomato integration
Swiggy aur Zomato apna order API sirf approved POS partners / integration middleware (jaise UrbanPiper) ko dete hain. Pintu mein dono taraf ka connection ready hai:

**Incoming (orders):** `POST {API}/api/online/webhook/{outlet_id}/{swiggy|zomato}?key={webhook_secret}`
(URL Settings → Swiggy / Zomato mein copy button ke saath milta hai; har outlet ka alag.)

```json
{
  "order_id": "SW123456789",
  "customer": {"name": "Rahul", "phone": "", "address": "Sector 45"},
  "items": [
    {"external_id": "pbm", "name": "Paneer Butter Masala", "variation": null,
     "addons": [{"name": "Extra Butter", "price": 30}], "qty": 1, "price": 320, "note": ""}
  ],
  "packaging_charge": 20, "discount": 0, "delivery_charge": 0,
  "payment": "prepaid", "instructions": "Less spicy"
}
```
Cancel: `{"event": "order_cancelled", "order_id": "SW123456789", "reason": "..."}`.
Item mapping: `external_id` = menu item ka "Aggregator item code" (warna naam se match). Match na ho to bhi order aata hai ("not in menu" tag).

**Outgoing (status / menu events):** Settings mein Outbound URL daalne par JSON POST hota hai, header `X-Webhook-Secret`:
`order_accepted`, `order_rejected`, `order_ready`, `order_picked_up`, `item_availability`, `menu_item_update`, `menu_bulk_price`, `store_status`.
Middleware ke format mein badalna ho to `backend/app/services.py` → `push_event()` aur `create_online_order()` mein mapping karein. Har event Settings → Integration log mein dikhta hai.

## Folder structure
```
backend/app/
  core.py           DB, auth/JWT, roles & permissions, outlet settings, GST maths
  services.py       KOT, bill no., stock deduction, settlement + loyalty, Swiggy/Zomato
  routes_auth.py    login, outlets, staff/users, activity
  routes_menu.py    settings, menu, bulk price, item on/off, tables
  routes_orders.py  orders/billing, KOT, online orders + webhook
  routes_stock.py   inventory, recipes cost, purchase, vendors, expenses
  routes_crm.py     customers, loyalty, due, day-end cash register
  routes_reports.py reports + dashboard
  seed.py           first-run setup / demo data
frontend/src/
  App.jsx           layout, outlet switch, KOT auto-printer, online order alerts
  print.js          thermal bill / KOT / report print, UPI QR, WhatsApp text
  pages/*.jsx       POS, Tables, Kitchen, Online, Orders, Menu, Inventory, Purchase,
                    Expenses, Customers, CashRegister, Reports, Staff, Settings, Dashboard
```

## Production checklist
- `SECRET_KEY` lamba random string rakhein; `SEED_DEMO=0`; Owner password badlein.
- MongoDB Atlas par daily backup chalu rakhein.
- Har outlet ki Settings mein GSTIN, FSSAI, bill prefix, UPI ID bharein.
