# Equilibra — Game-Theoretic Pricing & Promo War-Room

**Equilibra** is an AI-native game-theoretic pricing and promotional war-room built for $1M–$20M/yr D2C ecommerce brands and agency partners. Instead of blindly matching competitor discounts and eroding gross margin, Equilibra models rival store behavior using Bayesian profile inference and computes 50-round Nash Equilibrium pricing strategies guarded by hard COGS margin floors.

---

## Architecture: 4-Stage Closed-Loop Pipeline

1. **Stage 1 — Live Data Ingestion**
   - Scrapes public competitor Shopify `/products.json` storefronts (no private API keys required) with deterministic fallback snapshots if a rival blocks or rate-limits requests.
   - Detects competitor price cuts, active promotions, and out-of-stock (OOS) windows.
2. **Stage 2 — AI Agent Layer**
   - **Agent 1 (Catalog & Matching)**: Normalizes brand catalogs (CSV/JSON) and matches competitor SKUs.
   - **Agent 2 (Profit Guard)**: Enforces hard COGS + minimum margin floors (`min_safe_price = cogs / (1 - min_margin_floor)`).
   - **Agent 3 (Rival Profiler)**: Maintains Bayesian belief weights over `aggressive_undercutter`, `tit_for_tat`, and `steady_premium` archetypes.
3. **Stage 3 — Game Theory Engine**
   - Simulates 50+ repeated market rounds across 4 candidate strategies (`blind_match_discount`, `hold_price`, `hold_plus_bundle`, `stockout_price_uplift`) to identify the highest-profit Nash Equilibrium and convergence round.
4. **Stage 4 — Owner Action & Shareable Showcase**
   - Interactive War-Room dashboard (`/`), What-If competitor promo shock slider (`-40%` to `0%`), inline COGS/floor calibration, 1-click Owner Approve, CSV/JSON Playbook exports, 60-second onboarding modal, and shareable Client Preview route (`/preview/[slug]`).

---

## Windows Prerequisites

- **Python**: CPython `3.12.4` (installed at `C:\Program Files\Python312\python.exe`)
- **uv**: Fast Python package & virtualenv manager
- **Node.js**: `>= 20.x` (includes `npm.cmd`)

---

## Setup Commands (Windows PowerShell)

### 1. Backend Virtual Environment & Dependencies
```powershell
cd c:\dev\Me\backend
uv venv --python "C:\Program Files\Python312\python.exe" .venv
uv pip install --python .\.venv\Scripts\python.exe -e .
```

### 2. Frontend Dependencies
```powershell
cd c:\dev\Me\frontend
npm install
```

### 3. E2E Suite Dependencies (Playwright)
```powershell
cd c:\dev\Me\e2e_suite
npm install
```

---

## Running Equilibra Locally

### Option A — Single Command Launcher (Recommended)
Starts FastAPI on `http://127.0.0.1:8000`, waits for `/api/health`, launches Next.js on `http://127.0.0.1:3000`, and waits for `http://127.0.0.1:3000/` readiness:
```powershell
powershell -ExecutionPolicy Bypass -File c:\dev\Me\scripts\dev.ps1
```
Pass `-Prod` to build and run Next.js in production mode (`npm.cmd run start`; pass `-Prod -SkipBuild` to reuse an existing `.next` build):
```powershell
powershell -ExecutionPolicy Bypass -File c:\dev\Me\scripts\dev.ps1 -Prod
```

### Option B — Manual Backend & Frontend Terminals
Terminal 1 (Backend — always invoke `.venv\Scripts\uvicorn.exe` directly):
```powershell
cd c:\dev\Me\backend
.\.venv\Scripts\uvicorn.exe app.main:app --host 127.0.0.1 --port 8000
```

Terminal 2 (Frontend):
```powershell
cd c:\dev\Me\frontend
npm run dev
```

---

## Pre-Seeded D2C Workspaces

On first startup, Equilibra automatically seeds SQLite (`backend/data/equilibra.db`) with 4 realistic D2C workspaces:
- `apex-vitality-supplements` — **Apex Vitality Supplements** (Supplements, 5 SKUs, 4 rivals)
- `roastcraft-coffee-co` — **RoastCraft Coffee Co** (Coffee, 4 SKUs, 3 rivals)
- `luma-botanicals-skincare` — **Luma Botanicals Skincare** (Skincare, 4 SKUs, 4 rivals)
- `pawpure-pet-nutrition` — **PawPure Nutrition** (Pet Care, 4 SKUs, 3 rivals)

---

## Application Routes & API Endpoints

- **War-Room Dashboard**: `http://127.0.0.1:3000/`
- **Shareable Client Preview**: `http://127.0.0.1:3000/preview/[slug]` (e.g. `/preview/apex-vitality-supplements`)
- **Backend Health Check**: `http://127.0.0.1:8000/api/health`
- **FastAPI Interactive Docs**: `http://127.0.0.1:8000/docs`

Next.js proxies all browser `/api/*` requests to `${BACKEND_URL || "http://127.0.0.1:8000"}/api/*` at runtime via `frontend/src/app/api/[...path]/route.ts` (and `frontend/next.config.ts`).

---

## Verification & Test Commands

### Full Automated Verification (`scripts/verify.ps1`)
Runs backend `pytest` (`60` tests), frontend `tsc --noEmit` + `npm run build`, E2E `typecheck` + `test:list`, boots FastAPI (`:8000`) and Next.js production (`:3000`) against an isolated temporary SQLite database, executes Playwright Tiers 1–5 (`219` tests) plus the 2-phase backend restart persistence test (`E2E_PHASE=write` -> backend `:8000` restart -> `E2E_PHASE=verify`), and cleans up processes, ports, and temporary state:
```powershell
powershell -ExecutionPolicy Bypass -File c:\dev\Me\scripts\verify.ps1
```

### Backend Tests
```powershell
c:\dev\Me\backend\.venv\Scripts\pytest.exe c:\dev\Me\backend\tests -v
```

### Frontend Typecheck & Production Build
```powershell
cd c:\dev\Me\frontend
npx tsc --noEmit
npm run build
```

### Standalone Playwright E2E Suite (`e2e_suite`)
Static checks:
```powershell
cd c:\dev\Me\e2e_suite
npm run typecheck
npm run test:list
```
With FastAPI (`:8000`) and Next.js (`:3000`) running:
```powershell
cd c:\dev\Me\e2e_suite
npx playwright test
```
2-phase backend restart persistence (`AC-5`):
```powershell
cd c:\dev\Me\e2e_suite
$env:E2E_PHASE = "write"
npx playwright test tests/restart_persistence.spec.ts
# Stop and restart backend (:8000) with the same DATABASE_URL
$env:E2E_PHASE = "verify"
npx playwright test tests/restart_persistence.spec.ts
Remove-Item Env:E2E_PHASE -ErrorAction SilentlyContinue
```
