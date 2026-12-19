"""
CompostIQ Explainable AI engine.

Deterministic, physics-guided scoring: no ML model and no API keys. Every number
returned traces back to a constant or formula in this file, and every result
carries plain-English `reasons` so an operator can see *why*.

  M%   calibrated moisture + status band
       OPTIMAL 45–55 % · SLIGHTLY_DRY 42–45 % · TOO_DRY < 42 % · SLIGHTLY_WET 55–60 % · TOO_WET > 60 %

  S_M  maturity readiness score (0–100 %)
       S_M = 45 % · H + 35 % · M_fit + 20 % · L
         H     = heat dose above 50 °C (°C·h) / HEAT_DOSE_TARGET_DEG_H, capped at 1
         M_fit = 1 inside 45–55 %, falling linearly to 0 at 15 points outside the band
         L     = mass-loss ratio / MASS_LOSS_TARGET, capped at 1

  Gates (reported next to S_M, never folded into it)
       pathogen reduction : ≥ 72 h cumulative at ≥ 55 °C
       stability          : core ≤ ambient + 6 °C, ≤ 2 °C swing over the last 48 h, ≥ 48 h of history

Weights produced here are always flagged `is_estimate: true`. The only
non-estimate weight is `verified_weight_kg`, attested by an operator at inspection.
"""
from __future__ import annotations

import math
from datetime import datetime
from typing import Any, Optional, Sequence

MODEL_VERSION = "compostiq-xai-1.0 (deterministic, physics-guided)"
AMBIENT_C = 28.0  # Thane, December daytime

# Moisture — calibrated M %, wet basis
OPTIMAL_LOW, OPTIMAL_HIGH = 45.0, 55.0
DRY_LIMIT, WET_LIMIT = 42.0, 60.0
MOISTURE_FIT_FALLOFF = 15.0
# Two-point probe calibration: M_cal = gain·raw + offset + temp_coeff·(T − 25 °C).
# Identity by default; replace with your bench-calibration coefficients.
MOISTURE_CAL = {"gain": 1.0, "offset": 0.0, "temp_coeff_per_c": 0.0}

# Maturity score
W_HEAT, W_MOISTURE, W_MASS = 0.45, 0.35, 0.20
HEAT_THRESHOLD_C = 50.0
HEAT_DOSE_TARGET_DEG_H = 1000.0  # full thermophilic stabilisation dose
MASS_LOSS_TARGET = 0.40          # ~40 % mass loss ≈ well-decomposed
READY_SCORE_PCT = 85.0

# Gates
PATHOGEN_TEMP_C = 55.0
PATHOGEN_HOURS = 72.0
STABILITY_DELTA_MAX_C = 6.0
STABILITY_SWING_MAX_C = 2.0
STABILITY_WINDOW_H = 48.0
MAX_SEGMENT_H = 6.0  # longer telemetry gaps are excluded rather than interpolated

# Mass balance (shared with the digital twin)
FOOD_WASTE_MOISTURE_PCT = 75.0
BROWNS_MOISTURE_PCT = 15.0
MIST_STEP_PCT = 6.0
EXPECTED_FINAL_MASS_LOSS = 0.45

# Impact factors — placeholder defaults for the prototype, replace with your MRV method
LANDFILL_CO2E_KG_PER_KG = 0.50
COMPOSTING_CO2E_KG_PER_KG = 0.05


def _r(x: Optional[float], n: int = 2) -> Optional[float]:
    return None if x is None else round(float(x), n)


# ──────────────────────────────────────────────────────────────────────────────
# Moisture
# ──────────────────────────────────────────────────────────────────────────────
def calibrate_moisture(raw_pct: float, temp_c: float = 25.0) -> float:
    c = MOISTURE_CAL
    m = c["gain"] * raw_pct + c["offset"] + c["temp_coeff_per_c"] * (temp_c - 25.0)
    return round(min(100.0, max(0.0, m)), 2)


