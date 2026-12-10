import math
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from .core import PLATFORMS, clean, db, get_settings, has_perm, iso, log_activity, new_id, r2, require

router = APIRouter(prefix="/api", tags=["menu, tables, settings"])
anyone = require()


# ================================================================ settings (per outlet)
@router.get("/settings")
def read_settings(user=Depends(anyone)):
    s = get_settings(user["outlet_id"])
    if not has_perm(user, "settings"):
        s.pop("webhook_secret", None)
        for p in PLATFORMS:
            s["online"][p].pop("outbound_secret", None)
    return s


@router.put("/settings")
def write_settings(body: dict, user=Depends(require("settings"))):
    oid = user["outlet_id"]
    body.pop("_id", None)
    cur = get_settings(oid)
    for k, v in body.items():
        if k == "online" and isinstance(v, dict):
            for p in PLATFORMS:
                if isinstance(v.get(p), dict):
                    cur["online"][p].update(v[p])
        else:
            cur[k] = v
    for k in ("default_gst", "service_charge_pct", "packaging_charge"):
        cur[k] = float(cur.get(k) or 0)
    cur["day_start_hour"] = int(cur.get("day_start_hour") or 0)
    cur["kot_copies"] = max(1, int(cur.get("kot_copies") or 1))
    cur["stations"] = [x.strip() for x in cur.get("stations") or [] if str(x).strip()] or ["Kitchen"]
    db.settings.replace_one({"_id": oid}, {"_id": oid, **cur}, upsert=True)
    if cur.get("restaurant_name"):
        db.outlets.update_one({"_id": oid}, {"$set": {"name": cur["restaurant_name"]}})
    log_activity(user, "settings_change", "Settings update ki")
    return get_settings(oid)


# ================================================================ menu
class CategoryIn(BaseModel):
    name: str
    station: str | None = None
    sort: int = 0
    active: bool = True


class VariationIn(BaseModel):
    name: str
    price: float
    recipe: list[dict] = []


class AddonIn(BaseModel):
    name: str
    price: float = 0


class ItemIn(BaseModel):
    name: str
    category_id: str
    price: float = 0
    online_price: float | None = None
    short_code: str = ""
    veg: Literal["veg", "nonveg", "egg"] = "veg"
    gst_rate: float | None = None
    station: str | None = None
    variations: list[VariationIn] = []
    addons: list[AddonIn] = []
    recipe: list[dict] = []
    description: str = ""
    online_code: str = ""
    available: bool = True
    online_available: bool = True
    sort: int = 0


def _item(oid, iid):
    it = db.menu_items.find_one({"_id": iid, "outlet_id": oid})
    if not it:
        raise HTTPException(404, "Item nahi mila")
    return it


@router.get("/menu")
def get_menu(user=Depends(anyone)):
    oid = user["outlet_id"]
    cats = [clean(c) for c in db.menu_categories.find({"outlet_id": oid}).sort([("sort", 1), ("name", 1)])]
    items = [clean(i) for i in db.menu_items.find({"outlet_id": oid}).sort([("sort", 1), ("name", 1)])]
    return {"categories": cats, "items": items}


@router.post("/menu/categories")
def add_category(body: CategoryIn, user=Depends(require("menu"))):
    doc = {"_id": new_id(), "outlet_id": user["outlet_id"], **body.model_dump(), "created_at": iso()}
    db.menu_categories.insert_one(doc)
    log_activity(user, "menu_change", f"Category add: {body.name}")
    return clean(doc)


@router.put("/menu/categories/{cid}")
def edit_category(cid: str, body: CategoryIn, user=Depends(require("menu"))):
    q = {"_id": cid, "outlet_id": user["outlet_id"]}
    if not db.menu_categories.find_one(q):
        raise HTTPException(404, "Category nahi mili")
    db.menu_categories.update_one(q, {"$set": body.model_dump()})
    return clean(db.menu_categories.find_one(q))


@router.delete("/menu/categories/{cid}")
def delete_category(cid: str, user=Depends(require("menu"))):
    if db.menu_items.count_documents({"category_id": cid}):
        raise HTTPException(400, "Is category mein items hain — pehle items hatayein ya doosri category mein daalein")
    c = db.menu_categories.find_one({"_id": cid, "outlet_id": user["outlet_id"]})
    db.menu_categories.delete_one({"_id": cid, "outlet_id": user["outlet_id"]})
    log_activity(user, "menu_change", f"Category delete: {(c or {}).get('name')}")
    return {"ok": True}


