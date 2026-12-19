"""
CompostIQ demo seed (idempotent).

Creates GreenPark CHS (Thane), the four role users and three batches with
realistic thermophilic temperature curves, moisture and mass-loss history,
plus a hash-chained event log for each Digital Passport. B-2026-102 ships
with a passed operator inspection and a verified passport.
"""
from __future__ import annotations

import json
import math
import random
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

import ai_engine as ai
from models import (Base, Batch, BatchStatus, MarketListing, MarketOrder, ReuseEntry, Role, SensorReading,
                    SessionLocal, Society, User, engine, log_event, utcnow, verify_chain)

SOCIETY = {"name": "GreenPark CHS", "city": "Thane, Maharashtra", "households": 120, "unit_id": "CIQ-GPK-01"}

USERS = [
    ("admin", "Priya Deshmukh (Society Secretary)", Role.ADMIN),
    ("operator", "Ramesh Patil", Role.OPERATOR),
    ("buyer", "Sahyadri Urban Farms", Role.BUYER),
    ("platform", "CompostIQ Platform Ops", Role.PLATFORM),
]

SAMPLE_EVERY_H = 2.0

# keyframes: (hour since start, core °C, moisture %). The last keyframe is the current reading.
BATCHES: list[dict[str, Any]] = [
    {
        "id": "B-2026-102", "status": BatchStatus.READY, "intake_kg": 20.5, "browns_kg": 4.1,
        "weight_kg": 13.4, "age_h": 816, "curing_at_h": 300, "ready_at_h": 790,
        "keyframes": [(0, 28.0, 59.0), (12, 41.0, 57.0), (30, 59.0, 55.0), (72, 63.5, 52.0),
                      (150, 60.0, 50.0), (240, 53.0, 49.0), (300, 47.0, 48.0), (420, 38.0, 46.0),
                      (560, 32.5, 45.0), (700, 30.4, 44.5), (816, 29.8, 44.0)],
        "inspection": {"at_h": 800, "operator": "Ramesh Patil", "verified_weight_kg": 13.4,
                       "notes": "Dark, crumbly, earthy smell. No plastic or glass on the 4 mm sieve."},
    },
    {
        "id": "B-2026-103", "status": BatchStatus.CURING, "intake_kg": 22.0, "browns_kg": 4.4,
        "weight_kg": 17.6, "age_h": 504, "curing_at_h": 288,
        "keyframes": [(0, 28.0, 60.0), (12, 40.0, 58.0), (30, 58.0, 55.0), (60, 63.0, 53.0),
                      (120, 61.5, 51.0), (200, 57.0, 50.0), (288, 50.0, 49.0), (360, 42.0, 48.0),
                      (432, 37.5, 47.0), (504, 34.2, 46.0)],
    },
    {
        "id": "B-2026-104", "status": BatchStatus.ACTIVE, "intake_kg": 18.4, "browns_kg": 2.5,
        "weight_kg": 19.5, "age_h": 72,
        "keyframes": [(0, 28.5, 58.0), (10, 36.0, 57.0), (24, 49.0, 55.0), (40, 57.5, 53.0),
                      (56, 58.2, 51.0), (72, 56.4, 49.0)],
    },
]


def _interp(keyframes: list[tuple[float, float, float]], h: float) -> tuple[float, float]:
    for (h0, t0, m0), (h1, t1, m1) in zip(keyframes, keyframes[1:]):
        if h0 <= h <= h1:
            f = 0.0 if h1 == h0 else (h - h0) / (h1 - h0)
            return t0 + f * (t1 - t0), m0 + f * (m1 - m0)
    return keyframes[-1][1], keyframes[-1][2]


def _weight_at(spec: dict[str, Any], h: float) -> float:
    """Front-loaded exponential mass loss from inputs to the current weight."""
    inputs = spec["intake_kg"] + spec["browns_kg"]
    k = 2.0 / spec["age_h"]
    return inputs - (inputs - spec["weight_kg"]) * (1 - math.exp(-k * h)) / (1 - math.exp(-k * spec["age_h"]))


