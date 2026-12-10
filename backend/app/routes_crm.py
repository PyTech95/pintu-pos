"""Customer CRM (loyalty points, udhaar/due khata) and Day-End cash register."""
import re
from collections import Counter

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from .core import business_date, clean, db, get_settings, iso, log_activity, new_id, r2, report_outlets, require

router = APIRouter(prefix="/api", tags=["customers & cash register"])
anyone = require()


# ================================================================ customers (shared by all outlets of the client)
@router.get("/customers")
def customers(q: str = "", filter: str = "all", limit: int = 50, user=Depends(anyone)):
    query: dict = {}
    if q:
        rx = re.escape(q.strip())
        query["$or"] = [{"phone": {"$regex": rx}}, {"name": {"$regex": rx, "$options": "i"}}]
    if filter == "due":
        query["due"] = {"$gt": 0}
    rows = db.customers.find(query).sort("last_visit", -1).limit(min(limit, 2000))
    out = []
    for c in rows:
        d = clean(c)
        for k in ("due", "total_spent", "points"):
            d[k] = r2(d.get(k))
        out.append(d)
    return out


@router.get("/customers/{phone}")
def customer_detail(phone: str, user=Depends(anyone)):
    c = db.customers.find_one({"_id": phone})
    if not c:
        raise HTTPException(404, "Customer nahi mila")
    orders = list(db.orders.find({"customer.phone": phone, "status": "settled",
                                  "outlet_id": {"$in": user["allowed_outlet_ids"]}}).sort("created_at", -1).limit(30))
    fav = Counter()
    for o in orders:
        for l in o["items"]:
            if l.get("status") != "cancelled":
                fav[l["name"]] += l["qty"]
    names = {o["_id"]: o["name"] for o in db.outlets.find()}
    payments = [clean(p) for p in db.customer_payments.find({"phone": phone}).sort("created_at", -1).limit(30)]
    return {
        "customer": {**clean(c), "due": r2(c.get("due")), "points": r2(c.get("points")),
                     "total_spent": r2(c.get("total_spent"))},
        "orders": [{"id": o["_id"], "bill_no": o.get("bill_no"), "date": o.get("business_date"),
                    "outlet": names.get(o["outlet_id"], ""), "amount": o["totals"]["grand_total"],
                    "items": ", ".join(f"{l['qty']:g}x {l['name']}" for l in o["items"] if l.get("status") != "cancelled"),
                    "payments": o.get("payments", [])} for o in orders],
        "favourites": [{"name": n, "qty": q} for n, q in fav.most_common(5)],
        "due_payments": payments,
    }


class CustomerIn(BaseModel):
    name: str = ""
    phone: str
    address: str = ""
    birthday: str = ""
    note: str = ""


@router.post("/customers")
def save_customer(body: CustomerIn, user=Depends(require("billing", "reports"))):
    phone = re.sub(r"\D", "", body.phone)
    if len(phone) < 10:
        raise HTTPException(400, "Sahi mobile number daalein")
    db.customers.update_one({"_id": phone}, {
        "$set": {"name": body.name, "phone": phone, "address": body.address, "birthday": body.birthday,
                 "note": body.note},
        "$setOnInsert": {"visits": 0, "total_spent": 0.0, "due": 0.0, "points": 0.0, "first_visit": iso()}},
        upsert=True)
    return clean(db.customers.find_one({"_id": phone}))


class DueIn(BaseModel):
    amount: float
    mode: str = "Cash"
    note: str = ""


@router.post("/customers/{phone}/collect-due")
def collect_due(phone: str, body: DueIn, user=Depends(require("settle"))):
    c = db.customers.find_one({"_id": phone})
    if not c:
        raise HTTPException(404, "Customer nahi mila")
    due = r2(c.get("due"))
    amt = min(r2(body.amount), due)
    if amt <= 0:
        raise HTTPException(400, "Is customer ka koi due nahi hai")
    oid = user["outlet_id"]
    db.customer_payments.insert_one({
        "_id": new_id(), "outlet_id": oid, "phone": phone, "name": c.get("name", ""), "amount": amt,
        "mode": body.mode, "note": body.note, "by": user["name"], "created_at": iso(),
        "business_date": business_date(None, oid)})
    db.customers.update_one({"_id": phone}, {"$inc": {"due": -amt}})
    log_activity(user, "due_collect", f"Due collect {c.get('name', '')} {phone}: ₹{amt:g} ({body.mode})")
    return customer_detail(phone, user)


# ================================================================ Day-end cash register (per outlet per business day)
class OpenIn(BaseModel):
    opening_cash: float = 0


class CashEntryIn(BaseModel):
    type: str  # "in" | "out"
    amount: float
    reason: str = ""


class CloseIn(BaseModel):
    counted_cash: float
    note: str = ""


