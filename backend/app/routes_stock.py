from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from .core import business_date, clean, db, iso, log_activity, new_id, next_seq, r2, report_outlets, require

router = APIRouter(prefix="/api", tags=["inventory, purchase, expense"])


# ================================================================ raw materials (per outlet)
class MaterialIn(BaseModel):
    name: str
    unit: str = "kg"
    category: str = ""
    min_stock: float = 0
    cost_per_unit: float = 0
    opening_stock: float | None = None  # only on create
    active: bool = True


def _ledger(m: dict, change: float, typ: str, ref: str = "", note: str = "", user_name: str = "", value=None,
            when=None):
    after = float(m.get("stock") or 0) + change
    db.stock_ledger.insert_one({
        "_id": new_id(), "outlet_id": m["outlet_id"], "material_id": m["_id"], "material_name": m["name"],
        "unit": m.get("unit"), "change": round(change, 4), "balance": round(after, 4),
        "value": r2(value if value is not None else abs(change) * float(m.get("cost_per_unit") or 0)),
        "type": typ, "ref": ref, "note": note, "user": user_name, "created_at": iso(when),
        "business_date": business_date(when, m["outlet_id"]),
    })


def _mat(user, mid):
    m = db.materials.find_one({"_id": mid, "outlet_id": user["outlet_id"]})
    if not m:
        raise HTTPException(404, "Material nahi mila")
    return m


@router.get("/inventory/materials")
def materials(user=Depends(require("inventory", "purchase", "menu"))):
    out = []
    for m in db.materials.find({"outlet_id": user["outlet_id"]}).sort("name", 1):
        d = clean(m)
        d["low"] = float(m.get("stock") or 0) <= float(m.get("min_stock") or 0)
        d["value"] = r2(max(0, float(m.get("stock") or 0)) * float(m.get("cost_per_unit") or 0))
        out.append(d)
    return out


@router.post("/inventory/materials")
def add_material(body: MaterialIn, user=Depends(require("inventory"))):
    oid = user["outlet_id"]
    if db.materials.find_one({"outlet_id": oid, "name": body.name.strip()}):
        raise HTTPException(400, "Is naam ka material pehle se hai")
    doc = {"_id": new_id(), "outlet_id": oid, "name": body.name.strip(), "unit": body.unit, "category": body.category,
           "min_stock": body.min_stock, "cost_per_unit": body.cost_per_unit, "stock": 0.0, "active": body.active,
           "created_at": iso()}
    db.materials.insert_one(doc)
    if body.opening_stock:
        _ledger(doc, float(body.opening_stock), "opening", note="Opening stock", user_name=user["name"])
        db.materials.update_one({"_id": doc["_id"]}, {"$set": {"stock": float(body.opening_stock)}})
    log_activity(user, "stock", f"Material add: {doc['name']}")
    return clean(db.materials.find_one({"_id": doc["_id"]}))


@router.put("/inventory/materials/{mid}")
def edit_material(mid: str, body: MaterialIn, user=Depends(require("inventory"))):
    _mat(user, mid)
    db.materials.update_one({"_id": mid}, {"$set": {
        "name": body.name.strip(), "unit": body.unit, "category": body.category, "min_stock": body.min_stock,
        "cost_per_unit": body.cost_per_unit, "active": body.active}})
    return clean(db.materials.find_one({"_id": mid}))


@router.delete("/inventory/materials/{mid}")
def delete_material(mid: str, user=Depends(require("inventory"))):
    _mat(user, mid)
    used = db.menu_items.find_one({"$or": [{"recipe.material_id": mid}, {"variations.recipe.material_id": mid}]})
    if used:
        raise HTTPException(400, f"'{used['name']}' ki recipe mein use ho raha hai — pehle recipe se hatayein")
    db.materials.delete_one({"_id": mid})
    return {"ok": True}


class AdjustIn(BaseModel):
    material_id: str
    type: Literal["wastage", "add", "reduce", "count"]
    qty: float  # for "count" = actual physical stock
    note: str = ""