def _profile(spec: dict[str, Any], rng: random.Random) -> list[tuple[float, float, float, float]]:
    age = spec["age_h"]
    hours = [i * SAMPLE_EVERY_H for i in range(int(age // SAMPLE_EVERY_H) + 1)]
    if hours[-1] < age:
        hours.append(float(age))
    rows = []
    for h in hours:
        t, m = _interp(spec["keyframes"], h)
        w = _weight_at(spec, h)
        if h < age:  # sensor noise on history; the final point is the exact current reading
            t += rng.gauss(0, 0.25 if t > 45 else 0.1)
            m += rng.gauss(0, 0.15)
            w += rng.gauss(0, 0.02)
        rows.append((h, round(t, 2), round(m, 2), round(w, 3)))
    return rows


def _seed_batch(db: Session, society: Society, spec: dict[str, Any], rng: random.Random, now: datetime) -> None:
    started = now - timedelta(hours=spec["age_h"])

    def at(h: float) -> datetime:
        return started + timedelta(hours=h)

    rows = _profile(spec, rng)
    final_t, final_m = spec["keyframes"][-1][1], spec["keyframes"][-1][2]
    b = Batch(id=spec["id"], society_id=society.id, status=spec["status"],
              intake_kg=spec["intake_kg"], browns_kg=spec["browns_kg"], water_added_kg=0.0,
              core_temp_c=final_t, moisture_pct=final_m, current_weight_kg=spec["weight_kg"],
              started_at=started, passport_verified=False)
    if spec.get("curing_at_h"):
        b.curing_started_at = at(spec["curing_at_h"])
    if spec.get("ready_at_h"):
        b.ready_at = at(spec["ready_at_h"])
    db.add(b)
    db.flush()
    db.add_all(SensorReading(batch_id=b.id, ts=at(h), temp_c=t, moisture_pct=m, weight_kg=w) for h, t, m, w in rows)

    def thermal_until(h_cut: float) -> dict[str, Any]:
        return ai.thermal_profile([(at(h), t) for h, t, _, _ in rows if h <= h_cut])

    events: list[tuple[float, str, str, str, dict[str, Any]]] = [
        (0.0, "BATCH_STARTED", "operator", f"Batch opened in the Stage-1 active chamber of {society.unit_id}",
         {"unit_id": society.unit_id}),
        (0.05, "INTAKE", "operator", f"{spec['intake_kg']} kg segregated wet waste from {society.name} (Wings A–D)",
         {"food_waste_kg": spec["intake_kg"], "source": society.name}),
        (0.25, "ADD_BROWNS", "operator", f"{spec['browns_kg']} kg dry leaves and cocopeat added for C:N balance",
         {"browns_kg": spec["browns_kg"]}),
    ]
    active_end = spec.get("curing_at_h") or spec["age_h"]
    h = 12.0
    while h < active_end:
        t, _ = _interp(spec["keyframes"], h)
        events.append((h, "STIR", "operator", "Scheduled aeration cycle (10 s)", {"runtime_s": 10, "core_temp_c": round(t, 1)}))
        h += 24.0
    if spec.get("curing_at_h"):
        th = thermal_until(spec["curing_at_h"])
        events.append((spec["curing_at_h"], "STAGE_TRANSFER", "operator",
                       "Moved Stage 1 → Stage 2 curing bay through the transfer baffle",
                       {"from": BatchStatus.ACTIVE, "to": BatchStatus.CURING, "gate": "pathogen_reduction",
                        "gate_met": th["hours_at_or_above_55c"] >= ai.PATHOGEN_HOURS,
                        "hours_at_or_above_55c": th["hours_at_or_above_55c"], "heat_dose_deg_h": th["heat_dose_deg_h"]}))
    if spec.get("ready_at_h"):
        h_r = spec["ready_at_h"]
        th = thermal_until(h_r)
        _, m_r = _interp(spec["keyframes"], h_r)
        inputs = spec["intake_kg"] + spec["browns_kg"]
        loss = (inputs - _weight_at(spec, h_r)) / inputs
        score = ai.maturity_score(th["heat_dose_deg_h"], ai.moisture_fit(m_r), loss)["score_pct"]
        events.append((h_r, "STATUS_CHANGED", "operator",
                       "Curing complete: core stable near ambient. Marked READY_FOR_HARVEST",
                       {"from": BatchStatus.CURING, "to": BatchStatus.READY, "maturity_score_pct": score}))

    for h, etype, actor, detail, data in sorted(events, key=lambda e: e[0]):
        log_event(db, b.id, etype, detail, actor=actor, data=data, ts=at(h))

    insp = spec.get("inspection")
    if insp:
        ts_i = at(insp["at_h"])
        b.visual_ok = b.odor_ok = b.contaminants_free = True
        b.inspection_passed = True
        b.inspected_by, b.inspected_at, b.inspection_notes = insp["operator"], ts_i, insp["notes"]
        b.verified_weight_kg, b.weight_source = insp["verified_weight_kg"], "SCALE"
        log_event(db, b.id, "INSPECTION_PASSED", f"Operator inspection passed ({insp['operator']})",
                  actor=insp["operator"], ts=ts_i,
                  data={"visual_ok": True, "odor_ok": True, "contaminants_free": True,
                        "verified_weight_kg": insp["verified_weight_kg"], "weight_source": "SCALE",
                        "notes": insp["notes"]})
        chain = verify_chain(db, b.id)
        pv = log_event(db, b.id, "PASSPORT_VERIFIED", "Digital passport verified: event chain intact, inspection passed",
                       actor="platform", ts=ts_i + timedelta(minutes=5),
                       data={"events_verified": chain["event_count"], "chain_head_before": chain["head_hash"],
                             "verified_weight_kg": insp["verified_weight_kg"]})
        b.passport_verified, b.passport_hash, b.passport_verified_at = True, pv.hash, pv.ts


def seed_marketplace_and_reuse(db: Session) -> bool:
    """Idempotently seed MarketListing, MarketOrder, and ReuseEntry rows."""
    changed = False
    now = utcnow()
    soc = db.scalar(select(Society).order_by(Society.id).limit(1))
    soc_name = soc.name if soc else SOCIETY["name"]
    pin_code = "400601"

    if db.scalar(select(MarketListing).limit(1)) is None:
        db.add_all([
            MarketListing(
                id="L-01",
                title="Premium bio-active compost",
                grade="A",
                bag_kg=25,
                price_inr=350.0,
                bags_available=12,
                source_batch_ids_json=json.dumps(["B-2026-102"]),
                tag="100% kitchen waste",
                pin_code=pin_code,
                society_name=soc_name,
                paused=False,
                created_at=now - timedelta(days=3),
            ),
            MarketListing(
                id="L-02",
                title="Bulk organic soil enhancer",
                grade="A",
                bag_kg=50,
                price_inr=620.0,
                bags_available=6,
                source_batch_ids_json=json.dumps(["B-2026-102"]),
                tag="High humus · 50 kg",
                pin_code=pin_code,
                society_name=soc_name,
                paused=False,
                created_at=now - timedelta(days=2),
            ),
            MarketListing(
                id="L-03",
                title="Terrace garden compost blend",
                grade="B",
                bag_kg=25,
                price_inr=320.0,
                bags_available=8,
                source_batch_ids_json=json.dumps(["B-2026-102"]),
                tag="Sieves 4 mm",
                pin_code=pin_code,
                society_name=soc_name,
                paused=False,
                created_at=now - timedelta(days=1),
            ),
        ])
        changed = True

    if db.scalar(select(MarketOrder).limit(1)) is None:
        db.add(MarketOrder(
            id="ORD-2412",
            listing_id="L-01",
            listing_title="Premium bio-active compost",
            bags=2,
            total_inr=700.0,
            buyer="GreenRoots Nursery",
            status="ready_for_pickup",
            created_at=now - timedelta(days=2),
        ))
        changed = True

    if db.scalar(select(ReuseEntry).limit(1)) is None:
        db.add_all([
            ReuseEntry(
                id="R-0001",
                batch_id="B-2026-102",
                kg=2.5,
                location="Podium garden beds",
                note="Top-dressed hibiscus and tulsi beds.",
                logged_by="Meera Kulkarni",
                at=now - timedelta(days=4),
            ),
            ReuseEntry(
                id="R-0002",
                batch_id="B-2026-102",
                kg=1.5,
                location="Terrace planters, Tower B",
                note="Seasonal potting mix refresh.",
                logged_by="Ramesh Patil",
                at=now - timedelta(days=2),
            ),
        ])
        changed = True

    if changed:
        db.commit()
    return changed


def seed_hourly_history(db: Session) -> bool:
    """Ensure the active batch has at least 24 realistic hourly readings in the last 24 h."""
    active = db.scalar(select(Batch).where(Batch.status == BatchStatus.ACTIVE).order_by(Batch.started_at.desc()).limit(1))
    if not active:
        return False
    now = utcnow()
    cutoff = now - timedelta(hours=24)
    recent = db.scalars(
        select(SensorReading)
        .where(SensorReading.batch_id == active.id, SensorReading.ts >= cutoff)
        .order_by(SensorReading.ts)
    ).all()
    if len(recent) >= 24:
        return False
    # Seed 24 evenly spaced hourly readings ending at the current batch state.
    existing_ts = {r.ts.replace(minute=0, second=0, microsecond=0) for r in recent}
    rng = random.Random(4242)
    base_temp = active.core_temp_c
    base_moist = active.moisture_pct
    base_wt = active.current_weight_kg
    added = False
    for h in range(23, -1, -1):
        ts = (now - timedelta(hours=h)).replace(minute=0, second=0, microsecond=0)
        if ts in existing_ts:
            continue
        wave = math.sin((24 - h) / 24.0 * math.pi * 2.0) * 1.4
        t = round(base_temp - (0.35 if h > 0 else 0.0) + wave + rng.uniform(-0.25, 0.25), 2)
        m = round(base_moist + math.cos(h / 5.0) * 0.9 + rng.uniform(-0.2, 0.2), 2)
        w = round(max(1.0, base_wt - h * 0.04 + rng.uniform(-0.05, 0.05)), 2)
        db.add(SensorReading(batch_id=active.id, ts=ts, temp_c=t, moisture_pct=m, weight_kg=w))
        added = True
    if added:
        db.commit()
    return added


def seed_database(db: Session) -> bool:
    """Seed once. Returns True if data was inserted, False if the DB was already seeded."""
    inserted = False
    if db.scalar(select(Society).limit(1)) is None:
        rng = random.Random(2026)
        now = utcnow()
        society = Society(**SOCIETY)
        db.add(society)
        db.flush()
        db.add_all(User(username=u, full_name=n, role=r, society_id=society.id) for u, n, r in USERS)
        for spec in BATCHES:
            _seed_batch(db, society, spec, rng, now)
        db.commit()
        inserted = True
    if seed_marketplace_and_reuse(db):
        inserted = True
    if seed_hourly_history(db):
        inserted = True
    return inserted


def reset_database() -> None:
    """Drop every table and re-seed (used by POST /api/demo/reset and COMPOSTIQ_RESET_ON_START=1)."""
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    with SessionLocal() as db:
        seed_database(db)


if __name__ == "__main__":
    reset_database()
    print("CompostIQ database reset and seeded.")
