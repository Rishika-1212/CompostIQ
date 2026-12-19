import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ArrowRight, Check, CheckCircle2, CircleDashed, ClipboardCheck, FileBadge2, PenLine } from 'lucide-react';
import { api } from '../api';
import { errorMessage, formatDate, formatKg } from '../format';
import type { Notify } from '../hooks';
import { useResource } from '../hooks';
import {
  ACTIVE_MIN_DAYS,
  canAdvance,
  CURING_MIN_DAYS,
  daysSince,
  gateFor,
  HEAT_HOURS_REQUIRED,
  SANITIZE_C,
  stageProgress,
} from '../lifecycle';
import { can } from '../roles';
import type { Batch, BatchStage, InspectionCheckId, Role } from '../types';
import { Button, Chip, cx, LoadingPanel, Meter, Modal } from '../components/ui';

interface BatchesPageProps {
  role: Role;
  activeBatchId: string;
  notify: Notify;
  onOpenPassport: (batchId: string) => void;
}

const STAGES: { id: BatchStage; title: string; gate: string }[] = [
  { id: 'active', title: 'Active', gate: `Leaves after ${ACTIVE_MIN_DAYS} days and ${HEAT_HOURS_REQUIRED} h at ${SANITIZE_C} °C` },
  { id: 'curing', title: 'Curing', gate: `Leaves after ${CURING_MIN_DAYS} days and a signed inspection` },
  { id: 'ready', title: 'Ready for harvest', gate: 'Passport issued, open for reuse or sale' },
];

const CHECKS: { id: InspectionCheckId; title: string; guide: string }[] = [
  { id: 'visual', title: 'Visual test', guide: 'Dark, crumbly, humus-like texture. No recognisable food scraps.' },
  { id: 'odor', title: 'Odour test', guide: 'Earthy smell. No ammonia or sour, anaerobic odour.' },
  { id: 'foreign', title: 'Foreign objects', guide: 'Free of plastics, glass and metal after sieving.' },
  { id: 'thermal', title: 'Sanitization curve', guide: `Probe log shows ${SANITIZE_C} °C or above for at least ${HEAT_HOURS_REQUIRED} hours.` },
];