def moisture_status(m_pct: float) -> str:
    if m_pct < DRY_LIMIT:
        return "TOO_DRY"
    if m_pct < OPTIMAL_LOW:
        return "SLIGHTLY_DRY"
    if m_pct <= OPTIMAL_HIGH:
        return "OPTIMAL"
    if m_pct <= WET_LIMIT:
        return "SLIGHTLY_WET"
    return "TOO_WET"


def moisture_fit(m_pct: float) -> float:
    if OPTIMAL_LOW <= m_pct <= OPTIMAL_HIGH:
        return 1.0
    dist = OPTIMAL_LOW - m_pct if m_pct < OPTIMAL_LOW else m_pct - OPTIMAL_HIGH
    return round(max(0.0, 1.0 - dist / MOISTURE_FIT_FALLOFF), 4)


_MOISTURE_TEXT = {
    "OPTIMAL": "inside the 45–55% optimal band, so microbes have water without blocking airflow",
    "SLIGHTLY_DRY": "just under the 45% optimum; microbial activity slows if it keeps drying",
    "TOO_DRY": "below 42%, so microbial activity is water-limited",
    "SLIGHTLY_WET": "above the 55% optimum; pore space is starting to fill with water",
    "TOO_WET": "above 60%, so pores flood and the pile risks going anaerobic (odour, methane)",
}


# ──────────────────────────────────────────────────────────────────────────────
# Thermal history
# ──────────────────────────────────────────────────────────────────────────────
def _excess(a: float, b: float, dt_h: float, thr: float) -> float:
    """Exact ∫ max(0, T − thr) dt for T varying linearly from a to b over dt_h."""
    if a >= thr and b >= thr:
        return dt_h * ((a + b) / 2.0 - thr)
    if a < thr and b < thr:
        return 0.0
    hi, lo = max(a, b), min(a, b)
    frac = (hi - thr) / (hi - lo)
    return 0.5 * frac * dt_h * (hi - thr)


def _time_above(a: float, b: float, dt_h: float, thr: float) -> float:
    if a >= thr and b >= thr:
        return dt_h
    if a < thr and b < thr:
        return 0.0
    hi, lo = max(a, b), min(a, b)
    return dt_h * (hi - thr) / (hi - lo)


def thermal_profile(readings: Sequence[tuple[datetime, float]]) -> dict[str, Any]:
    pts = sorted(((ts, float(t)) for ts, t in readings), key=lambda p: p[0])
    if not pts:
        return {"heat_dose_deg_h": 0.0, "hours_at_or_above_55c": 0.0, "peak_temp_c": None,
                "swing_48h_c": None, "history_h": 0.0, "data_gaps": 0, "samples": 0}
    heat = hot = 0.0
    gaps = 0
    for (t0, a), (t1, b) in zip(pts, pts[1:]):
        dt_h = (t1 - t0).total_seconds() / 3600.0
        if dt_h <= 0:
            continue
        if dt_h > MAX_SEGMENT_H:
            gaps += 1
            continue
        heat += _excess(a, b, dt_h, HEAT_THRESHOLD_C)
        hot += _time_above(a, b, dt_h, PATHOGEN_TEMP_C)
    last_ts = pts[-1][0]
    window = [t for ts, t in pts if (last_ts - ts).total_seconds() <= STABILITY_WINDOW_H * 3600]
    return {
        "heat_dose_deg_h": round(heat, 1),
        "hours_at_or_above_55c": round(hot, 1),
        "peak_temp_c": round(max(t for _, t in pts), 2),
        "swing_48h_c": round(max(window) - min(window), 2),
        "history_h": round((last_ts - pts[0][0]).total_seconds() / 3600.0, 1),
        "data_gaps": gaps,
        "samples": len(pts),
    }


