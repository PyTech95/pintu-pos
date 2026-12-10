"""First-run setup: owner login + (optional) a complete demo restaurant with 7 days of history."""
import datetime as dt
import os
import random

from .core import (ROLE_PRESETS, business_date, compute_totals, db, get_settings, hash_pw, iso, new_id, next_seq,
                   now)
from .services import assign_bill_no
from .routes_stock import PurchaseIn, PurchaseLine, _ledger, create_purchase
from .services import build_line, create_online_order, make_kots, online_set_status, order_label, settle_internal

STATIONS = ["Kitchen", "Tandoor", "Bar"]

MATERIALS = [  # name, unit, cost, opening, min
    ("Paneer", "kg", 320, 25, 3), ("Chicken", "kg", 220, 45, 5), ("Basmati Rice", "kg", 110, 50, 8),
    ("Atta (Wheat Flour)", "kg", 40, 40, 8), ("Maida", "kg", 38, 30, 5), ("Butter", "kg", 520, 10, 2),
    ("Fresh Cream", "L", 240, 8, 2), ("Onion", "kg", 35, 40, 8), ("Tomato", "kg", 40, 30, 6),
    ("Cooking Oil", "L", 150, 30, 5), ("Urad Dal", "kg", 130, 15, 3), ("Spices Mix", "kg", 600, 5, 1),
    ("Noodles", "kg", 120, 10, 2), ("Milk", "L", 60, 25, 6), ("Sugar", "kg", 45, 15, 3),
    ("Coffee Powder", "kg", 900, 2, 0.5), ("Ice Cream", "L", 280, 8, 2), ("Soft Drink 300ml", "pcs", 25, 60, 24),
    ("Mineral Water 1L", "pcs", 12, 80, 24), ("Khoya", "kg", 400, 4, 1), ("Lemon", "kg", 120, 3, 1),
]

CATEGORIES = [("Starters", "Tandoor"), ("Main Course", "Kitchen"), ("Breads", "Tandoor"),
              ("Rice & Biryani", "Kitchen"), ("Chinese", "Kitchen"), ("Beverages", "Bar"), ("Desserts", "Kitchen")]

