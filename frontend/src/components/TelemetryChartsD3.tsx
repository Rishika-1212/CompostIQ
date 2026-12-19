"use client";

/**
 * TelemetryChartsD3 — CompostIQ thermal / moisture telemetry, drawn with D3 v7.
 *
 *  • Calibrated gauge strip for the live DS18B20 and capacitive-moisture readings.
 *  • Real-time curves: temperature (terracotta) with a dashed 55 °C sanitization line, and
 *    moisture (sage) with the shaded 45–55 % optimal band. °C and % are different units, so
 *    the two curves sit in stacked lanes with their own y-scales but share one time axis and
 *    one crosshair — no dual-axis chart, and the 55 °C line can't be misread against the
 *    55 % band edge.
 *  • Hover (or focus + ←/→, Shift for ×10, Home/End, Esc) for exact timestamp, °C and %.
 *
 * D3 owns everything inside the two <svg>s; React only supplies data and size. The DOM is
 * updated in place on every new reading, so the crosshair survives a live stream.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import * as d3 from "d3";

/* ───────────────────────────── Public types ───────────────────────────── */

export interface TelemetryPoint {
  /** Epoch ms (epoch seconds are auto-detected), ISO string, or Date. */
  timestamp: number | string | Date;
  temp_c: number;
  moisture_pct: number;
}

export interface TelemetryChartsD3Props {
  history: TelemetryPoint[];
  currentTemp: number;
  currentMoisture: number;
  /** Height in px of the curve area (both lanes + time axis). Default 300. */
  height?: number;
  className?: string;
}

/* ───────────────────────────── Design tokens ───────────────────────────── */

const C = {
  temp: "#D47B2B",
  moist: "#4B7F6A",
  ink: "#1F2937",
  muted: "#6B7280",
  grid: "#EDEFF2",
  axis: "#D1D5DB",
  track: "#EEF0F2",
  ref: "#6B7280",
  cross: "#94A3B8",
} as const;

const SANITIZE_C = 55;
const OPT_LO = 45;
const OPT_HI = 55;

const f1 = d3.format(".1f");
const fmtStamp = d3.timeFormat("%d %b %Y · %H:%M:%S");
const fmtClock = d3.timeFormat("%H:%M:%S");
const fmtVal = (v: number, unit: string, tight = false) =>
  Number.isFinite(v) ? `${f1(v)}${tight ? "" : " "}${unit}` : "—";

interface Status {
  glyph: string;
  text: string;
}

function tempStatus(t: number): Status {
  if (!Number.isFinite(t)) return { glyph: "–", text: "No reading" };
  if (t >= 70) return { glyph: "!", text: "Overheating — aerate" };
  if (t >= SANITIZE_C) return { glyph: "✓", text: "Sanitizing ≥ 55 °C" };
  if (t >= 40) return { glyph: "↑", text: "Thermophilic" };
  return { glyph: "·", text: "Mesophilic" };
}

function moistStatus(m: number): Status {
  if (!Number.isFinite(m)) return { glyph: "–", text: "No reading" };
  if (m < 40) return { glyph: "↓", text: "Too dry" };
  if (m < OPT_LO) return { glyph: "↓", text: "Slightly dry" };
  if (m <= OPT_HI) return { glyph: "✓", text: "Optimal 45–55%" };
  if (m <= 60) return { glyph: "↑", text: "Slightly wet" };
  return { glyph: "↑", text: "Too wet" };
}

/* ───────────────────────────── Data prep ───────────────────────────── */

interface Reading {
  t: Date;
  temp: number;
  moist: number;
}

function toDate(ts: TelemetryPoint["timestamp"]): Date {
  if (ts instanceof Date) return ts;
  if (typeof ts === "number") return new Date(ts < 1e11 ? ts * 1000 : ts);
  const n = Number(ts);
  return ts.trim() !== "" && Number.isFinite(n) ? toDate(n) : new Date(ts);
}

const finite = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : NaN);

/**
 * `readings` — valid, time-sorted samples (used for hover and scales).
 * `drawn` — the same, plus NaN markers wherever the feed went silent for more than 4× the
 * median sample interval, so an offline ESP32 shows as a break instead of a straight line.
 */
