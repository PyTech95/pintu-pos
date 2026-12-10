import random
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from .core import (PLATFORMS, business_date, clean, compute_totals, db, get_settings, has_perm, iso, log_activity,
                   new_id, next_seq, require)
from .services import (accept_online, assign_bill_no, build_line, create_online_order, make_kots,
                       move_stock_for_order, online_set_status, order_label, push_event, save_order,
                       send_pending_to_kitchen, settle_internal)

router = APIRouter(prefix="/api", tags=["orders & KOT"])
anyone = require()
ACTIVE = ["open", "billed"]


class LineIn(BaseModel):
    item_id: str
    variation: str | None = None
    addons: list[str] = []
    qty: float = 1
    note: str = ""


class OrderIn(BaseModel):
    type: Literal["dine_in", "takeaway", "delivery"] = "dine_in"
    table_id: str | None = None
    customer: dict | None = None
    pax: int | None = None
    items: list[LineIn] = []
    kot: bool = True
    note: str = ""


def _get(user, oid: str) -> dict:
    o = db.orders.find_one({"_id": oid, "outlet_id": user["outlet_id"]})
    if not o:
        raise HTTPException(404, "Order nahi mila")
    return o


def _get_active(user, oid: str) -> dict:
    o = _get(user, oid)
    if o["status"] not in ACTIVE:
        raise HTTPException(400, f"Yeh order pehle se {o['status']} hai")
    return o


def _lines(user, items: list[LineIn], s: dict) -> list:
    if not items:
        return []
    ids = list({i.item_id for i in items})
    menu = {m["_id"]: m for m in db.menu_items.find({"_id": {"$in": ids}, "outlet_id": user["outlet_id"]})}
    out = []
    for li in items:
        m = menu.get(li.item_id)
        if not m:
            raise HTTPException(400, "Menu item nahi mila (shayad delete ho gaya)")
        if li.qty <= 0:
            continue
        out.append(build_line(m, s, li.variation, li.addons, li.qty, li.note))
    return out


def _out(order, kots=None):
    return {"order": clean(order), "kots": kots or []}


@router.get("/orders")
def list_orders(status: str | None = None, type: str | None = None, frm: str | None = None, to: str | None = None,
                q: str | None = None, limit: int = 300, user=Depends(anyone)):
    query: dict = {"outlet_id": user["outlet_id"]}
    if status:
        query["status"] = {"$in": status.split(",")}
    if type:
        query["type"] = {"$in": type.split(",")}
    if frm or to:
        query["business_date"] = {}
        if frm:
            query["business_date"]["$gte"] = frm
        if to:
            query["business_date"]["$lte"] = to
    rows = db.orders.find(query).sort("created_at", -1).limit(min(limit, 3000))
    out = []
    ql = (q or "").strip().lower()
    for o in rows:
        if ql:
            hay = " ".join(str(x) for x in [o.get("bill_no"), o.get("order_no"), o.get("label"),
                                             (o.get("customer") or {}).get("phone"),
                                             (o.get("customer") or {}).get("name")]).lower()
            if ql not in hay:
                continue
        out.append(clean(o))
    return out


@router.get("/orders/{oid}")
def get_order(oid: str, user=Depends(anyone)):
    o = _get(user, oid)
    return {"order": clean(o), "kots": [clean(k) for k in db.kots.find({"order_id": oid}).sort("kot_no", 1)]}


@router.post("/orders")
def create_order(body: OrderIn, user=Depends(require("billing"))):
    outlet = user["outlet_id"]
    s = get_settings(outlet)
    table = None
    if body.type == "dine_in":
        if not body.table_id:
            raise HTTPException(400, "Dine-in ke liye table chuniye")
        table = db.tables.find_one({"_id": body.table_id, "outlet_id": outlet})
        if not table:
            raise HTTPException(404, "Table nahi mili")
        running = db.orders.find_one({"outlet_id": outlet, "table_id": body.table_id, "status": {"$in": ACTIVE}})
        if running:
            raise HTTPException(409, {"message": f"Table {table['name']} par pehle se order chal raha hai",
                                      "order_id": running["_id"]})
    lines = _lines(user, body.items, s)
    bd = business_date(None, outlet)
    order = {
        "_id": new_id(),
        "outlet_id": outlet,
        "order_no": next_seq(f"{outlet}:order-{bd}"),
        "type": body.type,
        "source": "pos",
        "table_id": table["_id"] if table else None,
        "table_name": table["name"] if table else None,
        "area_id": table.get("area_id") if table else None,
        "customer": body.customer or {},
        "pax": body.pax,
        "items": lines,
        "note": body.note,
        "discount": None,
        "service_charge_pct": float(s.get("service_charge_pct") or 0) if body.type == "dine_in" else 0,
        "packaging_charge": float(s.get("packaging_charge") or 0) if body.type != "dine_in" else 0,
        "delivery_charge": 0,
        "status": "open",
        "bill_no": None,
        "payments": [],
        "print_count": 0,
        "created_by": user["_id"],
        "created_by_name": user["name"],
        "created_at": iso(),
        "business_date": bd,
    }
    order["label"] = order_label(order)
    order["totals"] = compute_totals(order, s)
    order["updated_at"] = iso()
    db.orders.insert_one(order)
    kots = make_kots(order, [l["line_id"] for l in lines], user["name"]) if body.kot and lines else []
    return _out(db.orders.find_one({"_id": order["_id"]}), kots)


