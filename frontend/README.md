# CompostIQ frontend

React 18 + Vite + TypeScript + Tailwind + Lucide. Team BuzzedBall, Quasar 5.0 (PS02 Waste Management).

```bash
cd frontend
npm install
npm run dev          # http://localhost:5173
npm run build        # type-checks, then builds to dist/
```

The backend URL defaults to `http://localhost:8000`. To change it, create `frontend/.env.local`:

```
VITE_API_URL=http://192.168.1.20:8000
```

## Offline fallback

Every page works with no backend running. `src/sim.ts` simulates the unit at 1 Hz and holds batches, passports, listings, orders and reuse logs in memory. They reset when the page reloads.

- If the backend can't be reached, the app runs on the simulator. It retries the backend every 15 s and the WebSocket with backoff (4 s, up to 30 s).
- If a route returns 404, 405 or 501 (not built yet), only that call falls back to the simulator.
- If a route returns another 4xx (for example, a gate isn't met), the backend's `detail` or `message` appears to the user as a toast.

## API contract (`src/api.ts → ENDPOINTS`)

| Method | Path | Body / returns |
|---|---|---|
| GET | `/api/health` | any response marks the backend as reachable |
| WS | `/ws/telemetry` | stream of `UnitState` (camelCase or snake_case; wrappers like `{type, payload}` are accepted) |
| GET | `/api/unit/state` | `UnitState` |
| GET | `/api/unit/history?hours=24` | `TelemetryPoint[]` (15-min steps) |
| POST | `/api/unit/command` | `{ command: 'ADD_WASTE' \| 'START_STIRRER' \| 'SPRAY_MIST' \| 'TOGGLE_LID' \| 'CALIBRATE' }` → `{ ok, message, state }` |
| GET | `/api/batches` | `Batch[]` |
| POST | `/api/batches/{id}/advance` | active → curing, returns `Batch[]` |
| POST | `/api/batches/{id}/inspection` | `InspectionInput` → `{ batches, passport }` |
| GET | `/api/passports` | `Passport[]` |
| GET | `/api/marketplace/listings` | `Listing[]` |
| PATCH | `/api/marketplace/listings/{id}` | `{ paused }` → `Listing` |
| GET / POST | `/api/marketplace/orders` | `Order[]` / `OrderInput` → `Order` |
| GET / POST | `/api/reuse-logs` | `ReuseLog[]` / `ReuseInput` → `ReuseLog` |
| GET | `/api/impact` | `ImpactSummary` |
| GET | `/api/impact/report.csv` | CSV (built locally if missing) |

All shapes are in `src/types.ts`. For FastAPI, allow the dev origin:

```python
app.add_middleware(CORSMiddleware, allow_origins=["http://localhost:5173"], allow_methods=["*"], allow_headers=["*"])
```

## Swapping in the 3D digital twin

Replace `src/components/HardwareSim3D.tsx` with a file that default-exports:

```tsx
import type { HardwareSim3DProps } from '../types';
export default function HardwareSim3D({ state, onCommand }: HardwareSim3DProps) { … }
```

The Overview page lazy-loads the twin and wraps it in an error boundary, so a large three.js bundle or a runtime error won't take the page down. `onCommand` already handles role checks, backend calls and toasts.

## Roles

| | Society Admin | Operator | Buyer | Platform Admin |
|---|---|---|---|---|
| Pages | all | all | Marketplace | all |
| Stirrer, mist, add waste, calibrate | | ✓ | | |
| Open lid / pause override | ✓ | ✓ | | ✓ |
| Move batches, sign inspections | | ✓ | | |
| Log garden reuse | ✓ | ✓ | | |
| Place orders | | | ✓ | |
| Pause listings, full ledger hashes | | | | ✓ |
| Download CSV report | ✓ | | | ✓ |

The role switcher only changes the UI. Enforce permissions on the backend too.

## Demo assumptions to replace

- PFRP-style gate: 55 °C held for 72 h. Curing: 21 days, with moisture between 40% and 55%.
- CO₂e factor: 0.5 kg per kg of waste composted.
- Property-tax rebate: 5% of an average ₹18,000 a year, with 80% diversion, 85% segregation and 6 months of records. Check your municipal corporation's current SWM notification.
- Organic carbon, C:N and pH on the passport are estimates. Use lab values in production.
- The ledger fingerprint is FNV-based for the demo. Use SHA-256 on the backend.
