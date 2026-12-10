import datetime as dt
from collections import defaultdict

from fastapi import APIRouter, Depends

from .core import business_date, clean, db, r2, report_outlets, require

router = APIRouter(prefix="/api", tags=["reports"])
TYPE_LABEL = {"dine_in": "Dine-in", "takeaway": "Takeaway", "delivery": "Delivery", "online": "Online"}
SRC_LABEL = {"pos": "POS (Counter)", "swiggy": "Swiggy", "zomato": "Zomato"}


def _range(frm, to, user=None):
    today = business_date(None, (user or {}).get("outlet_id"))
    return frm or today, to or today


def _settled(outs, frm, to):
    return list(db.orders.find({"outlet_id": {"$in": outs}, "status": "settled",
                                "business_date": {"$gte": frm, "$lte": to}}))


def _oq(outs):
    return {"outlet_id": {"$in": outs}}


def _sum(rows, key):
    return r2(sum(float(r.get(key) or 0) for r in rows))


def _money_block(orders):
    t = [o["totals"] for o in orders]
    return {
        "orders": len(orders),
        "gross": _sum(t, "subtotal"),
        "discount": _sum(t, "discount"),
        "service_charge": _sum(t, "service_charge"),
        "packaging_charge": _sum(t, "packaging_charge"),
        "delivery_charge": _sum(t, "delivery_charge"),
        "tax": _sum(t, "tax"),
        "cgst": _sum(t, "cgst"),
        "sgst": _sum(t, "sgst"),
        "round_off": _sum(t, "round_off"),
        "total": _sum(t, "grand_total"),
        "net_sales": r2(_sum(t, "grand_total") - _sum(t, "tax") - _sum(t, "round_off")),
    }


@router.get("/reports/summary")
def summary(frm: str | None = None, to: str | None = None, outlet: str | None = None, user=Depends(require("reports"))):
    frm, to = _range(frm, to, user)
    outs = report_outlets(user, outlet)
    orders = _settled(outs, frm, to)
    out = {"from": frm, "to": to, **_money_block(orders)}
    out["avg_order"] = r2(out["total"] / out["orders"]) if out["orders"] else 0
    out["pax"] = sum(int(o.get("pax") or 0) for o in orders)
    modes, types, sources = defaultdict(float), defaultdict(lambda: [0, 0.0]), defaultdict(lambda: [0, 0.0])
    for o in orders:
        for p in o.get("payments", []):
            modes[p["mode"]] += float(p["amount"])
        types[TYPE_LABEL.get(o["type"], o["type"])][0] += 1
        types[TYPE_LABEL.get(o["type"], o["type"])][1] += o["totals"]["grand_total"]
        sources[SRC_LABEL.get(o.get("source", "pos"), o.get("source"))][0] += 1
        sources[SRC_LABEL.get(o.get("source", "pos"), o.get("source"))][1] += o["totals"]["grand_total"]
    out["by_payment"] = [{"mode": k, "amount": r2(v)} for k, v in sorted(modes.items(), key=lambda x: -x[1])]
    out["by_type"] = [{"type": k, "orders": v[0], "amount": r2(v[1])} for k, v in types.items()]
    out["by_source"] = [{"source": k, "orders": v[0], "amount": r2(v[1])} for k, v in sources.items()]
    cancelled = list(db.orders.find({**_oq(outs), "status": "cancelled", "business_date": {"$gte": frm, "$lte": to}}))
    out["cancelled_orders"] = len(cancelled)
    out["cancelled_amount"] = r2(sum(o["totals"]["grand_total"] for o in cancelled))
    cancelled_items = [l for o in orders + cancelled for l in o["items"] if l.get("status") == "cancelled"]
    out["cancelled_items"] = len(cancelled_items)
    out["cancelled_items_amount"] = r2(sum(l["price"] * l["qty"] for l in cancelled_items))
    out["online_commission"] = r2(sum(o["totals"]["grand_total"] * float((o.get("online") or {}).get("commission_pct") or 0) / 100
                                      for o in orders if o["type"] == "online"))
    purchases = list(db.purchases.find({**_oq(outs), "date": {"$gte": frm, "$lte": to}}))
    expenses = list(db.expenses.find({**_oq(outs), "date": {"$gte": frm, "$lte": to}}))
    out["purchase_total"] = _sum(purchases, "total")
    out["expense_total"] = _sum(expenses, "amount")
    exp_cat = defaultdict(float)
    for e in expenses:
        exp_cat[e["category"]] += e["amount"]
    out["expense_by_category"] = [{"category": k, "amount": r2(v)} for k, v in sorted(exp_cat.items(), key=lambda x: -x[1])]
    led = list(db.stock_ledger.find({**_oq(outs), "business_date": {"$gte": frm, "$lte": to}, "type": {"$in": ["sale", "void", "wastage"]}}))
    food_cost = sum(l["value"] for l in led if l["type"] == "sale") - sum(l["value"] for l in led if l["type"] == "void")
    out["food_cost"] = r2(food_cost)
    out["wastage_value"] = r2(sum(l["value"] for l in led if l["type"] == "wastage"))
    out["gross_profit"] = r2(out["net_sales"] - out["food_cost"] - out["online_commission"])
    out["net_profit"] = r2(out["gross_profit"] - out["expense_total"] - out["wastage_value"])
    out["tax_breakup"] = tax_report(frm, to, outlet, user)["rows"]
    return out