class AddItemsIn(BaseModel):
    items: list[LineIn]
    kot: bool = True


@router.post("/orders/{oid}/add-items")
def add_items(oid: str, body: AddItemsIn, user=Depends(require("billing"))):
    s = get_settings(user["outlet_id"])
    o = _get_active(user, oid)
    if o.get("type") == "online":
        raise HTTPException(400, "Online order mein items add nahi ho sakte")
    lines = _lines(user, body.items, s)
    o["items"].extend(lines)
    o["status"] = "open"
    save_order(o, s)
    kots = make_kots(o, [l["line_id"] for l in lines], user["name"]) if body.kot and lines else []
    return _out(db.orders.find_one({"_id": oid}), kots)


@router.post("/orders/{oid}/kot")
def send_kot(oid: str, user=Depends(require("billing"))):
    o = _get_active(user, oid)
    kots = send_pending_to_kitchen(o, user)
    return _out(db.orders.find_one({"_id": oid}), kots)


class CancelItemIn(BaseModel):
    line_id: str
    qty: float | None = None
    reason: str = ""


@router.post("/orders/{oid}/cancel-item")
def cancel_item(oid: str, body: CancelItemIn, user=Depends(require("billing"))):
    s = get_settings(user["outlet_id"])
    o = _get_active(user, oid)
    line = next((l for l in o["items"] if l["line_id"] == body.line_id and l.get("status") != "cancelled"), None)
    if not line:
        raise HTTPException(404, "Item nahi mila")
    cq = min(float(body.qty or line["qty"]), float(line["qty"]))
    kots = []
    if line.get("kot_no") is None:
        if cq >= line["qty"]:
            o["items"] = [l for l in o["items"] if l["line_id"] != line["line_id"]]
        else:
            line["qty"] = line["qty"] - cq
    else:
        if not has_perm(user, "cancel"):
            raise HTTPException(403, "KOT ho chuke item ko cancel karne ki permission nahi hai (Manager se karwayein)")
        if not body.reason:
            raise HTTPException(400, "Cancel ka reason likhiye")
        if cq >= line["qty"]:
            line.update({"status": "cancelled", "cancel_reason": body.reason, "cancelled_by": user["name"],
                         "cancelled_at": iso()})
            cancelled = dict(line)
        else:
            line["qty"] = line["qty"] - cq
            cancelled = {**line, "line_id": new_id(), "qty": cq, "status": "cancelled", "cancel_reason": body.reason,
                         "cancelled_by": user["name"], "cancelled_at": iso()}
            o["items"].append(cancelled)
        kots = make_kots(o, [], user["name"], kind="cancel", cancel_lines=[cancelled])
        log_activity(user, "item_cancel", f"{o['label']}: {cq:g} x {line['name']} cancel — {body.reason}", oid)
    o["status"] = "open"
    save_order(o, s)
    return _out(db.orders.find_one({"_id": oid}), kots)


class PatchOrderIn(BaseModel):
    customer: dict | None = None
    pax: int | None = None
    note: str | None = None
    discount: dict | None = None  # {"type": "percent"|"flat", "value": 10, "reason": ""}
    remove_discount: bool = False
    service_charge_pct: float | None = None
    packaging_charge: float | None = None
    delivery_charge: float | None = None


