import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, X } from 'lucide-react';
import type { PageId, Role } from '../types';
import { ROLES } from '../roles';

export interface TourStep {
  id: string;
  page: PageId;
  target: string;
  title: string;
  body: string;
  pageLabel: string;
}

const ALL_TOUR_STEPS: TourStep[] = [
  // Page 1 — Overview & Live Unit
  {
    id: 'ov-welcome',
    page: 'overview',
    pageLabel: 'Overview',
    target: 'role-switcher',
    title: 'Hi! I’m H.E.R.B.I.E. — Welcome to CompostIQ',
    body: 'I’ll guide you across every page of our smart composting platform. Start here with the Role Switcher to preview Operator, Society Admin, Buyer, and Platform Admin views anytime.',
  },
  {
    id: 'ov-kpis',
    page: 'overview',
    pageLabel: 'Overview',
    target: 'overview-kpis',
    title: 'Live Sensor KPI Cards',
    body: 'Watch real-time core temperature (°C), calibrated moisture (%), HX711 load-cell weight (kg), and stirrer motor status—streaming live every 2 seconds from FastAPI over WebSocket.',
  },
  {
    id: 'ov-controls',
    page: 'overview',
    pageLabel: 'Overview',
    target: 'overview-controls',
    title: 'Plain-English Controls & Safety Cutoff',
    body: 'Add wet waste, start a 60 s stir, spray mist (3 s safety cap), drop the baffle, add dry browns, or open the lid. Opening the lid freezes the paddles instantly and blocks STIR with HTTP 409.',
  },
  {
    id: 'ov-3d',
    page: 'overview',
    pageLabel: 'Overview',
    target: 'overview-3d',
    title: 'Photorealistic 3D Hardware Digital Twin',
    body: 'Drag to orbit, scroll to zoom, and toggle Labels to inspect every visible sensor, the layered wet waste & dry browns, and the amber safety ring when the lid interlock triggers.',
  },
  {
    id: 'ov-chart',
    page: 'overview',
    pageLabel: 'Overview',
    target: 'overview-chart',
    title: 'D3.js Real-Time Telemetry Trend',
    body: 'Compare core temperature against the dashed 55 °C sanitization threshold and moisture inside the shaded 45–55% optimal band. Switch between Live stream spikes and stored 24 h history.',
  },
  // Page 2 — Batch Lifecycle & Gate
  {
    id: 'bt-pipeline',
    page: 'batches',
    pageLabel: 'Batches',
    target: 'batches-pipeline',
    title: '3-Stage Batch Pipeline',
    body: 'Every batch flows transparently through Active (thermophilic breakdown), Curing (maturation bay), and Ready for Harvest—no guesswork, no hidden shortcuts.',
  },
  {
    id: 'bt-ai',
    page: 'batches',
    pageLabel: 'Batches',
    target: 'batches-lifecycle',
    title: 'Explainable AI Maturity Score',
    body: 'Core thermal hours, moisture fit, and mass loss combine into a deterministic maturity readout. Projected yields stay clearly flagged as estimates until attested by an operator on the HX711 scale.',
  },
  {
    id: 'bt-gate',
    page: 'batches',
    pageLabel: 'Batches',
    target: 'batches-gate',
    title: 'Operator Quality Inspection & Sign-Off Gate',
    body: 'Before harvest or listing, an operator verifies visual texture, earthy odour, zero contaminants, and sanitization hours. Signing off locks a tamper-evident SHA-256 Digital Passport.',
  },
  // Page 3 — Digital Passport & Marketplace
  {
    id: 'mp-passport',
    page: 'marketplace',
    pageLabel: 'Marketplace',
    target: 'passport-card',
    title: 'Verified Digital Compost Passport',
    body: 'Buyers scan the QR code to inspect the 14-day thermophilic curve (≥ 55 °C proof), verified load-cell mass check, compost chemistry, and hash-chained ledger entries.',
  },
  {
    id: 'mp-reuse',
    page: 'marketplace',
    pageLabel: 'Marketplace',
    target: 'reuse-logger',
    title: 'Internal Society Garden Reuse Logger',
    body: 'Societies log compost used inside podium gardens or terrace planters first. Only remaining verified surplus is released for external nursery purchase.',
  },
  {
    id: 'mp-orders',
    page: 'marketplace',
    pageLabel: 'Marketplace',
    target: 'marketplace-orders',
    title: 'Circular B2B Compost Marketplace',
    body: 'Local nurseries and urban farms buy verified 25 kg or 50 kg bags directly from housing societies. Placing an order decrements SQLite inventory atomically and links back to the passport.',
  },
  // Page 4 — Impact & Compliance
  {
    id: 'im-kpis',
    page: 'impact',
    pageLabel: 'Impact',
    target: 'impact-kpis',
    title: '100-Flat Environmental Impact KPIs',
    body: 'Track monthly wet waste diverted from landfill, compost produced, CO₂e methane avoided, and energy saved compared to heated organic waste converters.',
  },
  {
    id: 'im-rebate',
    page: 'impact',
    pageLabel: 'Impact',
    target: 'impact-rebate',
    title: 'SWM Property-Tax Rebate & CSV Export',
    body: 'Automatically checks municipal diversion, segregation, and record-history rules to calculate the society’s annual tax rebate—with one-click auditable CSV download.',
  },
];

