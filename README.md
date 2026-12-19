# CompostIQ

**Closed-Loop IoT Smart Bin & Traceable Waste-to-Compost Platform**

CompostIQ turns segregated housing-society wet waste into verified, marketable compost through a two-stage smart composting unit, real-time telemetry digital twin, explainable maturity scoring, tamper-evident Digital Compost Passports, and a circular B2B marketplace.

## Tech Stack

- **Backend:** FastAPI, SQLite (SQLAlchemy 2.0), Pydantic v2, WebSockets (`/ws/telemetry`)
- **Frontend:** React 18, TypeScript, Vite, Tailwind CSS, Three.js (PBR 3D Digital Twin), D3.js (real-time telemetry charts), Lucide icons

## Key Features

- **3D Hardware Digital Twin (`HardwareSim3D`):** Interactive Three.js twin with orbit/zoom, PBR acrylic housing, studio 3-point lighting, visible hardware sensors (DS18B20 probe, capacitive moisture paddle, HX711 load cell, magnetic reed interlock, mist nozzle, ESP32 + relay box), and layered organic wet waste & dry browns. Supports both **Live Execution** and **Pre-Execution Visual Preview**.
- **Hardware Safety Interlock:** Opening the intake lid immediately halts the 3D stirrer paddles, displays the amber interlock banner, and rejects backend `STIR` commands with HTTP `409 Conflict` until closed (with fault reset support).
- **Explainable AI Engine:** Deterministic, physics-guided maturity scoring ($S_M$) tracking heat dose above 50 °C, calibrated moisture fit (45–55%), mass-loss ratio, pathogen-reduction hours (≥ 55 °C), and plain-English recommendations.
- **Digital Compost Passport:** SHA-256 hash-chained event ledger, QR verification code, 14-day sanitization curve, load-cell vs. AI-estimate mass check, and operator quality inspection sign-off gate.
- **Circular B2B Marketplace & Reuse Logger:** Internal society garden compost reuse tracking, 25 kg / 50 kg bag listings, atomic SQLite order inventory decrement, and SWM property-tax rebate reporting with CSV export.
- **H.E.R.B.I.E. Guided Tour:** Animated Pixar-style companion robot walkthrough that automatically navigates across all four pages with role-aware spotlight tooltips.

## Team

- **Rishika Lawankar**
- **Aastha Singh**
- **Riya Chheda**
- **Arnav Kothavade**

## Local Setup & Run

### Option 1: One-Click Launcher (Windows)

```bat
start_demo.bat
```

### Option 2: Manual Start

**Backend** (from `backend/`):

```bash
pip install -r requirements.txt
uvicorn main:app --reload --port 8000
```

API docs: `http://localhost:8000/docs` · Telemetry WS: `ws://localhost:8000/ws/telemetry`

**Frontend** (from `frontend/`):

```bash
npm install
npm run dev
```

Open `http://localhost:5173`.