@router.patch("/orders/{oid}")
def patch_order(oid: str, body: PatchOrderIn, user=Depends(require("billing"))):
    s = get_settings(user["outlet_id"])
    o = _get_active(user, oid)
    before = o["totals"]["grand_total"]
    if body.customer is not None:
        o["customer"] = body.customer
    if body.pax is not None:
        o["pax"] = body.pax
    if body.note is not None:
        o["note"] = body.note
    if body.remove_discount:
        o["discount"] = None
    if body.discount is not None:
        if not has_perm(user, "discount"):
            raise HTTPException(403, "Discount dene ki permission nahi hai")
        val = float(body.discount.get("value") or 0)
        typ = body.discount.get("type", "percent")
        if val < 0 or (typ == "percent" and val > 100):
            raise HTTPException(400, "Discount value galat hai")
        o["discount"] = {"type": typ, "value": val, "reason": body.discount.get("reason", ""), "by": user["name"],
                         "by_id": user["_id"]}
        log_activity(user, "discount", f"{o['label']}: {val:g}{'%' if typ == 'percent' else ' ₹'} discount — "
                                       f"{body.discount.get('reason', '')}", oid)
    for k in ("service_charge_pct", "packaging_charge", "delivery_charge"):
        v = getattr(body, k)
        if v is not None:
            o[k] = max(0.0, float(v))
    save_order(o, s)
    if o["totals"]["grand_total"] != before and o["status"] == "billed":
        db.orders.update_one({"_id": oid}, {"$set": {"status": "open"}})
    return _out(db.orders.find_one({"_id": oid}))


@router.post("/orders/{oid}/bill")
def print_bill(oid: str, user=Depends(require("billing"))):
    s = get_settings(user["outlet_id"])
    o = _get(user, oid)
    if o["status"] in ("cancelled", "merged"):
        raise HTTPException(400, "Cancelled order ka bill nahi banta")
    kots = []
    if o["status"] in ACTIVE:
        if s.get("kot_on_bill", True):
            kots = send_pending_to_kitchen(o, user)
            o = _get(user, oid)
        if not [l for l in o["items"] if l.get("status") != "cancelled"]:
            raise HTTPException(400, "Order mein koi item nahi hai")
        assign_bill_no(o, s)
        o["status"] = "billed"
    o["print_count"] = int(o.get("print_count") or 0) + 1
    if o["print_count"] > 1:
        log_activity(user, "bill_reprint", f"Bill {o.get('bill_no')} reprint (#{o['print_count']})", oid)
    save_order(o, s) if o["status"] in ACTIVE else db.orders.update_one(
        {"_id": oid}, {"$set": {"print_count": o["print_count"]}})
    return _out(db.orders.find_one({"_id": oid}), kots)


class PaymentIn(BaseModel):
    mode: str
    amount: float


class SettleIn(BaseModel):
    payments: list[PaymentIn]
    customer: dict | None = None


@router.post("/orders/{oid}/settle")
def settle(oid: str, body: SettleIn, user=Depends(require("settle"))):
    o = _get_active(user, oid)
    if o.get("type") == "online":
        raise HTTPException(400, "Online order 'Picked up' par apne aap settle hota hai")
    s = get_settings(user["outlet_id"])
    kots = send_pending_to_kitchen(o, user) if s.get("kot_on_bill", True) else []
    o = _get(user, oid)
    if not [l for l in o["items"] if l.get("status") != "cancelled"]:
        raise HTTPException(400, "Order mein koi item nahi hai")
    if body.customer:
        o["customer"] = {**(o.get("customer") or {}), **{k: v for k, v in body.customer.items() if v}}
    total = compute_totals(o, s)["grand_total"]
    paid = sum(p.amount for p in body.payments)
    if paid + 0.009 < total:
        raise HTTPException(400, f"Payment kam hai: ₹{paid:g} mila, bill ₹{total:g} ka hai")
    phone = (o.get("customer") or {}).get("phone")
    if any(p.mode.lower() == "due" and p.amount > 0 for p in body.payments) and not phone:
        raise HTTPException(400, "Due (udhaar) ke liye customer ka phone number zaroori hai")
    pts = sum(p.amount for p in body.payments if p.mode.lower() == "points")
    if pts > 0:
        cust = db.customers.find_one({"_id": phone}) if phone else None
        if not cust or float(cust.get("points") or 0) + 0.001 < pts:
            raise HTTPException(400, f"Customer ke paas itne loyalty points nahi hain "
                                     f"(available: {int((cust or {}).get('points') or 0)})")
    o = settle_internal(o, [p.model_dump() for p in body.payments], user)
    log_activity(user, "settle", f"Bill {o['bill_no']} settle ₹{o['totals']['grand_total']:g} — "
                                 + ", ".join(f"{p['mode']} {p['amount']:g}" for p in o["payments"]), oid)
    return _out(o, kots)