/** Compact icon version used in the top header pill. */
export function HerbieAvatar({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" className="shrink-0">
      <defs>
        <radialGradient id="hb-head-sm" cx="35%" cy="28%" r="70%">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="68%" stopColor="#E6EEEC" />
          <stop offset="100%" stopColor="#C4D3CE" />
        </radialGradient>
        <linearGradient id="hb-visor-sm" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#0F172A" />
          <stop offset="100%" stopColor="#1B332A" />
        </linearGradient>
      </defs>
      {/* Sprouting leaf antenna */}
      <path d="M32 14V8" stroke="#3C6957" strokeWidth="2.6" strokeLinecap="round" />
      <path d="M32 8C32 3.5 38 1.5 43 3C41.5 8 37 10.5 32 8Z" fill="#4B7F6A" />
      <path d="M32 9.5C29.5 6 25 5 22 6.8C23.5 10.2 27.8 11.8 32 9.5Z" fill="#78B09A" />
      {/* Ceramic rounded head */}
      <rect x="8" y="14" width="48" height="40" rx="20" fill="url(#hb-head-sm)" stroke="#4B7F6A" strokeWidth="2" />
      {/* Glossy dark-glass visor */}
      <rect x="14" y="24" width="36" height="19" rx="9.5" fill="url(#hb-visor-sm)" />
      {/* Oval glowing eyes */}
      <ellipse cx="25" cy="33.5" rx="4.2" ry="5" fill="#F59E0B" />
      <ellipse cx="39" cy="33.5" rx="4.2" ry="5" fill="#F59E0B" />
      <circle cx="23.6" cy="31.6" r="1.4" fill="#FEF3C7" />
      <circle cx="37.6" cy="31.6" r="1.4" fill="#FEF3C7" />
    </svg>
  );
}

