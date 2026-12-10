"""Core helpers: database, time, ids, counters, auth, permissions, outlets, settings, bill maths."""
import datetime as dt
import hashlib
import hmac
import math
import os
import secrets
import uuid
from zoneinfo import ZoneInfo

import jwt
from fastapi import Depends, Header, HTTPException
from pymongo import MongoClient, ReturnDocument

try:  # optional: read backend/.env
    from dotenv import load_dotenv

    load_dotenv()
except ImportError:
    pass

IST = ZoneInfo("Asia/Kolkata")
SECRET_KEY = os.getenv("SECRET_KEY", "change-this-secret-in-production")
TOKEN_HOURS = int(os.getenv("TOKEN_HOURS", "16"))

# ---------------------------------------------------------------- database
_db = None


def get_db():
    global _db
    if _db is None:
        url = os.getenv("MONGO_URL", "mongodb://localhost:27017")
        name = os.getenv("DB_NAME", "restro_pos")
        if url.startswith("mongomock"):
            import mongomock  # in-memory DB for quick demo / tests

            client = mongomock.MongoClient()
        else:
            client = MongoClient(url)
        _db = client[name]
    return _db


class _DBProxy:
    def __getattr__(self, name):
        return getattr(get_db(), name)

    def __getitem__(self, name):
        return get_db()[name]


db = _DBProxy()


def ensure_indexes():
    db.users.create_index("username", unique=True)
    db.orders.create_index([("outlet_id", 1), ("status", 1), ("business_date", 1)])
    db.orders.create_index([("outlet_id", 1), ("table_id", 1)])
    db.orders.create_index("online.platform_order_id")
    db.kots.create_index([("outlet_id", 1), ("business_date", 1), ("status", 1)])
    db.stock_ledger.create_index([("outlet_id", 1), ("business_date", 1), ("material_id", 1)])
    db.activity.create_index([("outlet_id", 1), ("created_at", -1)])
    db.expenses.create_index([("outlet_id", 1), ("date", 1)])
    db.purchases.create_index([("outlet_id", 1), ("date", 1)])
    db.menu_items.create_index("outlet_id")
    db.materials.create_index("outlet_id")


# ---------------------------------------------------------------- small utils
def new_id() -> str:
    return uuid.uuid4().hex[:16]


def now() -> dt.datetime:
    return dt.datetime.now(IST)


def iso(d: dt.datetime | None = None) -> str:
    return (d or now()).isoformat(timespec="seconds")


def r2(x) -> float:
    return round(float(x or 0) + 1e-9, 2)


def business_date(d: dt.datetime | None = None, oid: str | None = None) -> str:
    """Business day closes at `day_start_hour` (default 4 AM), so late-night bills count for the same day."""
    d = d or now()
    h = int(get_settings(oid).get("day_start_hour", 4) or 0) if oid else 4
    return (d - dt.timedelta(hours=h)).strftime("%Y-%m-%d")


def financial_year(d: dt.datetime | None = None) -> str:
    d = d or now()
    y = d.year if d.month >= 4 else d.year - 1
    return f"{y}-{(y + 1) % 100:02d}"


def clean(doc):
    if doc is None:
        return None
    doc = dict(doc)
    if "_id" in doc:
        doc["id"] = doc.pop("_id")
    doc.pop("password_hash", None)
    return doc


def next_seq(key: str) -> int:
    res = db.counters.find_one_and_update(
        {"_id": key}, {"$inc": {"seq": 1}}, upsert=True, return_document=ReturnDocument.AFTER
    )
    return int(res["seq"])


def log_activity(user, action: str, details: str = "", ref: str | None = None, when: dt.datetime | None = None,
                 oid: str | None = None):
    oid = oid if oid is not None else (user or {}).get("outlet_id")
    db.activity.insert_one({
        "_id": new_id(),
        "outlet_id": oid,
        "user_id": (user or {}).get("_id"),
        "user_name": (user or {}).get("name", "System"),
        "action": action,
        "details": details,
        "ref": ref,
        "created_at": iso(when),
        "business_date": business_date(when, oid),
    })


