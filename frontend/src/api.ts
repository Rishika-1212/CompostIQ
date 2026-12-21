// ─────────────────────────────────────────────────────────────
// CompostIQ client: REST + WebSocket to the backend on :8000,
// with a graceful fallback to the in-browser simulator.
//
//   • Backend unreachable      → whole app runs on the simulator,
//                                re-probing every 15 s.
//   • Endpoint returns 404/405/501 (not built yet)
//                              → that one call uses the simulator.
//   • Endpoint returns 4xx with a message (e.g. gate not met)
//                              → the message is shown to the user.
// ─────────────────────────────────────────────────────────────

import { sim } from './sim';
import type {
  Batch,
  CommandResult,
  ImpactSummary,
  InspectionInput,
  LinkStatus,
  Listing,
  Order,
  OrderInput,
  Passport,
  ReuseInput,
  ReuseLog,
  StirrerStatus,
  TelemetryPoint,
  UnitCommandType,
  UnitState,
} from './types';

const rawApiUrl = (import.meta.env.VITE_API_URL as string | undefined)?.trim();

export const API_BASE: string = (rawApiUrl || 'http://localhost:8000').replace(/\/+$/, '');

function toWebSocketUrl(httpUrl: string): string {
  if (/^https:\/\//i.test(httpUrl)) {
    return httpUrl.replace(/^https:\/\//i, 'wss://');
  }
  if (/^http:\/\//i.test(httpUrl)) {
    return httpUrl.replace(/^http:\/\//i, 'ws://');
  }
  return httpUrl;
}

export const WS_URL: string = `${toWebSocketUrl(API_BASE)}/ws/telemetry`;

/** Every route the frontend calls. Change paths here if the backend differs. */
export const ENDPOINTS = {
  health: '/api/health',
  unitState: '/api/unit/state',
  unitHistory: '/api/unit/history?hours=24',
  unitCommand: '/api/unit/command', // POST { command: UnitCommandType }
  batches: '/api/batches',
  advanceBatch: (id: string) => `/api/batches/${encodeURIComponent(id)}/advance`, // POST
  signInspection: (id: string) => `/api/batches/${encodeURIComponent(id)}/inspection`, // POST InspectionInput
  passports: '/api/passports',
  listings: '/api/marketplace/listings',
  listing: (id: string) => `/api/marketplace/listings/${encodeURIComponent(id)}`, // PATCH { paused }
  orders: '/api/marketplace/orders', // GET, POST OrderInput
  reuseLogs: '/api/reuse-logs', // GET, POST ReuseInput
  impact: '/api/impact',
  impactCsv: '/api/impact/report.csv',
} as const;

// ── Backend reachability ─────────────────────────────────────

type BackendMode = 'unknown' | 'live' | 'offline';
let backendMode: BackendMode = 'unknown';
let probing: Promise<boolean> | null = null;
let lastProbe = 0;
const REPROBE_MS = 15_000;

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 4000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** Any HTTP answer at all means the server is up. */
function probeBackend(): Promise<boolean> {
  if (probing) return probing;
  lastProbe = Date.now();
  probing = fetchWithTimeout(`${API_BASE}${ENDPOINTS.health}`, {}, 1500)
    .then(() => true)
    .catch(() => false)
    .then((ok) => {
      backendMode = ok ? 'live' : 'offline';
      probing = null;
      return ok;
    });
  return probing;
}

async function readErrorMessage(res: Response): Promise<string> {
  try {
    const body: unknown = await res.clone().json();
    if (body && typeof body === 'object') {
      const b = body as Record<string, unknown>;
      if (typeof b.error === 'string') return b.error;
      if (typeof b.detail === 'string') return b.detail;
      if (Array.isArray(b.detail)) {
        return b.detail
          .map((d) => (d && typeof d === 'object' && 'msg' in d ? String((d as { msg: unknown }).msg) : String(d)))
          .join('; ');
      }
      if (typeof b.message === 'string') return b.message;
    }
  } catch {
    /* not JSON */
  }
  const text = await res.text().catch(() => '');
  return text || `The server answered ${res.status}.`;
}

async function call<T>(path: string, init: RequestInit, fallback: () => T): Promise<T> {
  if (backendMode === 'unknown') await probeBackend();
  if (backendMode !== 'live') {
    if (Date.now() - lastProbe > REPROBE_MS) void probeBackend();
    return fallback();
  }

  let res: Response;
  try {
    res = await fetchWithTimeout(`${API_BASE}${path}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(init.headers ?? {}) },
    });
  } catch {
    backendMode = 'offline';
    return fallback();
  }

  if (res.status === 404 || res.status === 405 || res.status === 501) return fallback();
  if (!res.ok) throw new ApiError(res.status, await readErrorMessage(res));
  if (res.status === 204) return fallback();
  return (await res.json()) as T;
}

const post = (body?: unknown): RequestInit => ({ method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) });

// ── Telemetry normalisation (accepts camelCase or snake_case) ─

type Raw = Record<string, unknown>;

function pick<T>(obj: Raw | undefined, ...keys: string[]): T | undefined {
  if (!obj) return undefined;
  for (const k of keys) if (obj[k] !== undefined && obj[k] !== null) return obj[k] as T;
  return undefined;
}

const num = (v: unknown, fallback: number): number => {
  const n = typeof v === 'string' ? Number(v) : (v as number);
  return typeof n === 'number' && Number.isFinite(n) ? n : fallback;
};

const BACKEND_COMMANDS: Partial<Record<UnitCommandType, { action: string; value?: number }>> = {
  ADD_WASTE: { action: 'ADD_WASTE', value: 2 },
  START_STIRRER: { action: 'STIR', value: 60 },
  SPRAY_MIST: { action: 'MIST', value: 3 },
  TOGGLE_LID: { action: 'TOGGLE_LID' },
  TOGGLE_BAFFLE: { action: 'TOGGLE_BAFFLE' },
  ADD_BROWNS: { action: 'ADD_BROWNS', value: 1 },
  RESET_FAULT: { action: 'RESET_FAULT' },
};

export function normalizeUnitState(input: unknown, previous: UnitState): UnitState | null {
  if (!input || typeof input !== 'object') return null;
  let raw = input as Raw;
  if (raw.payload && typeof raw.payload === 'object') raw = raw.payload as Raw;
  else if (raw.data && typeof raw.data === 'object') raw = raw.data as Raw;
  else if (raw.state && typeof raw.state === 'object') raw = raw.state as Raw;

  const temperature = pick<number>(raw, 'temperatureC', 'temperature_c', 'temp_c', 'temperature', 'temp');
  if (temperature === undefined) return null;

  const stirrerRaw = pick<Raw | string>(raw, 'stirrer');
  const stirrerObj = typeof stirrerRaw === 'object' ? stirrerRaw : undefined;
  const stirrerOnFlag = pick<boolean>(raw, 'stirrer_on', 'stirrerOn');
  const statusRaw = String(
    pick<string>(stirrerObj, 'status') ??
      (typeof stirrerRaw === 'string' ? stirrerRaw : undefined) ??
      pick<string>(raw, 'stirrerStatus', 'stirrer_status') ??
      (stirrerOnFlag === true ? 'running' : stirrerOnFlag === false ? 'ready' : previous.stirrer.status),
  ).toLowerCase();
  const status: StirrerStatus = statusRaw.includes('run') ? 'running' : statusRaw.includes('lock') ? 'locked' : 'ready';

  const mistObj = pick<Raw>(raw, 'mist');
  const pumpOnFlag = pick<boolean>(raw, 'pump_on', 'pumpOn', 'mist_active', 'mistActive');
  const lidOpen = Boolean(pick<boolean>(raw, 'lidOpen', 'lid_open') ?? previous.lidOpen);
  const baffleOpen = Boolean(pick<boolean>(raw, 'baffleOpen', 'baffle_open') ?? previous.baffleOpen);
  const faultRaw = raw.fault;
  const fault =
    faultRaw === null
      ? null
      : faultRaw && typeof faultRaw === 'object'
        ? {
            code: String((faultRaw as Raw).code ?? 'FAULT'),
            message: String((faultRaw as Raw).message ?? 'Safety fault latched.'),
            latchedAt: typeof (faultRaw as Raw).latched_at === 'string' ? String((faultRaw as Raw).latched_at) : undefined,
          }
        : previous.fault ?? null;
  const site = pick<string>(raw, 'site', 'location');
  const moistureStatus = pick<string>(raw, 'moistureStatus', 'moisture_status');

  return {
    unitId: String(pick(raw, 'unitId', 'unit_id', 'device_id') ?? previous.unitId),
    societyName: String(pick(raw, 'societyName', 'society_name') ?? (site ? site.split(',')[0] : previous.societyName)),
    location: String(site ?? previous.location),
    device: String(pick(raw, 'device') ?? previous.device),
    firmware: String(pick(raw, 'firmware') ?? previous.firmware),
    temperatureC: num(temperature, previous.temperatureC),
    moisturePct: num(pick(raw, 'moisturePct', 'moisture_pct', 'moisture'), previous.moisturePct),
    moistureStatus: moistureStatus ?? previous.moistureStatus,
    weightKg: num(pick(raw, 'weightKg', 'weight_kg', 'weight'), previous.weightKg),
    weightDeltaKg: num(pick(raw, 'weightDeltaKg', 'weight_delta_kg'), previous.weightDeltaKg),
    capacityKg: num(pick(raw, 'capacityKg', 'capacity_kg'), previous.capacityKg),
    stirrer: {
      status: lidOpen || fault ? 'locked' : status,
      remainingSec: Math.round(
        num(
          pick(stirrerObj, 'remainingSec', 'remaining_sec') ??
            pick(raw, 'stirrer_timer_s', 'stirrer_remaining_sec'),
          status === 'running' ? previous.stirrer.remainingSec : 0,
        ),
      ),
      nextCycleMin: num(
        pick(stirrerObj, 'nextCycleMin', 'next_cycle_min') ?? pick(raw, 'next_cycle_min'),
        previous.stirrer.nextCycleMin,
      ),
    },
    mist: {
      active: Boolean(pick(mistObj, 'active') ?? pumpOnFlag ?? false),
      remainingSec: num(pick(mistObj, 'remainingSec', 'remaining_sec') ?? pick(raw, 'pump_timer_s'), 0),
    },
    lidOpen,
    baffleOpen,
    fault,
    maturityPct: previous.maturityPct,
    activeBatchId: String(pick(raw, 'activeBatchId', 'active_batch_id') ?? previous.activeBatchId),
    updatedAt: String(pick(raw, 'updatedAt', 'updated_at', 'timestamp', 'ts') ?? new Date().toISOString()),
  };
}

let latestState: UnitState = sim.getUnit();

// ── Live telemetry link ──────────────────────────────────────

/**
 * Streams unit state. Tries the backend WebSocket first; while it is
 * down, the local simulator drives the UI and the socket is retried
 * with backoff (4 s → 30 s). Returns a disconnect function.
 */
export function connectTelemetry(
  onState: (state: UnitState) => void,
  onLink: (status: LinkStatus) => void,
): () => void {
  let ws: WebSocket | null = null;
  let closed = false;
  let retryMs = 4000;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let stopSim: (() => void) | null = null;
  let lastLatency: number | null = null;

  const deliver = (state: UnitState) => {
    latestState = state;
    onState(state);
  };

  const startSim = () => {
    if (!stopSim) stopSim = sim.subscribe(deliver);
    onLink({ mode: 'simulated', latencyMs: null, apiBase: API_BASE });
  };

  const scheduleRetry = () => {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(open, retryMs);
    retryMs = Math.min(retryMs * 2, 30_000);
  };

  function open() {
    if (closed) return;
    let socket: WebSocket;
    try {
      socket = new WebSocket(WS_URL);
    } catch {
      startSim();
      scheduleRetry();
      return;
    }
    ws = socket;
    const openTimeout = setTimeout(() => socket.close(), 3000);

    socket.onopen = () => {
      clearTimeout(openTimeout);
      retryMs = 4000;
      stopSim?.();
      stopSim = null;
      backendMode = 'live';
      onLink({ mode: 'live', latencyMs: lastLatency, apiBase: API_BASE });
    };

    socket.onmessage = (event) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(String(event.data));
      } catch {
        return;
      }
      const state = normalizeUnitState(parsed, latestState);
      if (!state) return;
      const sentAt = Date.parse(state.updatedAt);
      const latency = Number.isFinite(sentAt) ? Math.min(5000, Math.max(0, Date.now() - sentAt)) : null;
      deliver(state);
      if (latency === null || lastLatency === null || Math.abs(latency - lastLatency) > 40) {
        lastLatency = latency;
        onLink({ mode: 'live', latencyMs: latency, apiBase: API_BASE });
      }
    };

    socket.onerror = () => {
      /* onclose follows and handles the fallback */
    };

    socket.onclose = () => {
      clearTimeout(openTimeout);
      if (ws === socket) ws = null;
      if (closed) return;
      startSim();
      scheduleRetry();
    };
  }

  onLink({ mode: 'connecting', latencyMs: null, apiBase: API_BASE });
  open();

  return () => {
    closed = true;
    clearTimeout(retryTimer);
    stopSim?.();
    stopSim = null;
    const sock = ws;
    ws = null;
    if (!sock) return;
    sock.onmessage = null;
    sock.onerror = null;
    sock.onclose = null;
    if (sock.readyState === WebSocket.OPEN) {
      sock.close(1000, 'unmount');
    } else if (sock.readyState === WebSocket.CONNECTING) {
      // Avoid Chrome's "closed before the connection is established" warning under React 18 StrictMode.
      sock.onopen = () => sock.close(1000, 'unmount');
    }
  };
}

function normalizeCommandResult(raw: unknown, command: UnitCommandType): CommandResult {
  if (raw && typeof raw === 'object') {
    const r = raw as Raw;
    const state = normalizeUnitState(r.state ?? r, latestState) ?? undefined;
    if (state) latestState = state;
    return {
      ok: r.ok === undefined ? true : Boolean(r.ok),
      message: typeof r.message === 'string' ? r.message : `${command.replace(/_/g, ' ').toLowerCase()} sent`,
      state,
    };
  }
  return { ok: true, message: 'Command sent to the unit.' };
}

// ── REST API ─────────────────────────────────────────────────

export const api = {
  getUnitState: async (): Promise<UnitState> => {
    const raw = await call<unknown>(ENDPOINTS.unitState, {}, () => sim.getUnit());
    return normalizeUnitState(raw, latestState) ?? latestState;
  },

  getHistory: async (): Promise<TelemetryPoint[]> => {
    const raw = await call<unknown>(ENDPOINTS.unitHistory, {}, () => sim.getHistory());
    if (!Array.isArray(raw)) return sim.getHistory();
    return raw
      .map((p) => {
        const r = p as Raw;
        return {
          t: String(r.t ?? r.timestamp ?? new Date().toISOString()),
          temperatureC: num(r.temperatureC ?? r.temp_c, 0),
          moisturePct: num(r.moisturePct ?? r.moisture_pct, 0),
        };
      })
      .filter((p) => Number.isFinite(Date.parse(p.t)));
  },

  sendCommand: async (command: UnitCommandType): Promise<CommandResult> => {
    const payload = BACKEND_COMMANDS[command];
    if (!payload) return normalizeCommandResult(sim.apply(command), command);
    const raw = await call<unknown>(
      ENDPOINTS.unitCommand,
      post({ ...payload, actor: 'operator' }),
      () => sim.apply(command),
    );
    return normalizeCommandResult(raw, command);
  },

  getBatches: async (): Promise<Batch[]> => {
    const raw = await call<unknown>(ENDPOINTS.batches, {}, () => sim.getBatches());
    const list: unknown[] = Array.isArray(raw)
      ? raw
      : raw && typeof raw === 'object' && Array.isArray((raw as Raw).batches)
        ? ((raw as Raw).batches as unknown[])
        : [];
    if (!list.length && !Array.isArray(raw)) return sim.getBatches();
    return list.map((item) => {
      const b = item as Raw;
      if (typeof b.societyName === 'string' && typeof b.stage === 'string') return b as unknown as Batch;
      const status = String(b.status ?? 'ACTIVE').toUpperCase();
      const stage: Batch['stage'] = status.includes('READY') || status.includes('HARVEST') || status.includes('LIST') || status.includes('SOLD')
        ? 'ready'
        : status.includes('CUR')
          ? 'curing'
          : 'active';
      const ai = (b.ai ?? {}) as Raw;
      return {
        id: String(b.id ?? ''),
        societyName: String(b.societyName ?? latestState.societyName),
        unitId: String(b.unitId ?? latestState.unitId),
        stage,
        startedAt: String(b.startedAt ?? b.started_at ?? new Date().toISOString()),
        stageEnteredAt: String(b.stageEnteredAt ?? b.ready_at ?? b.curing_started_at ?? b.started_at ?? new Date().toISOString()),
        intakeKg: num(b.intakeKg ?? b.intake_kg, 0),
        avgTempC: num(b.avgTempC ?? b.core_temp_c, 0),
        peakTempC: num(b.peakTempC ?? b.core_temp_c, 0),
        moisturePct: num(b.moisturePct ?? b.moisture_pct, 0),
        thermophilicHours: num(b.thermophilicHours, stage === 'active' ? 52 : 76),
        outputKg: typeof b.outputKg === 'number' ? b.outputKg : typeof b.verified_weight_kg === 'number' ? b.verified_weight_kg : undefined,
        aiEstimateKg: typeof b.aiEstimateKg === 'number' ? b.aiEstimateKg : typeof ai.estimated_yield_kg === 'number' ? ai.estimated_yield_kg : undefined,
        harvestedAt: typeof b.harvestedAt === 'string' ? b.harvestedAt : typeof b.harvested_at === 'string' ? b.harvested_at : undefined,
      };
    });
  },

  advanceBatch: async (id: string): Promise<Batch[]> => {
    const raw = await call<unknown>(ENDPOINTS.advanceBatch(id), post(), () => sim.advanceBatch(id));
    if (Array.isArray(raw)) return raw as Batch[];
    return api.getBatches();
  },

  signInspection: (id: string, input: InspectionInput): Promise<{ batches: Batch[]; passport: Passport }> =>
    call(ENDPOINTS.signInspection(id), post(input), () => sim.signInspection(id, input)),

  getPassports: (): Promise<Passport[]> => call(ENDPOINTS.passports, {}, () => sim.getPassports()),

  getListings: (): Promise<Listing[]> => call(ENDPOINTS.listings, {}, () => sim.getListings()),

  setListingPaused: (id: string, paused: boolean): Promise<Listing> =>
    call(
      ENDPOINTS.listing(id),
      { method: 'PATCH', body: JSON.stringify({ paused }) },
      () => sim.setListingPaused(id, paused),
    ),

  getOrders: (): Promise<Order[]> => call(ENDPOINTS.orders, {}, () => sim.getOrders()),

  placeOrder: (input: OrderInput): Promise<Order> => call(ENDPOINTS.orders, post(input), () => sim.placeOrder(input)),

  getReuseLogs: (): Promise<ReuseLog[]> => call(ENDPOINTS.reuseLogs, {}, () => sim.getReuseLogs()),

  logReuse: (input: ReuseInput): Promise<ReuseLog> => call(ENDPOINTS.reuseLogs, post(input), () => sim.logReuse(input)),

  getImpact: (): Promise<ImpactSummary> => call(ENDPOINTS.impact, {}, () => sim.getImpact()),

  /** Downloads the backend CSV, or builds one locally from the same numbers. */
  downloadImpactCsv: async (filename: string, buildLocal: () => string): Promise<'server' | 'local'> => {
    if (backendMode === 'unknown') await probeBackend();
    if (backendMode === 'live') {
      try {
        const res = await fetchWithTimeout(`${API_BASE}${ENDPOINTS.impactCsv}`, { headers: { Accept: 'text/csv' } });
        if (res.ok) {
          saveBlob(await res.blob(), filename);
          return 'server';
        }
      } catch {
        backendMode = 'offline';
      }
    }
    saveBlob(new Blob([buildLocal()], { type: 'text/csv;charset=utf-8' }), filename);
    return 'local';
  },
};

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