# ──────────────────────────────────────────────────────────────────────────────
# Maturity score S_M
# ──────────────────────────────────────────────────────────────────────────────
def maturity_score(heat_dose_deg_h: float, m_fit: float, mass_loss_ratio: float) -> dict[str, Any]:
    h = min(1.0, max(0.0, heat_dose_deg_h / HEAT_DOSE_TARGET_DEG_H))
    l = min(1.0, max(0.0, mass_loss_ratio / MASS_LOSS_TARGET))
    h_pts, m_pts, l_pts = 100 * W_HEAT * h, 100 * W_MOISTURE * m_fit, 100 * W_MASS * l
    return {
        "score_pct": round(h_pts + m_pts + l_pts, 1),
        "formula": "S_M = 45%·H(heat dose >50°C) + 35%·M_fit + 20%·L(mass loss)",
        "components": [
            {"name": "heat_dose_above_50C", "weight": W_HEAT, "value_deg_h": round(heat_dose_deg_h, 1),
             "target_deg_h": HEAT_DOSE_TARGET_DEG_H, "normalized": round(h, 4), "points": round(h_pts, 2)},
            {"name": "moisture_fit", "weight": W_MOISTURE, "normalized": round(m_fit, 4), "points": round(m_pts, 2)},
            {"name": "mass_loss_ratio", "weight": W_MASS, "ratio": round(mass_loss_ratio, 4),
             "target_ratio": MASS_LOSS_TARGET, "normalized": round(l, 4), "points": round(l_pts, 2)},
        ],
    }


def grade_compost(score_pct: float, moisture_pct: float, contaminants_free: Optional[bool]) -> str:
    if contaminants_free and score_pct >= 90 and 35.0 <= moisture_pct <= OPTIMAL_HIGH:
        return "A"
    if contaminants_free and score_pct >= 80:
        return "B"
    return "C"


# ──────────────────────────────────────────────────────────────────────────────
# Recommendation
# ──────────────────────────────────────────────────────────────────────────────
def _browns_to_reach(m_pct: float, weight_kg: float, target_pct: float) -> float:
    """Mass balance: kg of browns (15 % moisture) that bring the pile down to target_pct."""
    kg = weight_kg * (m_pct - target_pct) / (target_pct - BROWNS_MOISTURE_PCT)
    return max(0.1, math.ceil(kg * 10) / 10)


