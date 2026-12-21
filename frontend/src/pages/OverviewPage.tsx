import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  Droplets,
  Eye,
  Layers,
  Lock,
  LockOpen,
  Play,
  Plus,
  RotateCcw,
  RotateCw,
  Scale,
  Sprout,
  Thermometer,
  Wind,
  X,
} from 'lucide-react';
import { formatClock, formatDuration } from '../format';
import { can } from '../roles';
import type { LinkStatus, Role, TelemetryPoint, Tone, UnitCommandType, UnitEvent, UnitState } from '../types';
import TelemetryChartsD3, { type TelemetryPoint as D3TelemetryPoint } from '../components/TelemetryChartsD3';
import { Chip, cx, LoadingPanel, PanelHeader, SlotBoundary } from '../components/ui';

// Lazy so the Three.js bundle doesn't block first paint.
const HardwareSim3D = lazy(() => import('../components/HardwareSim3D'));

interface OverviewPageProps {
  unit: UnitState;
  history: TelemetryPoint[];
  liveHistory: TelemetryPoint[];
  hasReadyBatch: boolean;
  role: Role;
  link: LinkStatus;
  events: UnitEvent[];
  pending: UnitCommandType | null;
  onCommand: (command: UnitCommandType) => void;
}

interface PreviewOverlay {
  command: UnitCommandType;
  label: string;
  lid_open?: boolean;
  stirrer_on?: boolean;
  pump_on?: boolean;
  baffle_open?: boolean;
  weight_kg?: number;
  harvest_ready?: boolean;
}

function temperatureStatus(c: number): { tone: Tone; text: string } {
  if (c > 65) return { tone: 'warn', text: 'Too hot, turn and mist' };
  if (c >= 55) return { tone: 'good', text: 'Thermophilic, sanitizing' };
  if (c >= 40) return { tone: 'neutral', text: 'Thermophilic, below 55 °C' };
  return { tone: 'warn', text: 'Mesophilic, heating up' };
}

function moistureStatus(pct: number): { tone: Tone; text: string } {
  if (pct < 45) return { tone: 'warn', text: 'Too dry, mist soon' };
  if (pct > 55) return { tone: 'warn', text: 'Too wet, add dry browns' };
  return { tone: 'good', text: 'Within 45–55% target' };
}

function SensorCard({
  label,
  icon,
  value,
  status,
  foot,
}: {
  label: string;
  icon: ReactNode;
  value: ReactNode;
  status: { tone: Tone; text: string };
  foot?: ReactNode;
}) {
  return (
    <div className="panel flex flex-col p-4">
      <div className="flex items-center justify-between text-[13px] text-muted">
        <span>{label}</span>
        <span className="text-muted-light">{icon}</span>
      </div>
      <div className="mt-3 text-[28px] font-medium leading-none tracking-[-0.03em] text-ink tabular-nums">{value}</div>
      <div className="mt-3.5">
        <Chip tone={status.tone}>{status.text}</Chip>
      </div>
      {foot && <p className="mt-2 text-2xs text-muted">{foot}</p>}
    </div>
  );
}

function ControlButton({
  icon,
  title,
  hint,
  onClick,
  disabled,
  primary,
  busy,
  reason,
  active,
  warn,
  previewing,
}: {
  icon: ReactNode;
  title: string;
  hint: string;
  onClick: () => void;
  disabled?: boolean;
  primary?: boolean;
  busy?: boolean;
  reason?: string;
  active?: boolean;
  warn?: boolean;
  previewing?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || busy}
      title={reason}
      aria-busy={busy}
      className={cx(
        'flex min-h-[78px] flex-col items-start justify-between rounded-control border px-3.5 py-3 text-left transition-colors',
        previewing
          ? 'border-[#0284C7] bg-[#F0F9FF] text-[#0C4A6E] ring-1 ring-[#0284C7]/30'
          : warn
            ? 'border-[#F59E0B] bg-[#FEF3C7] text-[#78350F] hover:bg-[#FDE68A]'
            : active
              ? 'border-sage bg-sage-wash text-sage-deep'
              : primary
                ? 'border-ink bg-ink text-white hover:bg-ink-hover disabled:border-ink/30 disabled:bg-ink/40'
                : 'border-hairline bg-card text-ink hover:border-[#CBD3CC] hover:bg-canvas disabled:bg-canvas disabled:text-muted-light',
      )}
    >
      <span className="flex items-center gap-2 text-[13px] font-semibold leading-snug">
        <span className={cx('shrink-0', busy || (active && primary) ? 'motion-safe:animate-spin' : undefined)}>{icon}</span>
        <span>{title}</span>
      </span>
      <span
        className={cx(
          'text-2xs',
          previewing
            ? 'text-[#0369A1]'
            : warn
              ? 'text-[#92400E]'
              : active
                ? 'num text-sage-deep'
                : primary
                  ? 'text-white/75'
                  : 'text-muted',
        )}
      >
        {reason ?? hint}
      </span>
    </button>
  );
}

