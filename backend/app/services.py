"""Business logic shared by routes and the demo seeder: order lines, KOTs, settlement, stock, online orders.
Every outlet-scoped document carries `outlet_id`; functions take it from the order they work on."""
import json
import threading
import urllib.request

from fastapi import HTTPException

from .core import (PLATFORMS, business_date, clean, compute_totals, db, financial_year, get_settings, iso,
                   log_activity, new_id, next_seq, r2)

PLATFORM_LABEL = {"swiggy": "Swiggy", "zomato": "Zomato", "pos": "POS"}


# ---------------------------------------------------------------- order lines
def resolve_station(item: dict, s: dict) -> str:
    if item.get("station"):
        return item["station"]
    cat = db.menu_categories.find_one({"_id": item.get("category_id")}) or {}
    if cat.get("station"):
        return cat["station"]
    return (s.get("stations") or ["Kitchen"])[0]


def build_line(item: dict, s: dict, variation=None, addons=None, qty=1, note="", price_override=None,
               check_available=True) -> dict:
    if check_available and not item.get("available", True):
        raise HTTPException(400, f"'{item['name']}' abhi OFF hai (available nahi)")
    price = float(item.get("price") or 0)
    var_name = None
    variations = item.get("variations") or []
    if variations:
        v = next((v for v in variations if v.get("name") == variation), None) or variations[0]
        price = float(v.get("price") or 0)
        var_name = v.get("name")
    chosen = []
    for a in addons or []:
        name = a.get("name") if isinstance(a, dict) else a
        found = next((x for x in item.get("addons") or [] if x.get("name") == name), None)
        if found:
            chosen.append({"name": found["name"], "price": float(found.get("price") or 0)})
        elif isinstance(a, dict):
            chosen.append({"name": name, "price": float(a.get("price") or 0)})
    base = float(price_override) if price_override is not None else price
    unit = base + sum(a["price"] for a in chosen)
    rate = item.get("gst_rate")
    return {
        "line_id": new_id(),
        "item_id": item.get("_id"),
        "name": item["name"],
        "category_id": item.get("category_id"),
        "veg": item.get("veg", "veg"),
        "variation": var_name,
        "addons": chosen,
        "qty": float(qty),
        "price": r2(unit),
        "tax_rate": float(rate if rate not in (None, "") else s.get("default_gst", 5)),
        "station": resolve_station(item, s),
        "note": note or "",
        "kot_no": None,
        "status": "active",
    }


def order_label(order: dict) -> str:
    t = order.get("type")
    if t == "dine_in":
        return f"Table {order.get('table_name', '')}"
    if t == "online":
        pid = str((order.get("online") or {}).get("platform_order_id", ""))
        return f"{PLATFORM_LABEL.get(order.get('source'), 'Online')} #{pid[-6:]}"
    return f"{'Takeaway' if t == 'takeaway' else 'Delivery'} #{order.get('order_no')}"


def save_order(order: dict, s: dict | None = None):
    s = s or get_settings(order["outlet_id"])
    order["totals"] = compute_totals(order, s)
    order["updated_at"] = iso()
    db.orders.replace_one({"_id": order["_id"]}, order)
    return order


# ---------------------------------------------------------------- KOT
def make_kots(order: dict, line_ids: list, user_name: str, kind: str = "new", cancel_lines: list | None = None,
              when=None) -> list:
    oid = order["outlet_id"]
    bd = business_date(when, oid)
    if kind == "cancel":
        lines = cancel_lines or []
    else:
        lines = [l for l in order["items"] if l["line_id"] in line_ids and l.get("status") != "cancelled"]
    by_station: dict[str, list] = {}
    for l in lines:
        by_station.setdefault(l.get("station") or "Kitchen", []).append(l)
    kots = []
    for station, ls in by_station.items():
        kot_no = next_seq(f"{oid}:kot-{bd}")
        k = {
            "_id": new_id(),
            "outlet_id": oid,
            "kot_no": kot_no,
            "order_id": order["_id"],
            "order_no": order.get("order_no"),
            "label": order.get("label"),
            "type": order.get("type"),
            "source": order.get("source", "pos"),
            "station": station,
            "kind": kind,
            "items": [
                {"line_id": l["line_id"], "name": l["name"], "variation": l.get("variation"),
                 "addons": [a["name"] for a in l.get("addons", [])], "qty": l["qty"], "note": l.get("note", "")}
                for l in ls
            ],
            "order_note": order.get("note", ""),
            "status": "pending",
            "printed": False,
            "print_count": 0,
            "created_by": user_name,
            "created_at": iso(when),
            "business_date": bd,
        }
        db.kots.insert_one(k)
        kots.append(clean(k))
        if kind == "new":
            for l in ls:
                l["kot_no"] = kot_no
    if kind == "new" and kots:
        db.orders.update_one({"_id": order["_id"]}, {"$set": {"items": order["items"], "updated_at": iso()}})
    return kots


