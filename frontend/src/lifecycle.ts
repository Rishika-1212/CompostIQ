import type { Batch, GateCheck } from './types';

// Release rules for a batch. The backend enforces the same rules;
// the UI uses these to explain what is still missing.
export const ACTIVE_MIN_DAYS = 14;
export const HEAT_HOURS_REQUIRED = 72; // PFRP-style: 55 °C held for three days
export const SANITIZE_C = 55;
export const CURING_MIN_DAYS = 21;
export const RELEASE_MOISTURE: [number, number] = [40, 55];

const DAY = 86_400_000;

export function daysSince(iso: string, now = Date.now()): number {
  return Math.max(0, Math.floor((now - Date.parse(iso)) / DAY));
}

export function activeGate(batch: Batch, now = Date.now()): GateCheck[] {
  const days = daysSince(batch.stageEnteredAt, now);
  const hours = Math.floor(batch.thermophilicHours);
  return [
    {
      id: 'days',
      label: `${ACTIVE_MIN_DAYS} days in the active stage`,
      detail: `Day ${days} of ${ACTIVE_MIN_DAYS}`,
      passed: days >= ACTIVE_MIN_DAYS,
    },
    {
      id: 'heat',
      label: `${HEAT_HOURS_REQUIRED} hours at ${SANITIZE_C} °C or above`,
      detail: `${hours} h logged by the probe`,
      passed: batch.thermophilicHours >= HEAT_HOURS_REQUIRED,
    },
  ];
}

export function curingGate(batch: Batch, now = Date.now()): GateCheck[] {
  const days = daysSince(batch.stageEnteredAt, now);
  const [low, high] = RELEASE_MOISTURE;
  return [
    {
      id: 'days',
      label: `${CURING_MIN_DAYS} days of curing`,
      detail: `Day ${days} of ${CURING_MIN_DAYS}`,
      passed: days >= CURING_MIN_DAYS,
    },
    {
      id: 'moisture',
      label: `Moisture settled between ${low}% and ${high}%`,
      detail: `${batch.moisturePct.toFixed(0)}% now`,
      passed: batch.moisturePct >= low && batch.moisturePct <= high,
    },
    {
      id: 'inspection',
      label: 'Operator inspection signed',
      detail: batch.inspection ? `Signed by ${batch.inspection.inspector}` : 'Not signed yet',
      passed: Boolean(batch.inspection),
    },
  ];
}

export function gateFor(batch: Batch, now = Date.now()): GateCheck[] {
  if (batch.stage === 'active') return activeGate(batch, now);
  if (batch.stage === 'curing') return curingGate(batch, now);
  return [];
}

/** True when the operator can act: move to curing, or open the inspection. */
export function canAdvance(batch: Batch, now = Date.now()): boolean {
  if (batch.stage === 'active') return activeGate(batch, now).every((c) => c.passed);
  if (batch.stage === 'curing') {
    return curingGate(batch, now)
      .filter((c) => c.id !== 'inspection')
      .every((c) => c.passed);
  }
  return false;
}

export function stageProgress(batch: Batch, now = Date.now()): { day: number; target: number } {
  const day = daysSince(batch.stageEnteredAt, now);
  if (batch.stage === 'active') return { day, target: ACTIVE_MIN_DAYS };
  if (batch.stage === 'curing') return { day, target: CURING_MIN_DAYS };
  return { day, target: day };
}

export function massDeltaPct(verified: number, estimate: number): number {
  return ((estimate - verified) / verified) * 100;
}