# name, category, price, code, veg, variations[(name, price, recipe)], addons[(name, price)], recipe{material: qty}
ITEMS = [
    ("Paneer Tikka", "Starters", 280, "PT", "veg", [], [], {"Paneer": .2, "Spices Mix": .01, "Cooking Oil": .02, "Onion": .05}),
    ("Chicken Tikka", "Starters", 320, "CT", "nonveg", [], [], {"Chicken": .25, "Spices Mix": .01, "Cooking Oil": .02}),
    ("Tandoori Chicken", "Starters", 300, "TC", "nonveg",
     [("Half", 300, {"Chicken": .4, "Spices Mix": .015}), ("Full", 550, {"Chicken": .8, "Spices Mix": .03})], [], {}),
    ("Hara Bhara Kabab", "Starters", 220, "HBK", "veg", [], [], {"Onion": .05, "Cooking Oil": .03, "Spices Mix": .01}),
    ("Crispy Corn", "Starters", 210, "CC", "veg", [], [], {"Maida": .05, "Cooking Oil": .05}),
    ("Paneer Butter Masala", "Main Course", 290, "PBM", "veg", [], [("Extra Butter", 30), ("Extra Paneer", 60)],
     {"Paneer": .2, "Butter": .03, "Fresh Cream": .03, "Tomato": .15, "Spices Mix": .01}),
    ("Butter Chicken", "Main Course", 320, "BC", "nonveg",
     [("Half", 320, {"Chicken": .25, "Butter": .03, "Fresh Cream": .04, "Tomato": .15}),
      ("Full", 560, {"Chicken": .5, "Butter": .05, "Fresh Cream": .07, "Tomato": .25})], [("Extra Butter", 30)], {}),
    ("Dal Makhani", "Main Course", 240, "DM", "veg", [], [("Extra Butter", 30)], {"Urad Dal": .12, "Butter": .03, "Fresh Cream": .03}),
    ("Kadai Paneer", "Main Course", 280, "KP", "veg", [], [], {"Paneer": .2, "Onion": .1, "Tomato": .1}),
    ("Mix Veg", "Main Course", 220, "MV", "veg", [], [], {"Onion": .1, "Tomato": .1, "Cooking Oil": .03}),
    ("Chicken Curry", "Main Course", 300, "CHC", "nonveg", [], [], {"Chicken": .3, "Onion": .12, "Cooking Oil": .03}),
    ("Tandoori Roti", "Breads", 25, "TR", "veg", [], [("Butter", 5)], {"Atta (Wheat Flour)": .06}),
    ("Butter Naan", "Breads", 60, "BN", "veg", [], [], {"Maida": .08, "Butter": .01}),
    ("Garlic Naan", "Breads", 70, "GN", "veg", [], [], {"Maida": .08, "Butter": .01}),
    ("Lachha Paratha", "Breads", 60, "LP", "veg", [], [], {"Atta (Wheat Flour)": .08, "Butter": .015}),
    ("Steamed Rice", "Rice & Biryani", 150, "SR", "veg", [], [], {"Basmati Rice": .15}),
    ("Jeera Rice", "Rice & Biryani", 170, "JR", "veg", [], [], {"Basmati Rice": .15, "Butter": .01}),
    ("Veg Biryani", "Rice & Biryani", 240, "VB", "veg", [], [("Raita", 40)], {"Basmati Rice": .2, "Onion": .05, "Spices Mix": .01}),
    ("Chicken Biryani", "Rice & Biryani", 260, "CB", "nonveg",
     [("Half", 260, {"Chicken": .2, "Basmati Rice": .2}), ("Full", 380, {"Chicken": .35, "Basmati Rice": .35})],
     [("Raita", 40)], {}),
    ("Veg Hakka Noodles", "Chinese", 190, "VHN", "veg", [], [], {"Noodles": .15, "Cooking Oil": .03}),
    ("Chilli Paneer", "Chinese", 260, "CP", "veg", [], [], {"Paneer": .18, "Onion": .05, "Cooking Oil": .03}),
    ("Chilli Chicken", "Chinese", 290, "CCH", "nonveg", [], [], {"Chicken": .25, "Cooking Oil": .04}),
    ("Masala Chai", "Beverages", 40, "MC", "veg", [], [], {"Milk": .1, "Sugar": .015}),
    ("Cold Coffee", "Beverages", 120, "CCF", "veg", [], [("Ice Cream Scoop", 40)],
     {"Milk": .25, "Coffee Powder": .008, "Sugar": .02, "Ice Cream": .05}),
    ("Sweet Lassi", "Beverages", 90, "SL", "veg", [], [], {"Milk": .25, "Sugar": .03}),
    ("Soft Drink", "Beverages", 60, "SD", "veg", [], [], {"Soft Drink 300ml": 1}),
    ("Mineral Water", "Beverages", 30, "MW", "veg", [], [], {"Mineral Water 1L": 1}),
    ("Fresh Lime Soda", "Beverages", 80, "FLS", "veg", [], [], {"Sugar": .02, "Lemon": .03}),
    ("Gulab Jamun (2 pcs)", "Desserts", 90, "GJ", "veg", [], [], {"Khoya": .06, "Sugar": .05}),
    ("Ice Cream Scoop", "Desserts", 100, "IC", "veg", [], [("Chocolate Sauce", 20)], {"Ice Cream": .1}),
    ("Brownie with Ice Cream", "Desserts", 180, "BWI", "veg", [], [], {"Ice Cream": .08, "Maida": .05, "Sugar": .03}),
]

USERS = [  # name, username, password, role, outlet index list (None = all)
    ("Owner", "admin", "admin123", "admin", None), ("Manager", "manager", "1234", "manager", [0, 1]),
    ("Sunil (Cashier)", "cashier", "1234", "cashier", [0]), ("Ramesh (Captain)", "captain", "1234", "captain", [0]),
    ("Kitchen", "kitchen", "1234", "kitchen", [0]), ("Vikas (Cashier CH)", "cashier2", "1234", "cashier", [1]),
]
OUTLETS = [("Spice Garden - Sector 29", "SCO 12, Sector 29, Gurugram, Haryana", "SG29-", 1.0),
           ("Spice Garden - Cyber Hub", "Shop 7, Cyber Hub, DLF Phase 2, Gurugram", "SGCH-", 0.7)]


def _online_price(p):
    return float(round(p * 1.1 / 5) * 5)