class ReasonIn(BaseModel):
    reason: str = ""


@router.post("/orders/{oid}/cancel")
def cancel_order(oid: str, body: ReasonIn, user=Depends(require("billing"))):
    o = _get(user, oid)
    if o["status"] in ("cancelled", "merged"):
        raise HTTPException(400, "Order pehle se cancelled hai")
    sent = [l for l in o["items"] if l.get("status") != "cancelled" and l.get("kot_no")]
    serious = bool(sent) or o["status"] == "settled"
    if serious and not has_perm(user, "cancel"):
        raise HTTPException(403, "Is order ko cancel karne ki permission nahi hai")
    if serious and not body.reason:
        raise HTTPException(400, "Cancel ka reason likhiye")
    if o["status"] == "settled":
        move_stock_for_order(o, user["name"], +1)
        cust = o.get("customer") or {}
        if cust.get("phone"):
            due = sum(p["amount"] for p in o.get("payments", []) if p["mode"].lower() == "due")
            loy = o.get("loyalty") or {}
            db.customers.update_one({"_id": cust["phone"]}, {"$inc": {
                "visits": -1, "total_spent": -o["totals"]["grand_total"], "due": -due,
                "points": -float(loy.get("earned") or 0) + float(loy.get("redeemed") or 0)}})
    elif sent:
        make_kots(o, [], user["name"], kind="cancel", cancel_lines=sent)
    o.update({"prev_status": o["status"], "status": "cancelled", "cancel_reason": body.reason,
              "cancelled_by": user["name"], "cancelled_at": iso()})
    if o.get("type") == "online" and o.get("online") and o["prev_status"] != "settled":
        o["online"]["status"] = "rejected"
    db.orders.replace_one({"_id": oid}, o)
    if serious:
        log_activity(user, "order_cancel", f"{o['label']} {o.get('bill_no') or ''} cancel "
                                           f"(₹{o['totals']['grand_total']:g}) — {body.reason}", oid)
    return _out(o)


class MoveIn(BaseModel):
    table_id: str


@router.post("/orders/{oid}/move-table")
def move_table(oid: str, body: MoveIn, user=Depends(require("billing"))):
    o = _get_active(user, oid)
    if o["type"] != "dine_in":
        raise HTTPException(400, "Sirf dine-in order shift hota hai")
    t = db.tables.find_one({"_id": body.table_id, "outlet_id": user["outlet_id"]})
    if not t:
        raise HTTPException(404, "Table nahi mili")
    if db.orders.find_one({"outlet_id": user["outlet_id"], "table_id": t["_id"], "status": {"$in": ACTIVE}}):
        raise HTTPException(400, f"Table {t['name']} khali nahi hai — Merge use karein")
    old = o.get("table_name")
    o.update({"table_id": t["_id"], "table_name": t["name"], "area_id": t.get("area_id")})
    o["label"] = order_label(o)
    save_order(o)
    db.kots.update_many({"order_id": oid}, {"$set": {"label": o["label"]}})
    log_activity(user, "table_move", f"Table {old} → {t['name']}", oid)
    return _out(db.orders.find_one({"_id": oid}))


class MergeIn(BaseModel):
    target_order_id: str


@router.post("/orders/{oid}/merge")
def merge_orders(oid: str, body: MergeIn, user=Depends(require("billing"))):
    src = _get_active(user, oid)
    dst = _get_active(user, body.target_order_id)
    if src["_id"] == dst["_id"]:
        raise HTTPException(400, "Same order")
    dst["items"].extend(src["items"])
    dst["status"] = "open"
    save_order(dst)
    src.update({"items": [], "status": "merged", "merged_into": dst["_id"], "cancelled_at": iso()})
    save_order(src)
    db.kots.update_many({"order_id": src["_id"]}, {"$set": {"order_id": dst["_id"], "label": dst["label"]}})
    log_activity(user, "table_merge", f"{src['label']} merge into {dst['label']}", dst["_id"])
    return _out(db.orders.find_one({"_id": dst["_id"]}))