function prepare(history: TelemetryPoint[]) {
  const readings: Reading[] = history
    .map((p) => ({ t: toDate(p.timestamp), temp: finite(p.temp_c), moist: finite(p.moisture_pct) }))
    .filter((r) => Number.isFinite(r.t.getTime()));
  for (let i = 1; i < readings.length; i++) {
    if (readings[i].t < readings[i - 1].t) {
      readings.sort((a, b) => +a.t - +b.t);
      break;
    }
  }
  const drawn: Reading[] = [];
  const steps = d3.pairs(readings, (a, b) => +b.t - +a.t);
  const limit = Math.max(4 * (d3.median(steps) ?? 0), 1000);
  readings.forEach((r, i) => {
    if (i > 0 && +r.t - +readings[i - 1].t > limit) drawn.push({ t: r.t, temp: NaN, moist: NaN });
    drawn.push(r);
  });
  return { readings, drawn };
}

function lastFinite(readings: Reading[], acc: (r: Reading) => number): Reading | undefined {
  for (let i = readings.length - 1; i >= 0; i--) if (Number.isFinite(acc(readings[i]))) return readings[i];
  return undefined;
}

function spanText(ms: number) {
  if (ms < 60e3) return `${Math.max(1, Math.round(ms / 1000))} s`;
  if (ms < 120 * 60e3) return `${Math.round(ms / 60e3)} min`;
  const h = ms / 3600e3;
  return h < 48 ? `${h < 10 ? h.toFixed(1) : Math.round(h)} h` : `${Math.round(h / 24)} d`;
}

/* ───────────────────────────── D3 helpers ───────────────────────────── */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Sel = d3.Selection<any, any, any, any>;

/** Select-or-create one direct child, so real-time updates mutate the DOM instead of rebuilding it. */
const one = (parent: Sel, tag: string, cls: string): Sel =>
  parent.selectAll(`:scope > ${tag}.${cls}`).data([0]).join(tag).attr("class", cls);

/* ───────────────────────────── Gauge strip ───────────────────────────── */

interface Gauge {
  key: "temp" | "moist";
  label: string;
  sensor: string;
  value: number;
  unit: string;
  domain: [number, number];
  color: string;
  zone: [number, number];
  zoneOpacity: number;
  labelStep: number;
  emphasise: number[];
  status: Status;
}

const GAUGE_H = 66;
const VALUE_W = 100;