def send_pending_to_kitchen(order: dict, user: dict) -> list:
    pending = [l["line_id"] for l in order["items"] if l.get("kot_no") is None and l.get("status") != "cancelled"]
    if not pending:
        return []
    return make_kots(order, pending, user.get("name", ""))


def assign_bill_no(order: dict, s: dict, when=None):
    """Continuous invoice series per outlet per financial year (GST requirement)."""
    if not order.get("bill_no"):
        seq = next_seq(f"{order['outlet_id']}:bill-{financial_year(when)}")
        order["bill_no"] = f"{s.get('bill_prefix', '')}{seq}"


# ---------------------------------------------------------------- stock
def recipe_for_line(line: dict, item: dict) -> list:
    recipe = item.get("recipe") or []
    if line.get("variation"):
        v = next((v for v in item.get("variations") or [] if v.get("name") == line["variation"]), None)
        if v and v.get("recipe"):
            recipe = v["recipe"]
    return recipe


def move_stock_for_order(order: dict, user_name: str, sign: int, when=None):
    """sign=-1 deducts (sale), sign=+1 returns stock (void of a settled bill)."""
    oid = order["outlet_id"]
    lines = [l for l in order.get("items", []) if l.get("status") != "cancelled" and l.get("item_id")]
    if not lines:
        return
    ids = list({l["item_id"] for l in lines})
    items = {i["_id"]: i for i in db.menu_items.find({"_id": {"$in": ids}})}
    need: dict[str, float] = {}
    for l in lines:
        item = items.get(l["item_id"])
        if not item:
            continue
        for r in recipe_for_line(l, item):
            if r.get("material_id"):
                need[r["material_id"]] = need.get(r["material_id"], 0) + float(r.get("qty") or 0) * float(l["qty"])
    bd = business_date(when, oid)
    emptied = []
    for mid, q in need.items():
        m = db.materials.find_one({"_id": mid, "outlet_id": oid})
        if not m or not q:
            continue
        change = sign * q
        db.materials.update_one({"_id": mid}, {"$inc": {"stock": change}})
        after = float(m.get("stock", 0)) + change
        db.stock_ledger.insert_one({
            "_id": new_id(), "outlet_id": oid, "material_id": mid, "material_name": m["name"], "unit": m.get("unit"),
            "change": round(change, 4), "balance": round(after, 4),
            "value": r2(abs(change) * float(m.get("cost_per_unit") or 0)),
            "type": "sale" if sign < 0 else "void",
            "ref": order.get("bill_no") or f"Order #{order.get('order_no')}",
            "note": "", "user": user_name, "created_at": iso(when), "business_date": bd,
        })
        if after <= 0 < float(m.get("stock", 0)):
            emptied.append(mid)
    if emptied and sign < 0 and get_settings(oid).get("auto_off_on_stockout"):
        auto_off_items(oid, emptied)


def auto_off_items(oid: str, material_ids: list):
    names = []
    for item in db.menu_items.find({"outlet_id": oid, "available": True}):
        mats = {r.get("material_id") for r in item.get("recipe") or []}
        for v in item.get("variations") or []:
            mats |= {r.get("material_id") for r in v.get("recipe") or []}
        if mats & set(material_ids):
            db.menu_items.update_one({"_id": item["_id"]}, {"$set": {"available": False, "online_available": False}})
            names.append(item["name"])
            for p in PLATFORMS:
                push_event(oid, p, "item_availability", {"item_id": item["_id"], "online_code": item.get("online_code"),
                                                         "name": item["name"], "available": False})
    if names:
        log_activity(None, "auto_item_off", "Stock khatam, items OFF: " + ", ".join(names), oid=oid)