/** Full Pixar-style animated floating robot with waving arm, swaying leaf, and blinking eyes. */
function HerbieCharacter({ eyeColor, tilting }: { eyeColor: 'amber' | 'emerald'; tilting: boolean }) {
  const glow = eyeColor === 'emerald' ? '#34D399' : '#F59E0B';
  const glint = eyeColor === 'emerald' ? '#D1FAE5' : '#FEF3C7';
  return (
    <div
      className="herbie-bob relative flex shrink-0 select-none flex-col items-center"
      style={{ transform: tilting ? 'rotate(-5deg)' : 'rotate(0deg)', transition: 'transform 320ms ease-out' }}
      aria-hidden="true"
    >
      <svg width="88" height="106" viewBox="0 0 110 132" fill="none" xmlns="http://www.w3.org/2000/svg" className="drop-shadow-[0_12px_18px_rgba(0,0,0,0.28)]">
        <defs>
          <radialGradient id="hb-shell" cx="32%" cy="24%" r="72%">
            <stop offset="0%" stopColor="#FFFFFF" />
            <stop offset="58%" stopColor="#EDF3F1" />
            <stop offset="100%" stopColor="#C3D4CE" />
          </radialGradient>
          <radialGradient id="hb-belly" cx="36%" cy="28%" r="70%">
            <stop offset="0%" stopColor="#6B9E89" />
            <stop offset="65%" stopColor="#4B7F6A" />
            <stop offset="100%" stopColor="#2F5949" />
          </radialGradient>
          <linearGradient id="hb-visor" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#0B131E" />
            <stop offset="100%" stopColor="#1B332A" />
          </linearGradient>
          <filter id="hb-eye-glow" x="-40%" y="-40%" width="180%" height="180%">
            <feGaussianBlur stdDeviation="2.2" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* Swaying sprouting leaf antenna */}
        <g className="herbie-leaf" style={{ transformOrigin: '55px 25px' }}>
          <path d="M55 25C55 20 55 17 55 14" stroke="#3C6957" strokeWidth="3.2" strokeLinecap="round" />
          <path d="M55 14C56 6.5 65 3.5 73 6C70.5 14 63 18 55 14Z" fill="#4B7F6A" />
          <path d="M55 16.5C51 11 43.5 9.5 39 12.5C41.5 18.2 48.5 20.5 55 16.5Z" fill="#7FB59F" />
          <circle cx="55" cy="14.5" r="2.2" fill="#D47B2B" />
        </g>

        {/* Rounded side ear pods */}
        <ellipse cx="17" cy="52" rx="6" ry="11" fill="#4B7F6A" />
        <ellipse cx="93" cy="52" rx="6" ry="11" fill="#4B7F6A" />

        {/* Left stubby floating arm */}
        <g className="herbie-arm-rest" style={{ transformOrigin: '24px 86px' }}>
          <ellipse cx="18" cy="95" rx="7" ry="13" transform="rotate(18 18 95)" fill="url(#hb-shell)" stroke="#B7C8C2" strokeWidth="1.2" />
        </g>

        {/* Right stubby waving / pointing arm */}
        <g className="herbie-wave" style={{ transformOrigin: '86px 84px' }}>
          <ellipse cx="95" cy="78" rx="7" ry="13" transform="rotate(-38 95 78)" fill="url(#hb-shell)" stroke="#B7C8C2" strokeWidth="1.2" />
          <circle cx="101" cy="69" r="4" fill="#4B7F6A" />
        </g>

        {/* Rounded ceramic body */}
        <ellipse cx="55" cy="98" rx="28" ry="23" fill="url(#hb-shell)" stroke="#C6D5D0" strokeWidth="1.5" />
        {/* Soft sage chest badge */}
        <ellipse cx="55" cy="98" rx="15" ry="11" fill="url(#hb-belly)" />
        <circle cx="55" cy="98" r="3.4" fill="#D7E8DF" opacity="0.9" />

        {/* Pearl-white spherical Pixar head */}
        <rect x="20" y="24" width="70" height="54" rx="27" fill="url(#hb-shell)" stroke="#C6D5D0" strokeWidth="1.5" />
        {/* Subtle specular ceramic highlight */}
        <ellipse cx="40" cy="33" rx="13" ry="4.2" transform="rotate(-8 40 33)" fill="#FFFFFF" opacity="0.88" />

        {/* Dark-glass visor */}
        <rect x="29" y="37" width="52" height="27" rx="13.5" fill="url(#hb-visor)" />
        {/* Visor reflection */}
        <path d="M35 42.5C43 39 67 39 75 42.5" stroke="#FFFFFF" strokeOpacity="0.22" strokeWidth="2.2" strokeLinecap="round" />

        {/* Blinking glowing oval eyes */}
        <g className="herbie-blink" style={{ transformOrigin: '55px 50.5px' }} filter="url(#hb-eye-glow)">
          <ellipse cx="44.5" cy="50.5" rx="6.2" ry="7.4" fill={glow} />
          <ellipse cx="65.5" cy="50.5" rx="6.2" ry="7.4" fill={glow} />
          <circle cx="42.2" cy="47.8" r="2.2" fill={glint} />
          <circle cx="63.2" cy="47.8" r="2.2" fill={glint} />
        </g>

        {/* Happy subtle cheek blushes */}
        <ellipse cx="34" cy="57.5" rx="3.2" ry="1.6" fill="#F4A261" opacity="0.28" />
        <ellipse cx="76" cy="57.5" rx="3.2" ry="1.6" fill="#F4A261" opacity="0.28" />
      </svg>
      {/* Floating ground hover shadow */}
      <span className="herbie-shadow mt-[-6px] h-2 w-12 rounded-full bg-black/25 blur-[3px]" />
    </div>
  );
}