def _recommend(*, status: str, m: float, m_status: str, temp_c: float, weight_kg: float,
               pathogen_met: bool, ready: bool, inspection_passed: Optional[bool],
               fault_code: Optional[str], lid_open: bool) -> dict[str, Any]:
    def act(action: str, detail: str, priority: str = "MEDIUM", command: Optional[dict] = None) -> dict:
        return {"action": action, "priority": priority, "detail": detail, "unit_command": command}

    if fault_code:
        return act("RESET_FAULT", f"A {fault_code} fault is latched. Check the chamber, close the lid, then send RESET_FAULT.",
                   "HIGH", {"action": "RESET_FAULT"})
    if status == "ACTIVE":
        if lid_open:
            return act("CLOSE_LID", "Lid is open: the core is losing heat and the stirrer is locked. Close it once loading is done.",
                       "HIGH", {"action": "TOGGLE_LID"})
        if m_status == "TOO_WET":
            kg = _browns_to_reach(m, weight_kg, 55.0)
            return act("ADD_BROWNS", f"Add about {kg:.1f} kg of dry browns (leaves, sawdust, cocopeat), then stir, to bring moisture back to ~55%.",
                       "HIGH", {"action": "ADD_BROWNS", "value": min(kg, 10.0)})
        if m_status == "TOO_DRY":
            cycles = max(1, math.ceil((OPTIMAL_LOW + 2 - m) / MIST_STEP_PCT))
            return act("MIST", f"Run {cycles} mist cycle(s) (+{MIST_STEP_PCT:.0f}% each, 3 s max), then STIR so the post-mix re-check reads a mixed pile.",
                       "HIGH", {"action": "MIST", "value": 3})
        if temp_c > 65:
            return act("STIR", "Core is above 65 °C, which starts to kill the composting microbes. Stir to release heat.",
                       "HIGH", {"action": "STIR", "value": 15})
        if m_status == "SLIGHTLY_WET":
            kg = _browns_to_reach(m, weight_kg, 52.0)
            return act("ADD_BROWNS", f"Moisture is drifting wet. Add about {kg:.1f} kg of browns to keep air spaces open.",
                       "MEDIUM", {"action": "ADD_BROWNS", "value": min(kg, 10.0)})
        if m_status == "SLIGHTLY_DRY":
            return act("MIST", "Moisture is drifting dry. One 3 s mist cycle followed by a stir brings it back into band.",
                       "MEDIUM", {"action": "MIST", "value": 3})
        if temp_c < 40 and not pathogen_met:
            return act("STIR", "Core is below 40 °C before the sanitisation benchmark is met. Stir to aerate; if it stays cool, add fresh greens.",
                       "MEDIUM", {"action": "STIR", "value": 10})
        if pathogen_met:
            return act("ADVANCE_TO_CURING", "Pathogen-reduction benchmark met. Open the transfer baffle and advance the batch to Stage-2 curing.")
        return act("MONITOR", "Thermophilic phase is on track. Keep the lid closed and stir once per shift.", "LOW")
    if status == "CURING":
        if m_status in ("TOO_DRY", "SLIGHTLY_DRY"):
            return act("MANUAL_WATER", "Curing bay is drying out. Sprinkle water by hand and turn the pile (Stage 2 has no mist pump).")
        if m_status in ("TOO_WET", "SLIGHTLY_WET"):
            return act("MANUAL_BROWNS", "Curing bay is wet. Fold in dry browns by hand to restore airflow.")
        if ready:
            return act("ADVANCE_TO_READY", "All AI gates pass. Advance to READY_FOR_HARVEST and request the operator inspection.")
        return act("CONTINUE_CURING", "Keep curing until the core settles near ambient and stops swinging.", "LOW")
    if status == "READY_FOR_HARVEST":
        if inspection_passed:
            return act("LIST_ON_MARKETPLACE", "Inspection passed and passport verified. List the batch on the marketplace.", "LOW")
        if inspection_passed is False:
            return act("REWORK_AND_REINSPECT", "The last inspection failed. Fix the flagged issue (sieve out contaminants or cure longer), then re-inspect.", "HIGH")
        return act("INSPECT", "Ready for the operator inspection gate (visual, odour and contaminant check).")
    if status == "HARVESTED":
        return act("LIST_ON_MARKETPLACE", "Harvested and verified. List it on the marketplace.", "LOW")
    return act("NONE", "No process action needed: the batch is on the marketplace or sold.", "LOW")