@router.get("/reports/items")
def items_report(frm: str | None = None, to: str | None = None, outlet: str | None = None, user=Depends(require("reports"))):
    frm, to = _range(frm, to, user)
    outs = report_outlets(user, outlet)
    cats = {c["_id"]: c["name"] for c in db.menu_categories.find(_oq(outs))}
    agg = {}
    for o in _settled(outs, frm, to):
        for l in o["items"]:
            if l.get("status") == "cancelled":
                continue
            key = (l["name"], l.get("variation") or "")
            a = agg.setdefault(key, {"name": l["name"], "variation": l.get("variation") or "",
                                     "category": cats.get(l.get("category_id"), "Online / Other"), "qty": 0.0,
                                     "amount": 0.0, "orders": 0})
            a["qty"] += float(l["qty"])
            a["amount"] += float(l["price"]) * float(l["qty"])
            a["orders"] += 1
    rows = sorted(agg.values(), key=lambda x: -x["amount"])
    total = sum(r["amount"] for r in rows) or 1
    for r in rows:
        r["qty"] = r2(r["qty"])
        r["amount"] = r2(r["amount"])
        r["share_pct"] = r2(r["amount"] / total * 100)
    return {"from": frm, "to": to, "rows": rows}


@router.get("/reports/categories")
def categories_report(frm: str | None = None, to: str | None = None, outlet: str | None = None, user=Depends(require("reports"))):
    rows = items_report(frm, to, outlet, user)
    agg = {}
    for r in rows["rows"]:
        a = agg.setdefault(r["category"], {"category": r["category"], "qty": 0.0, "amount": 0.0, "items": 0})
        a["qty"] += r["qty"]
        a["amount"] += r["amount"]
        a["items"] += 1
    out = sorted(agg.values(), key=lambda x: -x["amount"])
    for r in out:
        r["qty"], r["amount"] = r2(r["qty"]), r2(r["amount"])
    return {"from": rows["from"], "to": rows["to"], "rows": out}


@router.get("/reports/daywise")
def daywise(frm: str | None = None, to: str | None = None, outlet: str | None = None, user=Depends(require("reports"))):
    frm, to = _range(frm, to, user)
    outs = report_outlets(user, outlet)
    by_day = defaultdict(list)
    for o in _settled(outs, frm, to):
        by_day[o["business_date"]].append(o)
    exp = defaultdict(float)
    for e in db.expenses.find({**_oq(outs), "date": {"$gte": frm, "$lte": to}}):
        exp[e["date"]] += e["amount"]
    rows = []
    d = dt.date.fromisoformat(frm)
    end = dt.date.fromisoformat(to)
    while d <= end and len(rows) < 400:
        k = d.isoformat()
        rows.append({"date": k, **_money_block(by_day.get(k, [])), "expenses": r2(exp.get(k, 0))})
        d += dt.timedelta(days=1)
    return {"from": frm, "to": to, "rows": rows}


@router.get("/reports/hourly")
def hourly(frm: str | None = None, to: str | None = None, outlet: str | None = None, user=Depends(require("reports"))):
    frm, to = _range(frm, to, user)
    outs = report_outlets(user, outlet)
    agg = defaultdict(lambda: {"orders": 0, "amount": 0.0})
    for o in _settled(outs, frm, to):
        h = int(o["created_at"][11:13])
        agg[h]["orders"] += 1
        agg[h]["amount"] += o["totals"]["grand_total"]
    rows = [{"hour": h, "label": f"{(h % 12) or 12} {'AM' if h < 12 else 'PM'}", "orders": agg[h]["orders"],
             "amount": r2(agg[h]["amount"])} for h in range(24) if h in agg]
    return {"from": frm, "to": to, "rows": rows}