function drawGauges(svgEl: SVGSVGElement, width: number, gauges: Gauge[]) {
  const twoCol = width >= 600;
  const gap = twoCol ? 36 : 16;
  const gw = twoCol ? (width - gap) / 2 : width;
  const total = twoCol ? GAUGE_H : GAUGE_H * 2 + gap;
  const svg = d3.select(svgEl).attr("width", width).attr("height", total).attr("viewBox", `0 0 ${width} ${total}`);
  // One shared, named transition keeps value, bar and marker in step. Referencing
  // d3.transition explicitly also stops bundlers (d3 is "sideEffects": false) from
  // tree-shaking d3-transition, which would leave selection.transition undefined.
  const tr = d3.transition("ciq-gauge").duration(500).ease(d3.easeCubicOut);

  for (const [i, d] of gauges.entries()) {
    const g = one(svg, "g", `gauge-${d.key}`).attr(
      "transform",
      twoCol ? `translate(${i * (gw + gap)},0)` : `translate(0,${i * (GAUGE_H + gap)})`,
    );
    const ok = Number.isFinite(d.value);
    const x0 = VALUE_W;
    const x1 = gw - 10;
    const x = d3.scaleLinear().domain(d.domain).range([x0, x1]).clamp(true);
    const trackY = 30;
    const trackH = 8;

    const label = one(g, "text", "label").attr("x", 0).attr("y", 13).attr("font-size", 12).attr("font-weight", 600).attr("fill", C.ink);
    label.text(d.label).append("tspan").attr("fill", C.muted).attr("font-weight", 500).attr("font-size", 11).text(`  ${d.sensor}`);

    one(g, "text", "status")
      .attr("x", gw)
      .attr("y", 13)
      .attr("text-anchor", "end")
      .attr("font-size", 11.5)
      .attr("font-weight", 500)
      .attr("fill", C.ink)
      .text(`${d.status.glyph}  ${d.status.text}`);

    // Live value (tweened)
    const val = one(g, "text", "value").attr("x", 0).attr("y", 50).attr("fill", C.ink);
    const num = one(val, "tspan", "num").attr("font-size", 24).attr("font-weight", 600);
    one(val, "tspan", "unit").attr("dx", 3).attr("font-size", 12).attr("font-weight", 500).attr("fill", C.muted).text(d.unit);
    const prev = Number(num.attr("data-v"));
    num.attr("data-v", ok ? d.value : null);
    if (ok && Number.isFinite(prev) && prev !== d.value) {
      num
        .transition(tr)
        .tween("text", function (this: SVGTSpanElement) {
          const interp = d3.interpolateNumber(prev, d.value);
          return (t: number) => {
            this.textContent = f1(interp(t));
          };
        });
    } else {
      num.interrupt("ciq-gauge").text(ok ? f1(d.value) : "—");
    }

    // Track, target zone, value bar, marker
    one(g, "rect", "track").attr("x", x0).attr("y", trackY).attr("width", x1 - x0).attr("height", trackH).attr("rx", 2).attr("fill", C.track);
    one(g, "rect", "zone")
      .attr("x", x(d.zone[0]))
      .attr("y", trackY)
      .attr("width", x(d.zone[1]) - x(d.zone[0]))
      .attr("height", trackH)
      .attr("rx", 2)
      .attr("fill", d.color)
      .attr("fill-opacity", d.zoneOpacity);
    one(g, "rect", "bar")
      .attr("x", x0)
      .attr("y", trackY + 2)
      .attr("height", trackH - 4)
      .attr("rx", 2)
      .attr("fill", d.color)
      .style("display", ok ? "" : "none")
      .transition(tr)
      .attr("width", ok ? Math.max(0, x(d.value) - x0) : 0);
    one(g, "line", "marker")
      .attr("y1", trackY - 5)
      .attr("y2", trackY + trackH + 5)
      .attr("stroke", C.ink)
      .attr("stroke-width", 2)
      .attr("stroke-linecap", "round")
      .style("display", ok ? "" : "none")
      .transition(tr)
      .attr("x1", ok ? x(d.value) : x0)
      .attr("x2", ok ? x(d.value) : x0);

    // Ruler: minor every 5, major every 10, numbered every `labelStep`
    const ticks = d3.range(d.domain[0], d.domain[1] + 0.001, 5);
    one(g, "g", "ruler")
      .selectAll("g.t")
      .data(ticks, (v) => String(v))
      .join((enter: Sel) => {
        const t = enter.append("g").attr("class", "t");
        t.append("line");
        t.append("text");
        return t;
      })
      .attr("transform", (v: number) => `translate(${x(v)},${trackY + trackH + 3})`)
      .call((t: Sel) =>
        t
          .select("line")
          .attr("y2", (v: number) => (d.emphasise.includes(v) ? 8 : v % 10 === 0 ? 6 : 3))
          .attr("stroke", (v: number) => (d.emphasise.includes(v) ? C.ink : C.axis))
          .attr("stroke-width", (v: number) => (d.emphasise.includes(v) ? 1.5 : 1)),
      )
      .call((t: Sel) =>
        t
          .select("text")
          .attr("y", 18)
          .attr("text-anchor", "middle")
          .attr("font-size", 10)
          .attr("fill", C.muted)
          .text((v: number) => (v % d.labelStep === 0 ? v : "")),
      );
  }
}

/* ───────────────────────────── Curves ───────────────────────────── */

interface Lane {
  key: "temp" | "moist";
  title: string;
  unit: string;
  color: string;
  top: number;
  h: number;
  y: d3.ScaleLinear<number, number>;
  acc: (r: Reading) => number;
}

interface DrawArgs {
  svgEl: SVGSVGElement;
  tipEl: HTMLDivElement;
  width: number;
  height: number;
  readings: Reading[];
  drawn: Reading[];
  hover: { current: number | null };
}

