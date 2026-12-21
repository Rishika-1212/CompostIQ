import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { BarChart3, Check, ChevronDown, Cpu, Layers, LayoutDashboard, Leaf, Store } from 'lucide-react';
import { API_BASE, api, connectTelemetry } from './api';
import { errorMessage } from './format';
import { useHashRoute, usePersistentState, useToasts } from './hooks';
import { canRunCommand, ROLE_ORDER, ROLES } from './roles';
import { sim } from './sim';
import type { LinkStatus, PageId, Role, TelemetryPoint, UnitCommandType, UnitEvent, UnitState } from './types';
import { cx, SlotBoundary, Toasts } from './components/ui';
import HerbieTour, { HerbieAvatar } from './components/HerbieTour';
import OverviewPage from './pages/OverviewPage';
import BatchesPage from './pages/BatchesPage';
import MarketplacePage from './pages/MarketplacePage';
import ImpactPage from './pages/ImpactPage';

const NAV: { id: PageId; label: string; icon: typeof Leaf }[] = [
  { id: 'overview', label: 'Overview & Live Unit', icon: LayoutDashboard },
  { id: 'batches', label: 'Batch Lifecycle & Gate', icon: Layers },
  { id: 'marketplace', label: 'Digital Passport & Marketplace', icon: Store },
  { id: 'impact', label: 'Impact & Compliance', icon: BarChart3 },
];

const PAGE_COPY: Record<PageId, { title: string; subtitle: string }> = {
  overview: {
    title: 'Tower B yard unit',
    subtitle: 'EcoCycle Enclave CHS, Parel, Mumbai 400012. Live readings from unit CIQ-01.',
  },
  batches: {
    title: 'Batch lifecycle',
    subtitle: 'A batch is released only after two gates: 72 hours at sanitizing heat, then a signed operator inspection.',
  },
  marketplace: {
    title: 'Passports and marketplace',
    subtitle: 'Every released batch carries a passport that buyers can scan before they order.',
  },
  impact: {
    title: 'Impact and compliance',
    subtitle: 'How much of the society’s wet waste stays out of landfill, and what that earns back.',
  },
};

/** Appends live WebSocket frames to the rolling 24 h history so commands show up immediately. */
function mergeFrame(history: TelemetryPoint[], state: UnitState): TelemetryPoint[] {
  const ts = state.updatedAt || new Date().toISOString();
  const point: TelemetryPoint = {
    t: ts,
    temperatureC: Math.round(state.temperatureC * 100) / 100,
    moisturePct: Math.round(state.moisturePct * 100) / 100,
  };
  if (!history.length) return [point];
  const last = history[history.length - 1];
  const now = Date.parse(ts) || Date.now();
  const lastMs = Date.parse(last.t) || 0;
  if (now - lastMs < 500) {
    const next = history.slice();
    next[next.length - 1] = { ...point, t: last.t };
    return next;
  }
  const next = [...history, point];
  return next.length > 240 ? next.slice(next.length - 240) : next;
}

/** Keeps a tight real-time stream (last 60 frames) so live spikes animate across the full D3 width. */
function mergeLiveStream(stream: TelemetryPoint[], state: UnitState): TelemetryPoint[] {
  const ts = state.updatedAt || new Date().toISOString();
  const point: TelemetryPoint = {
    t: ts,
    temperatureC: Math.round(state.temperatureC * 100) / 100,
    moisturePct: Math.round(state.moisturePct * 100) / 100,
  };
  if (!stream.length) return [point];
  const last = stream[stream.length - 1];
  const now = Date.parse(ts) || Date.now();
  const lastMs = Date.parse(last.t) || 0;
  if (now - lastMs < 400) {
    const next = stream.slice();
    next[next.length - 1] = point;
    return next;
  }
  const next = [...stream, point];
  return next.length > 60 ? next.slice(next.length - 60) : next;
}