def _clean_item(body: ItemIn) -> dict:
    d = body.model_dump()
    d["name"] = d["name"].strip()
    d["short_code"] = d["short_code"].strip().upper()
    d["recipe"] = [{"material_id": r["material_id"], "qty": float(r.get("qty") or 0)}
                   for r in d.get("recipe") or [] if r.get("material_id") and float(r.get("qty") or 0) > 0]
    for v in d["variations"]:
        v["recipe"] = [{"material_id": r["material_id"], "qty": float(r.get("qty") or 0)}
                       for r in v.get("recipe") or [] if r.get("material_id") and float(r.get("qty") or 0) > 0]
    if d["variations"] and not d["price"]:
        d["price"] = d["variations"][0]["price"]
    if not d["name"]:
        raise HTTPException(400, "Item ka naam zaroori hai")
    return d


def _menu_push(oid, it, d):
    for p in PLATFORMS:
        from .services import push_event
        push_event(oid, p, "menu_item_update", {"item_id": it["_id"], "online_code": d.get("online_code"),
                                                "name": d["name"], "price": d.get("online_price") or d["price"],
                                                "available": d["online_available"] and d["available"]})


@router.post("/menu/items")
def add_item(body: ItemIn, user=Depends(require("menu"))):
    oid = user["outlet_id"]
    d = _clean_item(body)
    if d["short_code"] and db.menu_items.find_one({"outlet_id": oid, "short_code": d["short_code"]}):
        raise HTTPException(400, f"Short code {d['short_code']} pehle se kisi item ka hai")
    doc = {"_id": new_id(), "outlet_id": oid, **d, "created_at": iso(), "updated_at": iso()}
    db.menu_items.insert_one(doc)
    log_activity(user, "menu_change", f"Item add: {d['name']} @ ₹{d['price']}")
    _menu_push(oid, doc, d)
    return clean(doc)


@router.put("/menu/items/{iid}")
def edit_item(iid: str, body: ItemIn, user=Depends(require("menu"))):
    oid = user["outlet_id"]
    old = _item(oid, iid)
    d = _clean_item(body)
    if d["short_code"] and db.menu_items.find_one({"outlet_id": oid, "short_code": d["short_code"],
                                                   "_id": {"$ne": iid}}):
        raise HTTPException(400, f"Short code {d['short_code']} pehle se kisi item ka hai")
    d["updated_at"] = iso()
    db.menu_items.update_one({"_id": iid}, {"$set": d})
    if float(old.get("price") or 0) != float(d["price"]):
        log_activity(user, "price_change", f"{d['name']}: ₹{old.get('price')} → ₹{d['price']}", iid)
    else:
        log_activity(user, "menu_change", f"Item edit: {d['name']}", iid)
    if (old.get("online_available", True) != d["online_available"] or old.get("available", True) != d["available"]
            or float(old.get("price") or 0) != float(d["price"]) or old.get("online_price") != d["online_price"]):
        _menu_push(oid, old, d)
    return clean(db.menu_items.find_one({"_id": iid}))


@router.delete("/menu/items/{iid}")
def delete_item(iid: str, user=Depends(require("menu"))):
    it = _item(user["outlet_id"], iid)
    db.menu_items.delete_one({"_id": iid})
    log_activity(user, "menu_change", f"Item delete: {it['name']}")
    return {"ok": True}


class ToggleIn(BaseModel):
    field: Literal["available", "online_available"] = "available"
    value: bool
    item_ids: list[str] = []
    category_id: str | None = None


