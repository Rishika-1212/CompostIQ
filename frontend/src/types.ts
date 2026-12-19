// ─────────────────────────────────────────────────────────────
// CompostIQ shared types. The backend (FastAPI on :8000) should
// return these shapes as camelCase JSON. Telemetry frames are
// normalised in api.ts, so snake_case also works there.
// ─────────────────────────────────────────────────────────────

export type Role = 'society_admin' | 'operator' | 'buyer' | 'platform_admin';

export type PageId = 'overview' | 'batches' | 'marketplace' | 'impact';

export type Tone = 'good' | 'warn' | 'neutral';

// ── Live unit ────────────────────────────────────────────────

export type StirrerStatus = 'ready' | 'running' | 'locked';

/** Commands the unit understands. Each has a fixed duration/amount on the device. */
export type UnitCommandType =
  | 'ADD_WASTE' // add 2 kg of wet waste on the load cell
  | 'START_STIRRER' // 60 s stirring cycle
  | 'SPRAY_MIST' // 3 s mist burst
  | 'TOGGLE_LID' // open lid + pause (safety override) / close + resume
  | 'TOGGLE_BAFFLE' // open / close sliding transfer baffle
  | 'ADD_BROWNS' // add dry leaves / cocopeat for C:N & moisture balance
  | 'RESET_FAULT' // clear latched safety fault after closing lid
  | 'CALIBRATE'; // re-check load cell zero offset

export interface UnitFault {
  code: string;
  message: string;
  latchedAt?: string;
}

export interface UnitState {
  unitId: string;
  societyName: string;
  location: string;
  device: string;
  firmware: string;
  temperatureC: number;
  moisturePct: number;
  moistureStatus?: string;
  weightKg: number;
  /** Change in bin mass since midnight */
  weightDeltaKg: number;
  capacityKg: number;
  stirrer: {
    status: StirrerStatus;
    remainingSec: number;
    nextCycleMin: number;
  };
  mist: {
    active: boolean;
    remainingSec: number;
  };
  lidOpen: boolean;
  baffleOpen: boolean;
  fault?: UnitFault | null;
  maturityPct?: number;
  activeBatchId: string;
  updatedAt: string;
}

/**
 * Contract for the digital-twin slot on the Overview page.
 * Replace src/components/HardwareSim3D.tsx with any component that
 * default-exports `(props: HardwareSim3DProps) => JSX.Element`.
 */
export interface HardwareSim3DProps {
  state: UnitState;
  onCommand: (command: UnitCommandType) => void;
}

export interface TelemetryPoint {
  t: string;
  temperatureC: number;
  moisturePct: number;
}

export interface CommandResult {
  ok: boolean;
  message: string;
  state?: UnitState;
}

export type LinkMode = 'connecting' | 'live' | 'simulated';

export interface LinkStatus {
  mode: LinkMode;
  latencyMs: number | null;
  apiBase: string;
}

export interface UnitEvent {
  id: string;
  at: string;
  message: string;
  tone: Tone;
}

// ── Batches ──────────────────────────────────────────────────

export type BatchStage = 'active' | 'curing' | 'ready';

export type InspectionCheckId = 'visual' | 'odor' | 'foreign' | 'thermal';

export interface Inspection {
  checks: Record<InspectionCheckId, boolean>;
  notes: string;
  inspector: string;
  signedAt: string;
  signature: string;
}

export interface Batch {
  id: string;
  societyName: string;
  unitId: string;
  stage: BatchStage;
  startedAt: string;
  stageEnteredAt: string;
  intakeKg: number;
  avgTempC: number;
  peakTempC: number;
  moisturePct: number;
  /** Hours logged at or above 55 °C */
  thermophilicHours: number;
  outputKg?: number;
  aiEstimateKg?: number;
  harvestedAt?: string;
  inspection?: Inspection;
}

export interface GateCheck {
  id: string;
  label: string;
  detail: string;
  passed: boolean;
}

export interface InspectionInput {
  checks: Record<InspectionCheckId, boolean>;
  notes: string;
  inspector: string;
}

// ── Passport & marketplace ───────────────────────────────────

export interface CurvePoint {
  hour: number;
  tempC: number;
}

export interface LedgerEntry {
  seq: number;
  event: string;
  detail: string;
  at: string;
  hash: string;
  prevHash: string;
}

export interface Passport {
  batchId: string;
  societyName: string;
  unitId: string;
  pinCode: string;
  harvestedAt: string;
  /** Mass read from the HX711 load cell at harvest */
  verifiedMassKg: number;
  /** Mass estimated by the vision model from the harvest photo */
  aiEstimateKg: number;
  massTolerancePct: number;
  organicCarbonPct: number;
  cnRatio: number;
  moisturePct: number;
  ph: number;
  thresholdC: number;
  hoursAboveThreshold: number;
  curve: CurvePoint[];
  inspector: string;
  signedAt: string;
  verifyUrl: string;
  ledger: LedgerEntry[];
  status: 'verified' | 'suspended';
}

export interface Listing {
  id: string;
  title: string;
  grade: string;
  bagKg: number;
  priceInr: number;
  bagsAvailable: number;
  sourceBatchIds: string[];
  tag: string;
  pinCode: string;
  paused: boolean;
}

export interface OrderInput {
  listingId: string;
  bags: number;
  buyer: string;
}

export interface Order {
  id: string;
  listingId: string;
  listingTitle: string;
  bags: number;
  totalInr: number;
  buyer: string;
  createdAt: string;
  status: 'confirmed' | 'ready_for_pickup' | 'delivered';
}

export interface ReuseInput {
  batchId: string;
  kg: number;
  location: string;
  note: string;
  loggedBy: string;
}

export interface ReuseLog extends ReuseInput {
  id: string;
  at: string;
}

// ── Impact & compliance ──────────────────────────────────────

export interface MonthlyImpact {
  month: string; // 'YYYY-MM'
  label: string; // 'Dec'
  generatedKg: number;
  divertedKg: number;
  compostKg: number;
  partial?: boolean;
}

export interface Flat {
  number: string; // 'B-204'
  participating: boolean;
}

export interface Wing {
  wing: string; // 'A'
  flats: Flat[];
}

export interface RebatePolicy {
  ratePct: number;
  avgAnnualTaxPerFlatInr: number;
  minDiversionPct: number;
  minSegregationPct: number;
  minRecordMonths: number;
}

export interface ImpactSummary {
  societyName: string;
  totalFlats: number;
  segregationCompliancePct: number;
  monthly: MonthlyImpact[];
  wings: Wing[];
  emissionFactorKgCo2ePerKg: number;
  rebate: RebatePolicy;
}