@router.post("/inventory/adjust")
def adjust(body: AdjustIn, user=Depends(require("inventory"))):
    m = _mat(user, body.material_id)
    cur = float(m.get("stock") or 0)
    if body.type == "count":
        change = float(body.qty) - cur
    elif body.type == "add":
        change = abs(body.qty)
    else:
        change = -abs(body.qty)
    if change == 0:
        return clean(m)
    _ledger(m, change, body.type, note=body.note, user_name=user["name"])
    db.materials.update_one({"_id": m["_id"]}, {"$inc": {"stock": change}})
    label = {"wastage": "Wastage", "add": "Stock add", "reduce": "Stock kam", "count": "Physical count"}[body.type]
    log_activity(user, "stock_adjust", f"{m['name']}: {label} {change:+g} {m.get('unit')} {body.note}")
    return clean(db.materials.find_one({"_id": m["_id"]}))


@router.get("/inventory/ledger")
def ledger(material_id: str | None = None, frm: str | None = None, to: str | None = None, type: str | None = None,
           limit: int = 500, user=Depends(require("inventory", "reports"))):
    q: dict = {"outlet_id": user["outlet_id"]}
    if material_id:
        q["material_id"] = material_id
    if type:
        q["type"] = {"$in": type.split(",")}
    if frm or to:
        q["business_date"] = {}
        if frm:
            q["business_date"]["$gte"] = frm
        if to:
            q["business_date"]["$lte"] = to
    return [clean(l) for l in db.stock_ledger.find(q).sort("created_at", -1).limit(min(limit, 5000))]


@router.get("/inventory/recipe-cost")
def recipe_cost(user=Depends(require("inventory", "menu", "reports"))):
    oid = user["outlet_id"]
    mats = {m["_id"]: m for m in db.materials.find({"outlet_id": oid})}
    cats = {c["_id"]: c["name"] for c in db.menu_categories.find({"outlet_id": oid})}

    def cost(recipe):
        return r2(sum(float(r.get("qty") or 0) * float((mats.get(r.get("material_id")) or {}).get("cost_per_unit") or 0)
                      for r in recipe or []))

    out = []
    for it in db.menu_items.find({"outlet_id": oid}).sort("name", 1):
        rows = []
        if it.get("variations"):
            for v in it["variations"]:
                rc = v.get("recipe") or it.get("recipe") or []
                rows.append({"variation": v["name"], "price": v["price"], "cost": cost(rc), "has_recipe": bool(rc)})
        else:
            rows.append({"variation": None, "price": it.get("price"), "cost": cost(it.get("recipe")),
                         "has_recipe": bool(it.get("recipe"))})
        for r in rows:
            r["food_cost_pct"] = r2(r["cost"] / float(r["price"]) * 100) if r["price"] else 0
            r["margin"] = r2(float(r["price"] or 0) - r["cost"])
            out.append({"item_id": it["_id"], "name": it["name"], "category": cats.get(it.get("category_id"), ""), **r})
    return out


@router.get("/inventory/reorder")
def reorder(user=Depends(require("inventory", "purchase"))):
    """Low-stock list with a suggested order quantity (to reach 2x the minimum level)."""
    out = []
    for m in db.materials.find({"outlet_id": user["outlet_id"]}).sort("name", 1):
        stock, mn = float(m.get("stock") or 0), float(m.get("min_stock") or 0)
        if stock <= mn:
            out.append({**clean(m), "suggested_qty": round(max(mn * 2 - stock, mn or 1), 2)})
    return out


# ================================================================ vendors (shared by all outlets)
class VendorIn(BaseModel):
    name: str
    phone: str = ""
    gstin: str = ""
    address: str = ""
    note: str = ""


@router.get("/vendors")
def vendors(user=Depends(require("purchase", "inventory"))):
    out = []
    for v in db.vendors.find().sort("name", 1):
        d = clean(v)
        rows = list(db.purchases.find({"vendor_id": v["_id"], "outlet_id": user["outlet_id"]},
                                      {"total": 1, "paid_amount": 1}))
        d["total_purchase"] = r2(sum(p.get("total", 0) for p in rows))
        d["due"] = r2(sum(p.get("total", 0) - p.get("paid_amount", 0) for p in rows))
        out.append(d)
    return out


@router.post("/vendors")
def add_vendor(body: VendorIn, user=Depends(require("purchase"))):
    doc = {"_id": new_id(), **body.model_dump(), "created_at": iso()}
    db.vendors.insert_one(doc)
    return clean(doc)


@router.put("/vendors/{vid}")
def edit_vendor(vid: str, body: VendorIn, user=Depends(require("purchase"))):
    db.vendors.update_one({"_id": vid}, {"$set": body.model_dump()})
    return clean(db.vendors.find_one({"_id": vid}))


