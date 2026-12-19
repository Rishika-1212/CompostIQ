import { useId, useMemo, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { useElementWidth } from '../hooks';
import { formatClock, formatNumber } from '../format';
import type { CurvePoint, MonthlyImpact, TelemetryPoint } from '../types';

// Chart tokens (match tailwind.config.js)
const C = {
  ink: '#1B332A',
  terracotta: '#D47B2B',
  terracottaDeep: '#A65A17',
  sage: '#4B7F6A',
  sageDeep: '#3C6957',
  sageFill: '#D7E8DF',
  sageBand: '#EEF5F1',
  ghost: '#DCE2DA',
  grid: '#ECEFEA',
  axis: '#7A877F',
};

const MONO = '"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, monospace';

const scale = (d0: number, d1: number, r0: number, r1: number) => (v: number) => r0 + ((v - d0) / (d1 - d0 || 1)) * (r1 - r0);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const pathOf = (pts: [number, number][]) => pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join('');

function nearestIndex(xs: number[], px: number): number {
  let best = 0;
  let bestDist = Infinity;
  xs.forEach((x, i) => {
    const d = Math.abs(x - px);
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  });
  return best;
}

function stepKeys(e: KeyboardEvent, current: number | null, count: number, set: (i: number | null) => void) {
  if (!count) return;
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    e.preventDefault();
    const base = current ?? count - 1;
    set(clamp(base + (e.key === 'ArrowRight' ? 1 : -1), 0, count - 1));
  } else if (e.key === 'Home') {
    e.preventDefault();
    set(0);
  } else if (e.key === 'End') {
    e.preventDefault();
    set(count - 1);
  } else if (e.key === 'Escape') {
    set(null);
  }
}

function ChartTooltip({ x, y, containerWidth, children }: { x: number; y: number; containerWidth: number; children: ReactNode }) {
  const width = 168;
  const left = x + 14 + width > containerWidth ? x - 14 - width : x + 14;
  return (
    <div
      className="pointer-events-none absolute z-10 rounded-control border border-hairline bg-card px-3 py-2 shadow-menu"
      style={{ left: Math.max(0, left), top: y, width }}
    >
      {children}
    </div>
  );
}

function TipRow({ color, value, label }: { color: string; value: string; label: string }) {
  return (
    <div className="mt-1 flex items-center gap-2">
      <span aria-hidden className="h-0.5 w-3 rounded-full" style={{ background: color }} />
      <span className="num text-[13px] font-medium text-ink">{value}</span>
      <span className="text-2xs text-muted">{label}</span>
    </div>
  );
}

// ── 24-hour telemetry: two stacked single-axis plots, one crosshair ──

