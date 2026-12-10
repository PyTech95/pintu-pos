from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from .core import (DEFAULT_SETTINGS, PERMISSIONS, ROLE_LABELS, ROLE_PRESETS, allowed_outlets, check_pw, clean,
                   current_user, db, effective_perms, get_settings, hash_pw, iso, log_activity, make_token, new_id,
                   require)

router = APIRouter(prefix="/api", tags=["auth, staff, outlets"])


class LoginIn(BaseModel):
    username: str
    password: str


def user_out(u):
    d = clean(u)
    d["perms"] = effective_perms(u)
    d["role_label"] = ROLE_LABELS.get(u.get("role"), u.get("role"))
    for k in ("outlet_id", "outlet_list", "allowed_outlet_ids"):
        if k in u:
            d[k] = u[k]
    return d


@router.post("/auth/login")
def login(body: LoginIn):
    u = db.users.find_one({"username": body.username.strip().lower()})
    if not u or not check_pw(body.password, u.get("password_hash", "")):
        raise HTTPException(401, "Username ya password galat hai")
    if not u.get("active", True):
        raise HTTPException(403, "Yeh user band (inactive) hai")
    outs = allowed_outlets(u)
    if not outs and u.get("role") != "admin":
        raise HTTPException(403, "Aapko kisi outlet ka access nahi diya gaya")
    u["outlet_list"] = [{"id": o["_id"], "name": o["name"]} for o in outs]
    u["outlet_id"] = outs[0]["_id"] if outs else None
    db.users.update_one({"_id": u["_id"]}, {"$set": {"last_login": iso()}})
    log_activity(u, "login", f"{u['name']} logged in")
    return {"token": make_token(u["_id"]), "user": user_out(u)}


@router.get("/auth/me")
def me(user=Depends(current_user)):
    return user_out(user)


class PwIn(BaseModel):
    old_password: str
    new_password: str


@router.post("/auth/change-password")
def change_password(body: PwIn, user=Depends(current_user)):
    if not check_pw(body.old_password, user.get("password_hash", "")):
        raise HTTPException(400, "Purana password galat hai")
    if len(body.new_password) < 4:
        raise HTTPException(400, "Password kam se kam 4 characters ka ho")
    db.users.update_one({"_id": user["_id"]}, {"$set": {"password_hash": hash_pw(body.new_password)}})
    return {"ok": True}


# ================================================================ outlets (restaurants of this client)
class OutletIn(BaseModel):
    name: str
    code: str = ""
    address: str = ""
    phone: str = ""
    active: bool = True
    sort: int = 0


class OutletCreateIn(OutletIn):
    copy_from: str | None = None
    copy_what: list[str] = []  # any of: menu, tables, materials, settings


def _owner_only(user):
    if user.get("role") != "admin":
        raise HTTPException(403, "Sirf Owner/Admin outlets manage kar sakta hai")


@router.get("/outlets")
def list_outlets(user=Depends(current_user)):
    q = {} if user.get("role") == "admin" else {"_id": {"$in": user["allowed_outlet_ids"]}}
    return [clean(o) for o in db.outlets.find(q).sort([("sort", 1), ("created_at", 1)])]


def copy_outlet_data(src: str, dst: str, what: list[str]):
    """Copy masters from one outlet to another — so a new branch is ready in one click."""
    if "settings" in what:
        s = get_settings(src)
        keep = {k: v for k, v in s.items() if k not in ("restaurant_name", "address", "phone", "gstin", "fssai",
                                                         "webhook_secret", "upi_id", "upi_name")}
        db.settings.update_one({"_id": dst}, {"$set": keep}, upsert=True)
    mat_map = {}
    if "materials" in what or "menu" in what:
        for m in db.materials.find({"outlet_id": src}):
            existing = db.materials.find_one({"outlet_id": dst, "name": m["name"]})
            if existing:
                mat_map[m["_id"]] = existing["_id"]
                continue
            nid = new_id()
            mat_map[m["_id"]] = nid
            db.materials.insert_one({**m, "_id": nid, "outlet_id": dst, "stock": 0.0, "created_at": iso()})
    if "menu" in what:
        cat_map = {}
        for c in db.menu_categories.find({"outlet_id": src}):
            nid = new_id()
            cat_map[c["_id"]] = nid
            db.menu_categories.insert_one({**c, "_id": nid, "outlet_id": dst})

        def rec(r):
            return [{"material_id": mat_map.get(x["material_id"]), "qty": x["qty"]} for x in r or []
                    if mat_map.get(x.get("material_id"))]
        for it in db.menu_items.find({"outlet_id": src}):
            db.menu_items.insert_one({
                **it, "_id": new_id(), "outlet_id": dst, "category_id": cat_map.get(it.get("category_id")),
                "recipe": rec(it.get("recipe")),
                "variations": [{**v, "recipe": rec(v.get("recipe"))} for v in it.get("variations") or []],
                "created_at": iso(), "updated_at": iso()})
    if "tables" in what:
        area_map = {}
        for a in db.areas.find({"outlet_id": src}):
            nid = new_id()
            area_map[a["_id"]] = nid
            db.areas.insert_one({**a, "_id": nid, "outlet_id": dst})
        for t in db.tables.find({"outlet_id": src}):
            db.tables.insert_one({**t, "_id": new_id(), "outlet_id": dst, "area_id": area_map.get(t["area_id"])})


