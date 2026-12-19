// ─────────────────────────────────────────────────────────────
// Local fallback for when the backend on :8000 is not running.
// It mirrors the backend's behaviour closely enough to demo every
// flow: a 1 Hz unit simulation, batch gates, inspection sign-off,
// passports with a hash-chained ledger, orders and reuse logs.
// Everything lives in memory and resets on reload.
// ─────────────────────────────────────────────────────────────

import {
  activeGate,
  curingGate,
  HEAT_HOURS_REQUIRED,
  massDeltaPct,
  SANITIZE_C,
} from './lifecycle';
import type {
  Batch,
  CommandResult,
  CurvePoint,
  ImpactSummary,
  InspectionInput,
  LedgerEntry,
  Listing,
  MonthlyImpact,
  Order,
  OrderInput,
  Passport,
  ReuseInput,
  ReuseLog,
  TelemetryPoint,
  UnitCommandType,
  UnitState,
  Wing,
} from './types';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const QUARTER = 15 * MIN;

const SOCIETY = 'EcoCycle Enclave CHS';
const PIN_CODE = '400012';
const UNIT_ID = 'CIQ-01';
const CURVE_STEP_H = 2;
const MASS_TOLERANCE_PCT = 5;

const iso = (ms: number) => new Date(ms).toISOString();
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const round1 = (v: number) => Math.round(v * 10) / 10;
const clone = <T,>(v: T): T => structuredClone(v);

function mulberry32(seed: number) {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seedOf(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** 16-hex-char fingerprint for the demo ledger. Not cryptographic. */
export function fingerprint(input: string): string {
  let a = 0x811c9dc5;
  let b = 0x5bd1e995;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    a = Math.imul(a ^ c, 16777619);
    b = Math.imul(b ^ c, 0x5bd1e995);
    b ^= b >>> 15;
  }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}

/** Smooth interpolation through [position 0..1, value] keyframes. */
function keyframe(keys: [number, number][], f: number): number {
  for (let i = 1; i < keys.length; i++) {
    const [f1, v1] = keys[i];
    const [f0, v0] = keys[i - 1];
    if (f <= f1) {
      const t = (f - f0) / (f1 - f0 || 1);
      const eased = (1 - Math.cos(Math.PI * t)) / 2;
      return v0 + (v1 - v0) * eased;
    }
  }
  return keys[keys.length - 1][1];
}

function makeHistory(now: number, endTemp: number, endMoisture: number): TelemetryPoint[] {
  const rand = mulberry32(7);
  const end = Math.floor(now / QUARTER) * QUARTER;
  const count = 97; // 24 h at 15-minute steps
  const temp: [number, number][] = [
    [0, 48.6], [0.12, 47.6], [0.27, 39.8], [0.38, 42.4], [0.55, 53.6],
    [0.66, 58.2], [0.8, 57.0], [0.9, 55.7], [1, endTemp],
  ];
  const moisture: [number, number][] = [
    [0, 50.6], [0.2, 51.7], [0.31, 48.1], [0.45, 46.9], [0.56, 50.8],
    [0.74, 48.3], [0.9, 49.7], [1, endMoisture],
  ];
  return Array.from({ length: count }, (_, i) => {
    const f = i / (count - 1);
    const last = i === count - 1;
    return {
      t: iso(end - (count - 1 - i) * QUARTER),
      temperatureC: last ? endTemp : round1(keyframe(temp, f) + (rand() - 0.5) * 0.7),
      moisturePct: last ? endMoisture : round1(keyframe(moisture, f) + (rand() - 0.5) * 0.8),
    };
  });
}

/** 14-day temperature log for a batch: climb, hold in the sanitizing range, cool down. */
function makeCurve(batchId: string, peak: number, holdUntilHour: number): CurvePoint[] {
  const rand = mulberry32(seedOf(batchId));
  const points: CurvePoint[] = [];
  for (let hour = 0; hour <= 336; hour += CURVE_STEP_H) {
    let t: number;
    if (hour < 36) t = 29 + (peak - 29) * Math.sin((hour / 36) * (Math.PI / 2));
    else if (hour < holdUntilHour) t = peak - 1.6 * ((hour - 36) / (holdUntilHour - 36));
    else if (hour < holdUntilHour + 72) t = peak - 1.6 - (peak - 1.6 - 40) * ((hour - holdUntilHour) / 72);
    else t = 40 - 7 * ((hour - holdUntilHour - 72) / (336 - holdUntilHour - 72));
    const turnDip = hour > 0 && hour % 48 === 0 ? 1.8 : 0;
    points.push({ hour, tempC: round1(t - turnDip + (rand() - 0.5) * 1.1) });
  }
  return points;
}

function hoursAbove(curve: CurvePoint[], threshold = SANITIZE_C): number {
  return curve.filter((p) => p.tempC >= threshold).length * CURVE_STEP_H;
}

function buildLedger(batch: Batch, passportMass: number): LedgerEntry[] {
  const started = Date.parse(batch.startedAt);
  const signedAt = batch.inspection?.signedAt ?? batch.harvestedAt ?? iso(Date.now());
  const raw: Omit<LedgerEntry, 'seq' | 'hash' | 'prevHash'>[] = [
    { event: 'Batch opened', detail: `Unit ${batch.unitId}, ${batch.intakeKg.toFixed(1)} kg intake`, at: iso(started) },
    {
      event: 'Heat gate passed',
      detail: `${Math.floor(batch.thermophilicHours)} h at ${SANITIZE_C} °C or above`,
      at: iso(started + 6 * DAY),
    },
    { event: 'Moved to curing', detail: 'Active stage closed after 14 days', at: iso(started + 14 * DAY) },
    {
      event: 'Inspection signed',
      detail: `Signed by ${batch.inspection?.inspector ?? 'operator'}`,
      at: signedAt,
    },
    {
      event: 'Passport issued',
      detail: `${passportMass.toFixed(1)} kg on the HX711 load cell`,
      at: iso(Date.parse(signedAt) + 4 * MIN),
    },
  ];
  let prev = '0'.repeat(16);
  return raw.map((entry, i) => {
    const hash = fingerprint(`${prev}|${batch.id}|${entry.event}|${entry.at}|${entry.detail}`);
    const row: LedgerEntry = { seq: i + 1, ...entry, hash, prevHash: prev };
    prev = hash;
    return row;
  });
}

function verifyUrl(batchId: string): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:5173';
  return `${origin}/#/marketplace?batch=${batchId}`;
}