export function TelemetryChart({ data }: { data: TelemetryPoint[] }) {
  const [ref, measured] = useElementWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const width = Math.max(measured, 300);

  const M = { l: 30, r: 54 };
  const rowH = 96;
  const top1 = 24;
  const top2 = top1 + rowH + 46;
  const H = top2 + rowH + 30;
  const x0 = M.l;
  const x1 = width - M.r;

  const geo = useMemo(() => {
    const times = data.map((d) => Date.parse(d.t));
    const tx = scale(times[0] ?? 0, times[times.length - 1] ?? 1, x0, x1);
    const yT = scale(35, 65, top1 + rowH, top1);
    const yM = scale(35, 65, top2 + rowH, top2);
    const xs = times.map(tx);
    const tempPts = data.map((d, i) => [xs[i], yT(clamp(d.temperatureC, 35, 65))] as [number, number]);
    const moistPts = data.map((d, i) => [xs[i], yM(clamp(d.moisturePct, 35, 65))] as [number, number]);
    const every = width < 520 ? 6 : 3;
    const ticks = data
      .map((d, i) => ({ d, i, date: new Date(d.t) }))
      .filter(({ date }) => date.getMinutes() === 0 && date.getHours() % every === 0);
    return { xs, yT, yM, tempPts, moistPts, ticks };
  }, [data, x0, x1, top2, width]);

  if (!data.length) return null;

  const last = data[data.length - 1];
  const hovered = hover !== null ? data[hover] : null;
  const yTicks = [35, 45, 55, 65];

  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - rect.left;
    if (px < x0 - 8 || px > x1 + 8) return setHover(null);
    setHover(nearestIndex(geo.xs, px));
  };

  const hourly = data.filter((d) => new Date(d.t).getMinutes() === 0);

  return (
    <div>
      <div
        ref={ref}
        className="relative rounded-control outline-offset-4"
        tabIndex={0}
        role="group"
        aria-label={`Temperature and moisture over the last 24 hours. Latest reading ${last.temperatureC.toFixed(1)} degrees and ${last.moisturePct.toFixed(0)} percent moisture. Use arrow keys to step through readings.`}
        onKeyDown={(e) => stepKeys(e, hover, data.length, setHover)}
        onBlur={() => setHover(null)}
      >
        <svg width={width} height={H} onPointerMove={onMove} onPointerLeave={() => setHover(null)} className="block touch-pan-y select-none">
          {/* Temperature */}
          <text x={0} y={12} fontSize={12} fontWeight={600} fill={C.ink}>
            Temperature
            <tspan fill={C.axis} fontWeight={400}> °C</tspan>
          </text>
          {yTicks.map((v) => (
            <g key={`t${v}`}>
              <line x1={x0} x2={x1} y1={geo.yT(v)} y2={geo.yT(v)} stroke={C.grid} />
              <text x={x0 - 8} y={geo.yT(v) + 3.5} fontSize={10} fill={C.axis} textAnchor="end" fontFamily={MONO}>
                {v}
              </text>
            </g>
          ))}
          <line x1={x0} x2={x1} y1={geo.yT(55)} y2={geo.yT(55)} stroke={C.terracotta} strokeDasharray="4 3" strokeWidth={1} />
          <text x={x0 + 6} y={geo.yT(55) - 5} fontSize={10} fill={C.terracottaDeep}>
            55 °C sanitizing threshold
          </text>
          <path d={pathOf(geo.tempPts)} fill="none" stroke={C.terracotta} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          <text x={x1 + 8} y={geo.tempPts[geo.tempPts.length - 1][1] + 4} fontSize={11} fill={C.ink} fontFamily={MONO} fontWeight={500}>
            {last.temperatureC.toFixed(1)}°
          </text>

          {/* Moisture */}
          <text x={0} y={top2 - 12} fontSize={12} fontWeight={600} fill={C.ink}>
            Moisture
            <tspan fill={C.axis} fontWeight={400}> %</tspan>
          </text>
          <rect x={x0} width={x1 - x0} y={geo.yM(55)} height={geo.yM(45) - geo.yM(55)} fill={C.sageBand} />
          {yTicks.map((v) => (
            <g key={`m${v}`}>
              <line x1={x0} x2={x1} y1={geo.yM(v)} y2={geo.yM(v)} stroke={C.grid} />
              <text x={x0 - 8} y={geo.yM(v) + 3.5} fontSize={10} fill={C.axis} textAnchor="end" fontFamily={MONO}>
                {v}
              </text>
            </g>
          ))}
          <text x={x0 + 6} y={geo.yM(55) - 5} fontSize={10} fill={C.sageDeep}>
            Target band 45–55%
          </text>
          <path d={pathOf(geo.moistPts)} fill="none" stroke={C.ink} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          <text x={x1 + 8} y={geo.moistPts[geo.moistPts.length - 1][1] + 4} fontSize={11} fill={C.ink} fontFamily={MONO} fontWeight={500}>
            {last.moisturePct.toFixed(0)}%
          </text>

          {/* Shared time axis */}
          {geo.ticks.map(({ i, d }) => (
            <text key={d.t} x={geo.xs[i]} y={H - 6} fontSize={10} fill={C.axis} textAnchor="middle" fontFamily={MONO}>
              {formatClock(d.t)}
            </text>
          ))}

          {hover !== null && (
            <g pointerEvents="none">
              <line x1={geo.xs[hover]} x2={geo.xs[hover]} y1={top1 - 4} y2={top2 + rowH} stroke={C.ink} strokeOpacity={0.35} />
              <circle cx={geo.tempPts[hover][0]} cy={geo.tempPts[hover][1]} r={4} fill={C.terracotta} stroke="#fff" strokeWidth={2} />
              <circle cx={geo.moistPts[hover][0]} cy={geo.moistPts[hover][1]} r={4} fill={C.ink} stroke="#fff" strokeWidth={2} />
            </g>
          )}
        </svg>

        {hovered && hover !== null && (
          <ChartTooltip x={geo.xs[hover]} y={top1} containerWidth={width}>
            <p className="num text-2xs text-muted">{formatClock(hovered.t)}</p>
            <TipRow color={C.terracotta} value={`${hovered.temperatureC.toFixed(1)}°C`} label="temperature" />
            <TipRow color={C.ink} value={`${hovered.moisturePct.toFixed(0)}%`} label="moisture" />
          </ChartTooltip>
        )}
      </div>

      <details className="mt-3 text-[13px] text-muted">
        <summary className="w-fit rounded px-1 font-medium text-ink hover:text-sage-deep">Show hourly readings as a table</summary>
        <div className="mt-3 max-h-64 overflow-auto rounded-control border border-hairline">
          <table className="w-full text-left text-[13px]">
            <thead className="sticky top-0 bg-canvas text-2xs text-muted">
              <tr>
                <th className="px-3 py-2 font-medium">Time</th>
                <th className="px-3 py-2 text-right font-medium">Temperature</th>
                <th className="px-3 py-2 text-right font-medium">Moisture</th>
              </tr>
            </thead>
            <tbody className="num">
              {hourly.map((d) => (
                <tr key={d.t} className="border-t border-hairline text-ink">
                  <td className="px-3 py-1.5">{formatClock(d.t)}</td>
                  <td className="px-3 py-1.5 text-right">{d.temperatureC.toFixed(1)}°C</td>
                  <td className="px-3 py-1.5 text-right">{d.moisturePct.toFixed(0)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

// ── Sanitization curve for a passport ────────────────────────

export function SanitizationChart({ data, threshold, hoursAbove, height = 190 }: { data: CurvePoint[]; threshold: number; hoursAbove: number; height?: number }) {
  const [ref, measured] = useElementWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const width = Math.max(measured, 260);
  const M = { l: 28, r: 10, t: 22, b: 24 };
  const x0 = M.l;
  const x1 = width - M.r;
  const yTop = M.t;
  const yBottom = height - M.b;
  const maxHour = data[data.length - 1]?.hour ?? 336;

  const geo = useMemo(() => {
    const x = scale(0, maxHour, x0, x1);
    const y = scale(25, 70, yBottom, yTop);
    const pts = data.map((d) => [x(d.hour), y(clamp(d.tempC, 25, 70))] as [number, number]);
    const thY = y(threshold);
    const above = data.map((d, i) => ({ d, i })).filter(({ d }) => d.tempC >= threshold);
    const firstAbove = above[0]?.i ?? 0;
    const lastAbove = above[above.length - 1]?.i ?? 0;
    const peak = data.reduce((m, d) => Math.max(m, d.tempC), 0);
    const area = pts.length ? `M${pts[0][0]},${thY}${pts.map(([px, py]) => `L${px},${py}`).join('')}L${pts[pts.length - 1][0]},${thY}Z` : '';
    return { x, y, pts, thY, firstAbove, lastAbove, peak, area, xs: pts.map((p) => p[0]) };
  }, [data, maxHour, threshold, x0, x1, yBottom, yTop]);

  const clipId = `above-${useId().replace(/:/g, '')}`;
  if (!data.length) return null;

  const labelX = clamp((geo.pts[geo.firstAbove][0] + geo.pts[geo.lastAbove][0]) / 2, x0 + 70, x1 - 70);
  const dayStep = width < 420 ? 7 : 2;
  const days = Array.from({ length: Math.floor(maxHour / 24 / dayStep) + 1 }, (_, i) => i * dayStep);
  const hovered = hover !== null ? data[hover] : null;

  return (
    <div
      ref={ref}
      className="relative rounded-control outline-offset-4"
      tabIndex={0}
      role="group"
      aria-label={`Batch temperature over ${Math.round(maxHour / 24)} days. Held at or above ${threshold} degrees for ${hoursAbove} hours, peak ${geo.peak.toFixed(1)} degrees.`}
      onKeyDown={(e) => stepKeys(e, hover, data.length, setHover)}
      onBlur={() => setHover(null)}
    >
      <svg
        width={width}
        height={height}
        className="block touch-pan-y select-none"
        onPointerMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          setHover(nearestIndex(geo.xs, e.clientX - rect.left));
        }}
        onPointerLeave={() => setHover(null)}
      >
        <defs>
          <clipPath id={clipId}>
            <rect x={x0} y={yTop - 10} width={x1 - x0} height={geo.thY - yTop + 10} />
          </clipPath>
        </defs>
        {[30, 40, 50, 60, 70].map((v) => (
          <g key={v}>
            <line x1={x0} x2={x1} y1={geo.y(v)} y2={geo.y(v)} stroke={C.grid} />
            <text x={x0 - 6} y={geo.y(v) + 3.5} fontSize={10} fill={C.axis} textAnchor="end" fontFamily={MONO}>
              {v}
            </text>
          </g>
        ))}
        <path d={geo.area} fill={C.sageFill} clipPath={`url(#${clipId})`} />
        <line x1={x0} x2={x1} y1={geo.thY} y2={geo.thY} stroke={C.terracotta} strokeDasharray="4 3" />
        <path d={pathOf(geo.pts)} fill="none" stroke={C.terracotta} strokeWidth={2} strokeLinejoin="round" />
        <text x={labelX} y={geo.y(geo.peak) - 8} fontSize={11} fontWeight={600} fill={C.sageDeep} textAnchor="middle">
          {hoursAbove} h at {threshold} °C or above
        </text>
        <text x={x1} y={geo.thY + 13} fontSize={10} fill={C.terracottaDeep} textAnchor="end">
          {threshold} °C
        </text>
        {days.map((d) => (
          <text key={d} x={geo.x(d * 24)} y={height - 6} fontSize={10} fill={C.axis} textAnchor={d === 0 ? 'start' : 'middle'} fontFamily={MONO}>
            {d === 0 ? 'Day 0' : `${d}`}
          </text>
        ))}
        {hover !== null && (
          <g pointerEvents="none">
            <line x1={geo.xs[hover]} x2={geo.xs[hover]} y1={yTop} y2={yBottom} stroke={C.ink} strokeOpacity={0.35} />
            <circle cx={geo.pts[hover][0]} cy={geo.pts[hover][1]} r={4} fill={C.terracotta} stroke="#fff" strokeWidth={2} />
          </g>
        )}
      </svg>
      {hovered && hover !== null && (
        <ChartTooltip x={geo.xs[hover]} y={4} containerWidth={width}>
          <p className="num text-2xs text-muted">
            Day {Math.floor(hovered.hour / 24)}, hour {hovered.hour % 24}
          </p>
          <TipRow color={C.terracotta} value={`${hovered.tempC.toFixed(1)}°C`} label={hovered.tempC >= threshold ? 'sanitizing' : 'below 55 °C'} />
        </ChartTooltip>
      )}
    </div>
  );
}

// ── Monthly diversion bars (generated vs diverted, one kg axis) ──

function topRounded(x: number, y: number, w: number, h: number, r = 4): string {
  const rr = Math.min(r, w / 2, h);
  if (h <= 0) return '';
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
}

export function DiversionBars({ data }: { data: MonthlyImpact[] }) {
  const [ref, measured] = useElementWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const width = Math.max(measured, 280);
  const H = 220;
  const M = { l: 42, r: 8, t: 22, b: 34 };
  const x0 = M.l;
  const x1 = width - M.r;
  const yBottom = H - M.b;
  const max = Math.max(...data.map((d) => d.generatedKg), 1);
  const yMax = Math.ceil(max / 500) * 500;
  const y = scale(0, yMax, yBottom, M.t);
  const band = (x1 - x0) / Math.max(data.length, 1);
  const outerW = Math.min(46, band * 0.6);
  const innerW = outerW * 0.5;
  const ticks = Array.from({ length: yMax / 500 + 1 }, (_, i) => i * 500);
  const lastIdx = data.length - 1;
  const hovered = hover !== null ? data[hover] : null;

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-2xs text-muted">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="h-2.5 w-2.5 rounded-[3px]" style={{ background: C.ghost }} />
          Wet waste generated
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="h-2.5 w-2.5 rounded-[3px]" style={{ background: C.sage }} />
          Composted on-site
        </span>
      </div>
      <div
        ref={ref}
        className="relative rounded-control outline-offset-4"
        tabIndex={0}
        role="group"
        aria-label="Monthly wet waste generated and composted on-site. Use arrow keys to read each month."
        onKeyDown={(e) => stepKeys(e, hover, data.length, setHover)}
        onBlur={() => setHover(null)}
      >
        <svg width={width} height={H} className="block select-none" onPointerLeave={() => setHover(null)}>
          {ticks.map((v) => (
            <g key={v}>
              <line x1={x0} x2={x1} y1={y(v)} y2={y(v)} stroke={v === 0 ? '#D3DAD2' : C.grid} />
              <text x={x0 - 8} y={y(v) + 3.5} fontSize={10} fill={C.axis} textAnchor="end" fontFamily={MONO}>
                {formatNumber(v)}
              </text>
            </g>
          ))}
          {data.map((d, i) => {
            const cx = x0 + band * i + band / 2;
            const gH = yBottom - y(d.generatedKg);
            const dH = yBottom - y(d.divertedKg);
            const active = hover === i;
            const rate = (d.divertedKg / d.generatedKg) * 100;
            return (
              <g key={d.month} onPointerEnter={() => setHover(i)}>
                <rect x={cx - band / 2} y={M.t} width={band} height={yBottom - M.t} fill="transparent" />
                <path d={topRounded(cx - outerW / 2, y(d.generatedKg), outerW, gH)} fill={C.ghost} opacity={active ? 1 : 0.9} />
                <path d={topRounded(cx - innerW / 2, y(d.divertedKg), innerW, dH)} fill={active ? C.sageDeep : C.sage} />
                {i === lastIdx && (
                  <text x={cx} y={y(d.generatedKg) - 6} fontSize={11} fontWeight={600} fill={C.ink} textAnchor="middle" fontFamily={MONO}>
                    {rate.toFixed(1)}%
                  </text>
                )}
                <text x={cx} y={H - 18} fontSize={11} fill={active ? C.ink : C.axis} textAnchor="middle">
                  {d.label}
                </text>
                {d.partial && (
                  <text x={cx} y={H - 5} fontSize={9.5} fill={C.axis} textAnchor="middle">
                    to date
                  </text>
                )}
              </g>
            );
          })}
        </svg>
        {hovered && hover !== null && (
          <ChartTooltip x={x0 + band * hover + band / 2} y={M.t} containerWidth={width}>
            <p className="text-2xs text-muted">
              {hovered.label} {hovered.month.slice(0, 4)}
              {hovered.partial ? ', to date' : ''}
            </p>
            <TipRow color={C.ghost} value={`${formatNumber(hovered.generatedKg)} kg`} label="generated" />
            <TipRow color={C.sage} value={`${formatNumber(hovered.divertedKg)} kg`} label="composted" />
            <p className="mt-1.5 border-t border-hairline pt-1.5 text-2xs text-muted">
              <span className="num font-medium text-ink">{((hovered.divertedKg / hovered.generatedKg) * 100).toFixed(1)}%</span> kept out of landfill
            </p>
          </ChartTooltip>
        )}
      </div>
    </div>
  );
}