# ---------------------------------------------------------------- settlement
def settle_internal(order: dict, payments: list, user: dict, when=None, customer: dict | None = None) -> dict:
    oid = order["outlet_id"]
    s = get_settings(oid)
    if customer:
        order["customer"] = {**(order.get("customer") or {}), **customer}
    order["totals"] = compute_totals(order, s)
    total = order["totals"]["grand_total"]
    pays = [{"mode": p["mode"], "amount": r2(p["amount"])} for p in payments if float(p.get("amount") or 0) > 0]
    paid = sum(p["amount"] for p in pays)
    change = r2(max(0, paid - total))
    tendered = r2(paid)
    if change:
        # change is returned in cash; recorded amounts must equal the bill
        for p in pays:
            if p["mode"].lower() == "cash":
                p["amount"] = r2(p["amount"] - change)
                break
        else:
            pays[-1]["amount"] = r2(pays[-1]["amount"] - change)
    if not pays:
        pays = [{"mode": "Cash", "amount": total}]
    assign_bill_no(order, s, when)
    order.update({
        "status": "settled",
        "payments": pays,
        "tendered": tendered,
        "change": change,
        "settled_at": iso(when),
        "settled_by": user.get("_id"),
        "settled_by_name": user.get("name"),
        "business_date": business_date(when, oid),
        "updated_at": iso(when),
    })
    db.orders.replace_one({"_id": order["_id"]}, order)
    move_stock_for_order(order, user.get("name", ""), -1, when)
    cust = order.get("customer") or {}
    if cust.get("phone") and order.get("type") != "online":  # aggregators mask customer phones
        due = sum(p["amount"] for p in pays if p["mode"].lower() == "due")
        redeemed = sum(p["amount"] for p in pays if p["mode"].lower() == "points")
        earned = 0
        if s.get("loyalty_enabled", True):
            earned = int((total - redeemed) * float(s.get("loyalty_earn_pct") or 0) / 100)
        order["loyalty"] = {"earned": earned, "redeemed": redeemed}
        db.orders.update_one({"_id": order["_id"]}, {"$set": {"loyalty": order["loyalty"]}})
        st = {"phone": cust["phone"], "last_visit": iso(when), "last_outlet_id": oid}
        if cust.get("name"):
            st["name"] = cust["name"]
        if cust.get("address"):
            st["address"] = cust["address"]
        db.customers.update_one(
            {"_id": cust["phone"]},
            {"$set": st, "$setOnInsert": {"first_visit": iso(when)},
             "$inc": {"visits": 1, "total_spent": total, "due": due, "points": earned - redeemed}},
            upsert=True,
        )
    return order


# ---------------------------------------------------------------- online orders (Swiggy / Zomato)
def push_event(oid: str, platform: str, event: str, data: dict):
    """Send a status/menu event to the aggregator bridge (UrbanPiper / partner API) if an outbound URL is set."""
    s = get_settings(oid)
    cfg = (s.get("online") or {}).get(platform) or {}
    url = (cfg.get("outbound_url") or "").strip()
    entry = {"_id": new_id(), "outlet_id": oid, "platform": platform, "direction": "out", "event": event,
             "payload": data, "status": "not_configured" if not url else "sending", "response": "",
             "created_at": iso()}
    db.integration_log.insert_one(entry)
    if not url:
        return

    def _send():
        try:
            body = json.dumps({"event": event, "platform": platform, "outlet_id": oid, "data": data}).encode()
            req = urllib.request.Request(url, data=body, method="POST", headers={
                "Content-Type": "application/json", "X-Webhook-Secret": cfg.get("outbound_secret", "")})
            with urllib.request.urlopen(req, timeout=8) as resp:
                txt = resp.read(500).decode(errors="ignore")
                db.integration_log.update_one({"_id": entry["_id"]},
                                              {"$set": {"status": "sent", "response": f"{resp.status} {txt}"}})
        except Exception as e:  # noqa: BLE001
            db.integration_log.update_one({"_id": entry["_id"]},
                                          {"$set": {"status": "failed", "response": str(e)[:300]}})

    threading.Thread(target=_send, daemon=True).start()


def _match_menu_item(oid: str, it: dict):
    ext = str(it.get("external_id") or it.get("item_id") or "").strip()
    if ext:
        m = db.menu_items.find_one({"outlet_id": oid, "$or": [{"online_code": ext}, {"_id": ext}]})
        if m:
            return m
    name = str(it.get("name") or "").strip().lower()
    for m in db.menu_items.find({"outlet_id": oid}):
        if m["name"].strip().lower() == name:
            return m
    return None