function makeWings(): Wing[] {
  const notTakingPart: Record<string, number> = { A: 1, B: 3, C: 2, D: 7 };
  return Object.entries(notTakingPart).map(([wing, missing]) => {
    const rand = mulberry32(seedOf(`wing-${wing}`));
    const numbers: string[] = [];
    for (let floor = 1; floor <= 5; floor++) {
      for (let flat = 1; flat <= 5; flat++) numbers.push(`${wing}-${floor}0${flat}`);
    }
    const shuffled = [...numbers].sort(() => rand() - 0.5);
    const out = new Set(shuffled.slice(0, missing));
    return { wing, flats: numbers.map((number) => ({ number, participating: !out.has(number) })) };
  });
}

function makeMonthly(now: number): MonthlyImpact[] {
  const generated = [1262, 1308, 1291, 1347, 1329, 742];
  const diverted = [978, 1094, 1121, 1206, 1219, 694];
  const date = new Date(now);
  return generated.map((g, i) => {
    const d = new Date(date.getFullYear(), date.getMonth() - (5 - i), 1);
    return {
      month: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`,
      label: d.toLocaleDateString('en-IN', { month: 'short' }),
      generatedKg: g,
      divertedKg: diverted[i],
      compostKg: Math.round(diverted[i] * 0.38),
      partial: i === 5,
    };
  });
}

type Listener = (state: UnitState) => void;

class LocalSimulator {
  private unit: UnitState;
  private history: TelemetryPoint[];
  private batches: Batch[];
  private curves = new Map<string, CurvePoint[]>();
  private passports: Passport[] = [];
  private listings: Listing[];
  private orders: Order[];
  private reuseLogs: ReuseLog[];
  private impact: ImpactSummary;
  private listeners = new Set<Listener>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private nextCycleSec = 82 * 60;
  private rand = mulberry32(42);
  private orderSeq = 2413;

  constructor() {
    const now = Date.now();

    this.unit = {
      unitId: UNIT_ID,
      societyName: SOCIETY,
      location: 'Tower B yard',
      device: 'ESP32-WROOM-32',
      firmware: 'v2.1.4',
      temperatureC: 56.4,
      moisturePct: 49,
      weightKg: 18.4,
      weightDeltaKg: 4.2,
      capacityKg: 40,
      stirrer: { status: 'ready', remainingSec: 0, nextCycleMin: 82 },
      mist: { active: false, remainingSec: 0 },
      lidOpen: false,
      baffleOpen: false,
      fault: null,
      maturityPct: 68,
      activeBatchId: 'B-2026-104',
      updatedAt: iso(now),
    };

    this.history = makeHistory(now, this.unit.temperatureC, this.unit.moisturePct);

    const batch = (
      id: string,
      stage: Batch['stage'],
      startedDaysAgo: number,
      stageDaysAgo: number,
      intakeKg: number,
      extra: Partial<Batch>,
    ): Batch => ({
      id,
      societyName: SOCIETY,
      unitId: UNIT_ID,
      stage,
      startedAt: iso(now - startedDaysAgo * DAY - 3 * HOUR),
      stageEnteredAt: iso(now - stageDaysAgo * DAY - 2 * HOUR),
      intakeKg,
      avgTempC: 55.6,
      peakTempC: 59.4,
      moisturePct: 48,
      thermophilicHours: 0,
      ...extra,
    });

    this.batches = [
      batch('B-2026-104', 'active', 9, 9, 38.6, { avgTempC: 54.8, peakTempC: 58.9, moisturePct: 49, thermophilicHours: 52 }),
      batch('B-2026-103', 'active', 14, 14, 42.5, { avgTempC: 56.4, peakTempC: 61.2, moisturePct: 51, thermophilicHours: 76 }),
      batch('B-2026-101', 'curing', 36, 22, 40.1, { avgTempC: 55.9, peakTempC: 60.1, moisturePct: 47 }),
      batch('B-2026-098', 'curing', 26, 12, 41.3, { avgTempC: 55.2, peakTempC: 59.3, moisturePct: 52 }),
      batch('B-2026-095', 'ready', 41, 6, 42.5, { avgTempC: 56.4, peakTempC: 60.8, moisturePct: 48, outputKg: 18.4, aiEstimateKg: 18.9 }),
      batch('B-2026-091', 'ready', 50, 15, 39.8, { avgTempC: 55.8, peakTempC: 59.6, moisturePct: 46, outputKg: 16.9, aiEstimateKg: 17.2 }),
      batch('B-2026-088', 'ready', 59, 24, 41.2, { avgTempC: 55.1, peakTempC: 58.7, moisturePct: 45, outputKg: 17.6, aiEstimateKg: 18.3 }),
    ];

    // Completed heat logs for every batch that has left the active stage.
    const holds: Record<string, number> = { 'B-2026-101': 112, 'B-2026-098': 90, 'B-2026-095': 100, 'B-2026-091': 84, 'B-2026-088': 96 };
    for (const b of this.batches) {
      if (b.stage === 'active') continue;
      const curve = makeCurve(b.id, b.peakTempC, holds[b.id] ?? 96);
      this.curves.set(b.id, curve);
      b.thermophilicHours = hoursAbove(curve);
      if (b.stage === 'ready') {
        b.harvestedAt = b.stageEnteredAt;
        b.inspection = {
          checks: { visual: true, odor: true, foreign: true, thermal: true },
          notes: 'Dark, crumbly, earthy smell. No plastics found.',
          inspector: 'Rishika L.',
          signedAt: b.stageEnteredAt,
          signature: fingerprint(`${b.id}|Rishika L.|${b.stageEnteredAt}`),
        };
        this.passports.push(this.makePassport(b));
      }
    }

    this.listings = [
      {
        id: 'L-01',
        title: 'Premium bio-active compost',
        grade: 'Premium',
        bagKg: 25,
        priceInr: 350,
        bagsAvailable: 12,
        sourceBatchIds: ['B-2026-095', 'B-2026-091'],
        tag: '100% kitchen waste',
        pinCode: PIN_CODE,
        paused: false,
      },
      {
        id: 'L-02',
        title: 'Bulk organic soil enhancer',
        grade: 'Bulk',
        bagKg: 25,
        priceInr: 320,
        bagsAvailable: 8,
        sourceBatchIds: ['B-2026-088'],
        tag: 'High nitrogen',
        pinCode: PIN_CODE,
        paused: false,
      },
      {
        id: 'L-03',
        title: 'Enriched compost with biochar',
        grade: 'Enriched',
        bagKg: 25,
        priceInr: 360,
        bagsAvailable: 5,
        sourceBatchIds: ['B-2026-091'],
        tag: 'Biochar blend',
        pinCode: PIN_CODE,
        paused: false,
      },
    ];

    this.orders = [
      {
        id: 'ORD-2412',
        listingId: 'L-01',
        listingTitle: 'Premium bio-active compost',
        bags: 2,
        totalInr: 700,
        buyer: 'GreenRoots Nursery',
        createdAt: iso(now - 3 * DAY),
        status: 'ready_for_pickup',
      },
    ];

    this.reuseLogs = [
      {
        id: 'R-0007',
        batchId: 'B-2026-095',
        kg: 4,
        location: 'Podium garden beds',
        note: 'Top-dressed the hibiscus and tulsi beds.',
        loggedBy: 'Meera Kulkarni',
        at: iso(now - 4 * DAY),
      },
      {
        id: 'R-0006',
        batchId: 'B-2026-091',
        kg: 6,
        location: 'Terrace planters, Tower B',
        note: '',
        loggedBy: 'Rishika L.',
        at: iso(now - 11 * DAY),
      },
    ];

    this.impact = {
      societyName: SOCIETY,
      totalFlats: 100,
      segregationCompliancePct: 91,
      monthly: makeMonthly(now),
      wings: makeWings(),
      emissionFactorKgCo2ePerKg: 0.5,
      rebate: {
        ratePct: 5,
        avgAnnualTaxPerFlatInr: 18000,
        minDiversionPct: 80,
        minSegregationPct: 85,
        minRecordMonths: 6,
      },
    };
  }

  // ── Telemetry ──────────────────────────────────────────────

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(clone(this.unit));
    if (!this.timer) this.timer = setInterval(() => this.tick(), 1000);
    return () => {
      this.listeners.delete(listener);
      if (!this.listeners.size && this.timer) {
        clearInterval(this.timer);
        this.timer = null;
      }
    };
  }

  private emit() {
    const snapshot = clone(this.unit);
    this.listeners.forEach((l) => l(snapshot));
  }

  private tick() {
    const u = this.unit;
    const noise = () => this.rand() - 0.5;

    if (u.stirrer.status === 'running') {
      u.stirrer.remainingSec = Math.max(0, u.stirrer.remainingSec - 1);
      if (u.stirrer.remainingSec === 0) {
        u.stirrer.status = 'ready';
        this.nextCycleSec = 120 * 60;
      }
    }

    if (u.mist.active) {
      u.mist.remainingSec = Math.max(0, u.mist.remainingSec - 1);
      u.moisturePct += 0.8;
      if (u.mist.remainingSec === 0) u.mist.active = false;
    }

    if (!u.lidOpen && u.stirrer.status === 'ready') {
      this.nextCycleSec -= 1;
      if (this.nextCycleSec <= 0) {
        u.stirrer = { status: 'running', remainingSec: 60, nextCycleMin: 120 };
      }
    }
    u.stirrer.nextCycleMin = Math.max(0, Math.ceil(this.nextCycleSec / 60));

    const breathing = 0.7 * Math.sin(Date.now() / 90_000);
    let target = 57.1 + breathing;
    let rate = 0.02;
    if (u.stirrer.status === 'running') target = 52;
    if (u.mist.active) target -= 0.6;
    if (u.lidOpen) {
      target = 36;
      rate = 0.01;
    }
    u.temperatureC = clamp(u.temperatureC + (target - u.temperatureC) * rate + noise() * 0.08, 15, 75);

    const evaporation = u.temperatureC >= SANITIZE_C ? 0.003 : 0.0015;
    u.moisturePct = clamp(u.moisturePct - evaporation - (u.lidOpen ? 0.01 : 0) + noise() * 0.03, 20, 80);

    const active = this.batches.find((b) => b.id === u.activeBatchId);
    if (active && u.temperatureC >= SANITIZE_C) active.thermophilicHours += 1 / 3600;
    if (active) active.moisturePct = round1(u.moisturePct);

    u.updatedAt = iso(Date.now());
    this.recordHistory();
    this.emit();
  }

  private recordHistory() {
    const u = this.unit;
    const point: TelemetryPoint = {
      t: u.updatedAt,
      temperatureC: round1(u.temperatureC),
      moisturePct: round1(u.moisturePct),
    };
    const last = this.history[this.history.length - 1];
    const lastSlot = Math.floor(Date.parse(last.t) / QUARTER);
    const thisSlot = Math.floor(Date.now() / QUARTER);
    if (thisSlot > lastSlot) {
      this.history.push(point);
      if (this.history.length > 97) this.history.shift();
    } else {
      this.history[this.history.length - 1] = { ...point, t: last.t };
    }
  }

  getUnit(): UnitState {
    return clone(this.unit);
  }

  getHistory(): TelemetryPoint[] {
    return clone(this.history);
  }

  apply(command: UnitCommandType): CommandResult {
    const u = this.unit;
    const done = (ok: boolean, message: string): CommandResult => {
      u.updatedAt = iso(Date.now());
      this.emit();
      return { ok, message, state: clone(u) };
    };

    switch (command) {
      case 'ADD_WASTE': {
        if (u.baffleOpen) return done(false, 'PROCESS_GUARD: Transfer baffle is open — close it before adding fresh waste.');
        if (u.weightKg + 2 > u.capacityKg) return done(false, 'The bin is full. Harvest the tray before adding more.');
        u.weightKg = round1(u.weightKg + 2);
        u.weightDeltaKg = round1(u.weightDeltaKg + 2);
        u.temperatureC -= 0.7;
        u.moisturePct = clamp(u.moisturePct + 1.2, 20, 80);
        const active = this.batches.find((b) => b.id === u.activeBatchId);
        if (active) active.intakeKg = round1(active.intakeKg + 2);
        return done(true, 'Added 2 kg food waste.');
      }
      case 'ADD_BROWNS': {
        if (u.weightKg + 1 > u.capacityKg) return done(false, 'The bin is full. Harvest the tray before adding more.');
        u.weightKg = round1(u.weightKg + 1);
        u.weightDeltaKg = round1(u.weightDeltaKg + 1);
        u.moisturePct = clamp(u.moisturePct - 1.6, 20, 80);
        return done(true, 'Added 1 kg dry browns.');
      }
      case 'TOGGLE_BAFFLE': {
        if (u.stirrer.status === 'running') return done(false, 'SAFETY_INTERLOCK: Stirrer is running — transfer baffle locked.');
        u.baffleOpen = !u.baffleOpen;
        return done(true, u.baffleOpen ? 'Sliding baffle opened.' : 'Sliding baffle closed.');
      }
      case 'RESET_FAULT': {
        if (u.lidOpen) return done(false, 'SAFETY_INTERLOCK: Close the lid before resetting the fault.');
        if (!u.fault) return done(true, 'No latched fault. Nothing to reset.');
        const code = u.fault.code;
        u.fault = null;
        u.stirrer = { ...u.stirrer, status: 'ready' };
        return done(true, `Fault ${code} cleared.`);
      }
      case 'START_STIRRER': {
        if (u.lidOpen) return done(false, 'Close the lid first. The stirrer is locked while the lid is open.');
        if (u.stirrer.status === 'running') return done(false, 'The stirrer is already running.');
        u.stirrer = { status: 'running', remainingSec: 60, nextCycleMin: 120 };
        this.nextCycleSec = 120 * 60;
        return done(true, 'Stirrer started for 60 s.');
      }
      case 'SPRAY_MIST': {
        if (u.lidOpen) return done(false, 'Close the lid before misting.');
        if (u.mist.active) return done(false, 'Misting is already running.');
        if (u.moisturePct > 58) return done(false, 'Moisture is above 58%. Misting skipped.');
        u.mist = { active: true, remainingSec: 3 };
        return done(true, 'Misting for 3 s.');
      }
      case 'TOGGLE_LID': {
        if (!u.lidOpen) {
          u.lidOpen = true;
          u.stirrer = { ...u.stirrer, status: 'locked', remainingSec: 0 };
          u.mist = { active: false, remainingSec: 0 };
          return done(true, 'Lid open. Stirrer and mist are paused.');
        }
        u.lidOpen = false;
        u.stirrer = { ...u.stirrer, status: 'ready' };
        return done(true, 'Lid closed. The unit has resumed.');
      }
      case 'CALIBRATE': {
        if (u.stirrer.status === 'running') return done(false, 'Calibrate after the stirrer stops. Vibration skews the reading.');
        return done(true, 'Load cell zero re-checked. Offset is 0.02 kg.');
      }
      default:
        return done(false, `Unknown command: ${String(command)}`);
    }
  }

  // ── Batches ────────────────────────────────────────────────

  getBatches(): Batch[] {
    return clone(this.batches);
  }

  advanceBatch(id: string): Batch[] {
    const b = this.findBatch(id);
    if (b.stage !== 'active') throw new Error(`${id} is not in the active stage.`);
    const failed = activeGate(b).filter((c) => !c.passed);
    if (failed.length) throw new Error(`${id} can't move to curing yet: ${failed.map((c) => c.label).join(', ')}.`);
    b.stage = 'curing';
    b.stageEnteredAt = iso(Date.now());
    // Rebuild the full 14-day heat log and take the hours from it.
    const curve = makeCurve(b.id, b.peakTempC, Math.max(HEAT_HOURS_REQUIRED, b.thermophilicHours) + 6);
    this.curves.set(b.id, curve);
    b.thermophilicHours = Math.max(b.thermophilicHours, hoursAbove(curve));
    if (b.id === this.unit.activeBatchId) this.unit.activeBatchId = this.nextBatchId();
    return clone(this.batches);
  }

  signInspection(id: string, input: InspectionInput): { batches: Batch[]; passport: Passport } {
    const b = this.findBatch(id);
    if (b.stage !== 'curing') throw new Error(`${id} is not curing, so it can't be inspected.`);
    const blocking = curingGate(b).filter((c) => c.id !== 'inspection' && !c.passed);
    if (blocking.length) throw new Error(`${id} isn't ready for inspection: ${blocking.map((c) => c.label).join(', ')}.`);
    if (!Object.values(input.checks).every(Boolean)) throw new Error('Every inspection check has to pass before sign-off.');
    if (input.inspector.trim().length < 3) throw new Error('Type your full name to sign.');

    const now = iso(Date.now());
    const rand = mulberry32(seedOf(`${id}-harvest`));
    b.stage = 'ready';
    b.stageEnteredAt = now;
    b.harvestedAt = now;
    b.outputKg = round1(b.intakeKg * (0.42 + rand() * 0.03));
    b.aiEstimateKg = round1(b.outputKg * (1 + (rand() - 0.3) * 0.06));
    b.inspection = {
      checks: input.checks,
      notes: input.notes,
      inspector: input.inspector.trim(),
      signedAt: now,
      signature: fingerprint(`${id}|${input.inspector.trim()}|${now}`),
    };
    const passport = this.makePassport(b);
    this.passports.unshift(passport);
    return { batches: clone(this.batches), passport: clone(passport) };
  }

  private findBatch(id: string): Batch {
    const b = this.batches.find((x) => x.id === id);
    if (!b) throw new Error(`Batch ${id} was not found.`);
    return b;
  }

  private nextBatchId(): string {
    const max = Math.max(...this.batches.map((b) => Number(b.id.split('-')[2])));
    const id = `B-2026-${String(max + 1).padStart(3, '0')}`;
    const now = Date.now();
    this.batches.unshift({
      id,
      societyName: SOCIETY,
      unitId: UNIT_ID,
      stage: 'active',
      startedAt: iso(now),
      stageEnteredAt: iso(now),
      intakeKg: 0,
      avgTempC: this.unit.temperatureC,
      peakTempC: this.unit.temperatureC,
      moisturePct: this.unit.moisturePct,
      thermophilicHours: 0,
    });
    return id;
  }

  private makePassport(b: Batch): Passport {
    const curve = this.curves.get(b.id) ?? makeCurve(b.id, b.peakTempC, 96);
    const rand = mulberry32(seedOf(`${b.id}-lab`));
    const verifiedMassKg = b.outputKg ?? 0;
    const aiEstimateKg = b.aiEstimateKg ?? verifiedMassKg;
    const within = Math.abs(massDeltaPct(verifiedMassKg, aiEstimateKg)) <= MASS_TOLERANCE_PCT;
    return {
      batchId: b.id,
      societyName: b.societyName,
      unitId: b.unitId,
      pinCode: PIN_CODE,
      harvestedAt: b.harvestedAt ?? b.stageEnteredAt,
      verifiedMassKg,
      aiEstimateKg,
      massTolerancePct: MASS_TOLERANCE_PCT,
      organicCarbonPct: round1(17.5 + rand() * 3),
      cnRatio: round1(15.2 + rand() * 2.6),
      moisturePct: b.moisturePct,
      ph: round1(6.9 + rand() * 0.6),
      thresholdC: SANITIZE_C,
      hoursAboveThreshold: hoursAbove(curve),
      curve,
      inspector: b.inspection?.inspector ?? 'Rishika L.',
      signedAt: b.inspection?.signedAt ?? b.stageEnteredAt,
      verifyUrl: verifyUrl(b.id),
      ledger: buildLedger(b, verifiedMassKg),
      status: within ? 'verified' : 'suspended',
    };
  }

  getPassports(): Passport[] {
    return clone(this.passports);
  }

  // ── Marketplace ────────────────────────────────────────────

  getListings(): Listing[] {
    return clone(this.listings);
  }

  setListingPaused(id: string, paused: boolean): Listing {
    const listing = this.listings.find((l) => l.id === id);
    if (!listing) throw new Error(`Listing ${id} was not found.`);
    listing.paused = paused;
    return clone(listing);
  }

  getOrders(): Order[] {
    return clone(this.orders);
  }

  placeOrder(input: OrderInput): Order {
    const listing = this.listings.find((l) => l.id === input.listingId);
    if (!listing) throw new Error('That listing is no longer available.');
    if (listing.paused) throw new Error('This listing is paused by the platform team.');
    if (input.bags < 1) throw new Error('Order at least one bag.');
    if (input.bags > listing.bagsAvailable) {
      throw new Error(`Only ${listing.bagsAvailable} bags are left. Lower the quantity.`);
    }
    listing.bagsAvailable -= input.bags;
    const order: Order = {
      id: `ORD-${this.orderSeq++}`,
      listingId: listing.id,
      listingTitle: listing.title,
      bags: input.bags,
      totalInr: input.bags * listing.priceInr,
      buyer: input.buyer,
      createdAt: iso(Date.now()),
      status: 'confirmed',
    };
    this.orders.unshift(order);
    return clone(order);
  }

  // ── Reuse ──────────────────────────────────────────────────

  getReuseLogs(): ReuseLog[] {
    return clone(this.reuseLogs);
  }

  logReuse(input: ReuseInput): ReuseLog {
    const passport = this.passports.find((p) => p.batchId === input.batchId);
    if (!passport) throw new Error('Pick a released batch to log reuse against.');
    const used = this.reuseLogs.filter((r) => r.batchId === input.batchId).reduce((s, r) => s + r.kg, 0);
    const left = round1(passport.verifiedMassKg - used);
    if (!(input.kg > 0)) throw new Error('Enter how many kilograms were used.');
    if (input.kg > left) throw new Error(`Only ${left} kg of ${input.batchId} is left.`);
    const log: ReuseLog = {
      ...input,
      kg: round1(input.kg),
      id: `R-${String(this.reuseLogs.length + 1).padStart(4, '0')}`,
      at: iso(Date.now()),
    };
    this.reuseLogs.unshift(log);
    return clone(log);
  }

  // ── Impact ─────────────────────────────────────────────────

  getImpact(): ImpactSummary {
    return clone(this.impact);
  }
}

export const sim = new LocalSimulator();