export default function OverviewPage({
  unit,
  history,
  liveHistory,
  hasReadyBatch,
  role,
  link,
  events,
  pending,
  onCommand,
}: OverviewPageProps) {
  const [chartWindow, setChartWindow] = useState<'live' | '24h'>('live');
  const [controlMode, setControlMode] = useState<'execute' | 'preview'>('execute');
  const [preview, setPreview] = useState<PreviewOverlay | null>(null);
  const [wasteCount, setWasteCount] = useState(0);
  const [brownsCount, setBrownsCount] = useState(0);
  const mistTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (mistTimerRef.current) window.clearTimeout(mistTimerRef.current);
    };
  }, []);

  const clearPreview = useCallback(() => {
    if (mistTimerRef.current) {
      window.clearTimeout(mistTimerRef.current);
      mistTimerRef.current = null;
    }
    setPreview(null);
  }, []);

  const runOrPreview = useCallback(
    (command: UnitCommandType) => {
      if (command === 'ADD_WASTE') setWasteCount((n) => n + 1);
      if (command === 'ADD_BROWNS') setBrownsCount((n) => n + 1);
      if (controlMode === 'execute') {
        clearPreview();
        onCommand(command);
        return;
      }
      if (mistTimerRef.current) {
        window.clearTimeout(mistTimerRef.current);
        mistTimerRef.current = null;
      }
      switch (command) {
        case 'ADD_WASTE':
          setPreview({
            command,
            label: 'Add +2 kg wet waste (bed rises)',
            weight_kg: Math.min(unit.capacityKg, unit.weightKg + 2),
          });
          break;
        case 'ADD_BROWNS':
          setPreview({
            command,
            label: 'Add +1 kg dry browns (bed rises, moisture balances)',
            weight_kg: Math.min(unit.capacityKg, unit.weightKg + 1),
          });
          break;
        case 'START_STIRRER':
          setPreview({
            command,
            label: unit.lidOpen
              ? 'Stirrer preview blocked by lid reed interlock'
              : 'Stirrer paddles rotating (60 s cycle preview)',
            stirrer_on: !unit.lidOpen,
          });
          break;
        case 'SPRAY_MIST':
          setPreview({
            command,
            label: 'Mist nozzle spraying (3 s safety cap preview)',
            pump_on: true,
          });
          mistTimerRef.current = window.setTimeout(() => {
            setPreview((prev) => (prev?.command === 'SPRAY_MIST' ? { ...prev, pump_on: false } : prev));
            mistTimerRef.current = null;
          }, 3000);
          break;
        case 'TOGGLE_LID':
          setPreview({
            command,
            label: unit.lidOpen ? 'Lid closing (interlock clearing)' : 'Lid opening (motor cut & amber ring)',
            lid_open: !unit.lidOpen,
            stirrer_on: false,
          });
          break;
        case 'TOGGLE_BAFFLE':
          setPreview({
            command,
            label: unit.baffleOpen ? 'Sliding baffle closing' : 'Sliding baffle retracting to curing bay',
            baffle_open: !unit.baffleOpen,
            harvest_ready: !unit.baffleOpen ? true : hasReadyBatch,
          });
          break;
        default:
          break;
      }
    },
    [controlMode, clearPreview, onCommand, unit.capacityKg, unit.weightKg, unit.lidOpen, unit.baffleOpen, hasReadyBatch],
  );

  const executePreview = useCallback(() => {
    if (!preview) return;
    const cmd = preview.command;
    clearPreview();
    onCommand(cmd);
  }, [preview, clearPreview, onCommand]);

  const temp = temperatureStatus(unit.temperatureC);
  const moist = moistureStatus(unit.moisturePct);
  const running = unit.stirrer.status === 'running';
  const canCommand = can(role, 'unit.command');
  const canOverride = can(role, 'unit.override');
  const fillPct = Math.round((unit.weightKg / unit.capacityKg) * 100);

  const effectiveLidOpen = preview?.lid_open ?? unit.lidOpen;
  const effectiveStirrerOn = preview?.stirrer_on ?? running;
  const effectivePumpOn = preview?.pump_on ?? unit.mist.active;
  const effectiveBaffleOpen = preview?.baffle_open ?? unit.baffleOpen;
  const effectiveWeightKg = preview?.weight_kg ?? unit.weightKg;
  const effectiveHarvestReady = preview?.harvest_ready ?? hasReadyBatch;

  const stirrerValue = unit.lidOpen || unit.fault ? 'Locked' : running ? 'Running' : 'Ready';
  const stirrerStatus: { tone: Tone; text: string } = unit.lidOpen
    ? { tone: 'warn', text: 'Motor cut · Lid open' }
    : unit.fault
      ? { tone: 'warn', text: `Fault: ${unit.fault.code}` }
      : running
        ? { tone: 'good', text: `${unit.stirrer.remainingSec} s left in cycle` }
        : { tone: 'neutral', text: `Next cycle in ${formatDuration(unit.stirrer.nextCycleMin)}` };

  const roleNote = !canCommand
    ? canOverride
      ? 'Only operators can run the stirrer, mist, baffle and load cell. You can still use the safety override.'
      : 'Unit controls are limited to operators.'
    : null;

  const simState = useMemo(
    () => ({
      lid_open: effectiveLidOpen,
      stirrer_on: effectiveStirrerOn,
      pump_on: effectivePumpOn,
      baffle_open: effectiveBaffleOpen,
      weight_kg: effectiveWeightKg,
      moisture_pct: unit.moisturePct,
      maturity_pct: unit.maturityPct ?? 68,
      harvest_ready: effectiveHarvestReady,
      waste_count: wasteCount,
      browns_count: brownsCount,
    }),
    [effectiveLidOpen, effectiveStirrerOn, effectivePumpOn, effectiveBaffleOpen, effectiveWeightKg, unit.moisturePct, unit.maturityPct, effectiveHarvestReady, wasteCount, brownsCount],
  );

  const handleSimCommand = useCallback(
    (action: string) => {
      switch (action) {
        case 'set_lid':
          runOrPreview('TOGGLE_LID');
          break;
        case 'set_stirrer':
          runOrPreview('START_STIRRER');
          break;
        case 'set_pump':
          runOrPreview('SPRAY_MIST');
          break;
        case 'set_baffle':
          runOrPreview('TOGGLE_BAFFLE');
          break;
        default:
          break;
      }
    },
    [runOrPreview],
  );

  const d3History: D3TelemetryPoint[] = useMemo(() => {
    const src = chartWindow === 'live' ? liveHistory : history;
    return src.map((p) => ({
      timestamp: p.t,
      temp_c: p.temperatureC,
      moisture_pct: p.moisturePct,
    }));
  }, [chartWindow, liveHistory, history]);

  return (
    <div className="flex flex-col gap-5">
      {effectiveLidOpen && (
        <div
          role="alert"
          className="ciq-pop flex flex-wrap items-center justify-between gap-3 rounded-panel border border-[#F59E0B] bg-[#FEF3C7] px-4 py-3 text-[#78350F] shadow-sm"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle size={20} className="mt-0.5 shrink-0 text-[#B45309]" />
            <div>
              <p className="text-sm font-semibold">
                Hardware Interlock Active: Lid Open — Motor Cut
                {preview?.lid_open === true && <span className="ml-2 rounded bg-white/80 px-1.5 py-0.5 text-[11px] font-medium text-[#92400E]">Preview</span>}
              </p>
              <p className="text-xs text-[#92400E]">
                Reed switch open. Stirrer paddles halted instantly and backend <code className="num font-semibold">STIR</code> commands are blocked with HTTP 409 until the lid is closed.
              </p>
            </div>
          </div>
          {canOverride && !preview && (
            <button
              type="button"
              onClick={() => onCommand('TOGGLE_LID')}
              disabled={pending === 'TOGGLE_LID'}
              className="rounded-control border border-[#D97706] bg-white px-3 py-1.5 text-xs font-semibold text-[#92400E] transition-colors hover:bg-[#FFFBEB]"
            >
              Close Lid
            </button>
          )}
        </div>
      )}

      {!effectiveLidOpen && unit.fault && (
        <div
          role="alert"
          className="ciq-pop flex flex-wrap items-center justify-between gap-3 rounded-panel border border-[#F59E0B] bg-[#FEF3C7] px-4 py-3 text-[#78350F] shadow-sm"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle size={20} className="mt-0.5 shrink-0 text-[#B45309]" />
            <div>
              <p className="text-sm font-semibold">Fault Latched: {unit.fault.code}</p>
              <p className="text-xs text-[#92400E]">{unit.fault.message}</p>
            </div>
          </div>
          {canOverride && (
            <button
              type="button"
              onClick={() => onCommand('RESET_FAULT')}
              disabled={pending === 'RESET_FAULT'}
              className="inline-flex items-center gap-1.5 rounded-control border border-[#D97706] bg-white px-3 py-1.5 text-xs font-semibold text-[#92400E] transition-colors hover:bg-[#FFFBEB]"
            >
              <RotateCcw size={13} />
              Reset Fault
            </button>
          )}
        </div>
      )}

      {preview && (
        <div className="ciq-pop flex flex-wrap items-center justify-between gap-3 rounded-panel border border-[#7DD3FC] bg-[#F0F9FF] px-4 py-2.5 text-[#0C4A6E]">
          <div className="flex items-center gap-2.5 text-[13px]">
            <Eye size={16} className="shrink-0 text-[#0284C7]" />
            <span>
              <strong className="font-semibold">Pre-Execution Preview:</strong> {preview.label}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={executePreview}
              className="inline-flex items-center gap-1.5 rounded-control bg-[#0C4A6E] px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#075985]"
            >
              <Play size={12} />
              Execute on Unit
            </button>
            <button
              type="button"
              onClick={clearPreview}
              className="inline-flex items-center gap-1 rounded-control border border-[#BAE6FD] bg-white px-2.5 py-1.5 text-xs font-medium text-[#0C4A6E] hover:bg-[#E0F2FE]"
            >
              <X size={13} />
              Clear
            </button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1.06fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-5">
          <section data-tour="overview-kpis" aria-label="Live sensor readings" className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-2 2xl:grid-cols-4">
            <SensorCard
              label="Temperature"
              icon={<Thermometer size={15} strokeWidth={1.65} />}
              value={<span className="num tabular-nums">{unit.temperatureC.toFixed(1)}°C</span>}
              status={temp}
            />
            <SensorCard
              label="Moisture"
              icon={<Droplets size={15} strokeWidth={1.65} />}
              value={<span className="num tabular-nums">{unit.moisturePct.toFixed(1)}%</span>}
              status={moist}
            />
            <SensorCard
              label="Waste weight"
              icon={<Scale size={15} strokeWidth={1.65} />}
              value={<span className="num tabular-nums">{unit.weightKg.toFixed(1)} kg</span>}
              status={{ tone: 'neutral', text: `${unit.weightDeltaKg >= 0 ? '+' : '−'}${Math.abs(unit.weightDeltaKg).toFixed(1)} kg since midnight` }}
              foot={`Bin ${fillPct}% full of ${unit.capacityKg} kg`}
            />
            <SensorCard label="Stirrer" icon={<RotateCw size={15} strokeWidth={1.65} />} value={stirrerValue} status={stirrerStatus} />
          </section>

          <section data-tour="overview-controls" className="panel p-5">
            <PanelHeader
              title="Unit controls"
              description={
                controlMode === 'preview'
                  ? 'Preview actions on the 3D Digital Twin before sending them to the backend / ESP32.'
                  : link.mode === 'live'
                    ? `Commands hit POST /api/unit/command, persist to SQLite, and broadcast over /ws/telemetry for ${unit.unitId}.`
                    : 'Commands run on the local simulator until the backend is back.'
              }
              action={
                <div className="inline-flex rounded-full border border-hairline bg-canvas p-0.5 text-2xs font-medium" role="group" aria-label="Command execution mode">
                  <button
                    type="button"
                    onClick={() => {
                      setControlMode('execute');
                      clearPreview();
                    }}
                    className={cx(
                      'rounded-full px-2.5 py-1 transition-colors',
                      controlMode === 'execute' ? 'bg-ink text-white' : 'text-muted hover:text-ink',
                    )}
                  >
                    Execute
                  </button>
                  <button
                    type="button"
                    onClick={() => setControlMode('preview')}
                    className={cx(
                      'inline-flex items-center gap-1 rounded-full px-2.5 py-1 transition-colors',
                      controlMode === 'preview' ? 'bg-[#0284C7] text-white' : 'text-muted hover:text-ink',
                    )}
                  >
                    <Eye size={11} />
                    Preview 3D
                  </button>
                </div>
              }
            />
            <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-3">
              <ControlButton
                icon={<Plus size={16} />}
                title="Add Wet Waste (+2 kg)"
                hint={controlMode === 'preview' ? 'Preview bed rising in 3D' : 'Simulates resident kitchen dump'}
                onClick={() => runOrPreview('ADD_WASTE')}
                disabled={!canCommand && controlMode === 'execute'}
                busy={pending === 'ADD_WASTE'}
                previewing={preview?.command === 'ADD_WASTE'}
                reason={unit.baffleOpen && canCommand && controlMode === 'execute' ? 'Close baffle first' : undefined}
              />
              <ControlButton
                primary={!unit.lidOpen && controlMode === 'execute'}
                warn={unit.lidOpen}
                icon={<RotateCw size={16} />}
                title={running ? 'Stirring Now' : 'Start Stir (60 s)'}
                hint={running ? `${unit.stirrer.remainingSec} s left` : controlMode === 'preview' ? 'Preview paddle rotation' : 'Aerates & mixes the core pile'}
                onClick={() => runOrPreview('START_STIRRER')}
                active={running}
                disabled={(!canCommand || running) && controlMode === 'execute'}
                busy={pending === 'START_STIRRER'}
                previewing={preview?.command === 'START_STIRRER'}
                reason={unit.lidOpen && canCommand && controlMode === 'execute' ? 'Locked — click to test HTTP 409' : undefined}
              />
              <ControlButton
                icon={<Wind size={16} />}
                active={unit.mist.active}
                title="Spray Mist (3 s)"
                hint={unit.mist.active ? `${unit.mist.remainingSec.toFixed(1)} s left` : controlMode === 'preview' ? 'Preview 3 s water spray' : 'Moisture boost, 3 s safety cap'}
                onClick={() => runOrPreview('SPRAY_MIST')}
                disabled={(!canCommand || unit.mist.active) && controlMode === 'execute'}
                busy={pending === 'SPRAY_MIST'}
                previewing={preview?.command === 'SPRAY_MIST'}
              />
              <ControlButton
                warn={unit.lidOpen}
                icon={unit.lidOpen ? <Lock size={16} /> : <LockOpen size={16} />}
                title={unit.lidOpen ? 'Close Lid' : 'Open Lid'}
                hint={controlMode === 'preview' ? 'Preview hinge & cutoff' : unit.lidOpen ? 'Restore motor & clear cutoff' : 'Tests safety motor cutoff'}
                onClick={() => runOrPreview('TOGGLE_LID')}
                disabled={!canOverride && controlMode === 'execute'}
                busy={pending === 'TOGGLE_LID'}
                previewing={preview?.command === 'TOGGLE_LID'}
              />
              <ControlButton
                icon={<Layers size={16} />}
                active={unit.baffleOpen}
                title={unit.baffleOpen ? 'Close Baffle' : 'Drop Baffle'}
                hint={controlMode === 'preview' ? 'Preview baffle & harvest tray' : unit.baffleOpen ? 'Seals curing bay gate' : 'Opens curing transfer gate'}
                onClick={() => runOrPreview('TOGGLE_BAFFLE')}
                disabled={!canCommand && controlMode === 'execute'}
                busy={pending === 'TOGGLE_BAFFLE'}
                previewing={preview?.command === 'TOGGLE_BAFFLE'}
                reason={running && canCommand && controlMode === 'execute' ? 'Wait for stirrer to stop' : undefined}
              />
              <ControlButton
                icon={<Sprout size={16} />}
                title="Add Dry Browns (+1 kg)"
                hint={controlMode === 'preview' ? 'Preview mass balance' : 'Dry leaves to balance moisture'}
                onClick={() => runOrPreview('ADD_BROWNS')}
                disabled={!canCommand && controlMode === 'execute'}
                busy={pending === 'ADD_BROWNS'}
                previewing={preview?.command === 'ADD_BROWNS'}
              />
            </div>
            {roleNote && <p className="mt-3 text-2xs text-muted">{roleNote}</p>}

            <div className="mt-5 border-t border-hairline pt-4">
              <h3 className="text-[13px] font-semibold text-ink">Recent commands</h3>
              {events.length ? (
                <ul className="mt-2 space-y-1.5">
                  {events.map((e) => (
                    <li key={e.id} className="flex items-baseline gap-3 text-[13px]">
                      <span className="num w-11 shrink-0 text-2xs text-muted-light">{formatClock(e.at)}</span>
                      <span
                        className={cx(
                          'h-1.5 w-1.5 shrink-0 translate-y-[-1px] rounded-full',
                          e.tone === 'good' ? 'bg-sage' : e.tone === 'warn' ? 'bg-terracotta' : 'bg-muted-light',
                        )}
                      />
                      <span className={cx('text-ink', e.tone === 'warn' && 'font-medium text-[#92400E]')}>{e.message}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-1.5 text-[13px] text-muted">Nothing yet. Each control you use shows here with the unit’s reply.</p>
              )}
            </div>
          </section>

          <section data-tour="overview-chart" className="panel overflow-hidden p-5">
            <PanelHeader
              title="Real-time telemetry"
              description={
                chartWindow === 'live'
                  ? 'Live WebSocket stream — every command updates gauges and curves immediately.'
                  : 'Stored SQLite sensor history from the last 24 hours.'
              }
              action={
                <div className="inline-flex rounded-full border border-hairline bg-canvas p-0.5 text-2xs font-medium">
                  <button
                    type="button"
                    onClick={() => setChartWindow('live')}
                    className={cx(
                      'rounded-full px-2.5 py-1 transition-colors',
                      chartWindow === 'live' ? 'bg-ink text-white' : 'text-muted hover:text-ink',
                    )}
                  >
                    Live
                  </button>
                  <button
                    type="button"
                    onClick={() => setChartWindow('24h')}
                    className={cx(
                      'rounded-full px-2.5 py-1 transition-colors',
                      chartWindow === '24h' ? 'bg-ink text-white' : 'text-muted hover:text-ink',
                    )}
                  >
                    24h
                  </button>
                </div>
              }
            />
            <div className="mt-4 overflow-hidden">
              <SlotBoundary label="Telemetry charts">
                <TelemetryChartsD3
                  history={d3History}
                  currentTemp={unit.temperatureC}
                  currentMoisture={unit.moisturePct}
                  height={280}
                />
              </SlotBoundary>
            </div>
          </section>
        </div>

        <div data-tour="overview-3d" className="min-w-0 overflow-hidden rounded-[16px] xl:sticky xl:top-0 xl:self-start">
          <SlotBoundary label="Digital twin">
            <Suspense fallback={<LoadingPanel label="Loading the digital twin" className="min-h-[560px]" />}>
              <HardwareSim3D state={simState} onCommand={handleSimCommand} height={640} />
            </Suspense>
          </SlotBoundary>
        </div>
      </div>
    </div>
  );
}
