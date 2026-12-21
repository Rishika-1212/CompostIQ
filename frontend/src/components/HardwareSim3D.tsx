"use client";

/**
 * HardwareSim3D — CompostIQ two-stage smart bin, as a live 3D digital twin.
 *
 * Raw `three` driven from a ref (no @react-three/fiber), so it works with React 18 and 19
 * without peer-dependency friction. The scene is built once; prop changes are read by the
 * render loop through a ref and eased in, so nothing is torn down when telemetry updates.
 *
 * Commands emitted through `onCommand(action, value)` (value: 1 = on/open, 0 = off/closed):
 *   "set_lid" · "set_stirrer" · "set_pump" · "set_baffle" · "harvest" (no value)
 * Starting the stirrer while the intake lid is open is refused locally (reed interlock):
 * no command is sent, the amber safety ring flashes and a notice explains why.
 */

import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";

/* ───────────────────────────── Public types ───────────────────────────── */

export interface UnitState {
  lid_open: boolean;
  stirrer_on: boolean;
  pump_on: boolean;
  baffle_open: boolean;
  /** Load-cell reading in kg (0–40). Drives the height of the compost bed. */
  weight_kg: number;
  /** 0–100. Dynamically darkens & glosses the compost bed when wet, matte brown when dry. */
  moisture_pct?: number;
  /** 0–100. Shifts the bed colour from fresh olive scraps to rich dark humus. */
  maturity_pct?: number;
  /** Slides the bottom harvest tray forward. */
  harvest_ready?: boolean;
  /** Increment to trigger a visible falling shower of fresh wet-waste scraps. */
  waste_count?: number;
  /** Increment to trigger a visible sprinkling of tan dry-brown sawdust & leaves. */
  browns_count?: number;
}

export type HardwareAction = "set_lid" | "set_stirrer" | "set_pump" | "set_baffle" | "harvest";

export interface HardwareSim3DProps {
  state: UnitState;
  onCommand: (action: string, value?: number) => void;
  /** CSS height of the viewport. Default 560. */
  height?: number | string;
  /** Show the actuator toolbar along the bottom edge. Default true. */
  showControls?: boolean;
  className?: string;
  style?: CSSProperties;
}

/* ───────────────────────────── Geometry & motion ───────────────────────────── */

const W = 1.2; // body width (x)
const D = 0.9; // body depth (z)
const T = 0.018; // acrylic thickness
const P = 0.03; // aluminium frame profile
const Y_BODY = 0.142; // underside of the acrylic body (sits on the load-cell carrier)
const Y_TOP = 1.62; // top rim
const Y_BAFFLE = 0.68; // sliding baffle between reactor and harvest chamber
const Y_FRONT = Y_BAFFLE - 0.06; // lower edge of the front window; the drawer face fills below it
const BRIDGE = 0.09; // half-width of the fixed motor bridge between the two lids
const PADDLE_Y = [0.14, 0.33, 0.52].map((h) => Y_BAFFLE + h);
const NOZZLE = new THREE.Vector3(W / 2 - 0.2, Y_TOP - 0.03, 0.08);

const MAX_KG = 40;
const BED_MIN = 0.03;
const BED_MAX = 0.5;
const LID_OPEN = 1.85; // rad, hinged along the outer left rim
const BAFFLE_TRAVEL = 0.68;
const DRAWER_TRAVEL = 0.26;
const STIR_RAD_S = 1.5; // ≈ 14 rpm geared output
const MIST_N = 520;
const MIST_RATE = 330; // particles / s while the pump runs

const FRESH = new THREE.Color("#8f7f4c");
const MATURE = new THREE.Color("#3a2618");
const AMBER = 0xf59e0b;
const AMBER_DIM = 0xb45309;
const GREEN = 0x22c55e;

const LABELS = [
  { id: "stirrer", text: "12V Geared Stirrer" },
  { id: "temp", text: "DS18B20 Temp" },
  { id: "moisture", text: "Capacitive Moisture" },
  { id: "reed", text: "Reed Interlock" },
  { id: "nozzle", text: "Mist Nozzle" },
  { id: "pile", text: "Wet Waste + Dry Browns" },
  { id: "baffle", text: "Sliding Baffle" },
  { id: "tray", text: "Harvest Tray" },
  { id: "loadcell", text: "HX711 Load Cell" },
  { id: "electronics", text: "ESP32 + Relay" },
] as const;
type LabelId = (typeof LABELS)[number]["id"];

const TAG_H = 26;
const TAG_GAP = 6;
const COL_GAP = 36;

/* ───────────────────────────── Small helpers ───────────────────────────── */

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const bedHeight = (kg: number) =>
  BED_MIN + (BED_MAX - BED_MIN) * clamp01(Number.isFinite(kg) ? kg / MAX_KG : 0);
const maturityColor = (pct: number | undefined, out: THREE.Color) =>
  out.copy(FRESH).lerp(MATURE, clamp01((pct ?? 40) / 100));

function hintFor(a: HardwareAction, s: UnitState): string {
  switch (a) {
    case "set_lid":
      return s.lid_open ? "Close intake lid" : "Open intake lid";
    case "set_stirrer":
      return s.lid_open ? "Stirrer locked · lid open" : s.stirrer_on ? "Stop stirrer" : "Start stirrer";
    case "set_pump":
      return s.pump_on ? "Stop mist pump" : "Start mist pump";
    case "set_baffle":
      return s.baffle_open ? "Close baffle" : "Open baffle";
    case "harvest":
      return s.harvest_ready ? "Harvest tray" : "Tray still curing";
  }
}

function canvasTexture(size: number, paint: (g: CanvasRenderingContext2D, s: number) => void) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d");
  if (g) paint(g, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const softDot = () =>
  canvasTexture(64, (g, s) => {
    const r = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    r.addColorStop(0, "rgba(255,255,255,1)");
    r.addColorStop(0.35, "rgba(255,255,255,0.6)");
    r.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = r;
    g.fillRect(0, 0, s, s);
  });

/** Organic humus + subtle green/orange vegetable peel flecks. */
function compostGrain() {
  const tex = canvasTexture(256, (g, s) => {
    g.fillStyle = "#9d917d";
    g.fillRect(0, 0, s, s);
    for (let i = 0; i < 6200; i++) {
      const v = 78 + Math.random() * 145;
      g.fillStyle = `rgb(${v | 0},${(v * 0.9) | 0},${(v * 0.78) | 0})`;
      const w = 1 + Math.random() * 3.4;
      g.fillRect(Math.random() * s, Math.random() * s, w, w * (0.4 + Math.random()));
    }
    // Subtle organic green & orange peel flecks
    for (let i = 0; i < 240; i++) {
      g.fillStyle = i % 3 === 0 ? "rgba(218,122,42,0.82)" : "rgba(88,136,72,0.78)";
      const w = 2 + Math.random() * 4.5;
      const h = 1.5 + Math.random() * 2.5;
      g.save();
      g.translate(Math.random() * s, Math.random() * s);
      g.rotate(Math.random() * Math.PI);
      g.fillRect(-w / 2, -h / 2, w, h);
      g.restore();
    }
    g.lineCap = "round";
    for (let i = 0; i < 190; i++) {
      const x = Math.random() * s;
      const y = Math.random() * s;
      const a = Math.random() * Math.PI;
      const l = 4 + Math.random() * 11;
      g.strokeStyle = `rgba(${(180 + Math.random() * 55) | 0},${(160 + Math.random() * 50) | 0},${(115 + Math.random() * 45) | 0},0.65)`;
      g.lineWidth = 1 + Math.random() * 1.4;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l);
      g.stroke();
    }
  });
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 2);
  return tex;
}

/** Procedural grayscale bump map for organic clumping relief. */
function compostBump() {
  const tex = canvasTexture(256, (g, s) => {
    g.fillStyle = "#808080";
    g.fillRect(0, 0, s, s);
    for (let i = 0; i < 3600; i++) {
      const v = 40 + Math.random() * 185;
      g.fillStyle = `rgb(${v | 0},${v | 0},${v | 0})`;
      const r = 1 + Math.random() * 3.5;
      g.beginPath();
      g.arc(Math.random() * s, Math.random() * s, r, 0, Math.PI * 2);
      g.fill();
    }
  });
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 2);
  return tex;
}

/** Matte birch plywood grain for the load-cell sandwich plates. */
function birchGrain() {
  const tex = canvasTexture(256, (g, s) => {
    g.fillStyle = "#d9c2a0";
    g.fillRect(0, 0, s, s);
    for (let y = 0; y < s; y += 2) {
      const shade = 192 + Math.sin(y * 0.14) * 14 + (Math.random() - 0.5) * 12;
      g.fillStyle = `rgba(${shade | 0},${(shade * 0.87) | 0},${(shade * 0.69) | 0},0.45)`;
      g.fillRect(0, y, s, 2);
    }
  });
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 1);
  return tex;
}

/** Dark capacitive moisture paddle PCB with bright exposed golden-copper trace stripes. */
function capacitivePcb() {
  return canvasTexture(128, (g, s) => {
    g.fillStyle = "#14191f";
    g.fillRect(0, 0, s, s);
    g.fillStyle = "#eab308";
    for (let i = 0; i < 5; i++) {
      const x = 14 + i * 22;
      g.fillRect(x, 12, 10, s - 24);
    }
    g.fillStyle = "#d97706";
    for (let i = 0; i < 4; i++) {
      const x = 26 + i * 22;
      g.fillRect(x, 20, 6, s - 40);
    }
    g.fillStyle = "#f8fafc";
    g.fillRect(8, 28, s - 16, 4);
  });
}