# ──────────────────────────────────────────────────────────────────────────────
# Main entry point
# ──────────────────────────────────────────────────────────────────────────────
def analyze_batch(*, status: str, readings: Sequence[tuple[datetime, float]], temp_c: float,
                  moisture_pct: float, inputs_kg: float, current_weight_kg: float,
                  verified_weight_kg: Optional[float] = None, weight_source: Optional[str] = None,
                  inspection_passed: Optional[bool] = None, fault_code: Optional[str] = None,
                  lid_open: bool = False, ambient_c: float = AMBIENT_C) -> dict[str, Any]:
    m_cal = calibrate_moisture(moisture_pct, temp_c)
    m_status = moisture_status(m_cal)
    fit = moisture_fit(m_cal)
    th = thermal_profile(readings)
    loss = max(0.0, (inputs_kg - current_weight_kg) / inputs_kg) if inputs_kg > 0 else 0.0
    mat = maturity_score(th["heat_dose_deg_h"], fit, loss)
    score = mat["score_pct"]

    delta = temp_c - ambient_c
    swing = th["swing_48h_c"]
    pathogen_met = th["hours_at_or_above_55c"] >= PATHOGEN_HOURS
    delta_ok = delta <= STABILITY_DELTA_MAX_C
    swing_ok = swing is not None and swing <= STABILITY_SWING_MAX_C
    history_ok = th["history_h"] >= STABILITY_WINDOW_H
    stability_met = delta_ok and swing_ok and history_ok
    score_met = score >= READY_SCORE_PCT
    ready = pathogen_met and stability_met and score_met

    h_pts, m_pts, l_pts = (c["points"] for c in mat["components"])
    reasons = [
        f"Moisture reads {m_cal:.1f}%: {_MOISTURE_TEXT[m_status]}.",
        f"Core has logged {th['heat_dose_deg_h']:.0f} °C·h above 50 °C, "
        f"{min(100.0, 100 * th['heat_dose_deg_h'] / HEAT_DOSE_TARGET_DEG_H):.0f}% of the {HEAT_DOSE_TARGET_DEG_H:.0f} °C·h stabilisation dose.",
        (f"Pathogen-reduction benchmark met: {th['hours_at_or_above_55c']:.0f} h at ≥55 °C (needs {PATHOGEN_HOURS:.0f} h)."
         if pathogen_met else
         f"Only {th['hours_at_or_above_55c']:.0f} of {PATHOGEN_HOURS:.0f} h at ≥55 °C so far; the batch must stay hot before it moves to curing."),
        f"Mass is down {loss * 100:.1f}% from {inputs_kg:.1f} kg of inputs; about {MASS_LOSS_TARGET * 100:.0f}% loss marks a well-decomposed batch.",
    ]
    if not history_ok:
        reasons.append(f"Only {th['history_h']:.0f} h of telemetry so far; the stability check needs {STABILITY_WINDOW_H:.0f} h.")
    elif stability_met:
        reasons.append(f"Core is {delta:+.1f} °C vs ambient with a {swing:.1f} °C swing over 48 h, so it is biologically stable.")
    else:
        why = []
        if not delta_ok:
            why.append(f"still {delta:.1f} °C above ambient (limit {STABILITY_DELTA_MAX_C:.0f} °C)")
        if not swing_ok:
            why.append(f"swung {swing:.1f} °C in the last 48 h (limit {STABILITY_SWING_MAX_C:.0f} °C)")
        reasons.append("Not yet stable: " + " and ".join(why) + ".")
    if th["data_gaps"]:
        reasons.append(f"{th['data_gaps']} telemetry gap(s) longer than {MAX_SEGMENT_H:.0f} h were excluded from the heat dose.")
    reasons.append(
        f"S_M = {score:.1f}% (heat {h_pts:.1f} + moisture {m_pts:.1f} + mass loss {l_pts:.1f} points), "
        + ("at or above" if score_met else "below") + f" the {READY_SCORE_PCT:.0f}% readiness threshold."
    )

    projected = min(current_weight_kg, inputs_kg * (1 - EXPECTED_FINAL_MASS_LOSS))
    return {
        "model": MODEL_VERSION,
        "is_estimate": True,
        "moisture": {
            "raw_pct": _r(moisture_pct), "calibrated_pct": m_cal, "status": m_status,
            "optimal_band_pct": [OPTIMAL_LOW, OPTIMAL_HIGH], "too_dry_below_pct": DRY_LIMIT,
            "too_wet_above_pct": WET_LIMIT, "fit": fit, "calibration": MOISTURE_CAL,
        },
        "thermal": {**th, "current_temp_c": _r(temp_c), "ambient_c": ambient_c},
        "maturity": mat,
        "gates": {
            "pathogen_reduction": {"met": pathogen_met, "hours_at_or_above_55c": th["hours_at_or_above_55c"],
                                   "required_h": PATHOGEN_HOURS},
            "stability": {"met": stability_met, "delta_vs_ambient_c": _r(delta), "max_delta_c": STABILITY_DELTA_MAX_C,
                          "swing_48h_c": swing, "max_swing_c": STABILITY_SWING_MAX_C,
                          "history_h": th["history_h"], "required_history_h": STABILITY_WINDOW_H},
            "score_threshold": {"met": score_met, "score_pct": score, "required_pct": READY_SCORE_PCT},
        },
        "ready": ready,
        "readiness": "READY" if ready else ("CURING_REQUIRED" if pathogen_met else "THERMOPHILIC_PHASE"),
        "reasons": reasons,
        "recommended_action": _recommend(status=status, m=m_cal, m_status=m_status, temp_c=temp_c,
                                         weight_kg=current_weight_kg, pathogen_met=pathogen_met, ready=ready,
                                         inspection_passed=inspection_passed, fault_code=fault_code, lid_open=lid_open),
        "weights": {
            "estimated_yield_kg": _r(projected),
            "is_estimate": True,
            "basis": f"inputs × (1 − {EXPECTED_FINAL_MASS_LOSS:.2f} expected total mass loss), capped at the current load-cell weight",
            "verified_weight_kg": _r(verified_weight_kg),
            "verified": verified_weight_kg is not None,
            "weight_source": weight_source,
        },
        "mass_balance": {"inputs_kg": _r(inputs_kg), "current_weight_kg": _r(current_weight_kg),
                         "mass_loss_ratio": round(loss, 4)},
    }