export default function App() {
  const [role, setRole] = usePersistentState<Role>('compostiq.role', 'operator');
  const { page, params, navigate } = useHashRoute();
  const [unit, setUnit] = useState<UnitState>(() => sim.getUnit());
  const [history, setHistory] = useState<TelemetryPoint[]>(() => sim.getHistory());
  const [liveHistory, setLiveHistory] = useState<TelemetryPoint[]>(() => {
    const u = sim.getUnit();
    return [{ t: u.updatedAt, temperatureC: u.temperatureC, moisturePct: u.moisturePct }];
  });
  const [link, setLink] = useState<LinkStatus>({ mode: 'connecting', latencyMs: null, apiBase: API_BASE });
  const [hasReadyBatch, setHasReadyBatch] = useState(false);
  const [events, setEvents] = useState<UnitEvent[]>([]);
  const [pending, setPending] = useState<UnitCommandType | null>(null);
  const [tourOpen, setTourOpen] = useState<boolean>(() => {
    try {
      return localStorage.getItem('herbie_tour_done') !== '1';
    } catch {
      return false;
    }
  });
  const { toasts, notify, dismiss } = useToasts();

  const recordUnitState = useCallback((state: UnitState) => {
    setUnit(state);
    setHistory((h) => mergeFrame(h, state));
    setLiveHistory((s) => mergeLiveStream(s, state));
  }, []);

  useEffect(() => connectTelemetry(recordUnitState, setLink), [recordUnitState]);

  // Pull the stored SQLite state + history whenever the live link comes up.
  useEffect(() => {
    if (link.mode !== 'live') return;
    api
      .getUnitState()
      .then((s) => recordUnitState(s))
      .catch(() => undefined);
    api
      .getHistory()
      .then((h) => (h.length ? setHistory(h) : undefined))
      .catch(() => undefined);
    api
      .getBatches()
      .then((bs) => setHasReadyBatch(Array.isArray(bs) && bs.some((b) => b.stage === 'ready')))
      .catch(() => undefined);
  }, [link.mode, recordUnitState]);

  const allowed = ROLES[role].pages;
  const activePage: PageId = allowed.includes(page) ? page : allowed[0];
  useEffect(() => {
    if (activePage !== page) navigate(activePage, undefined, true);
  }, [activePage, page, navigate]);

  const roleRef = useRef(role);
  roleRef.current = role;

  const unitRef = useRef(unit);
  unitRef.current = unit;

  const runCommand = useCallback(
    async (command: UnitCommandType) => {
      const current = roleRef.current;
      if (!canRunCommand(current, command)) {
        notify(`${ROLES[current].label} can’t run unit controls. Switch to Operator to use them.`, 'warn');
        return;
      }
      // Instant optimistic state update so there is zero UI lag before the backend reply lands.
      const prev = unitRef.current;
      if (command === 'ADD_WASTE' && !prev.baffleOpen) {
        recordUnitState({ ...prev, weightKg: Math.min(prev.capacityKg, prev.weightKg + 2), weightDeltaKg: prev.weightDeltaKg + 2, updatedAt: new Date().toISOString() });
      } else if (command === 'ADD_BROWNS') {
        recordUnitState({ ...prev, weightKg: Math.min(prev.capacityKg, prev.weightKg + 1), weightDeltaKg: prev.weightDeltaKg + 1, moisturePct: Math.max(20, prev.moisturePct - 1.5), updatedAt: new Date().toISOString() });
      } else if (command === 'TOGGLE_LID') {
        const opening = !prev.lidOpen;
        recordUnitState({
          ...prev,
          lidOpen: opening,
          stirrer: { ...prev.stirrer, status: opening ? 'locked' : 'ready', remainingSec: opening ? 0 : prev.stirrer.remainingSec },
          mist: opening ? { active: false, remainingSec: 0 } : prev.mist,
          updatedAt: new Date().toISOString(),
        });
      } else if (command === 'TOGGLE_BAFFLE' && prev.stirrer.status !== 'running') {
        recordUnitState({ ...prev, baffleOpen: !prev.baffleOpen, updatedAt: new Date().toISOString() });
      } else if (command === 'START_STIRRER' && !prev.lidOpen && !prev.fault) {
        recordUnitState({ ...prev, stirrer: { ...prev.stirrer, status: 'running', remainingSec: 60 }, updatedAt: new Date().toISOString() });
      } else if (command === 'SPRAY_MIST' && !prev.fault && prev.moisturePct <= 60) {
        recordUnitState({ ...prev, mist: { active: true, remainingSec: 3 }, updatedAt: new Date().toISOString() });
      }

      setPending(command);
      try {
        const result = await api.sendCommand(command);
        if (result.state) recordUnitState(result.state);
        notify(result.message, result.ok ? 'good' : 'warn');
        setEvents((all) =>
          [{ id: `${Date.now()}-${command}`, at: new Date().toISOString(), message: result.message, tone: result.ok ? 'good' : 'warn' } as UnitEvent, ...all].slice(0, 6),
        );
      } catch (e) {
        // Reconcile back to previous state on server rejection (e.g. HTTP 409 safety interlock).
        recordUnitState(prev);
        const msg = errorMessage(e);
        notify(msg, 'warn');
        setEvents((all) =>
          [{ id: `${Date.now()}-${command}`, at: new Date().toISOString(), message: msg, tone: 'warn' } as UnitEvent, ...all].slice(0, 6),
        );
      } finally {
        setPending(null);
      }
    },
    [notify, recordUnitState],
  );

  const changeRole = (next: Role) => {
    setRole(next);
    notify(`Viewing as ${ROLES[next].label}: ${ROLES[next].persona}.`);
  };

  const copy = PAGE_COPY[activePage];

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[#F6F7F4]">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[70] focus:rounded-control focus:bg-ink focus:px-3 focus:py-2 focus:text-sm focus:text-white">
        Skip to content
      </a>

      <div className="shrink-0 border-b border-hairline bg-sage-wash/70 px-4 py-1.5 text-center text-2xs font-medium text-sage-deep sm:text-xs">
        <span className="mr-2 inline-block h-1.5 w-1.5 rounded-full bg-sage align-middle" aria-hidden />
        DIGITAL TWIN MODE — Live 3D Hardware Preview (Ready for ESP32 MQTT Hardware Binding)
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
        <Sidebar role={role} onRole={changeRole} page={activePage} onNavigate={(p) => navigate(p)} unit={unit} link={link} />

        <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
          <header className="shrink-0 border-b border-hairline/70 bg-[#F6F7F4] px-4 py-4 sm:px-6 lg:px-8">
            <div className="mx-auto flex max-w-[1440px] flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
              <div className="min-w-0">
                <h1 className="text-[24px] font-semibold leading-tight tracking-[-0.02em] text-ink">{copy.title}</h1>
                <p className="mt-1 max-w-[70ch] text-sm leading-5 text-muted">{copy.subtitle}</p>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setTourOpen(true)}
                  className="inline-flex h-9 items-center gap-2 rounded-full border border-sage/30 bg-card pl-1.5 pr-3.5 text-[13px] font-medium text-ink transition-colors hover:border-sage hover:bg-sage-wash"
                >
                  <HerbieAvatar size={24} />
                  <span>Guide Me (H.E.R.B.I.E.)</span>
                </button>
                <LinkPill link={link} />
                <PersonaPill role={role} />
              </div>
            </div>
          </header>

          <main id="main" className="min-h-0 flex-1 overflow-y-auto px-4 pb-6 pt-5 sm:px-6 lg:px-8">
            <div className="mx-auto max-w-[1440px]">
              <SlotBoundary key={activePage} label={NAV.find((n) => n.id === activePage)?.label ?? 'Page'}>
                {activePage === 'overview' && (
                  <OverviewPage
                    unit={unit}
                    history={history}
                    liveHistory={liveHistory}
                    hasReadyBatch={hasReadyBatch}
                    role={role}
                    link={link}
                    events={events}
                    pending={pending}
                    onCommand={runCommand}
                  />
                )}
                {activePage === 'batches' && (
                  <BatchesPage role={role} activeBatchId={unit.activeBatchId} notify={notify} onOpenPassport={(id) => navigate('marketplace', { batch: id })} />
                )}
                {activePage === 'marketplace' && <MarketplacePage role={role} selectedBatchId={params.get('batch')} notify={notify} onSelectBatch={(id) => navigate('marketplace', { batch: id }, true)} />}
                {activePage === 'impact' && <ImpactPage role={role} notify={notify} />}
              </SlotBoundary>
            </div>
          </main>
        </div>
      </div>

      <HerbieTour
        open={tourOpen}
        role={role}
        activePage={activePage}
        onNavigate={(p) => navigate(p)}
        onClose={() => setTourOpen(false)}
      />

      <Toasts toasts={toasts} onDismiss={dismiss} />
    </div>
  );
}