@router.delete("/vendors/{vid}")
def delete_vendor(vid: str, user=Depends(require("purchase"))):
    if db.purchases.find_one({"vendor_id": vid}):
        raise HTTPException(400, "Is vendor ki purchase entries hain — delete nahi ho sakta")
    db.vendors.delete_one({"_id": vid})
    return {"ok": True}


# ================================================================ purchases (per outlet)
class PurchaseLine(BaseModel):
    material_id: str
    qty: float
    rate: float


class PurchaseIn(BaseModel):
    vendor_id: str | None = None
    invoice_no: str = ""
    date: str | None = None
    items: list[PurchaseLine]
    tax_amount: float = 0
    other_charges: float = 0
    paid_amount: float = 0
    payment_mode: str = "Cash"
    note: str = ""


def create_purchase(oid: str, body: PurchaseIn, user: dict, when=None) -> dict:
    if not body.items:
        raise HTTPException(400, "Kam se kam ek item daalein")
    vendor = db.vendors.find_one({"_id": body.vendor_id}) if body.vendor_id else None
    lines = []
    for li in body.items:
        m = db.materials.find_one({"_id": li.material_id, "outlet_id": oid})
        if not m:
            raise HTTPException(400, "Material nahi mila")
        if li.qty <= 0:
            continue
        lines.append({"material_id": m["_id"], "name": m["name"], "unit": m.get("unit"), "qty": li.qty,
                      "rate": li.rate, "amount": r2(li.qty * li.rate)})
    if not lines:
        raise HTTPException(400, "Quantity 0 se zyada daalein")
    sub = r2(sum(l["amount"] for l in lines))
    total = r2(sub + body.tax_amount + body.other_charges)
    paid = min(r2(body.paid_amount), total)
    date = body.date or business_date(when, oid)
    doc = {
        "_id": new_id(), "outlet_id": oid, "purchase_no": next_seq(f"{oid}:purchase"),
        "vendor_id": vendor["_id"] if vendor else None, "vendor_name": vendor["name"] if vendor else "Cash purchase",
        "invoice_no": body.invoice_no, "date": date, "items": lines, "subtotal": sub,
        "tax_amount": r2(body.tax_amount), "other_charges": r2(body.other_charges), "total": total,
        "paid_amount": paid, "payments": [{"amount": paid, "mode": body.payment_mode, "date": date}] if paid else [],
        "status": "paid" if paid >= total else ("partial" if paid > 0 else "unpaid"),
        "note": body.note, "created_by": user.get("name"), "created_at": iso(when),
    }
    db.purchases.insert_one(doc)
    for l in lines:
        m = db.materials.find_one({"_id": l["material_id"]})
        old_stock = max(0.0, float(m.get("stock") or 0))
        old_cost = float(m.get("cost_per_unit") or 0)
        new_cost = (old_stock * old_cost + l["qty"] * l["rate"]) / (old_stock + l["qty"])  # weighted average
        _ledger(m, l["qty"], "purchase", ref=f"PUR-{doc['purchase_no']} {doc['vendor_name']}",
                user_name=user.get("name", ""), value=l["amount"], when=when)
        db.materials.update_one({"_id": m["_id"]}, {"$inc": {"stock": l["qty"]},
                                                    "$set": {"cost_per_unit": round(new_cost, 4)}})
    return doc


def _range_q(field, frm, to):
    if not (frm or to):
        return {}
    q = {}
    if frm:
        q["$gte"] = frm
    if to:
        q["$lte"] = to
    return {field: q}


@router.get("/purchases")
def purchases(frm: str | None = None, to: str | None = None, vendor_id: str | None = None,
              user=Depends(require("purchase", "reports"))):
    q: dict = {"outlet_id": user["outlet_id"], **_range_q("date", frm, to)}
    if vendor_id:
        q["vendor_id"] = vendor_id
    return [clean(p) for p in db.purchases.find(q).sort([("date", -1), ("created_at", -1)]).limit(2000)]


@router.post("/purchases")
def add_purchase(body: PurchaseIn, user=Depends(require("purchase"))):
    doc = create_purchase(user["outlet_id"], body, user)
    log_activity(user, "purchase", f"Purchase PUR-{doc['purchase_no']} {doc['vendor_name']} ₹{doc['total']:g}")
    return clean(doc)