@router.get("/reports/online")
def online_report(frm: str | None = None, to: str | None = None, outlet: str | None = None, user=Depends(require("reports"))):
    frm, to = _range(frm, to, user)
    outs = report_outlets(user, outlet)
    rows = {}
    for o in db.orders.find({**_oq(outs), "type": "online", "business_date": {"$gte": frm, "$lte": to}}):
        p = o["source"]
        r = rows.setdefault(p, {"platform": SRC_LABEL.get(p, p), "orders": 0, "amount": 0.0, "commission": 0.0,
                                "packaging": 0.0, "tax": 0.0, "rejected": 0, "cancelled_amount": 0.0})
        if o["status"] == "settled":
            r["orders"] += 1
            r["amount"] += o["totals"]["grand_total"]
            r["tax"] += o["totals"]["tax"]
            r["packaging"] += o["totals"]["packaging_charge"]
            r["commission"] += o["totals"]["grand_total"] * float(o["online"].get("commission_pct") or 0) / 100
        elif o["status"] == "cancelled":
            r["rejected"] += 1
            r["cancelled_amount"] += o["totals"]["grand_total"]
    out = []
    for r in rows.values():
        for k in ("amount", "commission", "packaging", "tax", "cancelled_amount"):
            r[k] = r2(r[k])
        r["net_receivable"] = r2(r["amount"] - r["commission"])
        out.append(r)
    orders = [clean(o) for o in db.orders.find({**_oq(outs), "type": "online", "business_date": {"$gte": frm, "$lte": to}})
              .sort("created_at", -1)]
    return {"from": frm, "to": to, "rows": out, "orders": orders}


@router.get("/reports/tax")
def tax_report(frm: str | None = None, to: str | None = None, outlet: str | None = None, user=Depends(require("reports"))):
    frm, to = _range(frm, to, user)
    outs = report_outlets(user, outlet)
    agg = {}
    for o in _settled(outs, frm, to):
        for b in o["totals"].get("tax_breakup", []):
            a = agg.setdefault(b["rate"], {"rate": b["rate"], "taxable": 0.0, "tax": 0.0})
            a["taxable"] += b["taxable"]
            a["tax"] += b["tax"]
    rows = []
    for a in sorted(agg.values(), key=lambda x: x["rate"]):
        rows.append({"rate": a["rate"], "taxable": r2(a["taxable"]), "cgst": r2(a["tax"] / 2), "sgst": r2(a["tax"] / 2),
                     "tax": r2(a["tax"])})
    return {"from": frm, "to": to, "rows": rows}


@router.get("/reports/staff")
def staff_report(frm: str | None = None, to: str | None = None, outlet: str | None = None, user=Depends(require("reports"))):
    frm, to = _range(frm, to, user)
    outs = report_outlets(user, outlet)
    agg = {}

    def row(name):
        return agg.setdefault(name or "—", {"name": name or "—", "orders_taken": 0, "orders_amount": 0.0,
                                            "bills_settled": 0, "settled_amount": 0.0, "discounts": 0,
                                            "discount_amount": 0.0, "cancellations": 0})
    for o in _settled(outs, frm, to):
        if o.get("source", "pos") == "pos":
            r = row(o.get("created_by_name"))
            r["orders_taken"] += 1
            r["orders_amount"] += o["totals"]["grand_total"]
        s = row(o.get("settled_by_name"))
        s["bills_settled"] += 1
        s["settled_amount"] += o["totals"]["grand_total"]
        if o.get("discount") and o["totals"]["discount"]:
            d = row(o["discount"].get("by"))
            d["discounts"] += 1
            d["discount_amount"] += o["totals"]["discount"]
    for a in db.activity.find({**_oq(outs), "business_date": {"$gte": frm, "$lte": to}, "action": {"$in": ["order_cancel", "item_cancel"]}}):
        row(a.get("user_name"))["cancellations"] += 1
    rows = sorted(agg.values(), key=lambda x: -(x["settled_amount"] + x["orders_amount"]))
    for r in rows:
        for k in ("orders_amount", "settled_amount", "discount_amount"):
            r[k] = r2(r[k])
    return {"from": frm, "to": to, "rows": rows}