/* ───────────────────── Organic scraps & dry browns layer ───────────────────── */

interface OrganicItem {
  angle: number;
  radius: number;
  yOff: number;
  dropY: number;
  velY: number;
  rotX: number;
  rotY: number;
  rotZ: number;
  scale: number;
  kind: 0 | 1 | 2 | 3 | 4 | 5;
}

interface Organics {
  group: THREE.Group;
  meshes: THREE.InstancedMesh[];
  items: OrganicItem[][];
  dummy: THREE.Object3D;
}

function createOrganics(): Organics {
  const group = new THREE.Group();
  const makePeelGeo = (len: number, w: number, arc: number) => {
    const g = new THREE.BoxGeometry(len, 0.009, w, 6, 1, 1);
    const p = g.getAttribute("position") as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i);
      const t = x / (len * 0.5);
      p.setY(i, p.getY(i) - t * t * arc);
    }
    g.computeVertexNormals();
    return g;
  };
  const specs: { geo: THREE.BufferGeometry; color: number; rough: number; count: number }[] = [
    { geo: makePeelGeo(0.088, 0.022, 0.022), color: 0xea580c, rough: 0.45, count: 28 }, // orange carrot/orange peel strips
    { geo: makePeelGeo(0.105, 0.026, 0.028), color: 0xeab308, rough: 0.42, count: 22 }, // yellow banana peel arcs
    { geo: new THREE.BoxGeometry(0.068, 0.008, 0.044), color: 0x65a30d, rough: 0.55, count: 32 }, // bright green leaf/veg scraps
    { geo: new THREE.DodecahedronGeometry(0.022, 0), color: 0x3f2e21, rough: 0.92, count: 30 }, // dark tea leaves / coffee grounds
    { geo: new THREE.BoxGeometry(0.036, 0.007, 0.028), color: 0xc2853a, rough: 0.95, count: 48 }, // tan sawdust / cocopeat flakes
    { geo: makePeelGeo(0.075, 0.034, 0.016), color: 0x92400e, rough: 0.88, count: 28 }, // crinkled dry brown leaves
  ];

  const meshes: THREE.InstancedMesh[] = [];
  const items: OrganicItem[][] = [];
  const maxR = Math.min(W, D) * 0.41;

  specs.forEach((sp, k) => {
    const mat = new THREE.MeshStandardMaterial({ color: sp.color, roughness: sp.rough, metalness: 0.02 });
    const im = new THREE.InstancedMesh(sp.geo, mat, sp.count);
    im.castShadow = true;
    im.receiveShadow = true;
    const list: OrganicItem[] = [];
    for (let i = 0; i < sp.count; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = 0.08 + Math.sqrt(Math.random()) * (maxR - 0.08);
      list.push({
        angle: a,
        radius: r,
        yOff: 0.008 + (k >= 4 ? 0.016 : 0.006) + Math.random() * 0.018,
        dropY: 0,
        velY: 0,
        rotX: (Math.random() - 0.5) * 0.65,
        rotY: Math.random() * Math.PI * 2,
        rotZ: (Math.random() - 0.5) * 0.55,
        scale: 0.78 + Math.random() * 0.48,
        kind: k as OrganicItem["kind"],
      });
    }
    group.add(im);
    meshes.push(im);
    items.push(list);
  });

  return { group, meshes, items, dummy: new THREE.Object3D() };
}

function triggerDrop(org: Organics, kinds: number[]) {
  for (const k of kinds) {
    const list = org.items[k];
    if (!list) continue;
    for (let i = 0; i < list.length; i++) {
      if (i % 2 === 0) {
        list[i].dropY = 0.35 + Math.random() * 0.35;
        list[i].velY = 0;
        list[i].angle = Math.random() * Math.PI * 2;
      }
    }
  }
}

function stepOrganics(org: Organics, dt: number, surfaceY: number, spinRad: number) {
  const { meshes, items, dummy } = org;
  const xLim = W / 2 - T - 0.07;
  const zLim = D / 2 - T - 0.07;
  for (let k = 0; k < meshes.length; k++) {
    const im = meshes[k];
    const list = items[k];
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      if (spinRad > 0.02) {
        it.angle += spinRad * (0.65 + (i % 5) * 0.08) * dt;
        it.rotY += spinRad * 0.8 * dt;
        it.rotX += spinRad * 0.3 * Math.sin(it.angle * 3) * dt;
      }
      if (it.dropY > 0) {
        it.velY += 2.6 * dt;
        it.dropY = Math.max(0, it.dropY - it.velY * dt);
        it.rotY += 1.4 * dt;
      }
      const x = Math.max(-xLim, Math.min(xLim, Math.cos(it.angle) * it.radius * 1.18));
      const z = Math.max(-zLim, Math.min(zLim, Math.sin(it.angle) * it.radius * 0.92));
      const bob = spinRad > 0.05 ? Math.abs(Math.sin(it.angle * 4 + i)) * 0.028 : 0;
      dummy.position.set(x, surfaceY + it.yOff + it.dropY + bob, z);
      dummy.rotation.set(it.rotX, it.rotY, it.rotZ);
      dummy.scale.setScalar(it.scale);
      dummy.updateMatrix();
      im.setMatrixAt(i, dummy.matrix);
    }
    im.instanceMatrix.needsUpdate = true;
  }
}

/* ───────────────────────────── Compost bed ───────────────────────────── */

interface Bed {
  mesh: THREE.Mesh;
  geo: THREE.BufferGeometry;
  mat: THREE.MeshStandardMaterial;
  bump: Float32Array;
  top: Uint8Array;
  h: number;
}