@router.post("/menu/items/toggle")
def toggle_items(body: ToggleIn, user=Depends(require("menu", "billing", "online"))):
    from .services import push_event
    oid = user["outlet_id"]
    if body.item_ids:
        q = {"outlet_id": oid, "_id": {"$in": body.item_ids}}
    elif body.category_id:
        q = {"outlet_id": oid, "category_id": body.category_id}
    else:
        raise HTTPException(400, "Koi item select nahi kiya")
    items = list(db.menu_items.find(q))
    db.menu_items.update_many(q, {"$set": {body.field: body.value, "updated_at": iso()}})
    names = ", ".join(i["name"] for i in items[:8]) + (" ..." if len(items) > 8 else "")
    where = "POS" if body.field == "available" else "Online (Swiggy/Zomato)"
    log_activity(user, "item_toggle", f"{where} {'ON' if body.value else 'OFF'}: {names}")
    for i in items:
        if body.field == "online_available" or not body.value:
            avail = body.value if body.field == "online_available" else False
            for p in PLATFORMS:
                push_event(oid, p, "item_availability", {"item_id": i["_id"], "online_code": i.get("online_code"),
                                                         "name": i["name"], "available": avail})
    return {"updated": len(items)}


class BulkPriceIn(BaseModel):
    scope: Literal["all", "categories", "items"] = "all"
    category_ids: list[str] = []
    item_ids: list[str] = []
    direction: Literal["increase", "decrease"] = "increase"
    mode: Literal["percent", "flat"] = "percent"
    value: float
    apply_to: Literal["price", "online_price", "both"] = "price"
    include_variations: bool = True
    include_addons: bool = False
    rounding: int = 0  # 0 = none, else round to nearest 1 / 5 / 10
    preview: bool = True


def _new_price(old: float, b: BulkPriceIn) -> float:
    old = float(old or 0)
    delta = old * b.value / 100 if b.mode == "percent" else b.value
    p = old + delta if b.direction == "increase" else old - delta
    p = max(0.0, p)
    if b.rounding and b.rounding > 0:
        p = math.floor(p / b.rounding + 0.5) * b.rounding
    return r2(p)


@router.post("/menu/bulk-price")
def bulk_price(body: BulkPriceIn, user=Depends(require("menu"))):
    from .services import push_event
    oid = user["outlet_id"]
    if body.value <= 0:
        raise HTTPException(400, "Value 0 se zyada honi chahiye")
    q: dict = {"outlet_id": oid}
    if body.scope == "categories":
        q["category_id"] = {"$in": body.category_ids}
    elif body.scope == "items":
        q["_id"] = {"$in": body.item_ids}
    changes = []
    for it in db.menu_items.find(q).sort("name", 1):
        upd = {}
        row = {"id": it["_id"], "name": it["name"], "old_price": it.get("price"), "new_price": it.get("price"),
               "old_online_price": it.get("online_price"), "new_online_price": it.get("online_price"),
               "variations": []}
        if body.apply_to in ("price", "both"):
            row["new_price"] = upd["price"] = _new_price(it.get("price"), body)
        if body.apply_to in ("online_price", "both"):
            base = it.get("online_price") if it.get("online_price") not in (None, 0) else it.get("price")
            row["old_online_price"] = base
            row["new_online_price"] = upd["online_price"] = _new_price(base, body)
        if body.include_variations and it.get("variations") and body.apply_to in ("price", "both"):
            vs = []
            for v in it["variations"]:
                nv = dict(v)
                nv["price"] = _new_price(v.get("price"), body)
                row["variations"].append({"name": v["name"], "old": v.get("price"), "new": nv["price"]})
                vs.append(nv)
            upd["variations"] = vs
        if body.include_addons and it.get("addons"):
            upd["addons"] = [{**a, "price": _new_price(a.get("price"), body)} for a in it["addons"]]
        changes.append(row)
        if not body.preview and upd:
            upd["updated_at"] = iso()
            db.menu_items.update_one({"_id": it["_id"]}, {"$set": upd})
    if not body.preview:
        sign = "+" if body.direction == "increase" else "-"
        unit = "%" if body.mode == "percent" else " ₹ flat"
        log_activity(user, "bulk_price", f"Bulk price {sign}{body.value:g}{unit} on {len(changes)} items "
                                         f"({body.apply_to}, rounding {body.rounding or 'none'})")
        for p in PLATFORMS:
            push_event(oid, p, "menu_bulk_price", {"count": len(changes)})
    return {"count": len(changes), "changes": changes, "applied": not body.preview}


# ================================================================ tables
class AreaIn(BaseModel):
    name: str
    sort: int = 0