@router.get("/reports/cancelled")
def cancelled_report(frm: str | None = None, to: str | None = None, outlet: str | None = None, user=Depends(require("reports"))):
    frm, to = _range(frm, to, user)
    outs = report_outlets(user, outlet)
    orders, items = [], []
    for o in db.orders.find({**_oq(outs), "business_date": {"$gte": frm, "$lte": to}, "status": {"$in": ["cancelled", "settled", "open", "billed"]}}):
        if o["status"] == "cancelled":
            orders.append({"label": o.get("label"), "bill_no": o.get("bill_no"), "amount": o["totals"]["grand_total"],
                           "reason": o.get("cancel_reason"), "by": o.get("cancelled_by"), "at": o.get("cancelled_at"),
                           "was": o.get("prev_status")})
        for l in o["items"]:
            if l.get("status") == "cancelled" and o["status"] != "cancelled":
                items.append({"label": o.get("label"), "item": l["name"], "qty": l["qty"],
                              "amount": r2(l["price"] * l["qty"]), "reason": l.get("cancel_reason"),
                              "by": l.get("cancelled_by"), "at": l.get("cancelled_at")})
    return {"from": frm, "to": to, "orders": orders, "items": items}


@router.get("/reports/stock")
def stock_report(frm: str | None = None, to: str | None = None, outlet: str | None = None, user=Depends(require("reports", "inventory"))):
    frm, to = _range(frm, to, user)
    outs = report_outlets(user, outlet)
    agg = defaultdict(lambda: defaultdict(float))
    for l in db.stock_ledger.find({**_oq(outs), "business_date": {"$gte": frm, "$lte": to}}):
        agg[l["material_id"]][l["type"]] += l["change"]
    rows = []
    for m in db.materials.find(_oq(outs)).sort("name", 1):
        a = agg.get(m["_id"], {})
        stock = float(m.get("stock") or 0)
        rows.append({
            "name": m["name"], "unit": m.get("unit"), "stock": round(stock, 3), "min_stock": m.get("min_stock", 0),
            "cost_per_unit": m.get("cost_per_unit", 0), "value": r2(max(0, stock) * float(m.get("cost_per_unit") or 0)),
            "purchased": round(a.get("purchase", 0), 3), "consumed": round(-(a.get("sale", 0) + a.get("void", 0)), 3),
            "wastage": round(-a.get("wastage", 0), 3),
            "adjusted": round(a.get("add", 0) + a.get("reduce", 0) + a.get("count", 0) + a.get("opening", 0), 3),
            "low": stock <= float(m.get("min_stock") or 0),
        })
    return {"from": frm, "to": to, "rows": rows, "total_value": r2(sum(r["value"] for r in rows))}


@router.get("/reports/purchases")
def purchase_report(frm: str | None = None, to: str | None = None, outlet: str | None = None, user=Depends(require("reports", "purchase"))):
    frm, to = _range(frm, to, user)
    outs = report_outlets(user, outlet)
    rows = list(db.purchases.find({**_oq(outs), "date": {"$gte": frm, "$lte": to}}).sort("date", -1))
    by_vendor = defaultdict(lambda: {"bills": 0, "amount": 0.0, "paid": 0.0})
    for p in rows:
        v = by_vendor[p["vendor_name"]]
        v["bills"] += 1
        v["amount"] += p["total"]
        v["paid"] += p.get("paid_amount", 0)
    return {"from": frm, "to": to, "rows": [clean(p) for p in rows],
            "by_vendor": [{"vendor": k, "bills": v["bills"], "amount": r2(v["amount"]), "paid": r2(v["paid"]),
                           "due": r2(v["amount"] - v["paid"])} for k, v in by_vendor.items()]}


@router.get("/reports/expenses")
def expense_report(frm: str | None = None, to: str | None = None, outlet: str | None = None, user=Depends(require("reports", "expense"))):
    frm, to = _range(frm, to, user)
    outs = report_outlets(user, outlet)
    rows = list(db.expenses.find({**_oq(outs), "date": {"$gte": frm, "$lte": to}}).sort("date", -1))
    cat = defaultdict(float)
    for e in rows:
        cat[e["category"]] += e["amount"]
    return {"from": frm, "to": to, "rows": [clean(e) for e in rows],
            "by_category": [{"category": k, "amount": r2(v)} for k, v in sorted(cat.items(), key=lambda x: -x[1])]}