# ================================================================ KOT / kitchen
@router.get("/kots")
def list_kots(station: str | None = None, scope: str = "active", user=Depends(require("kitchen", "billing"))):
    q: dict = {"outlet_id": user["outlet_id"], "business_date": business_date(None, user["outlet_id"])}
    if scope == "active":
        q["status"] = {"$in": ["pending", "preparing", "ready"]}
    if station:
        q["station"] = {"$in": station.split(",")}
    return [clean(k) for k in db.kots.find(q).sort("created_at", 1)]


@router.get("/kots/unprinted")
def unprinted_kots(stations: str = "", user=Depends(anyone)):
    q: dict = {"outlet_id": user["outlet_id"], "printed": False,
               "business_date": business_date(None, user["outlet_id"])}
    if stations:
        q["station"] = {"$in": stations.split(",")}
    return [clean(k) for k in db.kots.find(q).sort("created_at", 1).limit(50)]


@router.post("/kots/{kid}/claim-print")
def claim_print(kid: str, user=Depends(anyone)):
    """Atomic: only one device auto-prints a KOT (no double printing)."""
    res = db.kots.find_one_and_update({"_id": kid, "outlet_id": user["outlet_id"], "printed": False},
                                      {"$set": {"printed": True, "printed_at": iso()}, "$inc": {"print_count": 1}})
    return {"claimed": res is not None, "kot": clean(db.kots.find_one({"_id": kid}))}


@router.post("/kots/{kid}/reprint")
def reprint_kot(kid: str, user=Depends(anyone)):
    db.kots.update_one({"_id": kid, "outlet_id": user["outlet_id"]},
                       {"$set": {"printed": True}, "$inc": {"print_count": 1}})
    return clean(db.kots.find_one({"_id": kid}))


class KotStatusIn(BaseModel):
    status: Literal["pending", "preparing", "ready", "served"]


@router.patch("/kots/{kid}")
def kot_status(kid: str, body: KotStatusIn, user=Depends(require("kitchen", "billing"))):
    q = {"_id": kid, "outlet_id": user["outlet_id"]}
    if not db.kots.find_one(q):
        raise HTTPException(404, "KOT nahi mila")
    db.kots.update_one(q, {"$set": {"status": body.status, f"{body.status}_at": iso()}})
    return clean(db.kots.find_one(q))


# ================================================================ online orders (Swiggy / Zomato)
@router.post("/online/webhook/{outlet_id}/{platform}")
def online_webhook(outlet_id: str, platform: str, payload: dict, key: str = ""):
    """Aggregator bridge (UrbanPiper / partner API / middleware) posts orders here.
    URL: /api/online/webhook/<outlet_id>/swiggy?key=<webhook_secret of that outlet>"""
    if not db.outlets.find_one({"_id": outlet_id, "active": True}):
        raise HTTPException(404, "Outlet not found")
    s = get_settings(outlet_id)
    if key != s.get("webhook_secret"):
        raise HTTPException(401, "Invalid webhook key")
    platform = platform.lower()
    if platform not in PLATFORMS:
        raise HTTPException(400, "Unknown platform")
    if not s["online"][platform].get("enabled", True):
        raise HTTPException(403, "Platform disabled")
    event = payload.get("event", "order_placed")
    if event in ("order_cancelled", "cancelled"):
        o = db.orders.find_one({"outlet_id": outlet_id, "source": platform,
                                "online.platform_order_id": str(payload.get("order_id"))})
        if o and o["status"] in ACTIVE:
            sent = [l for l in o["items"] if l.get("kot_no") and l.get("status") != "cancelled"]
            if sent:
                make_kots(o, [], platform.title(), kind="cancel", cancel_lines=sent)
            o["online"]["status"] = "cancelled_by_platform"
            o.update({"status": "cancelled", "cancel_reason": payload.get("reason", "Cancelled by platform"),
                      "cancelled_by": platform.title(), "cancelled_at": iso(), "prev_status": "open"})
            db.orders.replace_one({"_id": o["_id"]}, o)
        return {"ok": True}
    o = create_online_order(outlet_id, platform, payload)
    return {"ok": True, "order_id": o["_id"], "status": o["online"]["status"]}


@router.get("/online/orders")
def online_orders(scope: str = "active", user=Depends(require("online", "kitchen"))):
    q: dict = {"outlet_id": user["outlet_id"], "type": "online"}
    if scope == "active":
        q["status"] = {"$in": ACTIVE}
    else:
        q["business_date"] = business_date(None, user["outlet_id"])
    return [clean(o) for o in db.orders.find(q).sort("created_at", -1).limit(200)]