function createBed(map: THREE.Texture, bumpMap: THREE.Texture): Bed {
  const geo = new THREE.BoxGeometry(W - 2 * T - 0.012, 1, D - 2 * T - 0.012, 30, 1, 22);
  geo.translate(0, 0.5, 0);
  const p = geo.getAttribute("position") as THREE.BufferAttribute;
  const bump = new Float32Array(p.count);
  const top = new Uint8Array(p.count);
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const z = p.getZ(i);
    top[i] = p.getY(i) > 0.5 ? 1 : 0;
    bump[i] =
      0.016 * Math.sin(x * 9.1 + 1.3) * Math.cos(z * 7.7) +
      0.009 * Math.sin(x * 21 + z * 17 + 0.7) +
      0.005 * Math.cos(x * 37 - z * 29);
  }
  const mat = new THREE.MeshStandardMaterial({
    map,
    bumpMap,
    bumpScale: 0.018,
    color: FRESH.clone(),
    roughness: 0.88,
    metalness: 0.02,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.y = Y_BAFFLE + 0.008;
  mesh.castShadow = mesh.receiveShadow = true;
  return { mesh, geo, mat, bump, top, h: -1 };
}

/** Re-shapes the top surface in place so the lumps keep their size as the bed grows. */
function shapeBed(bed: Bed, h: number) {
  if (Math.abs(bed.h - h) < 1e-4) return;
  bed.h = h;
  const attr = bed.geo.getAttribute("position") as THREE.BufferAttribute;
  const arr = attr.array as Float32Array;
  const amp = Math.min(1, h / 0.1);
  for (let i = 0; i < bed.top.length; i++) arr[i * 3 + 1] = bed.top[i] ? h + bed.bump[i] * amp : 0;
  attr.needsUpdate = true;
  bed.geo.computeVertexNormals();
  bed.geo.computeBoundingSphere();
}

/* ───────────────────────────── Mist particles ───────────────────────────── */

interface Mist {
  points: THREE.Points;
  pos: Float32Array;
  vel: Float32Array;
  rgba: Float32Array;
  age: Float32Array;
  ttl: Float32Array;
  budget: number;
}

function createMist(map: THREE.Texture): Mist {
  const pos = new Float32Array(MIST_N * 3);
  const vel = new Float32Array(MIST_N * 3);
  const rgba = new Float32Array(MIST_N * 4);
  const age = new Float32Array(MIST_N);
  const ttl = new Float32Array(MIST_N); // age >= ttl → particle is idle
  const a = new THREE.Color("#1f7fd6");
  const b = new THREE.Color("#5aaef0");
  const c = new THREE.Color();
  for (let i = 0; i < MIST_N; i++) {
    c.copy(a).lerp(b, Math.random());
    rgba.set([c.r, c.g, c.b, 0], i * 4);
    pos.set([NOZZLE.x, NOZZLE.y, NOZZLE.z], i * 3);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute("color", new THREE.BufferAttribute(rgba, 4).setUsage(THREE.DynamicDrawUsage));
  const mat = new THREE.PointsMaterial({
    size: 0.06,
    map,
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    sizeAttenuation: true,
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.renderOrder = 2;
  return { points, pos, vel, rgba, age, ttl, budget: 0 };
}

function stepMist(m: Mist, dt: number, spraying: boolean, floorY: number) {
  m.budget = spraying ? m.budget + dt * MIST_RATE : 0;
  const { pos, vel, rgba, age, ttl } = m;
  const drag = Math.exp(-1.7 * dt);
  const xLim = W / 2 - T - 0.02;
  const zLim = D / 2 - T - 0.02;
  let live = 0;
  for (let i = 0; i < MIST_N; i++) {
    const k = i * 3;
    if (age[i] >= ttl[i]) {
      if (m.budget < 1) {
        rgba[i * 4 + 3] = 0;
        continue;
      }
      m.budget -= 1;
      const th = Math.random() * Math.PI * 2;
      const ph = Math.random() * 0.6; // cone half-angle
      const sp = 0.55 + Math.random() * 0.45;
      pos[k] = NOZZLE.x;
      pos[k + 1] = NOZZLE.y - 0.05;
      pos[k + 2] = NOZZLE.z;
      vel[k] = Math.sin(ph) * Math.cos(th) * sp;
      vel[k + 1] = -Math.cos(ph) * sp;
      vel[k + 2] = Math.sin(ph) * Math.sin(th) * sp;
      age[i] = 0;
      ttl[i] = 0.8 + Math.random() * 0.9;
    }
    age[i] += dt;
    vel[k] *= drag;
    vel[k + 1] = vel[k + 1] * drag - 0.25 * dt;
    vel[k + 2] *= drag;
    pos[k] += vel[k] * dt;
    pos[k + 1] += vel[k + 1] * dt;
    pos[k + 2] += vel[k + 2] * dt;
    if (pos[k + 1] < floorY || Math.abs(pos[k]) > xLim || Math.abs(pos[k + 2]) > zLim) {
      age[i] = ttl[i];
      rgba[i * 4 + 3] = 0;
      continue;
    }
    rgba[i * 4 + 3] = 0.9 * Math.sin(Math.PI * Math.min(1, age[i] / ttl[i]));
    live++;
  }
  m.points.visible = live > 0;
  m.points.geometry.getAttribute("position").needsUpdate = true;
  m.points.geometry.getAttribute("color").needsUpdate = true;
}

/* ───────────────────────────── The unit ───────────────────────────── */

interface Anchor {
  obj: THREE.Object3D;
  local: THREE.Vector3;
}

interface Unit {
  lidPivot: THREE.Group;
  stirrer: THREE.Group;
  ring: THREE.Group;
  ringCore: THREE.MeshBasicMaterial;
  ringHalo: THREE.MeshBasicMaterial;
  reedLed: THREE.MeshBasicMaterial;
  ledGlow: THREE.SpriteMaterial;
  bed: Bed;
  organics: Organics;
  baffle: THREE.Group;
  drawer: THREE.Group;
  drawerFill: THREE.Mesh;
  mist: Mist;
  anchors: Record<LabelId, Anchor>;
  pickables: THREE.Object3D[];
  textures: THREE.Texture[];
}

function buildUnit(scene: THREE.Scene): Unit {
  const dot = softDot();
  const grain = compostGrain();
  const bumpMap = compostBump();
  const birch = birchGrain();
  const capPcb = capacitivePcb();

  const std = (color: THREE.ColorRepresentation, metalness: number, roughness: number) =>
    new THREE.MeshStandardMaterial({ color, metalness, roughness });
  const glass = (color: THREE.ColorRepresentation, opacity: number) =>
    new THREE.MeshPhysicalMaterial({
      color,
      metalness: 0,
      roughness: 0.08,
      ior: 1.49,
      thickness: 0.15,
      transmission: 0.88,
      clearcoat: 1,
      clearcoatRoughness: 0.05,
      envMapIntensity: 1.25,
      transparent: true,
      opacity,
      depthWrite: false,
    });

  const M = {
    acrylic: glass(0xf2f7fa, 0.34),
    lidWet: glass(0x6fae92, 0.44),
    lidDry: glass(0xf2f7fa, 0.36),
    edge: new THREE.LineBasicMaterial({ color: 0x8aa0b2, transparent: true, opacity: 0.75 }),
    edgeWet: new THREE.LineBasicMaterial({ color: 0x3f6f5b, transparent: true, opacity: 0.85 }),
    alu: std(0xd6dce2, 0.82, 0.28),
    birch: new THREE.MeshStandardMaterial({ map: birch, roughness: 0.82, metalness: 0.0 }),
    anodized: std(0x2d333c, 0.58, 0.42),
    steel: std(0xcbd3dc, 0.85, 0.28),
    darkSteel: std(0x8894a0, 0.85, 0.28),
    motor: std(0x252b33, 0.65, 0.34),
    gearbox: std(0x525b66, 0.75, 0.32),
    rubber: std(0x16191d, 0, 0.92),
    plastic: std(0xf1f2f4, 0, 0.45),
    pcbGreen: std(0x1b6e44, 0.15, 0.48),
    pcbBlue: std(0x1d4ed8, 0.2, 0.42),
    pcbBlack: std(0x1b2129, 0.12, 0.48),
    capPaddle: new THREE.MeshStandardMaterial({ map: capPcb, roughness: 0.42, metalness: 0.25 }),
    chip: std(0x111418, 0.25, 0.36),
    rfShield: std(0xd4dae0, 0.9, 0.22),
    relayBlue: std(0x2563eb, 0.08, 0.38),
    wireRed: std(0xdc2626, 0.05, 0.55),
    wireYellow: std(0xeab308, 0.05, 0.55),
    wireBlue: std(0x2563eb, 0.05, 0.55),
    brass: std(0xc9a24b, 0.9, 0.25),
    water: new THREE.MeshPhysicalMaterial({ color: 0x38bdf8, roughness: 0.1, transparent: true, opacity: 0.42 }),
    cable: std(0x16191e, 0.1, 0.55),
    red: std(0xb83227, 0.2, 0.5),
    tray: std(0xe6e1d6, 0, 0.7),
    trayFront: std(0x4b7f6a, 0.05, 0.52),
    baffle: std(0xb2bcc6, 0.82, 0.3),
    groove: std(0x6f7a86, 0.72, 0.48),
    pump: std(0x2f4a66, 0.45, 0.42),
    tube: new THREE.MeshPhysicalMaterial({ color: 0x9fd0f0, roughness: 0.15, transparent: true, opacity: 0.8 }),
  };

  const root = new THREE.Group();
  scene.add(root);

  const mesh = (
    parent: THREE.Object3D,
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    x = 0,
    y = 0,
    z = 0,
    shadows = true,
  ) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = m.receiveShadow = shadows;
    parent.add(m);
    return m;
  };
  const box = (
    parent: THREE.Object3D,
    w: number,
    h: number,
    d: number,
    mat: THREE.Material,
    x: number,
    y: number,
    z: number,
    shadows = true,
  ) => mesh(parent, new THREE.BoxGeometry(w, h, d), mat, x, y, z, shadows);
  const cyl = (
    parent: THREE.Object3D,
    r: number,
    len: number,
    mat: THREE.Material,
    x: number,
    y: number,
    z: number,
    axis: "x" | "y" | "z" = "y",
    seg = 24,
  ) => {
    const m = mesh(parent, new THREE.CylinderGeometry(r, r, len, seg), mat, x, y, z);
    if (axis === "x") m.rotation.z = Math.PI / 2;
    if (axis === "z") m.rotation.x = Math.PI / 2;
    return m;
  };
  const cable = (pts: [number, number, number][], r: number, mat: THREE.Material) =>
    mesh(
      root,
      new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts.map(([x, y, z]) => new THREE.Vector3(x, y, z))), 64, r, 8),
      mat,
    );
  const strut = (a: [number, number, number], b: [number, number, number], r: number, mat: THREE.Material) => {
    const va = new THREE.Vector3(...a);
    const vb = new THREE.Vector3(...b);
    const m = mesh(root, new THREE.CylinderGeometry(r, r, va.distanceTo(vb), 12), mat);
    m.position.copy(va).add(vb).multiplyScalar(0.5);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), vb.sub(va).normalize());
    return m;
  };
  const anchor = (obj: THREE.Object3D, x: number, y: number, z: number): Anchor => ({
    obj,
    local: new THREE.Vector3(x, y, z),
  });

  /* Under-frame: dual matte birch-wood base plates sandwiching the 20 kg silver load cell & HX711 PCB */
  const BW = W + 0.16;
  const BD = D + 0.16;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) cyl(root, 0.038, 0.012, M.rubber, sx * (BW / 2 - 0.08), 0.006, sz * (BD / 2 - 0.08));
  box(root, BW, 0.038, BD, M.birch, 0, 0.031, 0); // lower birch plate
  box(root, 0.07, 0.012, 0.06, M.alu, -0.16, 0.056, 0.1);
  box(root, 0.44, 0.048, 0.052, M.steel, 0, 0.086, 0.1); // brushed aluminum load-cell bar
  box(root, 0.07, 0.012, 0.06, M.alu, 0.16, 0.116, 0.1);
  box(root, 0.09, 0.026, 0.002, M.plastic, 0, 0.086, 0.127, false); // strain gauge label
  box(root, W - 0.06, 0.02, D - 0.06, M.birch, 0, 0.132, 0); // upper birch carrier plate

  const hx = new THREE.Group();
  hx.position.set(W / 2 - 0.1, 0.05, BD / 2 - 0.055);
  root.add(hx);
  box(hx, 0.1, 0.008, 0.055, M.pcbGreen, 0, 0.004, 0);
  box(hx, 0.022, 0.006, 0.016, M.chip, -0.012, 0.011, -0.004);
  for (let i = 0; i < 4; i++) box(hx, 0.005, 0.012, 0.005, M.steel, -0.042 + i * 0.009, 0.012, -0.02);
  const led = mesh(hx, new THREE.SphereGeometry(0.0075, 12, 8), new THREE.MeshBasicMaterial({ color: 0x4ade80 }), 0.034, 0.012, 0.016, false);
  const ledGlow = new THREE.SpriteMaterial({ map: dot, color: 0x34d399, transparent: true, depthWrite: false, opacity: 0.8 });
  const glow = new THREE.Sprite(ledGlow);
  glow.scale.setScalar(0.1);
  glow.position.copy(led.position);
  hx.add(glow);
  cable([[W / 2 - 0.14, 0.058, BD / 2 - 0.07], [0.36, 0.062, 0.3], [0.21, 0.086, 0.125]], 0.004, M.cable);

  /* Acrylic body + aluminium frame */
  const H = Y_TOP - Y_BODY;
  const yMid = (Y_TOP + Y_BODY) / 2;
  const panes = [
    box(root, W, H, T, M.acrylic, 0, yMid, -D / 2 + T / 2, false),
    box(root, T, H, D - 2 * T, M.acrylic, -W / 2 + T / 2, yMid, 0, false),
    box(root, T, H, D - 2 * T, M.acrylic, W / 2 - T / 2, yMid, 0, false),
    box(root, W, Y_TOP - Y_FRONT, T, M.acrylic, 0, (Y_TOP + Y_FRONT) / 2, D / 2 - T / 2, false),
    box(root, W, T, D, M.acrylic, 0, Y_BODY + T / 2, 0, false),
  ];
  for (const p of panes) p.renderOrder = 3;

  for (const sx of [-1, 1]) for (const sz of [-1, 1]) box(root, P, H + P, P, M.alu, (sx * W) / 2, yMid, (sz * D) / 2);
  for (const y of [Y_TOP, Y_BODY + P / 2]) {
    box(root, W, P, P, M.alu, 0, y, D / 2);
    box(root, W, P, P, M.alu, 0, y, -D / 2);
    box(root, P, P, D, M.alu, -W / 2, y, 0);
    box(root, P, P, D, M.alu, W / 2, y, 0);
  }
  box(root, W, P, P, M.alu, 0, Y_FRONT, D / 2);
  for (const sx of [-1, 1]) box(root, 0.014, 0.01, D - 2 * T, M.alu, sx * (W / 2 - T - 0.007), Y_BAFFLE - 0.013, 0);

  /* Top: fixed motor bridge, fixed browns lid, hinged wet-organics intake lid */
  const lidY = Y_TOP + P / 2;
  const lidW = W / 2 - BRIDGE;
  box(root, BRIDGE * 2, 0.03, D + P, M.alu, 0, lidY + 0.015, 0);

  const dry = box(root, lidW - 0.008, 0.022, D + P, M.lidDry, BRIDGE + lidW / 2, lidY + 0.011, 0, false);
  dry.renderOrder = 3;
  dry.add(new THREE.LineSegments(new THREE.EdgesGeometry(dry.geometry), M.edge));

  const lidSpan = W / 2 + P / 2 - BRIDGE - 0.004;
  const lidPivot = new THREE.Group();
  lidPivot.position.set(-W / 2 - P / 2, lidY, 0);
  lidPivot.userData.action = "set_lid";
  root.add(lidPivot);
  const wet = box(lidPivot, lidSpan, 0.022, D + P, M.lidWet, lidSpan / 2, 0.011, 0, false);
  wet.renderOrder = 4;
  wet.add(new THREE.LineSegments(new THREE.EdgesGeometry(wet.geometry), M.edgeWet));
  box(lidPivot, 0.026, 0.016, 0.16, M.motor, lidSpan - 0.05, 0.03, 0); // pull handle at the free edge
  for (const sz of [-1, 1]) cyl(lidPivot, 0.011, 0.07, M.steel, 0, 0.004, sz * D * 0.3, "z"); // hinge knuckles
  box(lidPivot, 0.048, 0.018, 0.024, M.plastic, lidSpan - 0.04, -0.008, D / 2 - T - 0.022); // upper white reed magnet block

  /* Magnetic reed switch block (fixed lower white block on front rim + LED) */
  const reedX = -W / 2 - P / 2 + lidSpan - 0.04;
  const reed = box(root, 0.068, 0.022, 0.024, M.plastic, reedX, Y_TOP - P / 2 - 0.012, D / 2 - T - 0.013);
  const reedLed = new THREE.MeshBasicMaterial({ color: GREEN, toneMapped: false });
  mesh(reed, new THREE.SphereGeometry(0.007, 10, 8), reedLed, 0.022, 0, 0.013, false);
  cable(
    [
      [reedX - 0.035, Y_TOP - 0.035, D / 2 - 0.035],
      [-W / 2 + 0.03, Y_TOP - 0.04, D / 2 - 0.04],
      [-W / 2 - 0.03, Y_TOP - 0.05, D / 2 - 0.05],
      [-W / 2 - 0.04, 0.6, D / 2 - 0.06],
      [-W / 2 - 0.03, 0.06, D / 2 - 0.02],
    ],
    0.004,
    M.cable,
  );

  /* 12 V geared motor on the bridge with cooling fins, L-brackets & hex bolts */
  const motor = new THREE.Group();
  motor.position.set(0, lidY + 0.03, 0);
  motor.userData.action = "set_stirrer";
  root.add(motor);
  box(motor, 0.145, 0.072, 0.145, M.gearbox, 0, 0.036, 0);
  for (const sx of [-1, 1]) {
    box(motor, 0.014, 0.082, 0.11, M.darkSteel, sx * 0.079, 0.041, 0); // L-bracket side plate
    box(motor, 0.03, 0.012, 0.11, M.darkSteel, sx * 0.094, 0.006, 0); // L-bracket foot
    for (const sz of [-0.035, 0.035]) cyl(motor, 0.007, 0.014, M.steel, sx * 0.096, 0.014, sz, "y", 6); // hex bolts
  }
  cyl(motor, 0.06, 0.165, M.motor, 0, 0.152, 0, "y", 32);
  // Radial cooling fins around motor cylinder
  for (let i = 0; i < 6; i++) {
    cyl(motor, 0.065, 0.006, M.anodized, 0, 0.105 + i * 0.02, 0, "y", 32);
  }
  cyl(motor, 0.052, 0.016, M.alu, 0, 0.242, 0, "y", 32);
  box(motor, 0.012, 0.02, 0.008, M.red, 0.02, 0.26, 0);
  box(motor, 0.012, 0.02, 0.008, M.cable, -0.02, 0.26, 0);
  cable(
    [
      [0.02, lidY + 0.3, 0],
      [0.08, lidY + 0.25, -0.12],
      [0.2, lidY + 0.06, -0.25],
      [W / 2 - 0.02, lidY + 0.045, -0.32],
      [W / 2 + 0.035, lidY - 0.05, -0.32],
      [W / 2 + 0.04, 0.3, -0.32],
      [W / 2 + 0.03, 0.06, -0.3],
    ],
    0.005,
    M.cable,
  );

  /* Stirrer: shaft + three pitched paddles, 120° apart */
  const stirrer = new THREE.Group();
  root.add(stirrer);
  const shaftBot = Y_BAFFLE + 0.05;
  const shaftTop = lidY + 0.03;
  cyl(stirrer, 0.018, shaftTop - shaftBot, M.steel, 0, (shaftTop + shaftBot) / 2, 0, "y", 20);
  PADDLE_Y.forEach((y, i) => {
    const arm = new THREE.Group();
    arm.position.y = y;
    arm.rotation.y = (i * 2 * Math.PI) / 3;
    stirrer.add(arm);
    cyl(arm, 0.032, 0.04, M.darkSteel, 0, 0, 0);
    cyl(arm, 0.01, 0.27, M.steel, 0.15, 0, 0, "x", 12);
    box(arm, 0.13, 0.085, 0.008, M.darkSteel, 0.3, 0, 0).rotation.x = 0.62;
  });

  /* Amber keep-out ring, shown while the reed interlock is open */
  const ringCore = new THREE.MeshBasicMaterial({ color: AMBER, transparent: true, opacity: 0, depthWrite: false, toneMapped: false });
  const ringHalo = ringCore.clone();
  const ring = new THREE.Group();
  ring.position.y = PADDLE_Y[2];
  ring.visible = false;
  root.add(ring);
  for (const [tube, mat] of [
    [0.0055, ringCore],
    [0.02, ringHalo],
  ] as const) {
    const m = mesh(ring, new THREE.TorusGeometry(0.405, tube, 12, 128), mat, 0, 0, 0, false);
    m.rotation.x = Math.PI / 2;
    m.renderOrder = 2;
  }

  /* Compost bed with procedural bump + dynamic moisture sheen + visible wet scraps & dry browns */
  const bed = createBed(grain, bumpMap);
  root.add(bed.mesh);
  const organics = createOrganics();
  root.add(organics.group);

  /* Sliding baffle (retracts out through the back wall onto rails) */
  const baffle = new THREE.Group();
  baffle.userData.action = "set_baffle";
  root.add(baffle);
  const bw = W - 2 * T - 0.006;
  const bd = D - 2 * T;
  box(baffle, bw, 0.014, bd, M.baffle, 0, Y_BAFFLE, 0);
  for (let i = -3; i <= 3; i++) box(baffle, bw - 0.12, 0.002, 0.008, M.groove, 0, Y_BAFFLE + 0.008, i * 0.1, false);
  box(baffle, bw, 0.035, 0.012, M.baffle, 0, Y_BAFFLE - 0.01, -bd / 2 + 0.006);
  for (const sx of [-1, 1]) box(root, 0.016, 0.012, BAFFLE_TRAVEL, M.alu, sx * (W / 2 - 0.05), Y_BAFFLE - 0.013, -D / 2 - BAFFLE_TRAVEL / 2 + 0.02);
  box(root, W - 0.084, 0.012, 0.016, M.alu, 0, Y_BAFFLE - 0.013, -D / 2 - BAFFLE_TRAVEL + 0.028);
  const sleeve = box(root, W - 0.084, 0.006, BAFFLE_TRAVEL, M.acrylic, 0, Y_BAFFLE + 0.024, -D / 2 - BAFFLE_TRAVEL / 2 + 0.02, false);
  sleeve.renderOrder = 3;
  for (const sx of [-1, 1])
    strut([sx * (W / 2 - 0.05), Y_BAFFLE - 0.02, -D / 2 - BAFFLE_TRAVEL + 0.04], [(sx * W) / 2, Y_BAFFLE - 0.42, -D / 2 - P / 2], 0.009, M.alu);

  /* Bottom harvest drawer */
  const drawer = new THREE.Group();
  drawer.userData.action = "harvest";
  root.add(drawer);
  const tw = W - 2 * T - 0.03;
  const td = D - T - 0.07;
  const ty0 = Y_BODY + T;
  const th = Y_FRONT - P / 2 - 0.02 - ty0;
  const tz = D / 2 - P / 2 - td / 2;
  box(drawer, tw, 0.01, td, M.tray, 0, ty0 + 0.005, tz);
  for (const sx of [-1, 1]) box(drawer, 0.01, th, td, M.tray, sx * (tw / 2 - 0.005), ty0 + th / 2, tz);
  box(drawer, tw, th, 0.01, M.tray, 0, ty0 + th / 2, tz - td / 2 + 0.005);
  const faceY0 = Y_BODY + P;
  const faceY1 = Y_FRONT - P / 2;
  const faceH = faceY1 - faceY0 - 0.004;
  const faceYc = (faceY0 + faceY1) / 2;
  box(drawer, W - P - 0.006, faceH, 0.026, M.trayFront, 0, faceYc, D / 2);
  const handleY = faceYc + faceH * 0.18;
  box(drawer, 0.3, 0.024, 0.02, M.motor, 0, handleY, D / 2 + 0.05);
  for (const sx of [-1, 1]) box(drawer, 0.02, 0.02, 0.04, M.motor, sx * 0.13, handleY, D / 2 + 0.03);
  const fillGeo = new THREE.BoxGeometry(tw - 0.03, 1, td - 0.03);
  fillGeo.translate(0, 0.5, 0);
  const drawerFill = mesh(drawer, fillGeo, new THREE.MeshStandardMaterial({ map: grain, color: MATURE, roughness: 0.97 }), 0, ty0 + 0.01, tz);

  /* DS18B20: gleaming stainless probe entering horizontally from the LEFT wall into the waste bed center */
  const yProbe = Y_BAFFLE + 0.24;
  const tp = new THREE.Group();
  tp.position.set(-W / 2, yProbe, 0.08);
  root.add(tp);
  cyl(tp, 0.028, 0.024, M.rubber, 0, 0, 0, "x", 20); // black rubber grommet on left wall
  cyl(tp, 0.018, 0.05, M.cable, -0.032, 0, 0, "x", 16); // waterproof black heat-shrink sleeve
  cyl(tp, 0.012, 0.36, M.steel, 0.18, 0, 0, "x", 16); // stainless tip protruding deep into center pile
  mesh(tp, new THREE.SphereGeometry(0.012, 12, 8), M.steel, 0.36, 0, 0);
  // 3-wire DS18B20 cable (red, yellow, black) routing down left wall
  cable([[-W / 2 - 0.055, yProbe + 0.006, 0.08], [-W / 2 - 0.1, yProbe - 0.1, 0.1], [-W / 2 - 0.09, 0.48, 0.08], [-W / 2 - 0.04, 0.08, 0.08]], 0.004, M.wireRed);
  cable([[-W / 2 - 0.055, yProbe, 0.08], [-W / 2 - 0.11, yProbe - 0.12, 0.075], [-W / 2 - 0.1, 0.46, 0.06], [-W / 2 - 0.04, 0.08, 0.06]], 0.004, M.wireYellow);
  cable([[-W / 2 - 0.055, yProbe - 0.006, 0.08], [-W / 2 - 0.12, yProbe - 0.14, 0.055], [-W / 2 - 0.11, 0.44, 0.04], [-W / 2 - 0.04, 0.08, 0.04]], 0.004, M.cable);

  /* Capacitive soil-moisture v2.0 paddle with bright copper/gold trace stripes + 3 jumper wires */
  const mp = new THREE.Group();
  mp.position.set(W / 2 - 0.13, Y_BAFFLE, D / 2 - 0.12);
  mp.rotation.y = -0.42;
  root.add(mp);
  box(mp, 0.068, 0.28, 0.008, M.capPaddle, 0, 0.25, 0);
  box(mp, 0.068, 0.048, 0.014, M.pcbBlack, 0, 0.41, 0); // epoxy-sealed top electronics
  box(mp, 0.028, 0.014, 0.016, M.plastic, 0, 0.44, 0);
  cable([[W / 2 - 0.14, Y_BAFFLE + 0.448, D / 2 - 0.12], [W / 2 - 0.07, Y_TOP - 0.1, D / 2 - 0.08], [W / 2 + 0.04, Y_TOP - 0.08, -0.02], [W / 2 + 0.13, 1.0, 0.06]], 0.0038, M.wireRed);
  cable([[W / 2 - 0.13, Y_BAFFLE + 0.448, D / 2 - 0.12], [W / 2 - 0.06, Y_TOP - 0.08, D / 2 - 0.06], [W / 2 + 0.04, Y_TOP - 0.1, 0.0], [W / 2 + 0.13, 0.98, 0.06]], 0.0038, M.wireYellow);
  cable([[W / 2 - 0.12, Y_BAFFLE + 0.448, D / 2 - 0.12], [W / 2 - 0.05, Y_TOP - 0.06, D / 2 - 0.04], [W / 2 + 0.04, Y_TOP - 0.12, 0.02], [W / 2 + 0.13, 0.96, 0.06]], 0.0038, M.cable);

  /* Brass micro-misting nozzle + translucent silicone tube + clear side water reservoir */
  const nozzle = new THREE.Group();
  nozzle.position.copy(NOZZLE);
  nozzle.userData.action = "set_pump";
  root.add(nozzle);
  cyl(nozzle, 0.018, 0.036, M.brass, 0, 0, 0);
  mesh(nozzle, new THREE.ConeGeometry(0.016, 0.03, 16), M.brass, 0, -0.033, 0).rotation.x = Math.PI;
  const tank = new THREE.Group();
  tank.position.set(W / 2 + 0.11, 0.44, -0.2);
  root.add(tank);
  const tankShell = mesh(tank, new THREE.CylinderGeometry(0.065, 0.065, 0.24, 20), M.acrylic, 0, 0, 0, false);
  tankShell.renderOrder = 3;
  cyl(tank, 0.067, 0.014, M.anodized, 0, 0.125, 0); // cap
  cyl(tank, 0.067, 0.014, M.anodized, 0, -0.125, 0); // base
  mesh(tank, new THREE.CylinderGeometry(0.057, 0.057, 0.16, 18), M.water, 0, -0.035, 0, false); // visible water level
  const pump = new THREE.Group();
  pump.position.set(W / 2 + 0.045, 0.085, -0.2);
  pump.userData.action = "set_pump";
  root.add(pump);
  cyl(pump, 0.032, 0.11, M.pump, 0, 0, 0, "z");
  cyl(pump, 0.026, 0.03, M.alu, 0, 0, 0.07, "z");
  cable(
    [
      [W / 2 + 0.045, 0.12, -0.2],
      [W / 2 + 0.11, 0.31, -0.2],
      [W / 2 + 0.11, 0.57, -0.2],
      [W / 2 + 0.06, Y_TOP + 0.03, -0.1],
      [NOZZLE.x + 0.06, NOZZLE.y + 0.035, NOZZLE.z],
      [NOZZLE.x, NOZZLE.y + 0.02, NOZZLE.z],
    ],
    0.008,
    M.tube,
  );

  /* External matte open-top electronics box on the right side (ESP32 + 2-channel blue relay) */
  const ebox = new THREE.Group();
  ebox.position.set(W / 2 + 0.145, 0.92, 0.06);
  root.add(ebox);
  const ew = 0.24;
  const eh = 0.28;
  const ed = 0.34;
  const wt = 0.01;
  box(ebox, wt, eh, ed, M.anodized, -ew / 2, 0, 0); // back plate against bin
  box(ebox, ew, wt, ed, M.anodized, 0, -eh / 2, 0); // floor
  box(ebox, ew, eh * 0.34, wt, M.anodized, 0, -eh * 0.33, ed / 2); // low front lip so ESP32 + relay stay clearly visible
  box(ebox, ew, eh, wt, M.anodized, 0, 0, -ed / 2); // rear wall
  box(ebox, wt, eh * 0.34, ed, M.anodized, ew / 2, -eh * 0.33, 0); // low open outer rim

  // ESP32 Dev Board
  box(ebox, 0.008, 0.11, 0.062, M.pcbBlack, -0.02, 0.03, 0.07);
  box(ebox, 0.01, 0.038, 0.036, M.rfShield, -0.012, 0.052, 0.07); // metallic RF shield
  for (let i = 0; i < 6; i++) {
    box(ebox, 0.01, 0.005, 0.005, M.steel, -0.015, -0.01 + i * 0.012, 0.044);
    box(ebox, 0.01, 0.005, 0.005, M.steel, -0.015, -0.01 + i * 0.012, 0.096);
  }
  mesh(ebox, new THREE.SphereGeometry(0.005, 10, 8), new THREE.MeshBasicMaterial({ color: 0x38bdf8 }), -0.01, -0.015, 0.07, false);

  // 2-Channel Blue Relay Module
  box(ebox, 0.008, 0.095, 0.105, M.pcbBlue, -0.02, 0.025, -0.065);
  box(ebox, 0.026, 0.034, 0.032, M.relayBlue, -0.004, 0.042, -0.045);
  box(ebox, 0.026, 0.034, 0.032, M.relayBlue, -0.004, 0.042, -0.088);
  box(ebox, 0.018, 0.016, 0.086, M.pcbGreen, -0.008, -0.008, -0.065); // screw terminals

  // Neat curved jumper wires routing from electronics box into the bin frame
  cable([[W / 2 + 0.13, 0.99, 0.12], [W / 2 + 0.09, 1.12, 0.14], [W / 2 + 0.025, 1.1, 0.12], [W / 2 - 0.01, 1.05, 0.08]], 0.0045, M.wireRed);
  cable([[W / 2 + 0.13, 0.96, 0.1], [W / 2 + 0.095, 1.07, 0.09], [W / 2 + 0.025, 1.05, 0.05], [W / 2 - 0.01, 1.0, 0.03]], 0.0045, M.wireYellow);
  cable([[W / 2 + 0.13, 0.94, 0.0], [W / 2 + 0.085, 0.9, -0.02], [W / 2 + 0.04, 0.72, -0.08], [W / 2 + 0.045, 0.13, -0.18]], 0.0045, M.wireBlue);

  const mist = createMist(dot);
  root.add(mist.points);

  return {
    lidPivot,
    stirrer,
    ring,
    ringCore,
    ringHalo,
    reedLed,
    ledGlow,
    bed,
    organics,
    baffle,
    drawer,
    drawerFill,
    mist,
    pickables: [lidPivot, motor, nozzle, pump, baffle, drawer],
    textures: [dot, grain, bumpMap, birch, capPcb],
    anchors: {
      stirrer: anchor(motor, 0.05, 0.16, 0.03),
      temp: anchor(tp, 0.12, 0.0, 0.04),
      moisture: anchor(mp, 0, 0.41, 0.02),
      reed: anchor(reed, 0, 0, 0.02),
      nozzle: anchor(nozzle, 0, -0.02, 0.02),
      pile: anchor(bed.mesh, -0.12, 0.24, 0.14),
      baffle: anchor(baffle, W / 2 - 0.14, Y_BAFFLE + 0.008, D / 2 - 0.08),
      tray: anchor(drawer, -0.15, handleY, D / 2 + 0.06),
      loadcell: anchor(hx, 0.034, 0.012, 0.016),
      electronics: anchor(ebox, 0.02, 0.06, 0.0),
    },
  };
}