@router.post("/outlets")
def create_outlet(body: OutletCreateIn, user=Depends(current_user)):
    _owner_only(user)
    if not body.name.strip():
        raise HTTPException(400, "Outlet ka naam zaroori hai")
    doc = {"_id": new_id(), "name": body.name.strip(), "code": body.code, "address": body.address,
           "phone": body.phone, "active": body.active, "sort": body.sort or db.outlets.count_documents({}),
           "created_at": iso()}
    db.outlets.insert_one(doc)
    db.settings.update_one({"_id": doc["_id"]}, {"$set": {
        "restaurant_name": doc["name"], "address": body.address, "phone": body.phone,
        "stations": DEFAULT_SETTINGS["stations"]}}, upsert=True)
    if body.copy_from and body.copy_what and body.copy_from in user["allowed_outlet_ids"]:
        copy_outlet_data(body.copy_from, doc["_id"], body.copy_what)
        db.settings.update_one({"_id": doc["_id"]}, {"$set": {"restaurant_name": doc["name"],
                                                               "address": body.address, "phone": body.phone}})
    get_settings(doc["_id"])
    log_activity(user, "outlet_create", f"Naya outlet: {doc['name']}" +
                 (f" (copy: {', '.join(body.copy_what)})" if body.copy_from and body.copy_what else ""), oid=doc["_id"])
    return clean(doc)


@router.put("/outlets/{oid}")
def edit_outlet(oid: str, body: OutletIn, user=Depends(current_user)):
    _owner_only(user)
    if not db.outlets.find_one({"_id": oid}):
        raise HTTPException(404, "Outlet nahi mila")
    if not body.active and db.outlets.count_documents({"active": True, "_id": {"$ne": oid}}) == 0:
        raise HTTPException(400, "Kam se kam ek outlet active hona chahiye")
    db.outlets.update_one({"_id": oid}, {"$set": body.model_dump()})
    log_activity(user, "outlet_update", f"Outlet update: {body.name}", oid=oid)
    return clean(db.outlets.find_one({"_id": oid}))


class CopyIn(BaseModel):
    source_outlet_id: str
    copy_what: list[str]


@router.post("/outlets/{oid}/copy-from")
def copy_into(oid: str, body: CopyIn, user=Depends(current_user)):
    _owner_only(user)
    if oid == body.source_outlet_id:
        raise HTTPException(400, "Source aur target same hai")
    if body.source_outlet_id not in user["allowed_outlet_ids"]:
        raise HTTPException(404, "Source outlet nahi mila")
    copy_outlet_data(body.source_outlet_id, oid, body.copy_what)
    log_activity(user, "outlet_copy", f"Copy {', '.join(body.copy_what)} from another outlet", oid=oid)
    return {"ok": True}


# ================================================================ staff / users
@router.get("/users/meta")
def users_meta(user=Depends(current_user)):
    return {"permissions": PERMISSIONS, "roles": ROLE_LABELS, "presets": ROLE_PRESETS}


@router.get("/users")
def list_users(user=Depends(require("staff"))):
    q = {} if user.get("role") == "admin" else {"$or": [{"outlet_ids": {"$in": user["allowed_outlet_ids"]}}]}
    return [user_out(u) for u in db.users.find(q).sort("name", 1)]


class UserIn(BaseModel):
    name: str
    username: str
    password: str | None = None
    role: str = "cashier"
    phone: str = ""
    permissions: list[str] | None = None
    outlet_ids: list[str] = []
    active: bool = True


def _admins_left(exclude_id=None):
    q = {"role": "admin", "active": True}
    if exclude_id:
        q["_id"] = {"$ne": exclude_id}
    return db.users.count_documents(q)


