import os
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from .core import ensure_indexes
from .routes_auth import router as auth_router
from .routes_crm import router as crm_router
from .routes_menu import router as menu_router
from .routes_orders import router as orders_router
from .routes_reports import router as reports_router
from .routes_stock import router as stock_router
from .seed import seed


@asynccontextmanager
async def lifespan(app: FastAPI):
    ensure_indexes()
    seed()
    yield


app = FastAPI(title="Pintu POS API", version="1.0", lifespan=lifespan)

origins = [o.strip() for o in os.getenv("CORS_ORIGINS", "*").split(",") if o.strip()]
app.add_middleware(CORSMiddleware, allow_origins=origins, allow_credentials=False, allow_methods=["*"],
                   allow_headers=["*"])

for r in (auth_router, menu_router, orders_router, stock_router, crm_router, reports_router):
    app.include_router(r)


@app.get("/api/health")
def health():
    # demo=True shows the one-click demo logins on the login screen (only when SEED_DEMO is on)
    return {"ok": True, "app": "Pintu POS", "demo": os.getenv("SEED_DEMO", "1") != "0"}


# ---- serve the built React app (frontend/dist) from the same service when present
DIST = Path(os.getenv("FRONTEND_DIST", Path(__file__).resolve().parents[2] / "frontend" / "dist"))
if DIST.exists():
    if (DIST / "assets").exists():
        app.mount("/assets", StaticFiles(directory=DIST / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str, request: Request):
        if path.startswith("api/"):
            return JSONResponse({"detail": "Not found"}, status_code=404)
        f = DIST / path
        if path and f.is_file():
            return FileResponse(f)
        return FileResponse(DIST / "index.html")
