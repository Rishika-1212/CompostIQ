"""
CompostIQ data layer.

- SQLite engine + session (compostiq.db is created next to this file)
- SQLAlchemy 2.0 ORM models
- Pydantic v2 request schemas
- Tamper-evident event ledger (SHA-256 hash chain) behind the Digital Passport
"""
from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator, Literal, Optional

from pydantic import BaseModel, Field, field_validator, model_validator
from sqlalchemy import (Boolean, DateTime, Float, ForeignKey, Integer, String, Text,
                        create_engine, event, select)
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column, sessionmaker

# ──────────────────────────────────────────────────────────────────────────────
# Engine / session
# ──────────────────────────────────────────────────────────────────────────────
DB_PATH = Path(__file__).resolve().parent / "compostiq.db"
engine = create_engine(
    f"sqlite:///{DB_PATH}",
    connect_args={"check_same_thread": False, "timeout": 15},
)


@event.listens_for(engine, "connect")
def _sqlite_pragmas(dbapi_conn, _record) -> None:
    cur = dbapi_conn.cursor()
    cur.execute("PRAGMA journal_mode=WAL")
    cur.execute("PRAGMA foreign_keys=ON")
    cur.close()


SessionLocal = sessionmaker(bind=engine, expire_on_commit=False)


def get_db() -> Iterator[Session]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def utcnow() -> datetime:
    """Naive UTC timestamp (SQLite has no time-zone type; everything is stored in UTC)."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


def iso(dt: Optional[datetime]) -> Optional[str]:
    return dt.isoformat(timespec="seconds") + "Z" if dt else None


class BatchStatus:
    ACTIVE = "ACTIVE"                # Stage 1: thermophilic chamber (stirrer + mist pump)
    CURING = "CURING"                # Stage 2: curing bay
    READY = "READY_FOR_HARVEST"      # cured, waiting for the operator inspection gate
    HARVESTED = "HARVESTED"
    LISTED = "LISTED"
    SOLD = "SOLD"


class Role:
    ADMIN = "admin"
    OPERATOR = "operator"
    BUYER = "buyer"
    PLATFORM = "platform"


# ──────────────────────────────────────────────────────────────────────────────
# ORM models
# ──────────────────────────────────────────────────────────────────────────────
class Base(DeclarativeBase):
    pass


class Society(Base):
    __tablename__ = "societies"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(120), unique=True)
    city: Mapped[str] = mapped_column(String(80))
    households: Mapped[int] = mapped_column(Integer, default=0)
    unit_id: Mapped[str] = mapped_column(String(40))
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)

    @property
    def label(self) -> str:
        return f"{self.name}, {self.city.split(',')[0]}"


class User(Base):
    __tablename__ = "users"
    id: Mapped[int] = mapped_column(primary_key=True)
    username: Mapped[str] = mapped_column(String(40), unique=True, index=True)
    full_name: Mapped[str] = mapped_column(String(120))
    role: Mapped[str] = mapped_column(String(20))
    society_id: Mapped[Optional[int]] = mapped_column(ForeignKey("societies.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


class Batch(Base):
    __tablename__ = "batches"
    id: Mapped[str] = mapped_column(String(24), primary_key=True)
    society_id: Mapped[int] = mapped_column(ForeignKey("societies.id"))
    status: Mapped[str] = mapped_column(String(24), index=True)

    intake_kg: Mapped[float] = mapped_column(Float)              # food waste in
    browns_kg: Mapped[float] = mapped_column(Float, default=0.0)  # carbon bulking agent in
    water_added_kg: Mapped[float] = mapped_column(Float, default=0.0)

    core_temp_c: Mapped[float] = mapped_column(Float)
    moisture_pct: Mapped[float] = mapped_column(Float)
    current_weight_kg: Mapped[float] = mapped_column(Float)      # load-cell reading
    verified_weight_kg: Mapped[Optional[float]] = mapped_column(Float)  # attested at inspection
    weight_source: Mapped[Optional[str]] = mapped_column(String(24))    # SCALE | LOAD_CELL

    started_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    curing_started_at: Mapped[Optional[datetime]] = mapped_column(DateTime)
    ready_at: Mapped[Optional[datetime]] = mapped_column(DateTime)
    harvested_at: Mapped[Optional[datetime]] = mapped_column(DateTime)

    inspection_passed: Mapped[Optional[bool]] = mapped_column(Boolean)  # None = not inspected
    visual_ok: Mapped[Optional[bool]] = mapped_column(Boolean)
    odor_ok: Mapped[Optional[bool]] = mapped_column(Boolean)
    contaminants_free: Mapped[Optional[bool]] = mapped_column(Boolean)
    inspected_by: Mapped[Optional[str]] = mapped_column(String(80))
    inspected_at: Mapped[Optional[datetime]] = mapped_column(DateTime)
    inspection_notes: Mapped[Optional[str]] = mapped_column(Text)

    passport_verified: Mapped[bool] = mapped_column(Boolean, default=False)
    passport_hash: Mapped[Optional[str]] = mapped_column(String(64))
    passport_verified_at: Mapped[Optional[datetime]] = mapped_column(DateTime)

    @property
    def inputs_kg(self) -> float:
        return (self.intake_kg or 0.0) + (self.browns_kg or 0.0) + (self.water_added_kg or 0.0)


class SensorReading(Base):
    __tablename__ = "sensor_readings"
    id: Mapped[int] = mapped_column(primary_key=True)
    batch_id: Mapped[str] = mapped_column(ForeignKey("batches.id"), index=True)
    ts: Mapped[datetime] = mapped_column(DateTime, index=True)
    temp_c: Mapped[float] = mapped_column(Float)
    moisture_pct: Mapped[float] = mapped_column(Float)
    weight_kg: Mapped[float] = mapped_column(Float)


class Event(Base):
    """One link in a hash chain. batch_id=None → unit-level log (lid, baffle, faults)."""
    __tablename__ = "events"
    id: Mapped[int] = mapped_column(primary_key=True)
    batch_id: Mapped[Optional[str]] = mapped_column(ForeignKey("batches.id"), index=True)
    ts: Mapped[datetime] = mapped_column(DateTime, index=True)
    event_type: Mapped[str] = mapped_column(String(40))
    actor: Mapped[str] = mapped_column(String(80))
    detail: Mapped[str] = mapped_column(Text)
    data_json: Mapped[str] = mapped_column(Text, default="{}")
    prev_hash: Mapped[str] = mapped_column(String(64))
    hash: Mapped[str] = mapped_column(String(64))


class Listing(Base):
    __tablename__ = "listings"
    id: Mapped[int] = mapped_column(primary_key=True)
    batch_id: Mapped[str] = mapped_column(ForeignKey("batches.id"), index=True)
    price_per_kg: Mapped[float] = mapped_column(Float)
    quantity_kg: Mapped[float] = mapped_column(Float)
    available_kg: Mapped[float] = mapped_column(Float)
    grade: Mapped[str] = mapped_column(String(4))
    status: Mapped[str] = mapped_column(String(16), default="ACTIVE")  # ACTIVE | SOLD_OUT
    listed_by: Mapped[str] = mapped_column(String(40))
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


class Order(Base):
    __tablename__ = "orders"
    id: Mapped[int] = mapped_column(primary_key=True)
    listing_id: Mapped[int] = mapped_column(ForeignKey("listings.id"), index=True)
    batch_id: Mapped[str] = mapped_column(ForeignKey("batches.id"), index=True)
    buyer_username: Mapped[str] = mapped_column(String(40), index=True)
    quantity_kg: Mapped[float] = mapped_column(Float)
    price_per_kg: Mapped[float] = mapped_column(Float)
    subtotal_inr: Mapped[float] = mapped_column(Float)
    platform_fee_inr: Mapped[float] = mapped_column(Float)
    seller_payout_inr: Mapped[float] = mapped_column(Float)
    status: Mapped[str] = mapped_column(String(16), default="CONFIRMED")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


class MarketListing(Base):
    """Marketplace bag listing aligned with the production frontend contract."""
    __tablename__ = "market_listings"
    id: Mapped[str] = mapped_column(String(24), primary_key=True)
    title: Mapped[str] = mapped_column(String(160))
    grade: Mapped[str] = mapped_column(String(40))
    bag_kg: Mapped[int] = mapped_column(Integer, default=25)
    price_inr: Mapped[float] = mapped_column(Float)
    bags_available: Mapped[int] = mapped_column(Integer, default=0)
    source_batch_ids_json: Mapped[str] = mapped_column(Text, default="[]")
    tag: Mapped[str] = mapped_column(String(80), default="Verified compost")
    pin_code: Mapped[str] = mapped_column(String(16), default="400012")
    society_name: Mapped[str] = mapped_column(String(120), default="GreenPark CHS")
    paused: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


class MarketOrder(Base):
    """B2B compost bag order that atomically decrements MarketListing.bags_available."""
    __tablename__ = "market_orders"
    id: Mapped[str] = mapped_column(String(24), primary_key=True)
    listing_id: Mapped[str] = mapped_column(ForeignKey("market_listings.id"), index=True)
    listing_title: Mapped[str] = mapped_column(String(160))
    bags: Mapped[int] = mapped_column(Integer)
    total_inr: Mapped[float] = mapped_column(Float)
    buyer: Mapped[str] = mapped_column(String(120))
    status: Mapped[str] = mapped_column(String(24), default="confirmed")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


class ReuseEntry(Base):
    """Internal housing society garden compost reuse record."""
    __tablename__ = "reuse_entries"
    id: Mapped[str] = mapped_column(String(24), primary_key=True)
    batch_id: Mapped[str] = mapped_column(ForeignKey("batches.id"), index=True)
    kg: Mapped[float] = mapped_column(Float)
    location: Mapped[str] = mapped_column(String(160))
    note: Mapped[str] = mapped_column(Text, default="")
    logged_by: Mapped[str] = mapped_column(String(120))
    at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


# ──────────────────────────────────────────────────────────────────────────────
# Tamper-evident ledger (Digital Passport)
# ──────────────────────────────────────────────────────────────────────────────
GENESIS_HASH = "0" * 64


def _digest(prev_hash: str, batch_id: Optional[str], ts: datetime, event_type: str,
            actor: str, detail: str, data_json: str) -> str:
    payload = "\x1f".join([prev_hash, batch_id or "UNIT", ts.isoformat(), event_type,
                           actor, detail, data_json])
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def _scoped(stmt, batch_id: Optional[str]):
    return stmt.where(Event.batch_id.is_(None)) if batch_id is None else stmt.where(Event.batch_id == batch_id)


def log_event(db: Session, batch_id: Optional[str], event_type: str, detail: str, *,
              actor: str = "system", data: Optional[dict[str, Any]] = None,
              ts: Optional[datetime] = None) -> Event:
    """Append an event to the batch's (or the unit's) hash chain. Caller commits."""
    ts = ts or utcnow()
    prev = db.scalar(_scoped(select(Event.hash), batch_id).order_by(Event.id.desc()).limit(1)) or GENESIS_HASH
    data_json = json.dumps(data or {}, sort_keys=True, separators=(",", ":"), default=str, ensure_ascii=False)
    ev = Event(batch_id=batch_id, ts=ts, event_type=event_type, actor=actor, detail=detail,
               data_json=data_json, prev_hash=prev,
               hash=_digest(prev, batch_id, ts, event_type, actor, detail, data_json))
    db.add(ev)
    db.flush()
    return ev


def verify_chain(db: Session, batch_id: Optional[str]) -> dict[str, Any]:
    """Recompute every hash in the chain; any edited/deleted row breaks it."""
    events = db.scalars(_scoped(select(Event), batch_id).order_by(Event.id)).all()
    prev = GENESIS_HASH
    for ev in events:
        expected = _digest(prev, ev.batch_id, ev.ts, ev.event_type, ev.actor, ev.detail, ev.data_json)
        if ev.prev_hash != prev or ev.hash != expected:
            return {"valid": False, "event_count": len(events), "head_hash": events[-1].hash,
                    "broken_at_event_id": ev.id}
        prev = ev.hash
    return {"valid": True, "event_count": len(events),
            "head_hash": prev if events else None, "broken_at_event_id": None}


def event_to_dict(ev: Event) -> dict[str, Any]:
    return {"id": ev.id, "batch_id": ev.batch_id, "ts": iso(ev.ts), "type": ev.event_type,
            "actor": ev.actor, "detail": ev.detail, "data": json.loads(ev.data_json or "{}"),
            "hash": ev.hash, "prev_hash": ev.prev_hash}


# ──────────────────────────────────────────────────────────────────────────────
# Request schemas (Pydantic v2)
# ──────────────────────────────────────────────────────────────────────────────
UnitAction = Literal["STIR", "MIST", "TOGGLE_LID", "TOGGLE_BAFFLE", "ADD_WASTE", "ADD_BROWNS", "RESET_FAULT"]


_ACTION_ALIASES = {
    "START_STIRRER": "STIR",
    "START_STIR": "STIR",
    "SPRAY_MIST": "MIST",
    "OPEN_LID": "TOGGLE_LID",
    "CLOSE_LID": "TOGGLE_LID",
    "BAFFLE": "TOGGLE_BAFFLE",
}


class UnitCommand(BaseModel):
    action: UnitAction
    value: Optional[float] = Field(default=None, description="STIR: seconds · MIST: seconds (capped at 3) · ADD_WASTE / ADD_BROWNS: kg")
    actor: str = Field(default="operator", max_length=80)

    @model_validator(mode="before")
    @classmethod
    def _coerce_aliases(cls, data: Any) -> Any:
        if isinstance(data, dict):
            d = dict(data)
            if "action" not in d and "command" in d:
                d["action"] = d["command"]
            if d.get("value") is None and d.get("duration_s") is not None:
                d["value"] = d["duration_s"]
            return d
        return data

    @field_validator("action", mode="before")
    @classmethod
    def _normalise_action(cls, v: Any) -> Any:
        if isinstance(v, str):
            norm = v.strip().upper()
            return _ACTION_ALIASES.get(norm, norm)
        return v


class MarketOrderInput(BaseModel):
    listingId: str
    bags: int = Field(ge=1, le=500)
    buyer: str = Field(min_length=1, max_length=120)


class ListingPauseInput(BaseModel):
    paused: bool


class ReuseLogInput(BaseModel):
    batchId: str
    kg: float = Field(gt=0, le=500)
    location: str = Field(min_length=1, max_length=160)
    note: str = Field(default="", max_length=500)
    loggedBy: str = Field(min_length=1, max_length=120)


class FrontendInspectionInput(BaseModel):
    checks: dict[str, bool]
    notes: str = Field(default="", max_length=500)
    inspector: str = Field(min_length=2, max_length=80)


class InspectionRequest(BaseModel):
    visual_ok: bool
    odor_ok: bool
    contaminants_free: bool
    operator_name: str = Field(min_length=2, max_length=80)
    verified_weight_kg: Optional[float] = Field(default=None, gt=0, le=1000,
                                                description="Weight from a calibrated scale. If omitted, the load-cell reading is attested.")
    notes: Optional[str] = Field(default=None, max_length=500)


class BatchCreate(BaseModel):
    intake_kg: float = Field(gt=0, le=50)
    browns_kg: float = Field(default=0.0, ge=0, le=25)
    actor: str = Field(default="operator", max_length=40)


class AdvanceRequest(BaseModel):
    actor: str = Field(default="operator", max_length=40)
    override_reason: Optional[str] = Field(default=None, min_length=5, max_length=300,
                                           description="Admin-only: advance even though an AI gate is not met.")


class HarvestRequest(BaseModel):
    actor: str = Field(default="operator", max_length=40)


class ListingCreate(BaseModel):
    batch_id: str
    price_per_kg: float = Field(default=20.0, gt=0, le=1000, description="INR per kg")
    quantity_kg: Optional[float] = Field(default=None, gt=0, description="Defaults to the full verified weight")
    listed_by: str = Field(default="admin", max_length=40)


class OrderCreate(BaseModel):
    listing_id: int
    quantity_kg: float = Field(gt=0, le=10000)
    buyer_username: str = Field(default="buyer", max_length=40)


class ImpactRequest(BaseModel):
    society_id: Optional[int] = None
    batch_ids: Optional[list[str]] = None
    additional_waste_kg: float = Field(default=0.0, ge=0, le=1_000_000,
                                       description="What-if: extra food waste to project on top of recorded batches")