@router.get("/reports/outlets")
def outlet_comparison(frm: str | None = None, to: str | None = None, user=Depends(require("reports"))):
    """Owner view: every outlet side by side."""
    frm, to = _range(frm, to, user)
    rows = []
    for o in db.outlets.find({"_id": {"$in": user["allowed_outlet_ids"]}}).sort("sort", 1):
        outs = [o["_id"]]
        orders = _settled(outs, frm, to)
        m = _money_block(orders)
        exp = _sum(list(db.expenses.find({**_oq(outs), "date": {"$gte": frm, "$lte": to}})), "amount")
        pur = _sum(list(db.purchases.find({**_oq(outs), "date": {"$gte": frm, "$lte": to}})), "total")
        led = list(db.stock_ledger.find({**_oq(outs), "business_date": {"$gte": frm, "$lte": to},
                                         "type": {"$in": ["sale", "void"]}}))
        food = sum(l["value"] for l in led if l["type"] == "sale") - sum(l["value"] for l in led if l["type"] == "void")
        comm = sum(x["totals"]["grand_total"] * float((x.get("online") or {}).get("commission_pct") or 0) / 100
                   for x in orders if x["type"] == "online")
        online = sum(x["totals"]["grand_total"] for x in orders if x["type"] == "online")
        cancelled = db.orders.count_documents({**_oq(outs), "status": "cancelled",
                                               "business_date": {"$gte": frm, "$lte": to}})
        rows.append({"outlet_id": o["_id"], "outlet": o["name"], "orders": m["orders"], "sales": m["total"],
                     "net_sales": m["net_sales"], "avg_order": r2(m["total"] / m["orders"]) if m["orders"] else 0,
                     "discount": m["discount"], "online_sales": r2(online), "online_commission": r2(comm),
                     "food_cost": r2(food), "food_cost_pct": r2(food / m["net_sales"] * 100) if m["net_sales"] else 0,
                     "expenses": exp, "purchases": pur, "cancelled_orders": cancelled,
                     "profit": r2(m["net_sales"] - food - comm - exp)})
    total = {k: r2(sum(r[k] for r in rows)) for k in ("orders", "sales", "net_sales", "discount", "online_sales",
                                                       "online_commission", "food_cost", "expenses", "purchases",
                                                       "cancelled_orders", "profit")}
    return {"from": frm, "to": to, "rows": rows, "total": total}


@router.get("/dashboard")
def dashboard(outlet: str | None = None, user=Depends(require("reports"))):
    outs = report_outlets(user, outlet)
    today = business_date(None, user["outlet_id"])
    oq = _oq(outs)
    orders = _settled(outs, today, today)
    money = _money_block(orders)
    start = (dt.date.fromisoformat(today) - dt.timedelta(days=6)).isoformat()
    week = daywise(start, today, outlet, user)["rows"]
    active = list(db.orders.find({**oq, "status": {"$in": ["open", "billed"]}}))
    pending_online = db.orders.count_documents({**oq, "type": "online", "status": "open", "online.status": "placed"})
    names = {o["_id"]: o["name"] for o in db.outlets.find()}
    low = [{**clean(m), "outlet_name": names.get(m["outlet_id"], "")} for m in db.materials.find(oq)
           if float(m.get("stock") or 0) <= float(m.get("min_stock") or 0)]
    top = items_report(today, today, outlet, user)["rows"][:6]
    modes, srcs = defaultdict(float), defaultdict(float)
    for o in orders:
        for p in o.get("payments", []):
            modes[p["mode"]] += p["amount"]
        srcs[SRC_LABEL.get(o.get("source", "pos"), o.get("source"))] += o["totals"]["grand_total"]
    exp_today = _sum(list(db.expenses.find({**oq, "date": today})), "amount")
    cash = list(db.cash_sessions.find({**oq, "status": "closed"}).sort("business_date", -1).limit(len(outs) * 3))
    short = [{"date": c["business_date"], "outlet": names.get(c["outlet_id"], ""), "difference": c.get("difference")}
             for c in cash if float(c.get("difference") or 0) < 0]
    return {
        "date": today, **money, "avg_order": r2(money["total"] / money["orders"]) if money["orders"] else 0,
        "running_orders": len([o for o in active if o["type"] != "online"]),
        "running_amount": r2(sum(o["totals"]["grand_total"] for o in active)),
        "pending_online": pending_online, "low_stock": low, "top_items": top, "week": week,
        "expenses_today": exp_today, "cash_short": short,
        "by_payment": [{"mode": k, "amount": r2(v)} for k, v in sorted(modes.items(), key=lambda x: -x[1])],
        "by_source": [{"source": k, "amount": r2(v)} for k, v in sorted(srcs.items(), key=lambda x: -x[1])],
        "activity": [{**clean(a), "outlet_name": names.get(a.get("outlet_id"), "")}
                     for a in db.activity.find(oq).sort("created_at", -1).limit(8)],
        "items_off": db.menu_items.count_documents({**oq, "available": False}),
        "outlets": len(outs),
    }