export default function BatchesPage({ role, activeBatchId, notify, onOpenPassport }: BatchesPageProps) {
  const { data: batches, setData, loading, error, reload } = useResource(() => api.getBatches());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [inspecting, setInspecting] = useState<Batch | null>(null);
  const [busy, setBusy] = useState(false);
  const canManage = can(role, 'batch.manage');

  // Default selection: the first batch that needs an operator, else the live one.
  useEffect(() => {
    if (!batches?.length || (selectedId && batches.some((b) => b.id === selectedId))) return;
    const needsAction = batches.find((b) => canAdvance(b));
    setSelectedId((needsAction ?? batches.find((b) => b.id === activeBatchId) ?? batches[0]).id);
  }, [batches, selectedId, activeBatchId]);

  const selected = batches?.find((b) => b.id === selectedId) ?? null;

  const byStage = useMemo(() => {
    const groups: Record<BatchStage, Batch[]> = { active: [], curing: [], ready: [] };
    batches?.forEach((b) => groups[b.stage].push(b));
    groups.ready.sort((a, b) => Date.parse(b.harvestedAt ?? b.stageEnteredAt) - Date.parse(a.harvestedAt ?? a.stageEnteredAt));
    return groups;
  }, [batches]);

  const moveToCuring = async (batch: Batch) => {
    setBusy(true);
    try {
      setData(await api.advanceBatch(batch.id));
      notify(`${batch.id} moved to curing.`, 'good');
    } catch (e) {
      notify(errorMessage(e), 'warn');
    } finally {
      setBusy(false);
    }
  };

  if (loading && !batches) return <LoadingPanel label="Loading batches" />;
  if (error && !batches) {
    return (
      <div className="panel p-6 text-sm text-ink">
        Batches didn’t load: {error}{' '}
        <button type="button" className="font-semibold text-sage-deep underline" onClick={() => void reload()}>
          Try again
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {selected && (
        <LifecyclePanel
          batch={selected}
          live={selected.id === activeBatchId}
          canManage={canManage}
          busy={busy}
          onMove={() => void moveToCuring(selected)}
          onInspect={() => setInspecting(selected)}
          onPassport={() => onOpenPassport(selected.id)}
        />
      )}

      <section data-tour="batches-pipeline" aria-label="Batches by stage" className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {STAGES.map((stage, i) => (
          <div key={stage.id} className="flex min-w-0 flex-col rounded-panel border border-hairline bg-canvas/40">
            <div className="flex items-start justify-between gap-3 px-4 pb-3 pt-4">
              <div>
                <h2 className="flex items-center gap-2 text-[15px] font-semibold text-ink">
                  <span className="num grid h-5 w-5 place-items-center rounded-full bg-ink-soft text-2xs text-ink">{i + 1}</span>
                  {stage.title}
                  <span className="text-[13px] font-normal text-muted">{byStage[stage.id].length}</span>
                </h2>
                <p className="mt-1 text-2xs text-muted">{stage.gate}</p>
              </div>
            </div>
            <ul className="flex flex-col gap-2.5 px-3 pb-3">
              {byStage[stage.id].map((b) => (
                <li key={b.id}>
                  <BatchCard batch={b} live={b.id === activeBatchId} selected={b.id === selectedId} onSelect={() => setSelectedId(b.id)} />
                </li>
              ))}
              {!byStage[stage.id].length && <li className="rounded-control border border-dashed border-hairline px-4 py-6 text-center text-[13px] text-muted">No batches here right now.</li>}
            </ul>
          </div>
        ))}
      </section>

      <InspectionModal
        batch={inspecting}
        inspectorDefault={role === 'operator' ? 'Rishika L.' : ''}
        onClose={() => setInspecting(null)}
        onSigned={(next, batchId) => {
          setData(next);
          setInspecting(null);
          setSelectedId(batchId);
          notify(`${batchId} released. Its passport is now live in the marketplace.`, 'good');
        }}
        notify={notify}
      />
    </div>
  );
}

// ── Selected batch ───────────────────────────────────────────

function LifecyclePanel({ batch, live, canManage, busy, onMove, onInspect, onPassport }: {
  batch: Batch;
  live: boolean;
  canManage: boolean;
  busy: boolean;
  onMove: () => void;
  onInspect: () => void;
  onPassport: () => void;
}) {
  const checks = gateFor(batch);
  const ready = canAdvance(batch);
  const stageIndex = STAGES.findIndex((s) => s.id === batch.stage);
  const startedDays = daysSince(batch.startedAt);
  const { day } = stageProgress(batch);

  const stepNote = (i: number): string => {
    if (i < stageIndex) {
      if (i === 0) return `Completed, ${Math.floor(batch.thermophilicHours)} h hot`;
      return `Completed, ${CURING_MIN_DAYS}+ days`;
    }
    if (i === stageIndex) {
      if (batch.stage === 'active') return `Day ${day} of ${ACTIVE_MIN_DAYS}`;
      if (batch.stage === 'curing') return `Day ${day} of ${CURING_MIN_DAYS}`;
      return `Harvested ${formatDate(batch.harvestedAt ?? batch.stageEnteredAt)}`;
    }
    return 'Waiting';
  };

  let action: ReactNode = null;
  if (batch.stage === 'active') {
    action = canManage ? (
      <Button variant="primary" onClick={onMove} disabled={!ready || busy} icon={<ArrowRight size={16} />}>
        Move to curing
      </Button>
    ) : null;
  } else if (batch.stage === 'curing') {
    action = canManage ? (
      <Button variant="primary" onClick={onInspect} disabled={!ready} icon={<ClipboardCheck size={16} />}>
        Start inspection
      </Button>
    ) : null;
  } else {
    action = (
      <Button variant="primary" onClick={onPassport} icon={<FileBadge2 size={16} />}>
        Open passport
      </Button>
    );
  }

  return (
    <section data-tour="batches-lifecycle" className="panel overflow-hidden" aria-label={`Batch ${batch.id}`}>
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-hairline px-5 py-4">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="num text-lg font-semibold text-ink">#{batch.id}</h2>
            {live && <Chip tone="good">Filling now</Chip>}
            {batch.stage !== 'ready' && <Chip tone={ready ? 'good' : 'neutral'}>{ready ? 'Gate requirements met' : 'Gate not met yet'}</Chip>}
          </div>
          <p className="mt-1 text-[13px] text-muted">
            {batch.societyName}, unit <span className="num">{batch.unitId}</span>. Started {formatDate(batch.startedAt)}, {startedDays} days ago.
          </p>
        </div>
        {action}
      </div>

      <div className="grid gap-6 px-5 py-5 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
        <div>
          <ol className="grid grid-cols-3 gap-2" aria-label="Lifecycle stages">
            {STAGES.map((s, i) => {
              const done = i < stageIndex || batch.stage === 'ready';
              const current = i === stageIndex && batch.stage !== 'ready';
              return (
                <li key={s.id} className="relative flex flex-col items-center text-center" aria-current={current ? 'step' : undefined}>
                  {i > 0 && (
                    <span aria-hidden className={cx('absolute right-1/2 top-[17px] h-px w-full -translate-x-[18px]', i <= stageIndex ? 'bg-sage' : 'bg-hairline')} />
                  )}
                  <span
                    className={cx(
                      'relative z-[1] grid h-9 w-9 place-items-center rounded-full text-sm font-semibold',
                      done && 'bg-sage text-white',
                      current && 'bg-card text-ink ring-2 ring-ink ring-offset-2 ring-offset-card',
                      !done && !current && 'border border-hairline bg-card text-muted-light',
                    )}
                  >
                    {done ? <Check size={17} strokeWidth={2.6} /> : <span className="num">{i + 1}</span>}
                  </span>
                  <span className="mt-2.5 text-[13.5px] font-semibold text-ink">{s.title}</span>
                  <span className={cx('mt-1 rounded-full px-2 py-0.5 text-2xs', done ? 'bg-sage-tint text-sage-deep' : current ? 'bg-well text-ink' : 'text-muted-light')}>
                    {stepNote(i)}
                  </span>
                </li>
              );
            })}
          </ol>

          <dl className="mt-6 grid grid-cols-2 gap-x-6 gap-y-3 border-t border-hairline pt-4 sm:grid-cols-4">
            <Metric label="Intake" value={formatKg(batch.intakeKg)} />
            <Metric label="Average temp" value={`${batch.avgTempC.toFixed(1)}°C`} />
            <Metric label={`Hours ≥ ${SANITIZE_C} °C`} value={`${Math.floor(batch.thermophilicHours)} h`} />
            <Metric label={batch.stage === 'ready' ? 'Harvested' : 'Moisture'} value={batch.stage === 'ready' && batch.outputKg ? formatKg(batch.outputKg) : `${batch.moisturePct.toFixed(0)}%`} />
          </dl>
        </div>

        <div data-tour="batches-gate" className="rounded-control bg-canvas p-4">
          {batch.stage === 'ready' ? (
            <>
              <h3 className="text-[13px] font-semibold text-ink">Released</h3>
              <p className="mt-1 text-[13px] leading-5 text-muted">
                Inspected and signed by {batch.inspection?.inspector ?? 'the operator'} on {formatDate(batch.inspection?.signedAt ?? batch.stageEnteredAt)}. Signature{' '}
                <span className="num text-ink">{batch.inspection?.signature.slice(0, 10)}</span>.
              </p>
              {batch.inspection?.notes && <p className="mt-3 border-l-2 border-sage pl-3 text-[13px] italic text-ink">“{batch.inspection.notes}”</p>}
            </>
          ) : (
            <>
              <h3 className="text-[13px] font-semibold text-ink">{batch.stage === 'active' ? 'Gate to curing' : 'Gate to harvest'}</h3>
              <ul className="mt-3 space-y-3">
                {checks.map((c) => (
                  <li key={c.id} className="flex gap-2.5">
                    {c.passed ? <CheckCircle2 size={17} className="mt-px shrink-0 text-sage" /> : <CircleDashed size={17} className="mt-px shrink-0 text-terracotta" />}
                    <div>
                      <p className="text-[13px] font-medium text-ink">{c.label}</p>
                      <p className="tnum text-2xs text-muted">{c.detail}</p>
                    </div>
                  </li>
                ))}
              </ul>
              {!canManage && <p className="mt-4 text-2xs text-muted">Operators move batches between stages and sign inspections.</p>}
            </>
          )}
        </div>
      </div>
    </section>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-2xs text-muted">{label}</dt>
      <dd className="num mt-0.5 text-[15px] font-medium text-ink">{value}</dd>
    </div>
  );
}

// ── Kanban card ──────────────────────────────────────────────

function BatchCard({ batch, live, selected, onSelect }: { batch: Batch; live: boolean; selected: boolean; onSelect: () => void }) {
  const { day, target } = stageProgress(batch);
  const ready = canAdvance(batch);
  const heatPct = Math.min(1, batch.thermophilicHours / HEAT_HOURS_REQUIRED);

  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={cx(
        'w-full rounded-control border bg-card p-3.5 text-left transition-colors',
        selected ? 'border-ink ring-1 ring-ink' : 'border-hairline hover:border-[#CBD3CC]',
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="num text-[13.5px] font-semibold text-ink">#{batch.id}</span>
        {live ? <Chip tone="good">Filling now</Chip> : ready ? <Chip tone="good">Ready to move</Chip> : batch.stage === 'ready' ? <Chip tone="good" dot={false}>Passport</Chip> : null}
      </div>

      {batch.stage === 'ready' ? (
        <p className="mt-2 text-2xs text-muted">
          <span className="num text-ink">{formatKg(batch.outputKg ?? 0)}</span> harvested {formatDate(batch.harvestedAt ?? batch.stageEnteredAt)}
        </p>
      ) : (
        <>
          <div className="mt-3 flex items-center justify-between text-2xs text-muted">
            <span>
              Day <span className="tnum font-medium text-ink">{day}</span> of {target}
            </span>
            <span className="num">{formatKg(batch.intakeKg)}</span>
          </div>
          <div className="mt-1.5">
            <Meter value={Math.min(day, target)} max={target} tone={day >= target ? 'good' : 'neutral'} label={`${batch.id} stage progress`} />
          </div>
          {batch.stage === 'active' && (
            <div className="mt-2.5">
              <div className="flex items-center justify-between text-2xs text-muted">
                <span>Hours at {SANITIZE_C} °C</span>
                <span className="num text-ink">
                  {Math.floor(batch.thermophilicHours)}/{HEAT_HOURS_REQUIRED} h
                </span>
              </div>
              <div className="mt-1.5">
                <Meter value={heatPct * HEAT_HOURS_REQUIRED} max={HEAT_HOURS_REQUIRED} tone={heatPct >= 1 ? 'good' : 'warn'} label={`${batch.id} heat hours`} />
              </div>
            </div>
          )}
          {batch.stage === 'curing' && (
            <p className="mt-2 text-2xs text-muted">
              Moisture <span className="num text-ink">{batch.moisturePct.toFixed(0)}%</span>
            </p>
          )}
        </>
      )}
    </button>
  );
}

// ── Inspection & sign-off ────────────────────────────────────

function InspectionModal({ batch, inspectorDefault, onClose, onSigned, notify }: {
  batch: Batch | null;
  inspectorDefault: string;
  onClose: () => void;
  onSigned: (batches: Batch[], batchId: string) => void;
  notify: Notify;
}) {
  const empty: Record<InspectionCheckId, boolean> = { visual: false, odor: false, foreign: false, thermal: false };
  const [checks, setChecks] = useState(empty);
  const [notes, setNotes] = useState('');
  const [name, setName] = useState(inspectorDefault);
  const [confirm, setConfirm] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (batch) {
      setChecks(empty);
      setNotes('');
      setName(inspectorDefault);
      setConfirm(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batch?.id]);

  if (!batch) return null;

  const heatOk = batch.thermophilicHours >= HEAT_HOURS_REQUIRED;
  const allChecked = Object.values(checks).every(Boolean);
  const canSign = allChecked && confirm && name.trim().length >= 3 && !saving;
  const remaining = Object.values(checks).filter((v) => !v).length;

  const submit = async () => {
    setSaving(true);
    try {
      const result = await api.signInspection(batch.id, { checks, notes, inspector: name.trim() });
      onSigned(result.batches, batch.id);
    } catch (e) {
      notify(errorMessage(e), 'warn');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={
        <>
          Inspect <span className="num">#{batch.id}</span>
        </>
      }
      description="Check a sample from the harvest tray. Every item has to pass before the batch can be released."
      footer={
        <>
          <span className="mr-auto text-2xs text-muted">{remaining ? `${remaining} check${remaining > 1 ? 's' : ''} left` : confirm ? 'Ready to sign' : 'Confirm the declaration to sign'}</span>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={!canSign} icon={<PenLine size={16} />}>
            {saving ? 'Signing…' : 'Sign and release batch'}
          </Button>
        </>
      }
    >
      <fieldset>
        <legend className="sr-only">Inspection checklist</legend>
        <ul className="divide-y divide-hairline rounded-control border border-hairline">
          {CHECKS.map((c) => {
            const auto = c.id === 'thermal';
            return (
              <li key={c.id}>
                <label className={cx('flex cursor-pointer gap-3 px-4 py-3 hover:bg-canvas', auto && !heatOk && 'cursor-not-allowed opacity-70')}>
                  <input
                    type="checkbox"
                    className="mt-0.5 h-4 w-4 shrink-0 rounded border-hairline accent-[#4B7F6A]"
                    checked={checks[c.id]}
                    disabled={auto && !heatOk}
                    onChange={(e) => setChecks((prev) => ({ ...prev, [c.id]: e.target.checked }))}
                  />
                  <span className="min-w-0">
                    <span className="block text-[13.5px] font-semibold text-ink">{c.title}</span>
                    <span className="block text-[13px] leading-5 text-muted">{c.guide}</span>
                    {auto && (
                      <span className={cx('mt-1.5 inline-flex items-center gap-1.5 text-2xs', heatOk ? 'text-sage-deep' : 'text-terracotta-deep')}>
                        {heatOk ? <CheckCircle2 size={13} /> : <CircleDashed size={13} />}
                        Probe log: <span className="num">{Math.floor(batch.thermophilicHours)} h</span> at {SANITIZE_C} °C or above
                      </span>
                    )}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      </fieldset>

      <div className="mt-5">
        <label htmlFor="inspection-notes" className="field-label">
          Notes <span className="font-normal text-muted">(optional)</span>
        </label>
        <textarea id="inspection-notes" rows={2} className="field resize-none" placeholder="Texture, smell, anything you removed" value={notes} onChange={(e) => setNotes(e.target.value)} />
      </div>

      <div className="mt-5 rounded-control bg-canvas p-4">
        <label htmlFor="inspector-name" className="field-label">
          Digital sign-off
        </label>
        <input id="inspector-name" className="field font-medium" placeholder="Type your full name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
        <label className="mt-3 flex cursor-pointer items-start gap-2.5 text-[13px] leading-5 text-ink">
          <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0 accent-[#1B332A]" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />
          I inspected this batch in person and it meets the release criteria above. My name and the time are recorded on the passport ledger.
        </label>
      </div>
    </Modal>
  );
}