class TableIn(BaseModel):
    name: str
    area_id: str
    capacity: int = 4
    sort: int = 0


class BulkTablesIn(BaseModel):
    area_id: str
    prefix: str = "T"
    start: int = 1
    end: int = 10
    capacity: int = 4


@router.get("/tables")
def list_tables(user=Depends(anyone)):
    oid = user["outlet_id"]
    return {"areas": [clean(a) for a in db.areas.find({"outlet_id": oid}).sort([("sort", 1), ("name", 1)])],
            "tables": [clean(t) for t in db.tables.find({"outlet_id": oid}).sort([("sort", 1), ("name", 1)])]}


@router.get("/tables/status")
def tables_status(user=Depends(anyone)):
    oid = user["outlet_id"]
    open_orders = {o["table_id"]: o for o in db.orders.find({"outlet_id": oid, "type": "dine_in",
                                                              "status": {"$in": ["open", "billed"]}})}
    out = []
    for t in db.tables.find({"outlet_id": oid}).sort([("sort", 1), ("name", 1)]):
        d = clean(t)
        o = open_orders.get(t["_id"])
        if o:
            sent = any(l.get("kot_no") for l in o["items"] if l.get("status") != "cancelled")
            d["order"] = {"id": o["_id"], "status": o["status"], "amount": o["totals"]["grand_total"],
                          "since": o["created_at"], "pax": o.get("pax"), "captain": o.get("created_by_name"),
                          "kot_sent": sent, "items": o["totals"]["item_count"]}
        out.append(d)
    return {"areas": [clean(a) for a in db.areas.find({"outlet_id": oid}).sort([("sort", 1), ("name", 1)])],
            "tables": out}


@router.post("/areas")
def add_area(body: AreaIn, user=Depends(require("settings"))):
    doc = {"_id": new_id(), "outlet_id": user["outlet_id"], **body.model_dump()}
    db.areas.insert_one(doc)
    return clean(doc)


@router.put("/areas/{aid}")
def edit_area(aid: str, body: AreaIn, user=Depends(require("settings"))):
    db.areas.update_one({"_id": aid, "outlet_id": user["outlet_id"]}, {"$set": body.model_dump()})
    return clean(db.areas.find_one({"_id": aid}))


@router.delete("/areas/{aid}")
def delete_area(aid: str, user=Depends(require("settings"))):
    if db.tables.count_documents({"area_id": aid}):
        raise HTTPException(400, "Is area mein tables hain — pehle tables delete karein")
    db.areas.delete_one({"_id": aid, "outlet_id": user["outlet_id"]})
    return {"ok": True}


@router.post("/tables")
def add_table(body: TableIn, user=Depends(require("settings"))):
    oid = user["outlet_id"]
    if db.tables.find_one({"outlet_id": oid, "name": body.name.strip()}):
        raise HTTPException(400, "Is naam ki table pehle se hai")
    doc = {"_id": new_id(), "outlet_id": oid, **body.model_dump(), "name": body.name.strip()}
    db.tables.insert_one(doc)
    return clean(doc)


@router.post("/tables/bulk")
def add_tables_bulk(body: BulkTablesIn, user=Depends(require("settings"))):
    oid = user["outlet_id"]
    made = 0
    for n in range(body.start, body.end + 1):
        name = f"{body.prefix}{n}"
        if db.tables.find_one({"outlet_id": oid, "name": name}):
            continue
        db.tables.insert_one({"_id": new_id(), "outlet_id": oid, "name": name, "area_id": body.area_id,
                              "capacity": body.capacity, "sort": n})
        made += 1
    return {"created": made}


@router.put("/tables/{tid}")
def edit_table(tid: str, body: TableIn, user=Depends(require("settings"))):
    db.tables.update_one({"_id": tid, "outlet_id": user["outlet_id"]}, {"$set": body.model_dump()})
    return clean(db.tables.find_one({"_id": tid}))


@router.delete("/tables/{tid}")
def delete_table(tid: str, user=Depends(require("settings"))):
    if db.orders.find_one({"table_id": tid, "status": {"$in": ["open", "billed"]}}):
        raise HTTPException(400, "Is table par running order hai")
    db.tables.delete_one({"_id": tid, "outlet_id": user["outlet_id"]})
    return {"ok": True}