class AcceptIn(BaseModel):
    prep_time: int = 20


@router.post("/online/orders/{oid}/accept")
def online_accept(oid: str, body: AcceptIn, user=Depends(require("online"))):
    o = _get_active(user, oid)
    if o["online"]["status"] != "placed":
        raise HTTPException(400, "Order pehle se accept/reject ho chuka hai")
    kots = accept_online(o, body.prep_time, user)
    log_activity(user, "online_accept", f"{o['label']} accept ({body.prep_time} min)", oid)
    return _out(db.orders.find_one({"_id": oid}), kots)


@router.post("/online/orders/{oid}/reject")
def online_reject(oid: str, body: ReasonIn, user=Depends(require("online"))):
    o = _get_active(user, oid)
    if o["online"]["status"] != "placed":
        raise HTTPException(400, "Accept ho chuka order reject nahi hota — Cancel use karein")
    o["online"]["status"] = "rejected"
    o.update({"status": "cancelled", "cancel_reason": body.reason or "Rejected", "cancelled_by": user["name"],
              "cancelled_at": iso(), "prev_status": "open"})
    db.orders.replace_one({"_id": oid}, o)
    push_event(o["outlet_id"], o["source"], "order_rejected",
               {"order_id": o["online"]["platform_order_id"], "reason": body.reason})
    log_activity(user, "online_reject", f"{o['label']} reject — {body.reason}", oid)
    return _out(o)


class OnlineStatusIn(BaseModel):
    status: Literal["ready", "picked_up"]


@router.post("/online/orders/{oid}/status")
def online_status(oid: str, body: OnlineStatusIn, user=Depends(require("online", "kitchen"))):
    o = _get_active(user, oid)
    if o["online"]["status"] == "placed":
        raise HTTPException(400, "Pehle order accept karein")
    online_set_status(o, body.status, user)
    if body.status == "picked_up":
        log_activity(user, "online_dispatch", f"{o['label']} rider ko diya", oid)
    return _out(db.orders.find_one({"_id": oid}))


class StoreIn(BaseModel):
    platform: str
    open: bool


@router.post("/online/store-status")
def store_status(body: StoreIn, user=Depends(require("online"))):
    p = body.platform.lower()
    if p not in PLATFORMS:
        raise HTTPException(400, "Unknown platform")
    oid = user["outlet_id"]
    get_settings(oid)
    db.settings.update_one({"_id": oid}, {"$set": {f"online.{p}.store_open": body.open}}, upsert=True)
    push_event(oid, p, "store_status", {"open": body.open})
    log_activity(user, "store_toggle", f"{p.title()} store {'OPEN' if body.open else 'CLOSED'}")
    return get_settings(oid)["online"]


@router.post("/online/simulate/{platform}")
def simulate(platform: str, user=Depends(require("online"))):
    """Creates a realistic test order — for staff training & demo before the live aggregator link is set up."""
    oid = user["outlet_id"]
    items = list(db.menu_items.find({"outlet_id": oid, "online_available": True, "available": True}))
    if not items:
        raise HTTPException(400, "Online ON items nahi hain")
    pick = random.sample(items, k=min(len(items), random.randint(1, 3)))
    names = ["Rahul Sharma", "Priya Verma", "Amit Kumar", "Neha Gupta", "Rohit Singh", "Sneha Iyer"]
    payload = {
        "order_id": f"{platform[:2].upper()}{random.randint(10**8, 10**9 - 1)}",
        "customer": {"name": random.choice(names), "phone": f"9{random.randint(10**8, 10**9 - 1)}",
                     "address": "Sector 45, Gurugram"},
        "items": [{"external_id": i.get("online_code") or i["_id"], "name": i["name"],
                   "variation": (i.get("variations") or [{}])[0].get("name"), "qty": random.randint(1, 2),
                   "price": (i.get("variations") or [{}])[0].get("price") or i.get("online_price") or i["price"]}
                  for i in pick],
        "packaging_charge": 20,
        "payment": random.choice(["prepaid", "prepaid", "cod"]),
        "instructions": random.choice(["", "Less spicy please", "Extra onion", "Don't ring the bell"]),
    }
    return _out(create_online_order(oid, platform, payload))


@router.get("/online/logs")
def online_logs(limit: int = 100, user=Depends(require("online", "settings"))):
    return [clean(l) for l in db.integration_log.find({"outlet_id": user["outlet_id"]}).sort("created_at", -1)
            .limit(min(limit, 500))]