function drawCurves({ svgEl, tipEl, width, height, readings, drawn, hover: hoverX }: DrawArgs) {
  const m = { top: 22, right: 64, bottom: 26, left: 40 };
  const laneGap = 38;
  const iw = Math.max(40, width - m.left - m.right);
  const plotH = Math.max(120, height - m.top - m.bottom - laneGap);
  const hT = Math.round(plotH * 0.52);
  const hM = plotH - hT;
  const tTop = m.top;
  const mTop = m.top + hT + laneGap;
  const plotBottom = mTop + hM;
  const totalH = plotBottom + m.bottom;

  const svg = d3.select(svgEl).attr("width", width).attr("height", totalH).attr("viewBox", `0 0 ${width} ${totalH}`);
  const root = one(svg, "g", "root").attr("transform", `translate(${m.left},0)`).style("display", readings.length ? "" : "none");
  one(svg, "text", "empty")
    .attr("x", width / 2)
    .attr("y", totalH / 2)
    .attr("text-anchor", "middle")
    .attr("font-size", 12.5)
    .attr("fill", C.muted)
    .style("display", readings.length ? "none" : "")
    .text("Waiting for telemetry…");

  /* Scales */
  const [t0, t1] = d3.extent(readings, (r) => r.t);
  const now = Date.now();
  const x = d3
    .scaleTime()
    .domain(
      t0 && t1
        ? +t1 - +t0 < 1000
          ? [new Date(+t0 - 60e3), new Date(+t1 + 60e3)]
          : [t0, t1]
        : [new Date(now - 3600e3), new Date(now)],
    )
    .range([0, iw]);

  const [tMin, tMax] = d3.extent(readings, (r) => r.temp);
  const yT = d3
    .scaleLinear()
    .domain([Math.min(20, (tMin ?? 20) - 3), Math.max(SANITIZE_C + 10, (tMax ?? 60) + 3)])
    .nice()
    .range([tTop + hT, tTop]);
  const [mMin, mMax] = d3.extent(readings, (r) => r.moist);
  const yM = d3
    .scaleLinear()
    .domain([Math.max(0, Math.min(30, (mMin ?? 40) - 5)), Math.min(100, Math.max(70, (mMax ?? 60) + 5))])
    .nice()
    .range([mTop + hM, mTop]);

  const lanes: Lane[] = [
    { key: "temp", title: "Temperature", unit: "°C", color: C.temp, top: tTop, h: hT, y: yT, acc: (r) => r.temp },
    { key: "moist", title: "Moisture", unit: "%", color: C.moist, top: mTop, h: hM, y: yM, acc: (r) => r.moist },
  ];

  for (const lane of lanes) {
    const g = one(root, "g", `lane-${lane.key}`);

    // Recessive grid + y labels
    one(g, "g", "grid")
      .selectAll("g.tick")
      .data(lane.y.ticks(lane.h > 110 ? 4 : 3), (v) => String(v))
      .join((enter: Sel) => {
        const t = enter.append("g").attr("class", "tick");
        t.append("line");
        t.append("text");
        return t;
      })
      .attr("transform", (v: number) => `translate(0,${lane.y(v)})`)
      .call((t: Sel) => t.select("line").attr("x2", iw).attr("stroke", C.grid))
      .call((t: Sel) =>
        t
          .select("text")
          .attr("x", -8)
          .attr("dy", "0.32em")
          .attr("text-anchor", "end")
          .attr("font-size", 10.5)
          .attr("fill", C.muted)
          .text((v: number) => v),
      );

    // Reference marks
    const ref = one(g, "g", "ref");
    if (lane.key === "temp") {
      const yy = lane.y(SANITIZE_C);
      one(ref, "line", "sanitize")
        .attr("x1", 0)
        .attr("x2", iw)
        .attr("y1", yy)
        .attr("y2", yy)
        .attr("stroke", C.ref)
        .attr("stroke-width", 1.25)
        .attr("stroke-dasharray", "5 4");
    } else {
      const yHi = lane.y(OPT_HI);
      const bandH = lane.y(OPT_LO) - yHi;
      one(ref, "rect", "band").attr("x", 0).attr("y", yHi).attr("width", iw).attr("height", bandH).attr("fill", C.moist).attr("fill-opacity", 0.12);
    }

    // Lane title (swatch + name + unit) — identity never rests on colour alone
    const title = one(g, "g", "title").attr("transform", `translate(0,${lane.top - 10})`);
    one(title, "rect", "swatch").attr("x", 0).attr("y", -4.5).attr("width", 12).attr("height", 3).attr("rx", 1.5).attr("fill", lane.color);
    one(title, "text", "name")
      .attr("x", 18)
      .attr("font-size", 12)
      .attr("font-weight", 600)
      .attr("fill", C.ink)
      .text(lane.title)
      .append("tspan")
      .attr("font-weight", 500)
      .attr("fill", C.muted)
      .text(`  ${lane.unit}`);

    // Reference key, right-aligned on the title row so it can never sit under a curve
    const key = one(title, "g", "key");
    const keyText = one(key, "text", "key-label")
      .attr("x", iw)
      .attr("text-anchor", "end")
      .attr("font-size", 11)
      .attr("fill", C.muted)
      .text(lane.key === "temp" ? "55 °C sanitization" : "Optimal 45–55%");
    const kx = iw - ((keyText.node() as SVGTextElement).getComputedTextLength() || 0) - 24;
    if (lane.key === "temp") {
      one(key, "line", "key-swatch")
        .attr("x1", kx)
        .attr("x2", kx + 16)
        .attr("y1", -4)
        .attr("y2", -4)
        .attr("stroke", C.ref)
        .attr("stroke-width", 1.25)
        .attr("stroke-dasharray", "5 3");
    } else {
      one(key, "rect", "key-swatch").attr("x", kx).attr("y", -9).attr("width", 16).attr("height", 10).attr("rx", 2).attr("fill", C.moist).attr("fill-opacity", 0.18);
    }

    // Series
    const line = d3
      .line<Reading>()
      .defined((r) => Number.isFinite(lane.acc(r)))
      .x((r) => x(r.t))
      .y((r) => lane.y(lane.acc(r)))
      .curve(d3.curveMonotoneX);
    one(g, "path", "series")
      .attr("fill", "none")
      .attr("stroke", lane.color)
      .attr("stroke-width", 2)
      .attr("stroke-linejoin", "round")
      .attr("stroke-linecap", "round")
      .attr("d", line(drawn) ?? "");

    // Latest value, direct-labelled at the line end
    const last = lastFinite(readings, lane.acc);
    const end = one(g, "g", "end").style("display", last ? "" : "none");
    if (last) {
      const ex = x(last.t);
      const ey = lane.y(lane.acc(last));
      one(end, "circle", "dot").attr("cx", ex).attr("cy", ey).attr("r", 3.5).attr("fill", lane.color).attr("stroke", "#fff").attr("stroke-width", 2);
      one(end, "text", "val")
        .attr("x", ex + 8)
        .attr("y", ey)
        .attr("dy", "0.32em")
        .attr("font-size", 11.5)
        .attr("font-weight", 600)
        .attr("fill", C.ink)
        .text(fmtVal(lane.acc(last), lane.unit, true));
    }
  }

  /* Shared time axis */
  const span = +x.domain()[1] - +x.domain()[0];
  const tf = span <= 15 * 60e3 ? d3.timeFormat("%H:%M:%S") : span <= 36 * 3600e3 ? d3.timeFormat("%H:%M") : d3.timeFormat("%d %b");
  one(root, "g", "x-axis")
    .attr("transform", `translate(0,${plotBottom})`)
    .call(
      d3
        .axisBottom(x)
        .ticks(Math.max(2, Math.floor(iw / 96)))
        .tickSize(4)
        .tickSizeOuter(0)
        .tickPadding(6)
        .tickFormat((v) => tf(v as Date)),
    )
    .attr("font-family", null)
    .attr("font-size", 10.5)
    .call((a: Sel) => a.select(".domain").attr("stroke", C.axis))
    .call((a: Sel) => a.selectAll(".tick line").attr("stroke", C.axis))
    .call((a: Sel) => a.selectAll(".tick text").attr("fill", C.muted));

  /* Crosshair + tooltip */
  const hoverG = one(root, "g", "hover").style("pointer-events", "none");
  const vline = one(hoverG, "line", "xline").attr("y1", tTop - 4).attr("y2", plotBottom).attr("stroke", C.cross).attr("stroke-width", 1);
  const dots = lanes.map((lane) =>
    one(hoverG, "circle", `dot-${lane.key}`).attr("r", 4.5).attr("fill", lane.color).attr("stroke", "#fff").attr("stroke-width", 2),
  );
  const overlay = one(root, "rect", "overlay")
    .attr("x", 0)
    .attr("y", tTop - 6)
    .attr("width", iw)
    .attr("height", plotBottom - tTop + 6)
    .attr("fill", "none")
    .attr("pointer-events", "all")
    .style("cursor", "crosshair");

  const bisect = d3.bisector((r: Reading) => r.t).center;
  const indexAt = (mx: number) => bisect(readings, x.invert(Math.max(0, Math.min(iw, mx))));

  const hide = () => {
    hoverG.style("display", "none");
    tipEl.style.opacity = "0";
  };
  const show = (mx: number) => {
    if (!readings.length) return hide();
    const r = readings[indexAt(mx)];
    const px = x(r.t);
    hoverG.style("display", null);
    vline.attr("x1", px).attr("x2", px);
    lanes.forEach((lane, k) => {
      const v = lane.acc(r);
      dots[k]
        .style("display", Number.isFinite(v) ? "" : "none")
        .attr("cx", px)
        .attr("cy", Number.isFinite(v) ? lane.y(v) : 0);
    });
    tipEl.innerHTML =
      `<div class="t">${fmtStamp(r.t)}</div>` +
      lanes
        .map((lane) => `<div class="r"><i style="background:${lane.color}"></i>${lane.title}<b>${fmtVal(lane.acc(r), lane.unit)}</b></div>`)
        .join("");
    const tw = tipEl.offsetWidth;
    let left = m.left + px + 14;
    if (left + tw > width) left = m.left + px - 14 - tw;
    tipEl.style.transform = `translate(${Math.round(Math.max(0, left))}px,${tTop}px)`;
    tipEl.style.opacity = "1";
  };

  overlay
    .on("pointermove", (ev: PointerEvent) => {
      hoverX.current = d3.pointer(ev, root.node())[0];
      show(hoverX.current);
    })
    .on("pointerleave", () => {
      hoverX.current = null;
      hide();
    });

  svg
    .on("keydown", (ev: KeyboardEvent) => {
      if (!readings.length) return;
      const cur = hoverX.current == null ? readings.length : indexAt(hoverX.current);
      const stride = ev.shiftKey ? 10 : 1;
      let next: number;
      if (ev.key === "ArrowLeft") next = Math.max(0, cur - stride);
      else if (ev.key === "ArrowRight") next = Math.min(readings.length - 1, cur + stride);
      else if (ev.key === "Home") next = 0;
      else if (ev.key === "End") next = readings.length - 1;
      else if (ev.key === "Escape") {
        hoverX.current = null;
        return hide();
      } else return;
      ev.preventDefault();
      hoverX.current = x(readings[next].t);
      show(hoverX.current);
    })
    .on("blur", () => {
      hoverX.current = null;
      hide();
    });

  // Keep the crosshair where the pointer is while new readings stream in.
  if (hoverX.current != null) show(hoverX.current);
  else hide();
}

