"""End-to-end API test on an in-memory DB:  python -m pytest -q tests  (or: python tests/test_flow.py)"""
import os
import sys
import time

os.environ["MONGO_URL"] = "mongomock://"
os.environ["SEED_DEMO"] = "1"
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402


def run():
    from app.core import DEFAULT_SETTINGS, compute_totals
    t = compute_totals({"items": [{"price": 690, "qty": 1, "tax_rate": 5}]}, DEFAULT_SETTINGS)
    assert t["grand_total"] == 725 and t["round_off"] == 0.5, t  # half-up, same as the JS cart preview
    t0 = time.time()
    with TestClient(app) as c:
        print(f"startup+seed {time.time() - t0:.1f}s")
        r = c.post("/api/auth/login", json={"username": "admin", "password": "admin123"})
        assert r.status_code == 200, r.text
        tok = r.json()["token"]
        outlets = r.json()["user"]["outlet_list"]
        assert len(outlets) == 2, outlets
        o1, o2 = outlets[0]["id"], outlets[1]["id"]
        H = {"Authorization": f"Bearer {tok}", "X-Outlet-Id": o1}
        H2 = {"Authorization": f"Bearer {tok}", "X-Outlet-Id": o2}

        def get(u, h=H, **kw):
            r = c.get(u, headers=h, params=kw)
            assert r.status_code == 200, (u, r.status_code, r.text[:400])
            return r.json()

        def post(u, body=None, h=H, ok=200):
            r = c.post(u, headers=h, json=body or {})
            assert r.status_code == ok, (u, r.status_code, r.text[:400])
            return r.json()

        menu = get("/api/menu")
        assert len(menu["items"]) > 20
        items = {i["name"]: i for i in menu["items"]}
        tables = get("/api/tables/status")
        free = [t for t in tables["tables"] if not t.get("order")]
        busy = [t for t in tables["tables"] if t.get("order")]
        assert len(busy) == 3, len(busy)
        t = free[0]

        mats_before = {m["name"]: m["stock"] for m in get("/api/inventory/materials")}

        # ---- dine-in order with KOT
        res = post("/api/orders", {"type": "dine_in", "table_id": t["id"], "pax": 2, "items": [
            {"item_id": items["Paneer Tikka"]["id"], "qty": 2},
            {"item_id": items["Butter Chicken"]["id"], "variation": "Full", "addons": ["Extra Butter"], "qty": 1},
            {"item_id": items["Soft Drink"]["id"], "qty": 2},
        ]})
        order = res["order"]
        assert len(res["kots"]) == 3, [k["station"] for k in res["kots"]]  # Tandoor, Kitchen, Bar
        assert order["totals"]["subtotal"] == 2 * 280 + 560 + 30 + 2 * 60
        # same table again -> 409
        r = c.post("/api/orders", headers=H, json={"type": "dine_in", "table_id": t["id"], "items": []})
        assert r.status_code == 409
        # add more items
        res = post(f"/api/orders/{order['id']}/add-items", {"items": [{"item_id": items["Butter Naan"]["id"], "qty": 3}]})
        assert len(res["kots"]) == 1
        # cancel 1 soft drink (sent) -> cancel KOT
        line = next(l for l in res["order"]["items"] if l["name"] == "Soft Drink")
        res = post(f"/api/orders/{order['id']}/cancel-item", {"line_id": line["line_id"], "qty": 1, "reason": "Wrong order"})
        assert res["kots"][0]["kind"] == "cancel"
        # discount 10%
        res = c.patch(f"/api/orders/{order['id']}", headers=H,
                      json={"discount": {"type": "percent", "value": 10, "reason": "Regular customer"}}).json()
        tot = res["order"]["totals"]
        exp_sub = 2 * 280 + 590 + 60 + 3 * 60
        assert tot["subtotal"] == exp_sub, tot
        assert tot["discount"] == round(exp_sub * 0.1, 2)
        assert abs(tot["tax"] - round((exp_sub * 0.9) * 0.05, 2)) < 0.02, tot
        # bill + settle (split cash/upi with change)
        b = post(f"/api/orders/{order['id']}/bill")["order"]
        assert b["status"] == "billed" and b["bill_no"].startswith("SG29-")
        gt = b["totals"]["grand_total"]
        s = post(f"/api/orders/{order['id']}/settle", {"payments": [{"mode": "UPI", "amount": 500},
                                                                    {"mode": "Cash", "amount": gt - 500 + 100}],
                                                       "customer": {"phone": "9000000001", "name": "Test Cust"}})["order"]
        assert s["status"] == "settled" and s["change"] == 100
        assert sum(p["amount"] for p in s["payments"]) == gt
        assert s["loyalty"]["earned"] == int(gt * 0.05)
        mats_after = {m["name"]: m["stock"] for m in get("/api/inventory/materials")}
        paneer_used = round(mats_before["Paneer"] - mats_after["Paneer"], 3)
        assert paneer_used == 0.4, paneer_used  # 2 x 0.2
        chicken_used = round(mats_before["Chicken"] - mats_after["Chicken"], 3)
        assert chicken_used == 0.5, chicken_used  # Full butter chicken
        # table free again
        assert not next(x for x in get("/api/tables/status")["tables"] if x["id"] == t["id"]).get("order")

        # ---- takeaway, pay with loyalty points + cash
        cust = get("/api/customers/9000000001")["customer"]
        assert cust["points"] > 0
        tk = post("/api/orders", {"type": "takeaway", "items": [{"item_id": items["Masala Chai"]["id"], "qty": 2}],
                                  "customer": {"phone": "9000000001"}})["order"]
        gt = tk["totals"]["grand_total"]
        pts = min(cust["points"], gt)
        r = post(f"/api/orders/{tk['id']}/settle", {"payments": [{"mode": "Points", "amount": pts},
                                                                 {"mode": "Cash", "amount": gt - pts}]})
        cust2 = get("/api/customers/9000000001")["customer"]
        assert abs(cust2["points"] - (cust["points"] - pts + r["order"]["loyalty"]["earned"])) < 0.01

        # ---- due (udhaar) + collect
        dt_ = post("/api/orders", {"type": "takeaway", "items": [{"item_id": items["Veg Biryani"]["id"], "qty": 1}]})["order"]
        r = c.post(f"/api/orders/{dt_['id']}/settle", headers=H, json={"payments": [{"mode": "Due", "amount": 999}]})
        assert r.status_code == 400  # phone required
        post(f"/api/orders/{dt_['id']}/settle", {"payments": [{"mode": "Due", "amount": dt_["totals"]["grand_total"]}],
                                                 "customer": {"phone": "9000000002", "name": "Udhaar Wala"}})
        d = get("/api/customers/9000000002")["customer"]
        assert d["due"] == dt_["totals"]["grand_total"]
        post("/api/customers/9000000002/collect-due", {"amount": 100, "mode": "Cash"})
        assert get("/api/customers/9000000002")["customer"]["due"] == dt_["totals"]["grand_total"] - 100

        # ---- void a settled bill -> stock back
        before = {m["name"]: m["stock"] for m in get("/api/inventory/materials")}
        post(f"/api/orders/{tk['id']}/cancel", {"reason": "Test void"})
        after = {m["name"]: m["stock"] for m in get("/api/inventory/materials")}
        assert after["Milk"] > before["Milk"]

        # ---- online order: waiting swiggy from seed + simulate zomato
        onl = get("/api/online/orders")
        assert any(o["online"]["status"] == "placed" for o in onl)
        z = post("/api/online/simulate/zomato")["order"]
        acc = post(f"/api/online/orders/{z['id']}/accept", {"prep_time": 15})
        assert acc["kots"], "accept should create KOT"
        post(f"/api/online/orders/{z['id']}/status", {"status": "ready"})
        done = post(f"/api/online/orders/{z['id']}/status", {"status": "picked_up"})["order"]
        assert done["status"] == "settled" and done["payments"][0]["mode"] == "Online-Zomato"
        # webhook with secret
        sett = get("/api/settings")
        r = c.post(f"/api/online/webhook/{o1}/swiggy?key=wrong", json={"order_id": "X1", "items": []})
        assert r.status_code == 401
        wh = c.post(f"/api/online/webhook/{o1}/swiggy?key={sett['webhook_secret']}", json={
            "order_id": "SWTEST1", "customer": {"name": "Web Hook"},
            "items": [{"external_id": "pt", "name": "Paneer Tikka", "qty": 1, "price": 310},
                      {"name": "Unknown Item", "qty": 1, "price": 99}], "packaging_charge": 15})
        assert wh.status_code == 200, wh.text
        dup = c.post(f"/api/online/webhook/{o1}/swiggy?key={sett['webhook_secret']}", json={"order_id": "SWTEST1", "items": [{"name": "x"}]})
        assert dup.json()["order_id"] == wh.json()["order_id"]

        # ---- KOT kitchen + auto print claim
        kots = get("/api/kots")
        assert kots
        k = kots[-1]
        c1 = post(f"/api/kots/{k['id']}/claim-print")
        c2 = post(f"/api/kots/{k['id']}/claim-print")
        assert c1["claimed"] != c2["claimed"] or (not c1["claimed"] and not c2["claimed"])
        r = c.patch(f"/api/kots/{k['id']}", headers=H, json={"status": "ready"})
        assert r.status_code == 200

        # ---- menu: bulk price preview/apply, item on/off
        prev = post("/api/menu/bulk-price", {"scope": "categories", "category_ids": [menu["categories"][0]["id"]],
                                             "direction": "increase", "mode": "percent", "value": 10, "rounding": 5,
                                             "preview": True})
        pt = next(x for x in prev["changes"] if x["name"] == "Paneer Tikka")
        assert pt["new_price"] == 310  # 280 * 1.1 = 308 -> nearest 5
        assert get("/api/menu")["items"][0]["price"] == 280  # preview didn't change
        post("/api/menu/bulk-price", {"scope": "items", "item_ids": [items["Masala Chai"]["id"]], "direction": "decrease",
                                      "mode": "flat", "value": 5, "preview": False})
        chai = next(i for i in get("/api/menu")["items"] if i["name"] == "Masala Chai")
        assert chai["price"] == 35
        post("/api/menu/items/toggle", {"field": "available", "value": False, "item_ids": [chai["id"]]})
        r = c.post("/api/orders", headers=H, json={"type": "takeaway", "items": [{"item_id": chai["id"], "qty": 1}]})
        assert r.status_code == 400  # item OFF

        # ---- move & merge tables
        ts = get("/api/tables/status")["tables"]
        frees = [x for x in ts if not x.get("order")]
        a = post("/api/orders", {"type": "dine_in", "table_id": frees[0]["id"],
                                 "items": [{"item_id": items["Dal Makhani"]["id"]}]})["order"]
        post(f"/api/orders/{a['id']}/move-table", {"table_id": frees[1]["id"]})
        b2 = post("/api/orders", {"type": "dine_in", "table_id": frees[2]["id"],
                                  "items": [{"item_id": items["Jeera Rice"]["id"]}]})["order"]
        m = post(f"/api/orders/{b2['id']}/merge", {"target_order_id": a["id"]})["order"]
        assert len([l for l in m["items"]]) == 2

        # ---- purchase increases stock; expense; reports
        mat = get("/api/inventory/materials")[0]
        vend = get("/api/vendors")[0]
        post("/api/purchases", {"vendor_id": vend["id"], "items": [{"material_id": mat["id"], "qty": 5, "rate": 100}],
                                "paid_amount": 200})
        mat2 = next(x for x in get("/api/inventory/materials") if x["id"] == mat["id"])
        assert round(mat2["stock"] - mat["stock"], 3) == 5
        post("/api/inventory/adjust", {"material_id": mat["id"], "type": "wastage", "qty": 1, "note": "spoiled"})
        post("/api/expenses", {"category": "Gas", "amount": 850, "mode": "Cash"})
        assert get("/api/inventory/reorder")
        rc = get("/api/inventory/recipe-cost")
        assert any(r["food_cost_pct"] > 0 for r in rc)

        for rep in ["summary", "items", "categories", "daywise", "hourly", "online", "tax", "staff", "cancelled",
                    "stock", "purchases", "expenses"]:
            frm = (time.strftime("%Y-%m-") + "01")
            get(f"/api/reports/{rep}", frm="2020-01-01")
            get(f"/api/reports/{rep}", outlet="all")
        summ = get("/api/reports/summary", frm="2020-01-01")
        assert summ["orders"] > 50 and summ["total"] > 0
        allsum = get("/api/reports/summary", frm="2020-01-01", outlet="all")
        assert allsum["orders"] > summ["orders"]
        comp = get("/api/reports/outlets", frm="2020-01-01")
        assert len(comp["rows"]) == 2
        dash = get("/api/dashboard")
        assert dash["week"] and "running_orders" in dash
        get("/api/dashboard", outlet="all")
        get("/api/activity")

        # ---- cash register
        cr = get("/api/cash/today")
        assert cr["session"]["status"] == "open"
        post("/api/cash/entry", {"type": "out", "amount": 150, "reason": "Ice"})
        cr = get("/api/cash/today")
        exp = cr["calc"]["expected_cash"]
        closed = post("/api/cash/close", {"counted_cash": exp - 200})
        assert closed["session"]["difference"] == -200
        assert get("/api/cash/history", outlet="all")

        # ---- outlet isolation: outlet 2 menu is separate
        m2 = get("/api/menu", h=H2)
        assert m2["items"][0]["id"] not in {i["id"] for i in menu["items"]}
        r = c.get(f"/api/orders/{order['id']}", headers=H2)
        assert r.status_code == 404
        # cashier2 limited to outlet 2 even if he asks for outlet 1
        tk2 = c.post("/api/auth/login", json={"username": "cashier2", "password": "1234"}).json()["token"]
        me = c.get("/api/auth/me", headers={"Authorization": f"Bearer {tk2}", "X-Outlet-Id": o1}).json()
        assert me["outlet_id"] == o2
        r = c.get("/api/reports/summary", headers={"Authorization": f"Bearer {tk2}"})
        assert r.status_code == 403  # cashier has no reports permission
        # captain cannot settle
        tkc = c.post("/api/auth/login", json={"username": "captain", "password": "1234"}).json()["token"]
        HC = {"Authorization": f"Bearer {tkc}"}
        oc = c.post("/api/orders", headers=HC, json={"type": "takeaway", "items": [{"item_id": items["Mineral Water"]["id"]}]}).json()["order"]
        r = c.post(f"/api/orders/{oc['id']}/settle", headers=HC, json={"payments": [{"mode": "Cash", "amount": 100}]})
        assert r.status_code == 403

        # ---- new outlet with copy
        no = post("/api/outlets", {"name": "Spice Garden - Noida", "copy_from": o1, "copy_what": ["menu", "tables", "materials", "settings"]})
        H3 = {"Authorization": f"Bearer {tok}", "X-Outlet-Id": no["id"]}
        m3 = get("/api/menu", h=H3)
        assert len(m3["items"]) == len(menu["items"])
        it3 = m3["items"][0]
        assert it3["recipe"] and it3["recipe"][0]["material_id"] in {m["id"] for m in get("/api/inventory/materials", h=H3)}
        assert get("/api/settings", h=H3)["restaurant_name"] == "Spice Garden - Noida"
        # staff user CRUD
        u = post("/api/users", {"name": "New Cap", "username": "newcap", "password": "1111", "role": "captain",
                                "outlet_ids": [no["id"]]})
        assert u["perms"] == ["billing", "kitchen"]
        print("ALL TESTS PASSED in %.1fs" % (time.time() - t0))


def test_flow():
    run()


if __name__ == "__main__":
    run()