def seed():
    """Runs once on an empty database."""
    if db.users.count_documents({}) > 0:
        return False
    demo = os.getenv("SEED_DEMO", "1") != "0"
    admin_pw = os.getenv("ADMIN_PASSWORD", "admin123")
    if not demo:
        oid = new_id()
        name = os.getenv("RESTAURANT_NAME", "My Restaurant")
        db.outlets.insert_one({"_id": oid, "name": name, "code": "", "address": "", "phone": "", "active": True,
                               "sort": 0, "created_at": iso()})
        db.settings.update_one({"_id": oid}, {"$set": {"restaurant_name": name}}, upsert=True)
        get_settings(oid)
        db.users.insert_one({"_id": new_id(), "name": "Owner", "username": "admin", "password_hash": hash_pw(admin_pw),
                             "role": "admin", "permissions": ROLE_PRESETS["admin"], "outlet_ids": [oid],
                             "active": True, "phone": "", "created_at": iso()})
        return True
    outlet_ids = []
    for i, (name, addr, prefix, _) in enumerate(OUTLETS):
        oid = new_id()
        db.outlets.insert_one({"_id": oid, "name": name, "code": prefix.strip("-"), "address": addr,
                               "phone": "", "active": True, "sort": i, "created_at": iso()})
        outlet_ids.append(oid)
    users = {}
    for name, uname, pw, role, outs in USERS:
        u = {"_id": new_id(), "name": name, "username": uname,
             "password_hash": hash_pw(admin_pw if role == "admin" else pw), "role": role,
             "permissions": ROLE_PRESETS[role], "active": True, "phone": "",
             "outlet_ids": outlet_ids if outs is None else [outlet_ids[k] for k in outs], "created_at": iso()}
        db.users.insert_one(u)
        users[uname] = u
    vendors = {}
    for vn, ph in [("Sharma Dairy", "98XXXXXX21"), ("Fresh Veg Mandi", "98XXXXXX22"), ("Gupta Poultry", "98XXXXXX23"),
                   ("City Wholesale Traders", "98XXXXXX24")]:
        vid = new_id()
        db.vendors.insert_one({"_id": vid, "name": vn, "phone": ph, "gstin": "", "address": "Gurugram", "note": "",
                               "created_at": iso()})
        vendors[vn] = vid
    for i, (name, addr, prefix, scale) in enumerate(OUTLETS):
        staff = {"cashier": users["cashier"] if i == 0 else users["cashier2"],
                 "captain": users["captain"] if i == 0 else users["manager"], "owner": users["admin"]}
        _seed_outlet(outlet_ids[i], name, addr, prefix, scale, staff, vendors, random.Random(42 + i), live=True)
    return True