interface HerbieTourProps {
  open: boolean;
  role: Role;
  activePage: PageId;
  onNavigate: (page: PageId) => void;
  onClose: () => void;
}

interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}

const PAD = 6;
const MARGIN = 16;
const GAP = 16;

export default function HerbieTour({ open, role, activePage, onNavigate, onClose }: HerbieTourProps) {
  const allowedPages = ROLES[role].pages;
  const steps = useMemo(
    () => ALL_TOUR_STEPS.filter((s) => allowedPages.includes(s.page)),
    [allowedPages],
  );
  const [stepIdx, setStepIdx] = useState(0);
  const [rect, setRect] = useState<Rect | null>(null);
  const [tilting, setTilting] = useState(false);
  const [popSize, setPopSize] = useState<{ w: number; h: number }>({ w: 420, h: 215 });
  const cardRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!open || !cardRef.current) return;
    const el = cardRef.current;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    if (w > 0 && h > 0) {
      setPopSize((prev) => (Math.abs(prev.w - w) > 2 || Math.abs(prev.h - h) > 2 ? { w, h } : prev));
    }
  });

  const safeIdx = Math.min(stepIdx, Math.max(0, steps.length - 1));
  const step = steps[safeIdx];

  const finish = useCallback(() => {
    try {
      localStorage.setItem('herbie_tour_done', '1');
    } catch {
      /* ignore storage errors */
    }
    setStepIdx(0);
    onClose();
  }, [onClose]);

  useEffect(() => {
    if (open) setStepIdx(0);
  }, [open, role]);

  useEffect(() => {
    if (!open || !step) return;
    setTilting(true);
    const t = window.setTimeout(() => setTilting(false), 380);
    if (activePage !== step.page) {
      onNavigate(step.page);
    }
    return () => window.clearTimeout(t);
  }, [open, step, activePage, onNavigate]);

  useEffect(() => {
    if (!open || !step) return;
    let raf = 0;
    let attempts = 0;

    const measure = () => {
      const el = document.querySelector<HTMLElement>(`[data-tour="${step.target}"]`);
      if (!el) {
        if (attempts < 28) {
          attempts++;
          raf = requestAnimationFrame(measure);
        } else {
          setRect(null);
        }
        return;
      }
      const r = el.getBoundingClientRect();
      setRect({
        top: Math.max(8, r.top - PAD),
        left: Math.max(8, r.left - PAD),
        width: Math.min(window.innerWidth - 16, r.width + PAD * 2),
        height: Math.min(window.innerHeight - 16, r.height + PAD * 2),
      });
    };

    const scrollAndMeasure = () => {
      const el = document.querySelector<HTMLElement>(`[data-tour="${step.target}"]`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
      }
      measure();
    };

    const t1 = window.setTimeout(scrollAndMeasure, 200);
    const t2 = window.setTimeout(measure, 420);
    const onResizeOrScroll = () => measure();
    window.addEventListener('resize', onResizeOrScroll);
    window.addEventListener('scroll', onResizeOrScroll, true);

    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', onResizeOrScroll);
      window.removeEventListener('scroll', onResizeOrScroll, true);
    };
  }, [open, step, activePage]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') finish();
      else if (e.key === 'ArrowRight') setStepIdx((i) => Math.min(steps.length - 1, i + 1));
      else if (e.key === 'ArrowLeft') setStepIdx((i) => Math.max(0, i - 1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, finish, steps.length]);

  if (!open || !step) return null;

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 720;

  const clipPath = rect
    ? `polygon(0% 0%, 0% 100%, ${rect.left}px 100%, ${rect.left}px ${rect.top}px, ${rect.left + rect.width}px ${rect.top}px, ${rect.left + rect.width}px ${rect.top + rect.height}px, ${rect.left}px ${rect.top + rect.height}px, ${rect.left}px 100%, 100% 100%, 100% 0%)`
    : undefined;

  // Compute placement across all 4 sides using actual measured popover height;
  // fall back to a compact fixed bottom-right dock when a target is too tall/wide.
  const popH = Math.min(popSize.h, Math.round(vh * 0.8));
  const preferredW = Math.min(430, vw - MARGIN * 2);
  let docked = false;
  let cardTop = Math.round((vh - popH) / 2);
  let cardLeft = Math.round((vw - preferredW) / 2);

  if (rect) {
    const spaceBottom = vh - (rect.top + rect.height);
    const spaceTop = rect.top;
    const spaceRight = vw - (rect.left + rect.width);
    const spaceLeft = rect.left;

    if (spaceBottom >= popH + GAP + MARGIN) {
      cardTop = rect.top + rect.height + GAP;
      cardLeft = rect.left;
    } else if (spaceTop >= popH + GAP + MARGIN) {
      cardTop = rect.top - popH - GAP;
      cardLeft = rect.left;
    } else if (spaceRight >= preferredW + GAP + MARGIN) {
      cardTop = rect.top + 8;
      cardLeft = rect.left + rect.width + GAP;
    } else if (spaceLeft >= preferredW + GAP + MARGIN) {
      cardTop = rect.top + 8;
      cardLeft = rect.left - preferredW - GAP;
    } else {
      // Tall/large target (e.g. Digital Compost Passport): pin as a compact floating bottom-right dock.
      docked = true;
    }
  }

  const clampTop = (t: number) => Math.max(MARGIN, Math.min(vh - popH - MARGIN, t));
  const clampLeft = (l: number, w: number) => Math.max(MARGIN, Math.min(vw - w - MARGIN, l));
  const popoverStyle: React.CSSProperties = docked
    ? { bottom: 20, right: 20, width: Math.min(340, vw - 32), maxWidth: 340, maxHeight: '80vh', zIndex: 9999 }
    : {
        top: clampTop(cardTop),
        left: clampLeft(cardLeft, preferredW),
        width: preferredW,
        maxHeight: '80vh',
        zIndex: 9999,
      };

  const isFirst = safeIdx === 0;
  const isLast = safeIdx === steps.length - 1;
  const eyeColor: 'amber' | 'emerald' = safeIdx % 2 === 0 ? 'amber' : 'emerald';

  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label="H.E.R.B.I.E. guided walkthrough">
      <style>{HERBIE_CSS}</style>

      {/* Opaque black-blur backdrop with crisp spotlight cutout */}
      <div
        onClick={finish}
        style={clipPath ? { clipPath } : undefined}
        className="fixed inset-0 z-50 bg-black/[0.78] backdrop-blur-md transition-all duration-300"
      />

      {/* Crisp glowing ring around the sharp highlighted element */}
      {rect && (
        <div
          aria-hidden="true"
          style={{ top: rect.top, left: rect.left, width: rect.width, height: rect.height }}
          className="pointer-events-none fixed z-[60] rounded-[16px] ring-2 ring-[#4B7F6A] shadow-[0_0_0_4px_rgba(75,127,106,0.28),0_25px_55px_-12px_rgba(0,0,0,0.55)] transition-all duration-300"
        />
      )}

      {/* Floating Pixar-style H.E.R.B.I.E. + compact clamped speech-bubble card */}
      <div
        ref={cardRef}
        style={popoverStyle}
        className={`ciq-pop fixed flex ${docked ? 'flex-col items-end gap-1.5' : 'items-end gap-2'} transition-all duration-300`}
      >
        <div className={docked ? 'hidden sm:flex items-center gap-2 pr-1' : 'hidden sm:block'}>
          {docked ? <HerbieAvatar size={36} /> : <HerbieCharacter eyeColor={eyeColor} tilting={tilting} />}
        </div>

        <div className="relative flex max-h-[80vh] w-full min-w-0 flex-1 flex-col overflow-hidden rounded-[16px] border border-hairline bg-card p-4 shadow-overlay">
          {/* Speech bubble tail pointing left toward H.E.R.B.I.E. */}
          {!docked && (
            <span
              aria-hidden="true"
              className="hidden sm:block absolute -left-2 bottom-8 h-4 w-4 rotate-45 border-b border-l border-hairline bg-card"
            />
          )}

          {/* Compact header */}
          <div className="shrink-0 flex items-start justify-between gap-2">
            <div className="min-w-0">
              <span className="num inline-flex items-center gap-1 rounded-full bg-sage-wash px-2 py-0.5 text-[10.5px] font-semibold text-sage-deep">
                H.E.R.B.I.E. · {safeIdx + 1}/{steps.length}
                <span className="text-muted">· {step.pageLabel}</span>
              </span>
              <h3 className="mt-1.5 text-[14.5px] font-semibold leading-snug text-ink">{step.title}</h3>
            </div>
            <button
              type="button"
              onClick={finish}
              aria-label="Skip guided tour"
              className="-mr-1 -mt-1 shrink-0 rounded-full p-1 text-muted-light hover:bg-well hover:text-ink"
            >
              <X size={14} />
            </button>
          </div>

          {/* Scrollable explanation body so footer buttons never clip */}
          <div className="min-h-0 flex-1 overflow-y-auto pr-0.5">
            <p className="mt-2 text-[12.5px] leading-relaxed text-muted">{step.body}</p>
          </div>

          {/* Pinned progress bar + guaranteed visible action bar */}
          <div className="mt-3 shrink-0">
            <div className="h-1 w-full overflow-hidden rounded-full bg-well" aria-hidden="true">
              <div
                className="h-full rounded-full bg-[#4B7F6A] transition-all duration-300"
                style={{ width: `${Math.round(((safeIdx + 1) / steps.length) * 100)}%` }}
              />
            </div>

            <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-hairline pt-2.5">
              <button
                type="button"
                onClick={finish}
                className="rounded-control px-2 py-1 text-[11.5px] font-semibold text-muted hover:bg-well hover:text-ink"
              >
                Skip Demo
              </button>

              <div className="flex items-center gap-1.5">
                {!isFirst && (
                  <button
                    type="button"
                    onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
                    className="inline-flex items-center gap-1 rounded-control border border-hairline bg-card px-2.5 py-1 text-[11.5px] font-medium text-ink hover:bg-canvas"
                  >
                    <ArrowLeft size={12} />
                    Back
                  </button>
                )}
                {isLast ? (
                  <button
                    type="button"
                    onClick={finish}
                    className="inline-flex items-center gap-1 rounded-control bg-ink px-3 py-1 text-[11.5px] font-semibold text-white hover:bg-ink-hover"
                  >
                    <Check size={12} />
                    Finish
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setStepIdx((i) => Math.min(steps.length - 1, i + 1))}
                    className="inline-flex items-center gap-1 rounded-control bg-ink px-3 py-1 text-[11.5px] font-semibold text-white hover:bg-ink-hover"
                  >
                    Next
                    <ArrowRight size={12} />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

const HERBIE_CSS = `
@keyframes herbie-bob {
  0%, 100% { transform: translateY(0px); }
  50% { transform: translateY(-7px); }
}
@keyframes herbie-shadow-pulse {
  0%, 100% { transform: scaleX(1); opacity: 0.45; }
  50% { transform: scaleX(0.82); opacity: 0.28; }
}
@keyframes herbie-leaf-sway {
  0%, 100% { transform: rotate(-4deg); }
  50% { transform: rotate(7deg); }
}
@keyframes herbie-wave {
  0%, 100% { transform: rotate(0deg); }
  25% { transform: rotate(-16deg); }
  50% { transform: rotate(8deg); }
  75% { transform: rotate(-12deg); }
}
@keyframes herbie-blink {
  0%, 44%, 48%, 92%, 96%, 100% { transform: scaleY(1); }
  46%, 94% { transform: scaleY(0.12); }
}
.herbie-bob { animation: herbie-bob 3.1s ease-in-out infinite; }
.herbie-shadow { animation: herbie-shadow-pulse 3.1s ease-in-out infinite; }
.herbie-leaf { animation: herbie-leaf-sway 2.8s ease-in-out infinite; }
.herbie-wave { animation: herbie-wave 2.4s ease-in-out infinite; }
.herbie-blink { animation: herbie-blink 4.6s ease-in-out infinite; }
@media (prefers-reduced-motion: reduce) {
  .herbie-bob, .herbie-shadow, .herbie-leaf, .herbie-wave, .herbie-blink { animation: none; }
}
`;