/* ───────────────────────────── Component ───────────────────────────── */

export default function TelemetryChartsD3({
  history,
  currentTemp,
  currentMoisture,
  height = 300,
  className,
}: TelemetryChartsD3Props) {
  const rootRef = useRef<HTMLDivElement>(null);
  const gaugeRef = useRef<SVGSVGElement>(null);
  const chartRef = useRef<SVGSVGElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const hoverX = useRef<number | null>(null);
  const [width, setWidth] = useState(0);

  const { readings, drawn } = useMemo(() => prepare(history), [history]);

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const svgEl = gaugeRef.current;
    if (!svgEl || width <= 0) return;
    drawGauges(svgEl, width, [
      {
        key: "temp",
        label: "Core temperature",
        sensor: "DS18B20",
        value: finite(currentTemp),
        unit: "°C",
        domain: [0, 80],
        color: C.temp,
        zone: [SANITIZE_C, 80],
        zoneOpacity: 0.2,
        labelStep: 20,
        emphasise: [SANITIZE_C],
        status: tempStatus(finite(currentTemp)),
      },
      {
        key: "moist",
        label: "Moisture",
        sensor: "Capacitive v2.0",
        value: finite(currentMoisture),
        unit: "%",
        domain: [0, 100],
        color: C.moist,
        zone: [OPT_LO, OPT_HI],
        zoneOpacity: 0.28,
        labelStep: 20,
        emphasise: [OPT_LO, OPT_HI],
        status: moistStatus(finite(currentMoisture)),
      },
    ]);
  }, [currentTemp, currentMoisture, width]);

  useEffect(() => {
    const svgEl = chartRef.current;
    const tipEl = tipRef.current;
    if (!svgEl || !tipEl || width <= 0) return;
    drawCurves({ svgEl, tipEl, width, height, readings, drawn, hover: hoverX });
  }, [readings, drawn, width, height]);

  const lastT = readings.length ? readings[readings.length - 1].t : null;
  const meta = lastT
    ? `${readings.length} readings · ${spanText(+lastT - +readings[0].t)} · last ${fmtClock(lastT)}`
    : "No readings yet";
  const tS = tempStatus(finite(currentTemp));
  const mS = moistStatus(finite(currentMoisture));

  return (
    <div ref={rootRef} className={`ciqd3${className ? ` ${className}` : ""}`}>
      <style>{CSS}</style>
      <div className="ciqd3-head">
        <span className="ttl">Thermal &amp; moisture profile</span>
        <span className="meta">{meta}</span>
      </div>
      <svg
        ref={gaugeRef}
        className="ciqd3-gauges"
        role="img"
        aria-label={`Core temperature ${fmtVal(finite(currentTemp), "°C")}, ${tS.text}. Moisture ${fmtVal(finite(currentMoisture), "%")}, ${mS.text}.`}
      />
      <div className="ciqd3-plot">
        <svg
          ref={chartRef}
          tabIndex={0}
          role="img"
          aria-label="Temperature and moisture over time. Focus and use the arrow keys to read individual samples."
        />
        <div ref={tipRef} className="ciqd3-tip" aria-hidden="true" />
      </div>
      <table className="ciqd3-sr">
        <caption>Latest telemetry readings</caption>
        <thead>
          <tr>
            <th scope="col">Time</th>
            <th scope="col">Temperature (°C)</th>
            <th scope="col">Moisture (%)</th>
          </tr>
        </thead>
        <tbody>
          {readings
            .slice(-30)
            .reverse()
            .map((r) => (
              <tr key={+r.t}>
                <td>{fmtStamp(r.t)}</td>
                <td>{Number.isFinite(r.temp) ? f1(r.temp) : "—"}</td>
                <td>{Number.isFinite(r.moist) ? f1(r.moist) : "—"}</td>
              </tr>
            ))}
        </tbody>
      </table>
    </div>
  );
}