// ── Sidebar ──────────────────────────────────────────────────

function Sidebar({ role, onRole, page, onNavigate, unit, link }: {
  role: Role;
  onRole: (r: Role) => void;
  page: PageId;
  onNavigate: (p: PageId) => void;
  unit: UnitState;
  link: LinkStatus;
}) {
  const items = NAV.filter((n) => ROLES[role].pages.includes(n.id));
  return (
    <aside className="relative z-30 flex w-full shrink-0 flex-col overflow-visible border-b border-[#E2E6DF] bg-white lg:h-full lg:w-64 lg:justify-between lg:border-b-0 lg:border-r">
      <div className="flex items-center justify-between gap-3 px-4 py-3 lg:block lg:px-5 lg:pb-5 lg:pt-6">
        <div className="flex items-center gap-2.5">
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-[8px] bg-ink text-[#B8D8C8]" aria-hidden="true">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
              {/* Two-stage smart bin silhouette */}
              <rect x="4" y="3.5" width="16" height="17" rx="2.5" stroke="currentColor" strokeWidth="1.75" />
              <line x1="4" y1="13.5" x2="20" y2="13.5" stroke="currentColor" strokeWidth="1.5" />
              {/* Circular arrow cycle inside upper reactor chamber */}
              <path d="M9.2 8.7A3 3 0 0 1 14.3 6.8" stroke="#9CC5B2" strokeWidth="1.55" strokeLinecap="round" />
              <path d="M14.8 8.7A3 3 0 0 1 9.7 10.6" stroke="#D47B2B" strokeWidth="1.55" strokeLinecap="round" />
              <path d="M14.6 5.5L14.5 7.2L12.8 7" stroke="#9CC5B2" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M9.4 11.9L9.5 10.2L11.2 10.4" stroke="#D47B2B" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
              {/* Lower harvest drawer pull */}
              <line x1="10" y1="17" x2="14" y2="17" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </span>
          <span className="text-[17px] font-semibold tracking-[-0.02em] text-ink">CompostIQ</span>
        </div>
        <div className="lg:mt-6">
          <RoleSwitcher role={role} onChange={onRole} />
        </div>
      </div>

      <nav aria-label="Main" className="overflow-x-auto px-3 pb-3 lg:min-h-0 lg:flex-1 lg:overflow-y-auto lg:overflow-x-hidden lg:px-3 lg:pb-0">
        <ul className="flex gap-1 lg:flex-col">
          {items.map(({ id, label, icon: Icon }) => {
            const active = id === page;
            return (
              <li key={id} className="shrink-0">
                <button
                  type="button"
                  onClick={() => onNavigate(id)}
                  aria-current={active ? 'page' : undefined}
                  className={cx(
                    'group relative flex w-full items-center gap-3 whitespace-nowrap rounded-control px-3 py-2 text-left text-[13.5px] transition-colors lg:whitespace-normal',
                    active ? 'bg-sage-wash font-semibold text-ink' : 'text-muted hover:bg-canvas hover:text-ink',
                  )}
                >
                  {active && <span aria-hidden className="absolute left-0 top-1.5 bottom-1.5 hidden w-[3px] rounded-r bg-sage lg:block" />}
                  <Icon size={16} strokeWidth={1.65} className={active ? 'text-sage' : 'text-muted-light group-hover:text-muted'} />
                  {label}
                </button>
              </li>
            );
          })}
        </ul>
      </nav>

      <div className="mt-auto hidden shrink-0 border-t border-[#E2E6DF] px-5 py-4 text-2xs leading-5 text-muted lg:block">
        <p className="flex items-center gap-1.5 font-medium text-ink">
          <Cpu size={13} className="text-muted-light" />
          <span className="num">{unit.device}</span>
        </p>
        <p>
          Firmware <span className="num">{unit.firmware}</span>, unit <span className="num">{unit.unitId}</span>
        </p>
        <p className="mt-1 truncate" title={link.apiBase}>
          {link.mode === 'live' ? 'Backend ' : 'Backend offline at '}
          <span className="num">{link.apiBase.replace(/^https?:\/\//, '')}</span>
        </p>
      </div>
    </aside>
  );
}

function RoleSwitcher({ role, onChange }: { role: Role; onChange: (r: Role) => void }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    itemRefs.current[ROLE_ORDER.indexOf(role)]?.focus();
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, role]);

  const onItemKey = (e: ReactKeyboardEvent, index: number) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = (index + (e.key === 'ArrowDown' ? 1 : -1) + ROLE_ORDER.length) % ROLE_ORDER.length;
      itemRefs.current[next]?.focus();
    }
  };

  return (
    <div ref={wrap} data-tour="role-switcher" className="relative">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-2 rounded-full border border-hairline bg-canvas py-1.5 pl-3 pr-2.5 text-[13px] hover:border-[#CBD3CC]"
      >
        <span className="text-muted">Viewing as</span>
        <span className="font-semibold text-ink">{ROLES[role].label}</span>
        <ChevronDown size={15} className={cx('ml-auto text-muted transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div role="menu" aria-label="Switch role" className="ciq-pop absolute right-0 z-50 mt-2 w-[260px] rounded-panel border border-hairline bg-card p-1.5 shadow-menu lg:left-0 lg:right-auto">
          {ROLE_ORDER.map((r, i) => {
            const cfg = ROLES[r];
            const selected = r === role;
            return (
              <button
                key={r}
                ref={(el) => {
                  itemRefs.current[i] = el;
                }}
                type="button"
                role="menuitemradio"
                aria-checked={selected}
                onKeyDown={(e) => onItemKey(e, i)}
                onClick={() => {
                  onChange(r);
                  setOpen(false);
                }}
                className={cx('flex w-full items-start gap-3 rounded-control px-3 py-2.5 text-left hover:bg-canvas focus:bg-canvas', selected && 'bg-sage-wash')}
              >
                <span className="mt-0.5 grid h-4 w-4 shrink-0 place-items-center">{selected && <Check size={15} className="text-sage" />}</span>
                <span>
                  <span className="block text-[13px] font-semibold text-ink">{cfg.label}</span>
                  <span className="mt-0.5 block text-2xs text-muted">{cfg.summary}</span>
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function LinkPill({ link }: { link: LinkStatus }) {
  let tone: 'good' | 'neutral' = 'neutral';
  let text: ReactNode = 'Connecting to the unit';
  if (link.mode === 'live') {
    tone = 'good';
    text = (
      <>
        IoT connected{link.latencyMs !== null && <span className="num ml-1 font-normal">({(link.latencyMs / 1000).toFixed(1)}s)</span>}
      </>
    );
  } else if (link.mode === 'simulated') {
    text = 'Backend offline, simulating locally';
  }
  return (
    <span
      title={link.mode === 'simulated' ? `Start the backend at ${link.apiBase} to stream from the ESP32. Retrying in the background.` : link.apiBase}
      className={cx(
        'inline-flex h-9 items-center gap-2 rounded-full border px-3.5 text-[13px] font-medium',
        tone === 'good' ? 'border-sage/25 bg-sage-wash text-sage-deep' : 'border-hairline bg-card text-muted',
      )}
    >
      <span aria-hidden className={cx('h-2 w-2 rounded-full', tone === 'good' ? 'ciq-live-dot bg-sage' : link.mode === 'simulated' ? 'bg-terracotta' : 'bg-muted-light')} />
      {text}
    </span>
  );
}

function PersonaPill({ role }: { role: Role }) {
  const cfg = ROLES[role];
  return (
    <span className="inline-flex h-9 items-center gap-2 rounded-full border border-hairline bg-card pl-1 pr-3.5 text-[13px]">
      <span aria-hidden className="grid h-7 w-7 place-items-center rounded-full bg-ink-soft text-2xs font-semibold text-ink">
        {cfg.initials}
      </span>
      <span className="font-medium text-ink">{cfg.persona}</span>
      <span className="hidden text-muted sm:inline">({cfg.label})</span>
    </span>
  );
}