class PayIn(BaseModel):
    amount: float
    mode: str = "Cash"


@router.post("/purchases/{pid}/pay")
def pay_purchase(pid: str, body: PayIn, user=Depends(require("purchase"))):
    p = db.purchases.find_one({"_id": pid, "outlet_id": user["outlet_id"]})
    if not p:
        raise HTTPException(404, "Purchase nahi mili")
    due = r2(p["total"] - p.get("paid_amount", 0))
    amt = min(r2(body.amount), due)
    if amt <= 0:
        raise HTTPException(400, "Koi due nahi hai")
    paid = r2(p.get("paid_amount", 0) + amt)
    db.purchases.update_one({"_id": pid}, {"$set": {"paid_amount": paid,
                                                    "status": "paid" if paid >= p["total"] else "partial"},
                                           "$push": {"payments": {"amount": amt, "mode": body.mode,
                                                                  "date": business_date(None, user["outlet_id"])}}})
    log_activity(user, "vendor_payment", f"PUR-{p['purchase_no']} {p['vendor_name']}: ₹{amt:g} paid ({body.mode})")
    return clean(db.purchases.find_one({"_id": pid}))


@router.delete("/purchases/{pid}")
def delete_purchase(pid: str, user=Depends(require("purchase"))):
    p = db.purchases.find_one({"_id": pid, "outlet_id": user["outlet_id"]})
    if not p:
        raise HTTPException(404, "Purchase nahi mili")
    for l in p["items"]:
        m = db.materials.find_one({"_id": l["material_id"]})
        if m:
            _ledger(m, -l["qty"], "purchase_return", ref=f"PUR-{p['purchase_no']} deleted", user_name=user["name"],
                    value=l["amount"])
            db.materials.update_one({"_id": m["_id"]}, {"$inc": {"stock": -l["qty"]}})
    db.purchases.delete_one({"_id": pid})
    log_activity(user, "purchase_delete", f"Purchase PUR-{p['purchase_no']} delete ₹{p['total']:g}")
    return {"ok": True}


# ================================================================ expenses (per outlet)
class ExpenseIn(BaseModel):
    date: str | None = None
    category: str
    amount: float
    mode: str = "Cash"
    paid_to: str = ""
    note: str = ""


@router.get("/expenses")
def expenses(frm: str | None = None, to: str | None = None, category: str | None = None,
             user=Depends(require("expense", "reports"))):
    q: dict = {"outlet_id": user["outlet_id"], **_range_q("date", frm, to)}
    if category:
        q["category"] = category
    return [clean(e) for e in db.expenses.find(q).sort([("date", -1), ("created_at", -1)]).limit(3000)]


@router.post("/expenses")
def add_expense(body: ExpenseIn, user=Depends(require("expense"))):
    if body.amount <= 0:
        raise HTTPException(400, "Amount 0 se zyada ho")
    doc = {"_id": new_id(), "outlet_id": user["outlet_id"], **body.model_dump(),
           "date": body.date or business_date(None, user["outlet_id"]), "amount": r2(body.amount),
           "created_by": user["name"], "created_at": iso()}
    db.expenses.insert_one(doc)
    log_activity(user, "expense", f"Expense {doc['category']} ₹{doc['amount']:g} {doc['paid_to']}")
    return clean(doc)


@router.put("/expenses/{eid}")
def edit_expense(eid: str, body: ExpenseIn, user=Depends(require("expense"))):
    q = {"_id": eid, "outlet_id": user["outlet_id"]}
    if not db.expenses.find_one(q):
        raise HTTPException(404, "Expense nahi mila")
    d = body.model_dump()
    d["amount"] = r2(d["amount"])
    if not d.get("date"):
        d.pop("date")
    db.expenses.update_one(q, {"$set": d})
    return clean(db.expenses.find_one(q))


@router.delete("/expenses/{eid}")
def delete_expense(eid: str, user=Depends(require("expense"))):
    q = {"_id": eid, "outlet_id": user["outlet_id"]}
    e = db.expenses.find_one(q)
    if not e:
        raise HTTPException(404, "Expense nahi mila")
    db.expenses.delete_one(q)
    log_activity(user, "expense_delete", f"Expense delete {e['category']} ₹{e['amount']:g}")
    return {"ok": True}


_ = report_outlets  # re-exported for reports