def _seed_outlet(oid, name, addr, prefix, scale, staff, vendors, rnd, live=True):
    db.settings.update_one({"_id": oid}, {"$set": {
        "restaurant_name": name, "address": addr, "phone": "98XXXXXX10", "gstin": "06AAAAA0000A1Z5 (demo)",
        "fssai": "1000000000000 (demo)", "stations": STATIONS, "service_charge_pct": 0.0, "packaging_charge": 20.0,
        "bill_prefix": prefix,
    }}, upsert=True)
    s = get_settings(oid)
    start = now().replace(hour=10, minute=0, second=0, microsecond=0) - dt.timedelta(days=7)
    mats = {}
    for mname, unit, cost, opening, mn in MATERIALS:
        m = {"_id": new_id(), "outlet_id": oid, "name": mname, "unit": unit, "category": "", "min_stock": mn,
             "cost_per_unit": cost, "stock": 0.0, "active": True, "created_at": iso(start)}
        db.materials.insert_one(m)
        _ledger(m, opening, "opening", note="Opening stock", user_name="Owner", when=start)
        db.materials.update_one({"_id": m["_id"]}, {"$set": {"stock": float(opening)}})
        mats[mname] = m["_id"]

    cats = {}
    for i, (cname, station) in enumerate(CATEGORIES):
        cid = new_id()
        db.menu_categories.insert_one({"_id": cid, "outlet_id": oid, "name": cname, "station": station, "sort": i,
                                       "active": True})
        cats[cname] = cid

    def rec(d):
        return [{"material_id": mats[k], "qty": v} for k, v in d.items()]

    items = []
    for i, (iname, cat, price, code, veg, variations, addons, recipe) in enumerate(ITEMS):
        doc = {"_id": new_id(), "outlet_id": oid, "name": iname, "category_id": cats[cat], "price": float(price),
               "online_price": _online_price(price), "short_code": code, "veg": veg, "gst_rate": None, "station": None,
               "variations": [{"name": n, "price": float(p), "recipe": rec(r)} for n, p, r in variations],
               "addons": [{"name": n, "price": float(p)} for n, p in addons], "recipe": rec(recipe),
               "description": "", "online_code": code.lower(), "available": True, "online_available": True, "sort": i,
               "created_at": iso(start), "updated_at": iso(start)}
        db.menu_items.insert_one(doc)
        items.append(doc)

    areas = [("AC Hall", "T", 10, 4), ("Outdoor", "O", 6, 4), ("Family Room", "F", 4, 6)]
    tables = []
    for i, (an, tprefix, count, cap) in enumerate(areas):
        aid = new_id()
        db.areas.insert_one({"_id": aid, "outlet_id": oid, "name": an, "sort": i})
        for n in range(1, count + 1):
            t = {"_id": new_id(), "outlet_id": oid, "name": f"{tprefix}{n}", "area_id": aid, "capacity": cap,
                 "sort": n}
            db.tables.insert_one(t)
            tables.append(t)

    owner, cashier, captain = staff["owner"], staff["cashier"], staff["captain"]
    regulars = [("98XXXX1001", "Rakesh Jain"), ("98XXXX1002", "Pooja Arora"), ("98XXXX1003", "Manish Gupta"),
                ("98XXXX1004", "Sonal Kapoor")]

    # ---- 7 days of sales history + today's
    for day in range(6, -1, -1):
        base = now().replace(hour=0, minute=0, second=0, microsecond=0) - dt.timedelta(days=day)
        n_orders = int((rnd.randint(9, 14) if day == 0 else rnd.randint(20, 32)) * scale)
        max_hour = min(22, max(12, now().hour - 1)) if day == 0 else 22
        for _ in range(n_orders):
            when = base.replace(hour=rnd.randint(12, max_hour), minute=rnd.randint(0, 59))
            if day == 0 and when > now() - dt.timedelta(minutes=40):
                when = now() - dt.timedelta(minutes=rnd.randint(60, 180))
            kind = rnd.choices(["dine_in", "takeaway", "swiggy", "zomato"], [55, 18, 14, 13])[0]
            picks = rnd.sample(items, rnd.randint(1, 4))
            if kind in ("swiggy", "zomato"):
                payload = {"order_id": f"{kind[:2].upper()}{rnd.randint(10**8, 10**9 - 1)}",
                           "customer": {"name": rnd.choice(["Rahul", "Priya", "Amit", "Neha", "Karan"])},
                           "items": [{"external_id": p["online_code"], "name": p["name"],
                                      "variation": (p["variations"] or [{}])[0].get("name"), "qty": rnd.randint(1, 2),
                                      "price": (p["variations"] or [{}])[0].get("price") or p["online_price"]}
                                     for p in picks],
                           "packaging_charge": 20, "payment": "prepaid"}
                o = create_online_order(oid, kind, payload, when=when, auto=False)
                o["online"].update({"status": "accepted", "prep_time": 20, "accepted_at": iso(when)})
                db.orders.replace_one({"_id": o["_id"]}, o)
                make_kots(o, [l["line_id"] for l in o["items"]], kind.title(), when=when)
                online_set_status(db.orders.find_one({"_id": o["_id"]}), "picked_up", cashier,
                                  when + dt.timedelta(minutes=25))
                continue
            bd = business_date(when, oid)
            t = rnd.choice(tables) if kind == "dine_in" else None
            lines = []
            for p in picks:
                var = p["variations"][rnd.randint(0, len(p["variations"]) - 1)]["name"] if p["variations"] else None
                qty = rnd.choice([1, 1, 1, 2, 2, 3]) if p["price"] < 100 else rnd.choice([1, 1, 2])
                lines.append(build_line(p, s, var, [], qty))
            cust = {}
            if rnd.random() < 0.3:
                ph, nm = rnd.choice(regulars)
                cust = {"phone": ph, "name": nm}
            o = {"_id": new_id(), "outlet_id": oid, "order_no": next_seq(f"{oid}:order-{bd}"), "type": kind,
                 "source": "pos", "table_id": t["_id"] if t else None, "table_name": t["name"] if t else None,
                 "area_id": t["area_id"] if t else None, "customer": cust, "pax": rnd.randint(1, 5) if t else None,
                 "items": lines, "note": "", "discount": None, "service_charge_pct": 0,
                 "packaging_charge": 20.0 if kind == "takeaway" else 0, "delivery_charge": 0, "status": "open",
                 "bill_no": None, "payments": [], "print_count": 1,
                 "created_by": captain["_id"] if t else cashier["_id"],
                 "created_by_name": captain["name"] if t else cashier["name"], "created_at": iso(when),
                 "business_date": bd}
            if rnd.random() < 0.12:
                o["discount"] = {"type": "percent", "value": rnd.choice([5, 10]), "reason": "Regular customer",
                                 "by": cashier["name"], "by_id": cashier["_id"]}
            o["label"] = order_label(o)
            o["totals"] = compute_totals(o, s)
            db.orders.insert_one(o)
            make_kots(o, [l["line_id"] for l in lines], o["created_by_name"], when=when)
            mode = rnd.choices(["Cash", "UPI", "Card"], [35, 45, 20])[0]
            if cust and rnd.random() < 0.15:
                mode = "Due"
            settle_internal(db.orders.find_one({"_id": o["_id"]}),
                            [{"mode": mode, "amount": o["totals"]["grand_total"]}], cashier,
                            when + dt.timedelta(minutes=rnd.randint(20, 70)))
        exp_date = business_date(base.replace(hour=12), oid)
        for cat, lo, hi in [("Gas", 600, 1200), ("Miscellaneous", 100, 600)]:
            db.expenses.insert_one({"_id": new_id(), "outlet_id": oid, "date": exp_date, "category": cat,
                                    "amount": float(rnd.randint(lo, hi)), "mode": "Cash", "paid_to": "",
                                    "note": "", "created_by": owner["name"], "created_at": iso(base.replace(hour=12))})
        if day > 0:  # closed cash registers for past days
            bd = exp_date
            from .routes_crm import _expected
            sess = {"_id": new_id(), "outlet_id": oid, "business_date": bd, "opening_cash": 2000.0,
                    "opened_by": cashier["name"], "opened_at": iso(base.replace(hour=11)), "entries": [],
                    "status": "open"}
            db.cash_sessions.insert_one(sess)
            calc = _expected(oid, bd, sess)
            diff = float(rnd.choice([0, 0, 0, -150, 50, -40]))
            db.cash_sessions.update_one({"_id": sess["_id"]}, {"$set": {
                "status": "closed", "calc": calc, "counted_cash": calc["expected_cash"] + diff, "difference": diff,
                "closed_by": cashier["name"], "closed_at": iso(base.replace(hour=23, minute=30)), "note": ""}})
    db.kots.update_many({"outlet_id": oid}, {"$set": {"status": "served", "printed": True}})

    first = business_date(start + dt.timedelta(days=1), oid)
    for cat, amt, to in [("Rent", 45000 * scale, "Landlord"), ("Electricity", 12800 * scale, "DHBVN"),
                         ("Salary", 30000 * scale, "Staff advance")]:
        db.expenses.insert_one({"_id": new_id(), "outlet_id": oid, "date": first, "category": cat,
                                "amount": float(round(amt)), "mode": "Bank", "paid_to": to, "note": "",
                                "created_by": owner["name"], "created_at": iso(start)})
    purchase_plan = [
        (5, "Sharma Dairy", [("Paneer", 10, 310), ("Butter", 4, 510), ("Fresh Cream", 4, 235), ("Milk", 20, 58)], 4000),
        (4, "Gupta Poultry", [("Chicken", 20, 215)], 4300),
        (3, "Fresh Veg Mandi", [("Onion", 25, 34), ("Tomato", 20, 38), ("Lemon", 2, 120)], 0),
        (2, "City Wholesale Traders", [("Basmati Rice", 25, 108), ("Cooking Oil", 15, 148), ("Spices Mix", 2, 590),
                                       ("Soft Drink 300ml", 48, 24)], 5000),
        (1, "Sharma Dairy", [("Paneer", 8, 320), ("Milk", 20, 60), ("Khoya", 3, 400)], 0),
    ]
    for d, vn, lines, paid in purchase_plan:
        when = now().replace(hour=10, minute=30) - dt.timedelta(days=d)
        body = PurchaseIn(vendor_id=vendors[vn], invoice_no=f"INV{rnd.randint(1000, 9999)}",
                          date=business_date(when, oid),
                          items=[PurchaseLine(material_id=mats[m], qty=q, rate=r) for m, q, r in lines],
                          paid_amount=paid or sum(q * r for _, q, r in lines), payment_mode="Cash")
        create_purchase(oid, body, owner, when)
    for m, q in [("Tomato", 1.5), ("Milk", 2)]:
        mdoc = db.materials.find_one({"_id": mats[m]})
        _ledger(mdoc, -q, "wastage", note="Kharab ho gaya", user_name="Manager", when=now() - dt.timedelta(days=2))
        db.materials.update_one({"_id": mats[m]}, {"$inc": {"stock": -q}})
    db.materials.update_one({"_id": mats["Fresh Cream"]}, {"$set": {"stock": 1.2}})
    db.materials.update_one({"_id": mats["Coffee Powder"]}, {"$set": {"stock": 0.35}})
    if not live:
        return

    # ---- live state for today: running tables, KOTs in the kitchen, a waiting Swiggy order, open register
    bd = business_date(None, oid)
    db.cash_sessions.insert_one({"_id": new_id(), "outlet_id": oid, "business_date": bd, "opening_cash": 2000.0,
                                 "opened_by": cashier["name"], "opened_at": iso(now().replace(hour=11, minute=0)),
                                 "entries": [{"type": "out", "amount": 300.0, "reason": "Sabzi (petty cash)",
                                              "by": cashier["name"], "at": iso()}], "status": "open"})
    byname = {i["name"]: i for i in items}
    running = [("T2", [("Paneer Tikka", None, 1), ("Butter Naan", None, 4), ("Dal Makhani", None, 1)], "open"),
               ("T5", [("Butter Chicken", "Full", 1), ("Garlic Naan", None, 3), ("Soft Drink", None, 2)], "open"),
               ("O3", [("Chilli Paneer", None, 1), ("Veg Hakka Noodles", None, 1), ("Cold Coffee", None, 2)], "billed")]
    tmap = {t["name"]: t for t in tables}
    for tname, lines_spec, status in running:
        t = tmap[tname]
        when = now() - dt.timedelta(minutes=rnd.randint(8, 35))
        lines = [build_line(byname[n], s, v, [], q) for n, v, q in lines_spec]
        o = {"_id": new_id(), "outlet_id": oid, "order_no": next_seq(f"{oid}:order-{bd}"), "type": "dine_in",
             "source": "pos", "table_id": t["_id"], "table_name": t["name"], "area_id": t["area_id"], "customer": {},
             "pax": 3, "items": lines, "note": "", "discount": None, "service_charge_pct": 0, "packaging_charge": 0,
             "delivery_charge": 0, "status": "open", "bill_no": None, "payments": [], "print_count": 0,
             "created_by": captain["_id"], "created_by_name": captain["name"], "created_at": iso(when),
             "business_date": bd}
        o["label"] = order_label(o)
        o["totals"] = compute_totals(o, s)
        db.orders.insert_one(o)
        ks = make_kots(o, [l["line_id"] for l in lines], captain["name"], when=when)
        db.kots.update_many({"_id": {"$in": [k["id"] for k in ks]}},
                            {"$set": {"printed": True, "status": "preparing" if status == "open" else "served"}})
        if status == "billed":
            o = db.orders.find_one({"_id": o["_id"]})
            assign_bill_no(o, s)
            o.update({"status": "billed", "print_count": 1})
            db.orders.replace_one({"_id": o["_id"]}, o)
    create_online_order(oid, "swiggy", {
        "order_id": f"SW{rnd.randint(10**8, 10**9 - 1)}",
        "customer": {"name": "Ankit Mehra", "address": "DLF Phase 3, Gurugram"},
        "items": [{"external_id": "pbm", "name": "Paneer Butter Masala", "qty": 1, "price": 320},
                  {"external_id": "bn", "name": "Butter Naan", "qty": 3, "price": 65}],
        "packaging_charge": 20, "payment": "prepaid", "instructions": "Less spicy please"})