def create_online_order(oid: str, platform: str, payload: dict, when=None, auto=True) -> dict:
    platform = platform.lower()
    if platform not in PLATFORMS:
        raise HTTPException(400, "Unknown platform")
    s = get_settings(oid)
    cfg = s["online"][platform]
    pid = str(payload.get("order_id") or payload.get("id") or "").strip()
    if not pid:
        raise HTTPException(400, "order_id required")
    dup = db.orders.find_one({"outlet_id": oid, "source": platform, "online.platform_order_id": pid})
    if dup:
        return dup
    lines = []
    for it in payload.get("items") or []:
        m = _match_menu_item(oid, it)
        price = it.get("price")
        if m:
            line = build_line(m, s, variation=it.get("variation"), addons=it.get("addons") or [],
                              qty=it.get("qty", 1), note=it.get("note", ""),
                              price_override=price, check_available=False)
        else:
            addons = [{"name": a.get("name"), "price": float(a.get("price") or 0)}
                      for a in it.get("addons") or [] if isinstance(a, dict)]
            line = {
                "line_id": new_id(), "item_id": None, "name": it.get("name", "Item"), "category_id": None,
                "veg": "veg", "variation": it.get("variation"), "addons": addons,
                "qty": float(it.get("qty", 1)), "price": r2(float(price or 0) + sum(a["price"] for a in addons)),
                "tax_rate": float(s.get("default_gst", 5)), "station": (s.get("stations") or ["Kitchen"])[0],
                "note": it.get("note", ""), "kot_no": None, "status": "active", "unmapped": True,
            }
        lines.append(line)
    if not lines:
        raise HTTPException(400, "Order has no items")
    bd = business_date(when, oid)
    order = {
        "_id": new_id(),
        "outlet_id": oid,
        "order_no": next_seq(f"{oid}:order-{bd}"),
        "type": "online",
        "source": platform,
        "table_id": None,
        "table_name": None,
        "customer": payload.get("customer") or {},
        "pax": None,
        "items": lines,
        "note": payload.get("instructions", ""),
        "discount": {"type": "flat", "value": float(payload.get("discount") or 0), "reason": "Platform offer"}
        if payload.get("discount") else None,
        "service_charge_pct": 0,
        "packaging_charge": float(payload.get("packaging_charge") or 0),
        "delivery_charge": float(payload.get("delivery_charge") or 0),
        "status": "open",
        "bill_no": None,
        "payments": [],
        "created_by": None,
        "created_by_name": PLATFORM_LABEL[platform],
        "created_at": iso(when),
        "updated_at": iso(when),
        "business_date": bd,
        "online": {
            "platform": platform,
            "platform_order_id": pid,
            "status": "placed",
            "payment": payload.get("payment", "prepaid"),
            "platform_total": payload.get("total"),
            "commission_pct": float(cfg.get("commission_pct") or 0),
            "placed_at": iso(when),
            "prep_time": None,
        },
    }
    order["label"] = order_label(order)
    order["totals"] = compute_totals(order, s)
    db.orders.insert_one(order)
    db.integration_log.insert_one({"_id": new_id(), "outlet_id": oid, "platform": platform, "direction": "in",
                                   "event": "order_placed", "payload": payload, "status": "received",
                                   "response": order["_id"], "created_at": iso(when)})
    if auto and cfg.get("auto_accept"):
        accept_online(order, int(cfg.get("default_prep_time") or 20), {"name": "Auto-accept"}, when)
    return order


def accept_online(order: dict, prep_time: int, user: dict, when=None) -> list:
    order["online"]["status"] = "accepted"
    order["online"]["prep_time"] = prep_time
    order["online"]["accepted_at"] = iso(when)
    db.orders.replace_one({"_id": order["_id"]}, order)
    kots = make_kots(order, [l["line_id"] for l in order["items"]], user.get("name", ""), when=when)
    push_event(order["outlet_id"], order["source"], "order_accepted",
               {"order_id": order["online"]["platform_order_id"], "prep_time": prep_time})
    return kots


def online_set_status(order: dict, status: str, user: dict, when=None):
    order["online"]["status"] = status
    order["online"][f"{status}_at"] = iso(when)
    db.orders.replace_one({"_id": order["_id"]}, order)
    push_event(order["outlet_id"], order["source"], f"order_{status}",
               {"order_id": order["online"]["platform_order_id"]})
    if status == "ready":
        db.kots.update_many({"order_id": order["_id"], "status": {"$in": ["pending", "preparing"]}},
                            {"$set": {"status": "ready"}})
    if status == "picked_up":
        settle_internal(order, [{"mode": f"Online-{PLATFORM_LABEL[order['source']]}",
                                 "amount": order["totals"]["grand_total"]}], user, when)
        db.kots.update_many({"order_id": order["_id"]}, {"$set": {"status": "served"}})
    return order