# ---------------------------------------------------------------- settings (one document per outlet)
DEFAULT_SETTINGS = {
    "restaurant_name": "My Restaurant",
    "address": "",
    "phone": "",
    "email": "",
    "gstin": "",
    "fssai": "",
    "bill_footer": "Thank you! Visit again.",
    "prices_include_tax": False,
    "default_gst": 5.0,
    "service_charge_pct": 0.0,
    "packaging_charge": 0.0,
    "round_off": True,
    "bill_prefix": "INV-",
    "paper_width": "80",
    "upi_id": "",
    "upi_name": "",
    "show_qr_on_bill": True,
    "auto_print_kot": True,
    "kot_on_bill": True,
    "kot_copies": 1,
    "day_start_hour": 4,
    "auto_off_on_stockout": False,
    "loyalty_enabled": True,
    "loyalty_earn_pct": 5.0,
    "cash_short_alert": 100.0,
    "stations": ["Kitchen", "Bar"],
    "payment_modes": ["Cash", "Card", "UPI", "Due"],
    "expense_categories": ["Rent", "Salary", "Electricity", "Gas", "Maintenance", "Marketing", "Miscellaneous"],
    "discount_reasons": ["Regular customer", "Staff", "Owner approval", "Complaint", "Offer"],
    "cancel_reasons": ["Customer cancelled", "Wrong order", "Item not available", "Delay", "Quality issue"],
    "webhook_secret": "",
    "online": {
        "swiggy": {"enabled": True, "commission_pct": 25.0, "auto_accept": False, "store_open": True,
                   "outbound_url": "", "outbound_secret": "", "default_prep_time": 20},
        "zomato": {"enabled": True, "commission_pct": 25.0, "auto_accept": False, "store_open": True,
                   "outbound_url": "", "outbound_secret": "", "default_prep_time": 20},
    },
}

PLATFORMS = ("swiggy", "zomato")


def _merge(base: dict, over: dict) -> dict:
    out = dict(base)
    for k, v in (over or {}).items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _merge(out[k], v)
        else:
            out[k] = v
    return out


def get_settings(oid: str | None) -> dict:
    if not oid:
        return dict(DEFAULT_SETTINGS)
    doc = db.settings.find_one({"_id": oid}) or {}
    doc.pop("_id", None)
    s = _merge(DEFAULT_SETTINGS, doc)
    if not s.get("webhook_secret"):
        s["webhook_secret"] = secrets.token_hex(12)
        db.settings.update_one({"_id": oid}, {"$set": {"webhook_secret": s["webhook_secret"]}}, upsert=True)
    return s


# ---------------------------------------------------------------- auth
PERMISSIONS = {
    "billing": "Billing / POS (order, KOT, bill print)",
    "settle": "Payment settle karna",
    "discount": "Discount dena",
    "cancel": "Bill / KOT item cancel karna",
    "kitchen": "Kitchen screen (KOT)",
    "online": "Swiggy / Zomato orders",
    "menu": "Menu manage (price, on/off)",
    "inventory": "Inventory / stock",
    "purchase": "Purchase & vendors",
    "expense": "Expenses",
    "reports": "Reports & dashboard",
    "staff": "Staff & users",
    "settings": "Settings",
}

ROLE_PRESETS = {
    "admin": list(PERMISSIONS.keys()),
    "manager": [p for p in PERMISSIONS if p not in ("staff", "settings")],
    "cashier": ["billing", "settle", "discount", "kitchen", "online"],
    "captain": ["billing", "kitchen"],
    "kitchen": ["kitchen"],
}

ROLE_LABELS = {"admin": "Owner / Admin", "manager": "Manager", "cashier": "Cashier",
               "captain": "Captain / Waiter", "kitchen": "Kitchen"}


def hash_pw(pw: str) -> str:
    salt = secrets.token_hex(16)
    h = hashlib.pbkdf2_hmac("sha256", pw.encode(), salt.encode(), 120_000).hex()
    return f"{salt}${h}"


def check_pw(pw: str, stored: str) -> bool:
    try:
        salt, h = stored.split("$", 1)
    except (ValueError, AttributeError):
        return False
    calc = hashlib.pbkdf2_hmac("sha256", pw.encode(), salt.encode(), 120_000).hex()
    return hmac.compare_digest(calc, h)


def make_token(user_id: str) -> str:
    exp = dt.datetime.now(dt.timezone.utc) + dt.timedelta(hours=TOKEN_HOURS)
    return jwt.encode({"sub": user_id, "exp": exp}, SECRET_KEY, algorithm="HS256")


def effective_perms(user: dict) -> list:
    if user.get("role") == "admin":
        return list(PERMISSIONS.keys())
    perms = user.get("permissions")
    if perms is None:
        perms = ROLE_PRESETS.get(user.get("role"), [])
    return [p for p in perms if p in PERMISSIONS]


def allowed_outlets(user: dict) -> list[dict]:
    q: dict = {"active": True}
    if user.get("role") != "admin":
        q["_id"] = {"$in": user.get("outlet_ids") or []}
    return list(db.outlets.find(q).sort([("sort", 1), ("created_at", 1)]))