def _check_role(user, role, outlet_ids):
    if role not in ROLE_LABELS:
        raise HTTPException(400, "Role galat hai")
    if role == "admin" and user.get("role") != "admin":
        raise HTTPException(403, "Owner/Admin sirf Owner bana sakta hai")
    bad = [o for o in outlet_ids if o not in user["allowed_outlet_ids"]]
    if bad:
        raise HTTPException(403, "Aap sirf apne outlets ka access de sakte hain")


@router.post("/users")
def create_user(body: UserIn, user=Depends(require("staff"))):
    uname = body.username.strip().lower()
    if not uname or not body.name.strip():
        raise HTTPException(400, "Name aur username zaroori hai")
    if db.users.find_one({"username": uname}):
        raise HTTPException(400, "Yeh username pehle se hai")
    if not body.password or len(body.password) < 4:
        raise HTTPException(400, "Password kam se kam 4 characters ka ho")
    outlets = body.outlet_ids or [user["outlet_id"]]
    _check_role(user, body.role, outlets)
    doc = {
        "_id": new_id(), "name": body.name.strip(), "username": uname, "password_hash": hash_pw(body.password),
        "role": body.role, "phone": body.phone, "outlet_ids": outlets,
        "permissions": [p for p in (body.permissions if body.permissions is not None else ROLE_PRESETS[body.role])
                        if p in PERMISSIONS],
        "active": body.active, "created_at": iso(),
    }
    db.users.insert_one(doc)
    log_activity(user, "user_create", f"User banaya: {doc['name']} ({ROLE_LABELS[body.role]})")
    return user_out(doc)


@router.put("/users/{uid}")
def update_user(uid: str, body: UserIn, user=Depends(require("staff"))):
    u = db.users.find_one({"_id": uid})
    if not u:
        raise HTTPException(404, "User nahi mila")
    if u.get("role") == "admin" and user.get("role") != "admin":
        raise HTTPException(403, "Owner ko sirf Owner edit kar sakta hai")
    uname = body.username.strip().lower()
    if db.users.find_one({"username": uname, "_id": {"$ne": uid}}):
        raise HTTPException(400, "Yeh username pehle se hai")
    _check_role(user, body.role, body.outlet_ids)
    if u.get("role") == "admin" and (body.role != "admin" or not body.active) and _admins_left(uid) == 0:
        raise HTTPException(400, "Kam se kam ek active Owner/Admin hona zaroori hai")
    upd = {"name": body.name.strip(), "username": uname, "role": body.role, "phone": body.phone,
           "active": body.active, "outlet_ids": body.outlet_ids,
           "permissions": [p for p in (body.permissions if body.permissions is not None else ROLE_PRESETS[body.role])
                           if p in PERMISSIONS]}
    if body.password:
        if len(body.password) < 4:
            raise HTTPException(400, "Password kam se kam 4 characters ka ho")
        upd["password_hash"] = hash_pw(body.password)
    db.users.update_one({"_id": uid}, {"$set": upd})
    log_activity(user, "user_update", f"User update: {upd['name']}" + (" (password reset)" if body.password else ""))
    return user_out(db.users.find_one({"_id": uid}))


@router.delete("/users/{uid}")
def delete_user(uid: str, user=Depends(require("staff"))):
    u = db.users.find_one({"_id": uid})
    if not u:
        raise HTTPException(404, "User nahi mila")
    if uid == user["_id"]:
        raise HTTPException(400, "Aap khud ko delete nahi kar sakte")
    if u.get("role") == "admin" and (user.get("role") != "admin" or _admins_left(uid) == 0):
        raise HTTPException(400, "Owner/Admin delete nahi ho sakta")
    db.users.delete_one({"_id": uid})
    log_activity(user, "user_delete", f"User delete: {u['name']}")
    return {"ok": True}


@router.get("/activity")
def activity(frm: str | None = None, to: str | None = None, user_id: str | None = None, outlet: str | None = None,
             limit: int = 300, user=Depends(require("staff", "reports"))):
    from .core import report_outlets
    q: dict = {"outlet_id": {"$in": report_outlets(user, outlet) + ([None] if outlet == "all" else [])}}
    if frm or to:
        q["business_date"] = {}
        if frm:
            q["business_date"]["$gte"] = frm
        if to:
            q["business_date"]["$lte"] = to
    if user_id:
        q["user_id"] = user_id
    names = {o["_id"]: o["name"] for o in db.outlets.find()}
    out = []
    for a in db.activity.find(q).sort("created_at", -1).limit(min(limit, 2000)):
        d = clean(a)
        d["outlet_name"] = names.get(a.get("outlet_id"), "")
        out.append(d)
    return out