def _expected(oid: str, bd: str, sess: dict | None) -> dict:
    by_mode: dict[str, float] = {}
    orders = 0
    for o in db.orders.find({"outlet_id": oid, "status": "settled", "business_date": bd}):
        orders += 1
        for p in o.get("payments", []):
            by_mode[p["mode"]] = by_mode.get(p["mode"], 0) + float(p["amount"])
    cash_sales = by_mode.get("Cash", 0.0)
    due_cash = sum(p["amount"] for p in db.customer_payments.find({"outlet_id": oid, "business_date": bd})
                   if p["mode"].lower() == "cash")
    due_other = sum(p["amount"] for p in db.customer_payments.find({"outlet_id": oid, "business_date": bd})
                    if p["mode"].lower() != "cash")
    exp_cash = sum(e["amount"] for e in db.expenses.find({"outlet_id": oid, "date": bd}) if e.get("mode") == "Cash")
    pur_cash = 0.0
    for p in db.purchases.find({"outlet_id": oid}):
        pur_cash += sum(x["amount"] for x in p.get("payments", []) if x.get("date") == bd and x.get("mode") == "Cash")
    entries = (sess or {}).get("entries", [])
    cash_in = sum(e["amount"] for e in entries if e["type"] == "in")
    cash_out = sum(e["amount"] for e in entries if e["type"] == "out")
    opening = float((sess or {}).get("opening_cash") or 0)
    expected = opening + cash_sales + due_cash + cash_in - cash_out - exp_cash - pur_cash
    return {
        "orders": orders, "opening_cash": r2(opening), "cash_sales": r2(cash_sales), "due_collected_cash": r2(due_cash),
        "due_collected_other": r2(due_other), "cash_in": r2(cash_in), "cash_out": r2(cash_out),
        "cash_expenses": r2(exp_cash), "cash_purchases": r2(pur_cash), "expected_cash": r2(expected),
        "by_mode": [{"mode": k, "amount": r2(v)} for k, v in sorted(by_mode.items(), key=lambda x: -x[1])],
        "total_sales": r2(sum(by_mode.values())),
    }


def _session(oid, bd):
    return db.cash_sessions.find_one({"outlet_id": oid, "business_date": bd})


@router.get("/cash/today")
def cash_today(date: str | None = None, user=Depends(require("settle", "reports"))):
    oid = user["outlet_id"]
    bd = date or business_date(None, oid)
    sess = _session(oid, bd)
    calc = _expected(oid, bd, sess)
    running = db.orders.count_documents({"outlet_id": oid, "status": {"$in": ["open", "billed"]}})
    return {"date": bd, "session": clean(sess), "calc": calc if not (sess and sess.get("status") == "closed")
            else sess.get("calc", calc), "running_orders": running}


@router.post("/cash/open")
def cash_open(body: OpenIn, user=Depends(require("settle"))):
    oid = user["outlet_id"]
    bd = business_date(None, oid)
    if _session(oid, bd):
        raise HTTPException(400, "Aaj ka register pehle se khula hai")
    db.cash_sessions.insert_one({"_id": new_id(), "outlet_id": oid, "business_date": bd,
                                 "opening_cash": r2(body.opening_cash), "opened_by": user["name"],
                                 "opened_at": iso(), "entries": [], "status": "open"})
    log_activity(user, "cash_open", f"Register open — opening cash ₹{body.opening_cash:g}")
    return cash_today(None, user)


@router.post("/cash/entry")
def cash_entry(body: CashEntryIn, user=Depends(require("settle"))):
    oid = user["outlet_id"]
    bd = business_date(None, oid)
    sess = _session(oid, bd)
    if not sess or sess.get("status") != "open":
        raise HTTPException(400, "Pehle aaj ka register open karein")
    if body.type not in ("in", "out") or body.amount <= 0:
        raise HTTPException(400, "Entry galat hai")
    if not body.reason.strip():
        raise HTTPException(400, "Reason likhiye")
    db.cash_sessions.update_one({"_id": sess["_id"]}, {"$push": {"entries": {
        "type": body.type, "amount": r2(body.amount), "reason": body.reason, "by": user["name"], "at": iso()}}})
    log_activity(user, "cash_entry", f"Cash {body.type.upper()} ₹{body.amount:g} — {body.reason}")
    return cash_today(None, user)


@router.post("/cash/close")
def cash_close(body: CloseIn, user=Depends(require("settle"))):
    oid = user["outlet_id"]
    bd = business_date(None, oid)
    sess = _session(oid, bd)
    if not sess:
        db.cash_sessions.insert_one({"_id": new_id(), "outlet_id": oid, "business_date": bd, "opening_cash": 0.0,
                                     "opened_by": user["name"], "opened_at": iso(), "entries": [], "status": "open"})
        sess = _session(oid, bd)
    if sess.get("status") == "closed":
        raise HTTPException(400, "Aaj ka register pehle se close hai")
    calc = _expected(oid, bd, sess)
    diff = r2(body.counted_cash - calc["expected_cash"])
    db.cash_sessions.update_one({"_id": sess["_id"]}, {"$set": {
        "status": "closed", "counted_cash": r2(body.counted_cash), "difference": diff, "calc": calc,
        "closed_by": user["name"], "closed_at": iso(), "note": body.note}})
    limit = float(get_settings(oid).get("cash_short_alert") or 0)
    tag = "SHORT" if diff < 0 else ("EXCESS" if diff > 0 else "OK")
    log_activity(user, "cash_short" if diff < 0 and abs(diff) >= limit else "cash_close",
                 f"Day close: expected ₹{calc['expected_cash']:g}, counted ₹{body.counted_cash:g} → {tag} ₹{abs(diff):g}")
    return cash_today(None, user)


@router.get("/cash/history")
def cash_history(frm: str | None = None, to: str | None = None, outlet: str | None = None,
                 user=Depends(require("reports"))):
    outs = report_outlets(user, outlet)
    q: dict = {"outlet_id": {"$in": outs}}
    if frm or to:
        q["business_date"] = {}
        if frm:
            q["business_date"]["$gte"] = frm
        if to:
            q["business_date"]["$lte"] = to
    names = {o["_id"]: o["name"] for o in db.outlets.find()}
    return [{**clean(s), "outlet_name": names.get(s["outlet_id"], "")}
            for s in db.cash_sessions.find(q).sort("business_date", -1).limit(400)]