const CSS = `
.ciqd3{position:relative;overflow:hidden;max-width:100%;box-sizing:border-box;padding:16px 18px 12px;border:1px solid #E5E7EB;border-radius:16px;background:#fff;color:${C.ink};
  font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;font-variant-numeric:tabular-nums}
.ciqd3-head{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:4px 12px;margin-bottom:14px}
.ciqd3-head .ttl{font-size:14px;font-weight:600;letter-spacing:-.005em}
.ciqd3-head .meta{font-size:12px;color:${C.muted}}
.ciqd3 svg{display:block;overflow:hidden;max-width:100%}
.ciqd3-gauges{margin-bottom:20px}
.ciqd3-plot{position:relative;overflow:hidden}
.ciqd3-plot svg:focus{outline:none}
.ciqd3-plot svg:focus-visible{outline:2px solid ${C.moist};outline-offset:4px;border-radius:6px}
.ciqd3-tip{position:absolute;left:0;top:0;min-width:176px;box-sizing:border-box;padding:8px 10px;border-radius:8px;background:#fff;border:1px solid #E5E7EB;
  box-shadow:0 10px 30px -12px rgba(17,24,39,.28);font-size:12px;color:${C.ink};white-space:nowrap;pointer-events:none;opacity:0;transition:opacity .1s}
.ciqd3-tip .t{font-size:11px;color:${C.muted};margin-bottom:5px}
.ciqd3-tip .r{display:flex;align-items:center;gap:8px;line-height:20px}
.ciqd3-tip .r i{flex:none;width:12px;height:3px;border-radius:2px}
.ciqd3-tip .r b{margin-left:auto;padding-left:16px;font-weight:600}
.ciqd3-sr{position:absolute;top:0;left:0;width:1px;height:1px;margin:0;padding:0;border:0;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap;pointer-events:none}
`;