function disposeScene(scene: THREE.Scene) {
  scene.traverse((o) => {
    if (o instanceof THREE.InstancedMesh || o instanceof THREE.Mesh || o instanceof THREE.Points || o instanceof THREE.LineSegments) {
      o.geometry.dispose();
      const mats: THREE.Material[] = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) m.dispose();
    } else if (o instanceof THREE.Sprite) {
      o.material.dispose();
    }
  });
}

/* ───────────────────────────── Component ───────────────────────────── */

export default function HardwareSim3D({
  state,
  onCommand,
  height = 560,
  showControls = true,
  className,
  style,
}: HardwareSim3DProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const mountRef = useRef<HTMLDivElement>(null);
  const hintRef = useRef<HTMLDivElement>(null);
  const tagRefs = useRef<(HTMLDivElement | null)[]>([]);
  const leaderRefs = useRef<(SVGPathElement | null)[]>([]);
  const dotRefs = useRef<(SVGCircleElement | null)[]>([]);

  const stateRef = useRef(state);
  const onCommandRef = useRef(onCommand);
  const controlsOnRef = useRef(showControls);
  const labelsOnRef = useRef(false);
  const flashUntilRef = useRef(0);

  const [showLabels, setShowLabels] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [glFailed, setGlFailed] = useState(false);

  useEffect(() => {
    stateRef.current = state;
    onCommandRef.current = onCommand;
    controlsOnRef.current = showControls;
  });
  useEffect(() => {
    labelsOnRef.current = showLabels;
  }, [showLabels]);
  useEffect(() => {
    if (!notice) return;
    const id = window.setTimeout(() => setNotice(null), 2800);
    return () => window.clearTimeout(id);
  }, [notice]);

  const dispatch = useCallback((a: HardwareAction) => {
    const s = stateRef.current;
    const send = onCommandRef.current;
    switch (a) {
      case "set_lid":
        send(a, s.lid_open ? 0 : 1);
        break;
      case "set_stirrer":
        if (s.lid_open && !s.stirrer_on) {
          flashUntilRef.current = performance.now() + 1400;
          setNotice("Interlock engaged — close the intake lid to start the stirrer.");
          return;
        }
        send(a, s.stirrer_on ? 0 : 1);
        break;
      case "set_pump":
        send(a, s.pump_on ? 0 : 1);
        break;
      case "set_baffle":
        send(a, s.baffle_open ? 0 : 1);
        break;
      case "harvest":
        if (s.harvest_ready) send(a);
        break;
    }
  }, []);

  useEffect(() => {
    const host = hostRef.current;
    const mount = mountRef.current;
    if (!host || !mount) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
    } catch {
      setGlFailed(true);
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.NeutralToneMapping;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    const canvas = renderer.domElement;
    mount.appendChild(canvas);

    /* Scene, light, environment */
    const scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(renderer);
    const room = new RoomEnvironment();
    const envRT = pmrem.fromScene(room, 0.04);
    room.dispose();
    scene.environment = envRT.texture;
    scene.environmentIntensity = 0.6;

    /* 3-point studio lighting rig (warm key, cool fill, subtle rim) + ground contact shadow */
    scene.add(new THREE.HemisphereLight(0xfefcf8, 0xd8d3c8, 0.72));
    const key = new THREE.DirectionalLight(0xfff5e6, 1.85);
    key.position.set(2.5, 4.8, 2.8);
    key.target.position.set(0, 0.65, 0);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    Object.assign(key.shadow.camera, { left: -1.8, right: 1.8, top: 1.8, bottom: -1.8, near: 1, far: 11 });
    key.shadow.camera.updateProjectionMatrix();
    key.shadow.radius = 4;
    key.shadow.bias = -0.0004;
    key.shadow.normalBias = 0.02;
    scene.add(key, key.target);
    const fill = new THREE.DirectionalLight(0xdbeafe, 0.52);
    fill.position.set(-3.2, 2.4, 1.6);
    scene.add(fill);
    const rim = new THREE.DirectionalLight(0xe4f5ee, 0.58);
    rim.position.set(-1.6, 2.8, -3.2);
    scene.add(rim);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(8, 8), new THREE.ShadowMaterial({ opacity: 0.16 }));
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    scene.add(ground);

    const unit = buildUnit(scene);

    /* Camera + orbit */
    const camera = new THREE.PerspectiveCamera(30, 1, 0.05, 60);
    const target = new THREE.Vector3(0, 0.8, 0);
    const viewDir = new THREE.Vector3(0.62, 0.4, 0.85).normalize();
    const controls = new OrbitControls(camera, canvas);
    controls.target.copy(target);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.enablePan = false;
    controls.minDistance = 2.2;
    controls.maxDistance = 8;
    controls.minPolarAngle = 0.12;
    controls.maxPolarAngle = Math.PI * 0.49;
    controls.rotateSpeed = 0.75;
    controls.zoomSpeed = 0.7;

    const size = { w: 1, h: 1 };
    let framed = false;
    const resize = () => {
      size.w = Math.max(1, host.clientWidth);
      size.h = Math.max(1, host.clientHeight);
      renderer.setSize(size.w, size.h, false);
      camera.aspect = size.w / size.h;
      camera.updateProjectionMatrix();
      if (!framed) {
        // Fit the bin's bounding sphere once; after that the user owns the camera.
        const vHalf = THREE.MathUtils.degToRad(camera.fov / 2);
        const hHalf = Math.atan(Math.tan(vHalf) * camera.aspect);
        const dist = THREE.MathUtils.clamp(1.4 / Math.sin(Math.min(vHalf, hHalf)), controls.minDistance, controls.maxDistance);
        camera.position.copy(target).addScaledVector(viewDir, dist);
        controls.update();
        framed = true;
      }
    };
    const ro = new ResizeObserver(resize);
    ro.observe(host);
    resize();

    let onScreen = true;
    const io = new IntersectionObserver(([e]) => {
      onScreen = e.isIntersecting;
    });
    io.observe(host);

    /* Click-to-actuate + hover hint (a click is a pointer-up that barely moved) */
    const raycaster = new THREE.Raycaster();
    raycaster.params.Line = { threshold: 0.004 };
    const ndc = new THREE.Vector2();
    const pick = (ev: PointerEvent): HardwareAction | null => {
      const r = canvas.getBoundingClientRect();
      ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
      raycaster.setFromCamera(ndc, camera);
      let o: THREE.Object3D | null = raycaster.intersectObjects(unit.pickables, true)[0]?.object ?? null;
      while (o && !o.userData.action) o = o.parent;
      return (o?.userData.action as HardwareAction | undefined) ?? null;
    };
    const hideHint = () => {
      if (hintRef.current) hintRef.current.style.opacity = "0";
      canvas.style.cursor = "";
    };
    let downAt: { x: number; y: number } | null = null;
    const onDown = (ev: PointerEvent) => {
      downAt = { x: ev.clientX, y: ev.clientY };
      hideHint();
    };
    const onUp = (ev: PointerEvent) => {
      if (downAt && Math.hypot(ev.clientX - downAt.x, ev.clientY - downAt.y) < 5) {
        const a = pick(ev);
        if (a) dispatch(a);
      }
      downAt = null;
    };
    const onMove = (ev: PointerEvent) => {
      if (ev.buttons) return;
      const a = pick(ev);
      const hint = hintRef.current;
      if (!a || !hint) return hideHint();
      canvas.style.cursor = "pointer";
      const r = host.getBoundingClientRect();
      hint.textContent = hintFor(a, stateRef.current);
      hint.style.transform = `translate3d(${Math.round(ev.clientX - r.left + 14)}px,${Math.round(ev.clientY - r.top + 16)}px,0)`;
      hint.style.opacity = "1";
    };
    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointerup", onUp);
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerleave", hideHint);

    /* Hardware labels: two columns beside the bin, de-overlapped every frame */
    const corners: THREE.Vector3[] = [];
    for (const x of [-W / 2 - 0.1, W / 2 + 0.1])
      for (const y of [0, Y_TOP + 0.3]) for (const z of [-D / 2 - 0.1, D / 2 + 0.1]) corners.push(new THREE.Vector3(x, y, z));
    const v = new THREE.Vector3();
    const prevSide: number[] = LABELS.map(() => 0);
    const widths: number[] = LABELS.map(() => 0);
    type Slot = { i: number; ax: number; ay: number; y: number; side: -1 | 1 };

    const placeLabels = () => {
      const { w, h } = size;
      let minX = Infinity;
      let maxX = -Infinity;
      for (const c of corners) {
        const x = (v.copy(c).project(camera).x + 1) * 0.5 * w;
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
      }
      const cx = (minX + maxX) / 2;
      const dead = Math.max(28, (maxX - minX) * 0.12);

      const slots: Slot[] = LABELS.map((l, i) => {
        const a = unit.anchors[l.id];
        a.obj.localToWorld(v.copy(a.local)).project(camera);
        return { i, ax: (v.x + 1) * 0.5 * w, ay: (1 - v.y) * 0.5 * h, y: 0, side: 1 };
      });

      // Clearly-left/right anchors take their side; near-centre ones keep their last side
      // (hysteresis while orbiting) or fill whichever column is emptier.
      let nL = 0;
      let nR = 0;
      const flex: Slot[] = [];
      for (const s of slots) {
        const dx = s.ax - cx;
        if (Math.abs(dx) > dead) s.side = dx < 0 ? -1 : 1;
        else if (prevSide[s.i]) s.side = prevSide[s.i] < 0 ? -1 : 1;
        else {
          flex.push(s);
          continue;
        }
        if (s.side < 0) nL++;
        else nR++;
      }
      for (const s of flex) {
        s.side = nL <= nR ? -1 : 1;
        if (s.side < 0) nL++;
        else nR++;
      }

      const top = 56;
      const bottom = h - (controlsOnRef.current ? 72 : 14);
      for (const side of [-1, 1] as const) {
        const col = slots.filter((s) => s.side === side).sort((a, b) => a.ay - b.ay);
        const floor = (j: number) => (j ? col[j - 1].y + TAG_H + TAG_GAP : top);
        col.forEach((s, j) => (s.y = Math.max(s.ay - TAG_H / 2, floor(j))));
        for (let j = col.length - 1; j >= 0; j--) {
          const ceil = j === col.length - 1 ? bottom - TAG_H : col[j + 1].y - TAG_H - TAG_GAP;
          col[j].y = Math.min(col[j].y, ceil);
        }
        col.forEach((s, j) => (s.y = Math.max(s.y, floor(j))));
      }

      for (const s of slots) {
        prevSide[s.i] = s.side;
        const tag = tagRefs.current[s.i];
        const path = leaderRefs.current[s.i];
        const dot = dotRefs.current[s.i];
        if (!tag || !path || !dot) continue;
        if (!widths[s.i]) widths[s.i] = tag.offsetWidth;
        const lw = widths[s.i];
        const x = s.side < 0 ? Math.max(8, minX - COL_GAP - lw) : Math.min(w - 8 - lw, maxX + COL_GAP);
        tag.style.transform = `translate3d(${Math.round(x)}px,${Math.round(s.y)}px,0)`;
        const ex = s.side < 0 ? x + lw : x;
        const ey = s.y + TAG_H / 2;
        path.setAttribute(
          "d",
          `M${s.ax.toFixed(1)},${s.ay.toFixed(1)}L${(ex - s.side * 12).toFixed(1)},${ey.toFixed(1)}H${ex.toFixed(1)}`,
        );
        dot.setAttribute("cx", s.ax.toFixed(1));
        dot.setAttribute("cy", s.ay.toFixed(1));
      }
    };

    /* Animation loop: eases every actuator toward the latest props */
    const s0 = stateRef.current;
    const anim = {
      lid: s0.lid_open ? LID_OPEN : 0,
      baffle: s0.baffle_open ? 1 : 0,
      drawer: s0.harvest_ready ? 1 : 0,
      bed: bedHeight(s0.weight_kg),
      spin: 0,
      ring: 0,
    };
    maturityColor(s0.maturity_pct, unit.bed.mat.color);
    const tint = new THREE.Color();

    let prevWaste = s0.waste_count ?? 0;
    let prevBrowns = s0.browns_count ?? 0;
    let raf = 0;
    let last = -1;
    let clock = 0;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      const dt = last < 0 ? 1 / 60 : Math.min(0.05, Math.max(0, (now - last) / 1000));
      last = now;
      if (!onScreen) return;
      clock += dt;
      const s = stateRef.current;
      const ease = (rate: number) => 1 - Math.exp(-rate * dt);

      if ((s.waste_count ?? 0) > prevWaste) {
        prevWaste = s.waste_count ?? 0;
        triggerDrop(unit.organics, [0, 1, 2, 3]);
      }
      if ((s.browns_count ?? 0) > prevBrowns) {
        prevBrowns = s.browns_count ?? 0;
        triggerDrop(unit.organics, [4, 5]);
      }

      anim.lid += ((s.lid_open ? LID_OPEN : 0) - anim.lid) * ease(5);
      unit.lidPivot.rotation.z = anim.lid;

      anim.baffle += ((s.baffle_open ? 1 : 0) - anim.baffle) * ease(3.2);
      unit.baffle.position.z = -BAFFLE_TRAVEL * anim.baffle;

      anim.drawer += ((s.harvest_ready ? 1 : 0) - anim.drawer) * ease(3.2);
      unit.drawer.position.z = DRAWER_TRAVEL * anim.drawer;
      unit.drawerFill.scale.y = 0.04 + 0.12 * anim.drawer;

      anim.bed += (bedHeight(s.weight_kg) - anim.bed) * ease(2.5);
      shapeBed(unit.bed, anim.bed);
      const wet = clamp01(((s.moisture_pct ?? 50) - 35) / 35);
      const targetColor = maturityColor(s.maturity_pct, tint).multiplyScalar(1.08 - 0.34 * wet);
      unit.bed.mat.color.lerp(targetColor, ease(2));
      unit.bed.mat.roughness += (0.96 - 0.46 * wet - unit.bed.mat.roughness) * ease(2);

      // Reed interlock: an open lid stops the paddles dead — no spin-down.
      if (s.lid_open) anim.spin = 0;
      else anim.spin += ((s.stirrer_on ? STIR_RAD_S : 0) - anim.spin) * ease(2.2);
      unit.stirrer.rotation.y += anim.spin * dt;
      stepOrganics(unit.organics, dt, unit.bed.mesh.position.y + anim.bed, anim.spin);

      anim.ring += ((s.lid_open ? 1 : 0) - anim.ring) * ease(s.lid_open ? 14 : 4);
      const pulse = 0.5 + 0.5 * Math.sin(clock * Math.PI * 2 * 1.3);
      const boost = now < flashUntilRef.current ? 1.7 : s.stirrer_on ? 1.25 : 1;
      unit.ring.visible = anim.ring > 0.01;
      unit.ringCore.opacity = Math.min(1, anim.ring * (0.3 + 0.45 * pulse) * boost);
      unit.ringHalo.opacity = Math.min(0.5, anim.ring * 0.16 * pulse * boost);
      unit.reedLed.color.setHex(s.lid_open ? (pulse > 0.5 ? AMBER : AMBER_DIM) : GREEN);

      stepMist(unit.mist, dt, s.pump_on, unit.bed.mesh.position.y + anim.bed);
      unit.ledGlow.opacity = 0.6 + 0.25 * Math.sin(clock * 2.2);

      controls.update();
      renderer.render(scene, camera);
      if (labelsOnRef.current) placeLabels();
    };
    raf = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerleave", hideHint);
      controls.dispose();
      disposeScene(scene);
      unit.textures.forEach((t) => t.dispose());
      envRT.dispose();
      pmrem.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    };
  }, [dispatch]);

  const controls: { a: HardwareAction; label: string; status: string; tone: "" | "on" | "warn"; disabled?: boolean }[] = [
    { a: "set_lid", label: "Intake lid", status: state.lid_open ? "Open" : "Closed", tone: state.lid_open ? "warn" : "" },
    {
      a: "set_stirrer",
      label: "Stirrer",
      status: state.stirrer_on ? (state.lid_open ? "Locked" : "Running") : "Off",
      tone: state.stirrer_on ? (state.lid_open ? "warn" : "on") : "",
    },
    { a: "set_pump", label: "Mist pump", status: state.pump_on ? "Spraying" : "Off", tone: state.pump_on ? "on" : "" },
    { a: "set_baffle", label: "Baffle", status: state.baffle_open ? "Open" : "Closed", tone: state.baffle_open ? "on" : "" },
    {
      a: "harvest",
      label: "Harvest",
      status: state.harvest_ready ? "Ready" : "Curing",
      tone: state.harvest_ready ? "on" : "",
      disabled: !state.harvest_ready,
    },
  ];

  return (
    <div
      ref={hostRef}
      className={`ciq3d${className ? ` ${className}` : ""}`}
      style={{ height, ...style }}
      role="group"
      aria-label="CompostIQ 3D digital twin"
    >
      <style>{CSS}</style>
      <div ref={mountRef} className="ciq3d-canvas" aria-hidden="true" />
      {glFailed && <div className="ciq3d-fallback">WebGL isn’t available in this browser, so the 3D twin can’t render.</div>}

      <svg className="ciq3d-leaders" aria-hidden="true" style={{ display: showLabels ? undefined : "none" }}>
        {LABELS.map((l, i) => (
          <g key={l.id}>
            <path ref={(el) => void (leaderRefs.current[i] = el)} />
            <circle r={3.5} ref={(el) => void (dotRefs.current[i] = el)} />
          </g>
        ))}
      </svg>
      <div className="ciq3d-tags" style={{ display: showLabels ? undefined : "none" }}>
        {LABELS.map((l, i) => (
          <div key={l.id} className="ciq3d-tag" ref={(el) => void (tagRefs.current[i] = el)}>
            {l.text}
          </div>
        ))}
      </div>

      <div className="ciq3d-top">
        <div className="ciq3d-top-left">
          <button type="button" className="ciq3d-toggle" aria-pressed={showLabels} onClick={() => setShowLabels((v) => !v)}>
            {showLabels ? "Hide Labels" : "Labels"}
          </button>
          <span className="ciq3d-help">Drag to orbit · scroll to zoom · click a part to actuate</span>
        </div>
        <div className="ciq3d-chips" aria-live="polite">
          {state.lid_open && <span className="ciq3d-chip warn">⚠ Interlock engaged</span>}
          <span className="ciq3d-chip">{Number.isFinite(state.weight_kg) ? state.weight_kg.toFixed(1) : "—"} kg</span>
          {state.maturity_pct != null && <span className="ciq3d-chip">Maturity {Math.round(state.maturity_pct)}%</span>}
          {state.harvest_ready && <span className="ciq3d-chip ok">Ready to harvest</span>}
        </div>
      </div>

      {notice && (
        <div className="ciq3d-notice" role="status">
          {notice}
        </div>
      )}
      <div ref={hintRef} className="ciq3d-hint" aria-hidden="true" />

      {showControls && (
        <div className="ciq3d-controls" role="toolbar" aria-label="Actuators">
          {controls.map((c) => (
            <button
              key={c.a}
              type="button"
              className={`ciq3d-btn${c.tone ? ` ${c.tone}` : ""}`}
              disabled={c.disabled}
              onClick={() => dispatch(c.a)}
              title={hintFor(c.a, state)}
            >
              <span className="led" />
              {c.label}
              <span className="st">{c.status}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/* ───────────────────────────── Styles (scoped by prefix) ───────────────────────────── */

const CSS = `
.ciq3d{position:relative;overflow:hidden;isolation:isolate;container-type:inline-size;border-radius:16px;border:1px solid #E4E7E2;
  background:radial-gradient(120% 95% at 50% 30%,#FFFFFF 0%,#F4F6F3 58%,#E8ECE6 100%);color:#0F172A;
  font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;-webkit-user-select:none;user-select:none}
.ciq3d-canvas{position:absolute;inset:0}
.ciq3d-canvas canvas{display:block;width:100%;height:100%;cursor:grab;outline:none}
.ciq3d-canvas canvas:active{cursor:grabbing}
.ciq3d-fallback{position:absolute;inset:0;display:grid;place-items:center;padding:24px;text-align:center;font-size:13px;color:#64748B}
.ciq3d-leaders,.ciq3d-tags{position:absolute;inset:0;pointer-events:none}
.ciq3d-leaders{width:100%;height:100%;overflow:hidden}
.ciq3d-leaders path{fill:none;stroke:#334155;stroke-width:1;stroke-opacity:.6}
.ciq3d-leaders circle{fill:#fff;stroke:#0F172A;stroke-width:1.5}
.ciq3d-tag{position:absolute;left:0;top:0;height:${TAG_H}px;box-sizing:border-box;padding:0 10px;display:flex;align-items:center;border-radius:7px;
  background:#fff;border:1px solid #E2E8F0;box-shadow:0 1px 2px rgba(15,23,42,.06),0 8px 20px -10px rgba(15,23,42,.28);
  font-size:12px;font-weight:500;letter-spacing:.005em;white-space:nowrap;will-change:transform}
.ciq3d-top{position:absolute;top:12px;left:12px;right:12px;display:flex;justify-content:space-between;align-items:flex-start;gap:12px;pointer-events:none}
.ciq3d-top>*{pointer-events:auto}
.ciq3d-top-left{display:flex;flex-direction:column;align-items:flex-start;gap:6px}
.ciq3d-toggle{font:inherit;font-size:12.5px;font-weight:600;height:30px;padding:0 12px;border-radius:8px;border:1px solid #CBD5E1;background:#fff;color:#0F172A;
  cursor:pointer;box-shadow:0 1px 2px rgba(15,23,42,.06)}
.ciq3d-toggle:hover{border-color:#94A3B8}
.ciq3d-toggle[aria-pressed="true"]{background:#0F172A;border-color:#0F172A;color:#fff}
.ciq3d-help{font-size:11px;color:#94A3B8;padding-left:2px}
.ciq3d-chips{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:6px}
.ciq3d-chip{height:26px;box-sizing:border-box;padding:0 10px;display:inline-flex;align-items:center;border-radius:999px;font-size:12px;font-weight:500;
  font-variant-numeric:tabular-nums;color:#334155;background:rgba(255,255,255,.86);border:1px solid #E2E8F0;-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px)}
.ciq3d-chip.warn{background:#FFF7E6;border-color:#F5C46B;color:#7A4A00}
.ciq3d-chip.ok{background:#EEF6F2;border-color:#BFD8CC;color:#2F5E4C}
.ciq3d-notice{position:absolute;top:56px;left:50%;transform:translateX(-50%);max-width:calc(100% - 32px);box-sizing:border-box;padding:8px 12px;border-radius:10px;
  background:#FFF7E6;border:1px solid #F5C46B;color:#7A4A00;font-size:12.5px;font-weight:500;box-shadow:0 8px 24px -12px rgba(122,74,0,.35)}
.ciq3d-hint{position:absolute;left:0;top:0;padding:5px 8px;border-radius:6px;background:#0F172A;color:#fff;font-size:11.5px;font-weight:500;white-space:nowrap;
  pointer-events:none;opacity:0;transition:opacity .12s}
.ciq3d-controls{position:absolute;left:50%;bottom:12px;transform:translateX(-50%);display:flex;gap:2px;padding:4px;max-width:calc(100% - 24px);box-sizing:border-box;
  overflow-x:auto;border-radius:12px;background:rgba(255,255,255,.9);border:1px solid #E2E8F0;box-shadow:0 10px 30px -14px rgba(15,23,42,.3);
  -webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px)}
.ciq3d-btn{font:inherit;font-size:12.5px;font-weight:600;height:34px;padding:0 12px;border:0;border-radius:9px;background:transparent;color:#1E293B;
  display:inline-flex;align-items:center;gap:8px;white-space:nowrap;cursor:pointer}
.ciq3d-btn:hover:not(:disabled){background:#F1F5F9}
.ciq3d-btn:focus-visible{outline:2px solid #4B7F6A;outline-offset:1px}
.ciq3d-btn:disabled{opacity:.45;cursor:not-allowed}
.ciq3d-btn .led{width:8px;height:8px;border-radius:50%;background:#CBD5E1}
.ciq3d-btn.on .led{background:${"#22C55E"};box-shadow:0 0 0 3px rgba(34,197,94,.18)}
.ciq3d-btn.warn .led{background:#F59E0B;box-shadow:0 0 0 3px rgba(245,158,11,.22)}
.ciq3d-btn .st{font-weight:500;color:#94A3B8}
@container (max-width: 640px){.ciq3d-help,.ciq3d-btn .st{display:none}}
`;