# ──────────────────────────────────────────────────────────────────────────────
# Impact
# ──────────────────────────────────────────────────────────────────────────────
def compute_impact(rows: list[dict[str, Any]], *, additional_waste_kg: float = 0.0,
                   households: Optional[int] = None, revenue_inr: float = 0.0,
                   orders: int = 0) -> dict[str, Any]:
    """rows: [{batch_id, food_waste_kg, verified_weight_kg, estimated_yield_kg}]"""
    food = sum(r["food_waste_kg"] for r in rows) + additional_waste_kg
    verified = sum(r["verified_weight_kg"] for r in rows if r["verified_weight_kg"] is not None)
    estimated = (sum(r["estimated_yield_kg"] for r in rows if r["verified_weight_kg"] is None)
                 + additional_waste_kg * (1 - EXPECTED_FINAL_MASS_LOSS))
    net = LANDFILL_CO2E_KG_PER_KG - COMPOSTING_CO2E_KG_PER_KG
    co2e = food * net
    per_hh = None
    if households:
        per_hh = {"households": households, "waste_diverted_kg": _r(food / households, 3),
                  "co2e_avoided_kg": _r(co2e / households, 3)}
    return {
        "batch_ids": [r["batch_id"] for r in rows],
        "waste_diverted_kg": _r(food),
        "compost_verified_kg": _r(verified),
        "compost_estimated": {"value_kg": _r(estimated), "is_estimate": True,
                              "basis": "projected yield for batches without a verified weight (+ what-if waste)"},
        "compost_total_kg": _r(verified + estimated),
        "co2e_avoided": {"value_kg": _r(co2e), "is_estimate": True,
                         "method": f"waste_diverted × ({LANDFILL_CO2E_KG_PER_KG} landfill − {COMPOSTING_CO2E_KG_PER_KG} composting) kg CO2e/kg"},
        "circular_revenue_inr": _r(revenue_inr),
        "orders": orders,
        "per_household": per_hh,
        "assumptions": {
            "landfill_co2e_kg_per_kg": LANDFILL_CO2E_KG_PER_KG,
            "composting_co2e_kg_per_kg": COMPOSTING_CO2E_KG_PER_KG,
            "expected_final_mass_loss": EXPECTED_FINAL_MASS_LOSS,
            "note": "Prototype defaults. Replace with the emission factors of your chosen MRV methodology before reporting.",
        },
        "reasons": [
            f"{food:.1f} kg of segregated food waste kept out of landfill.",
            f"{verified:.1f} kg of compost has an operator-verified weight; {estimated:.1f} kg more is a projection.",
            f"Net avoided emissions ≈ {co2e:.1f} kg CO2e at {net:.2f} kg CO2e per kg diverted (estimate).",
        ],
    }