def current_user(authorization: str | None = Header(default=None),
                 x_outlet_id: str | None = Header(default=None)) -> dict:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(401, "Login required")
    token = authorization.split(" ", 1)[1]
    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=["HS256"])
    except jwt.PyJWTError:
        raise HTTPException(401, "Session expired, please login again")
    user = db.users.find_one({"_id": payload.get("sub"), "active": True})
    if not user:
        raise HTTPException(401, "User not active")
    user["perms"] = effective_perms(user)
    outs = allowed_outlets(user)
    user["outlet_list"] = [{"id": o["_id"], "name": o["name"]} for o in outs]
    ids = [o["_id"] for o in outs]
    user["allowed_outlet_ids"] = ids
    user["outlet_id"] = x_outlet_id if x_outlet_id in ids else (ids[0] if ids else None)
    if not ids and user.get("role") != "admin":
        raise HTTPException(403, "Aapko kisi outlet ka access nahi diya gaya — Owner se outlet assign karwayein")
    return user


def has_perm(user: dict, perm: str) -> bool:
    return user.get("role") == "admin" or perm in user.get("perms", [])


def require(*perms):
    """Dependency: user must have at least one of `perms` and a selected outlet."""

    def dep(user: dict = Depends(current_user)):
        if perms and not any(has_perm(user, p) for p in perms):
            raise HTTPException(403, "Aapke paas is kaam ki permission nahi hai")
        if not user.get("outlet_id"):
            raise HTTPException(400, "Pehle ek outlet banayein / chuniye")
        return user

    return dep


def report_outlets(user: dict, outlet: str | None) -> list[str]:
    """outlet='all' → every outlet the user may see (owner consolidated view)."""
    if outlet == "all":
        return user["allowed_outlet_ids"]
    if outlet and outlet in user["allowed_outlet_ids"]:
        return [outlet]
    return [user["outlet_id"]]


# ---------------------------------------------------------------- bill maths
def compute_totals(order: dict, s: dict) -> dict:
    """GST-aware totals. Discount is spread over lines before tax; service/packaging/delivery charges are taxed at default GST."""
    lines = [l for l in order.get("items", []) if l.get("status") != "cancelled"]
    incl = bool(s.get("prices_include_tax"))
    default_rate = float(s.get("default_gst", 5) or 0)

    subtotal = sum(float(l["price"]) * float(l["qty"]) for l in lines)
    disc = order.get("discount") or {}
    dval = float(disc.get("value") or 0)
    if disc.get("type") == "percent":
        discount = subtotal * min(dval, 100) / 100
    else:
        discount = min(dval, subtotal)

    breakup: dict[str, dict] = {}
    item_tax = 0.0
    taxable_items = 0.0
    for l in lines:
        amt = float(l["price"]) * float(l["qty"])
        share = (amt / subtotal * discount) if subtotal else 0
        net = amt - share
        rate = float(l.get("tax_rate", default_rate) or 0)
        if incl:
            taxable = net / (1 + rate / 100)
            tax = net - taxable
        else:
            taxable = net
            tax = net * rate / 100
        item_tax += tax
        taxable_items += taxable
        b = breakup.setdefault(f"{rate:g}", {"rate": rate, "taxable": 0.0, "tax": 0.0})
        b["taxable"] += taxable
        b["tax"] += tax

    after_disc = subtotal - discount
    sc_pct = float(order.get("service_charge_pct") or 0)
    service_charge = after_disc * sc_pct / 100
    packaging = float(order.get("packaging_charge") or 0) if lines else 0.0
    delivery = float(order.get("delivery_charge") or 0) if lines else 0.0
    charges = service_charge + packaging + delivery
    charges_tax = charges * default_rate / 100
    if charges:
        b = breakup.setdefault(f"{default_rate:g}", {"rate": default_rate, "taxable": 0.0, "tax": 0.0})
        b["taxable"] += charges
        b["tax"] += charges_tax

    tax = item_tax + charges_tax
    if incl:
        total = after_disc + charges + charges_tax
    else:
        total = after_disc + item_tax + charges + charges_tax
    # round half up (Python round() is banker's rounding: 724.5 -> 724; bills must give 725, same as the POS screen)
    grand = math.floor(total + 0.5 + 1e-9) if s.get("round_off", True) else round(total + 1e-9, 2)
    return {
        "subtotal": r2(subtotal),
        "discount": r2(discount),
        "taxable": r2(taxable_items + charges),
        "service_charge": r2(service_charge),
        "packaging_charge": r2(packaging),
        "delivery_charge": r2(delivery),
        "tax": r2(tax),
        "cgst": r2(tax / 2),
        "sgst": r2(tax / 2),
        "round_off": r2(grand - total),
        "grand_total": r2(grand),
        "item_count": r2(sum(float(l["qty"]) for l in lines)),
        "tax_breakup": [
            {"rate": v["rate"], "taxable": r2(v["taxable"]), "tax": r2(v["tax"])} for v in breakup.values()
        ],
    }
