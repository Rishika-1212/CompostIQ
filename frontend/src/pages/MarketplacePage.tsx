import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { BadgeCheck, CheckCircle2, Minus, Package, PauseCircle, PlayCircle, Plus, ShieldAlert, Sprout } from 'lucide-react';
import { api } from '../api';
import { errorMessage, formatDate, formatDateTime, formatInr, formatKg, shortHash } from '../format';
import type { Notify } from '../hooks';
import { useResource } from '../hooks';
import { massDeltaPct } from '../lifecycle';
import { can, ROLES } from '../roles';
import type { Listing, Order, Passport, ReuseLog, Role } from '../types';
import { SanitizationChart } from '../components/charts';
import { Button, Chip, cx, LoadingPanel, PanelHeader } from '../components/ui';

interface MarketplacePageProps {
  role: Role;
  selectedBatchId: string | null;
  notify: Notify;
  onSelectBatch: (batchId: string) => void;
}

const REUSE_PLACES = ['Podium garden beds', 'Terrace planters, Tower B', 'Society nursery', 'Tree pits along the compound wall'];

export default function MarketplacePage({ role, selectedBatchId, notify, onSelectBatch }: MarketplacePageProps) {
  const { data, setData, loading, error, reload } = useResource(async () => {
    const [passports, listings, orders, reuseLogs] = await Promise.all([api.getPassports(), api.getListings(), api.getOrders(), api.getReuseLogs()]);
    return { passports, listings, orders, reuseLogs };
  });

  const passports = data?.passports ?? [];
  const passport = passports.find((p) => p.batchId === selectedBatchId) ?? passports[0] ?? null;

  const usedByBatch = useMemo(() => {
    const map = new Map<string, number>();
    data?.reuseLogs.forEach((r) => map.set(r.batchId, (map.get(r.batchId) ?? 0) + r.kg));
    return map;
  }, [data?.reuseLogs]);

  if (loading && !data) return <LoadingPanel label="Loading passports and listings" />;
  if (error && !data) {
    return (
      <div className="panel p-6 text-sm text-ink">
        The marketplace didn’t load: {error}{' '}
        <button type="button" className="font-semibold text-sage-deep underline" onClick={() => void reload()}>
          Try again
        </button>
      </div>
    );
  }
  if (!data) return null;

  const showPassport = (id: string) => {
    onSelectBatch(id);
    document.getElementById('passport')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const canReuse = can(role, 'reuse.log');

  return (
    <div className="flex flex-col gap-5">
      {passports.length > 0 && (
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Choose a released batch">
          <span className="mr-1 text-[13px] text-muted">Released batches</span>
          {passports.map((p) => {
            const active = p.batchId === passport?.batchId;
            return (
              <button
                key={p.batchId}
                type="button"
                aria-pressed={active}
                onClick={() => onSelectBatch(p.batchId)}
                className={cx(
                  'num rounded-full border px-3 py-1 text-[12.5px] transition-colors',
                  active ? 'border-ink bg-ink text-white' : 'border-hairline bg-card text-ink hover:border-[#CBD3CC]',
                )}
              >
                #{p.batchId}
              </button>
            );
          })}
        </div>
      )}

      {passport ? (
        <PassportCertificate passport={passport} fullLedger={can(role, 'ledger.full')} />
      ) : (
        <div className="panel p-8 text-center text-sm text-muted">No batch has been released yet. Passports appear here once an operator signs off a curing batch.</div>
      )}

      <div className={cx('grid grid-cols-1 gap-5', canReuse && 'xl:grid-cols-[minmax(0,0.85fr)_minmax(0,1.5fr)]')}>
        {canReuse && (
          <ReuseLogger
            passports={passports}
            logs={data.reuseLogs}
            usedByBatch={usedByBatch}
            defaultBatchId={passport?.batchId}
            loggedBy={ROLES[role].persona}
            notify={notify}
            onLogged={(log) => setData({ ...data, reuseLogs: [log, ...data.reuseLogs] })}
          />
        )}
        <OrdersSection
          role={role}
          listings={data.listings}
          orders={data.orders}
          notify={notify}
          onShowPassport={showPassport}
          onListing={(listing) => setData({ ...data, listings: data.listings.map((l) => (l.id === listing.id ? listing : l)) })}
          onOrder={(order) =>
            setData({
              ...data,
              orders: [order, ...data.orders],
              listings: data.listings.map((l) => (l.id === order.listingId ? { ...l, bagsAvailable: l.bagsAvailable - order.bags } : l)),
            })
          }
        />
      </div>
    </div>
  );
}

// ── Passport ─────────────────────────────────────────────────

function PassportCertificate({ passport, fullLedger }: { passport: Passport; fullLedger: boolean }) {
  const delta = massDeltaPct(passport.verifiedMassKg, passport.aiEstimateKg);
  const massOk = Math.abs(delta) <= passport.massTolerancePct;
  const verified = passport.status === 'verified';
  const head = passport.ledger[passport.ledger.length - 1];

  return (
    <section id="passport" data-tour="passport-card" className="panel scroll-mt-6 p-1.5" aria-label={`Digital compost passport for batch ${passport.batchId}`}>
      <div className="rounded-[10px] border border-hairline">
        <header className="flex flex-wrap items-start justify-between gap-3 border-b border-hairline px-5 py-4">
          <div>
            <h2 className="text-[17px] font-semibold tracking-[-0.01em] text-ink">Digital compost passport</h2>
            <p className="mt-0.5 text-[13px] text-muted">Issued by CompostIQ for {passport.societyName}. Scan the code to check it against the ledger.</p>
          </div>
          {verified ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-sage px-3 py-1 text-[12.5px] font-semibold text-white">
              <BadgeCheck size={15} />
              Verified <span className="num font-medium">#{passport.batchId}</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-terracotta-tint px-3 py-1 text-[12.5px] font-semibold text-terracotta-deep">
              <ShieldAlert size={15} />
              Suspended, mass check failed
            </span>
          )}
        </header>

        <div className="grid gap-6 px-5 py-5 lg:grid-cols-[auto_minmax(0,0.9fr)_minmax(0,1.4fr)]">
          <div className="flex flex-col items-center gap-2 lg:items-start">
            <div className="rounded-control border border-hairline bg-white p-2.5">
              <QRCodeSVG value={passport.verifyUrl} size={124} fgColor="#1B332A" bgColor="#FFFFFF" level="M" title={`Passport link for ${passport.batchId}`} />
            </div>
            <p className="text-2xs text-muted">Scan to open the audit trail</p>
          </div>

          <dl className="grid grid-cols-2 content-start gap-x-5 gap-y-3.5 text-[13px] lg:grid-cols-1 xl:grid-cols-2">
            <Field label="Batch" value={<span className="num">#{passport.batchId}</span>} />
            <Field label="Harvested" value={formatDate(passport.harvestedAt)} />
            <Field label="Society" value={passport.societyName} />
            <Field label="Unit and pin code" value={<span className="num">{passport.unitId}, {passport.pinCode}</span>} />
            <Field label="Inspected by" value={passport.inspector} />
            <Field label="Signed" value={formatDateTime(passport.signedAt)} />
          </dl>

          <div className="min-w-0">
            <div className="flex items-baseline justify-between gap-3">
              <h3 className="text-[13px] font-semibold text-ink">Sanitization curve</h3>
              <span className="text-2xs text-muted">14-day probe log</span>
            </div>
            <div className="mt-2">
              <SanitizationChart data={passport.curve} threshold={passport.thresholdC} hoursAbove={passport.hoursAboveThreshold} />
            </div>
          </div>
        </div>

        <div className="grid gap-px border-t border-hairline bg-hairline md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
          <div className="bg-card px-5 py-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-[13px] font-semibold text-ink">Mass check</h3>
              <Chip tone={massOk ? 'good' : 'warn'}>{massOk ? `Within ±${passport.massTolerancePct}%, mass verified` : `Outside ±${passport.massTolerancePct}%, recheck the scale`}</Chip>
            </div>
            <dl className="mt-3 grid grid-cols-3 gap-4">
              <Field label="HX711 load cell" value={<span className="num text-[18px] font-medium">{passport.verifiedMassKg.toFixed(1)} kg</span>} />
              <Field label="AI photo estimate" value={<span className="num text-[18px] font-medium">{passport.aiEstimateKg.toFixed(1)} kg</span>} />
              <Field
                label="Difference"
                value={
                  <span className={cx('num text-[18px] font-medium', massOk ? 'text-ink' : 'text-terracotta-deep')}>
                    {delta >= 0 ? '+' : '−'}
                    {Math.abs(delta).toFixed(1)}%
                  </span>
                }
              />
            </dl>
            <p className="mt-2 text-2xs text-muted">The load cell reading is what buyers pay for. The photo estimate catches a mis-calibrated scale.</p>
          </div>
          <div className="bg-card px-5 py-4">
            <h3 className="text-[13px] font-semibold text-ink">Compost quality</h3>
            <dl className="mt-3 grid grid-cols-4 gap-3">
              <Field label="Organic C" value={<span className="num">{passport.organicCarbonPct.toFixed(1)}%</span>} />
              <Field label="C:N" value={<span className="num">{passport.cnRatio.toFixed(1)}:1</span>} />
              <Field label="Moisture" value={<span className="num">{passport.moisturePct.toFixed(0)}%</span>} />
              <Field label="pH" value={<span className="num">{passport.ph.toFixed(1)}</span>} />
            </dl>
            <p className="mt-2 text-2xs text-muted">Estimated from sensor data in this prototype. Lab values replace them in production.</p>
          </div>
        </div>

        <details className="group border-t border-hairline px-5 py-3.5">
          <summary className="flex items-center justify-between gap-3 text-[13px] font-medium text-ink">
            <span>Audit trail, {passport.ledger.length} ledger entries</span>
            <span className="num text-2xs font-normal text-muted">head {shortHash(head?.hash ?? '')}</span>
          </summary>
          <ol className="mt-3 space-y-0">
            {passport.ledger.map((entry, i) => (
              <li key={entry.seq} className="relative grid grid-cols-[20px_minmax(0,1fr)] gap-3 pb-3 last:pb-0">
                {i < passport.ledger.length - 1 && <span aria-hidden className="absolute left-[9.5px] top-5 h-[calc(100%-12px)] w-px bg-hairline" />}
                <CheckCircle2 size={20} className="relative bg-card text-sage" />
                <div className="min-w-0">
                  <p className="flex flex-wrap items-baseline gap-x-2 text-[13px]">
                    <span className="font-semibold text-ink">{entry.event}</span>
                    <span className="text-muted">{entry.detail}</span>
                  </p>
                  <p className="num mt-0.5 break-all text-2xs text-muted-light">
                    {formatDateTime(entry.at)}
                    {'  '}
                    {fullLedger ? `${entry.prevHash} > ${entry.hash}` : shortHash(entry.hash)}
                  </p>
                </div>
              </li>
            ))}
          </ol>
          {!fullLedger && <p className="mt-3 text-2xs text-muted">Platform admins can see full hashes for audits.</p>}
        </details>
      </div>
    </section>
  );
}

function Field({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-2xs text-muted">{label}</dt>
      <dd className="mt-0.5 text-ink">{value}</dd>
    </div>
  );
}

// ── Garden reuse ─────────────────────────────────────────────

function ReuseLogger({ passports, logs, usedByBatch, defaultBatchId, loggedBy, notify, onLogged }: {
  passports: Passport[];
  logs: ReuseLog[];
  usedByBatch: Map<string, number>;
  defaultBatchId?: string;
  loggedBy: string;
  notify: Notify;
  onLogged: (log: ReuseLog) => void;
}) {
  const [batchId, setBatchId] = useState(defaultBatchId ?? passports[0]?.batchId ?? '');
  const [kg, setKg] = useState('2');
  const [place, setPlace] = useState(REUSE_PLACES[0]);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (defaultBatchId) setBatchId(defaultBatchId);
  }, [defaultBatchId]);

  const passport = passports.find((p) => p.batchId === batchId);
  const left = passport ? Math.max(0, Math.round((passport.verifiedMassKg - (usedByBatch.get(batchId) ?? 0)) * 10) / 10) : 0;
  const amount = Number(kg);
  const invalid = !passport ? 'Pick a batch' : !(amount > 0) ? 'Enter an amount' : amount > left ? `Only ${left} kg left` : null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (invalid) return;
    setSaving(true);
    try {
      const log = await api.logReuse({ batchId, kg: amount, location: place, note: note.trim(), loggedBy });
      onLogged(log);
      setNote('');
      notify(`Logged ${log.kg} kg of #${log.batchId} at ${log.location}.`, 'good');
    } catch (err) {
      notify(errorMessage(err), 'warn');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section data-tour="reuse-logger" className="panel flex flex-col p-5">
      <PanelHeader title="Garden reuse" description="Log compost used inside the society. Whatever is left can go to nurseries." />

      <form onSubmit={(e) => void submit(e)} className="mt-4 grid grid-cols-2 gap-3">
        <div>
          <label htmlFor="reuse-batch" className="field-label">
            Batch
          </label>
          <select id="reuse-batch" className="field num" value={batchId} onChange={(e) => setBatchId(e.target.value)}>
            {passports.map((p) => (
              <option key={p.batchId} value={p.batchId}>
                #{p.batchId}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="reuse-kg" className="field-label">
            Amount
          </label>
          <div className="relative">
            <input
              id="reuse-kg"
              type="number"
              inputMode="decimal"
              min={0.5}
              step={0.5}
              max={left}
              className="field num pr-9"
              value={kg}
              onChange={(e) => setKg(e.target.value)}
              aria-describedby="reuse-left"
            />
            <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[13px] text-muted">kg</span>
          </div>
        </div>
        <div className="col-span-2">
          <label htmlFor="reuse-place" className="field-label">
            Used at
          </label>
          <select id="reuse-place" className="field" value={place} onChange={(e) => setPlace(e.target.value)}>
            {REUSE_PLACES.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </div>
        <div className="col-span-2">
          <label htmlFor="reuse-note" className="field-label">
            Note <span className="font-normal text-muted">(optional)</span>
          </label>
          <input id="reuse-note" className="field" placeholder="What it was used for" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div className="col-span-2 flex items-center justify-between gap-3">
          <p id="reuse-left" className={cx('text-2xs', invalid && amount > left ? 'text-terracotta-deep' : 'text-muted')}>
            <span className="tnum font-medium text-ink">{left.toFixed(1)} kg</span> of <span className="num">#{batchId}</span> still unassigned
          </p>
          <Button type="submit" variant="primary" size="sm" disabled={Boolean(invalid) || saving} icon={<Sprout size={15} />}>
            {saving ? 'Logging…' : 'Log reuse'}
          </Button>
        </div>
      </form>

      <div className="mt-5 border-t border-hairline pt-4">
        <h3 className="text-[13px] font-semibold text-ink">Recent reuse</h3>
        {logs.length ? (
          <ul className="mt-2 divide-y divide-hairline">
            {logs.slice(0, 4).map((r) => (
              <li key={r.id} className="flex items-baseline justify-between gap-3 py-2 text-[13px]">
                <span className="min-w-0">
                  <span className="text-ink">{r.location}</span>
                  <span className="block text-2xs text-muted">
                    <span className="num">#{r.batchId}</span>, {r.loggedBy}, {formatDate(r.at)}
                  </span>
                </span>
                <span className="tnum shrink-0 font-medium text-ink">{formatKg(r.kg)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1.5 text-[13px] text-muted">No reuse logged yet. Log the first bag used in the society garden.</p>
        )}
      </div>
    </section>
  );
}

// ── B2B orders ───────────────────────────────────────────────

function OrdersSection({ role, listings, orders, notify, onShowPassport, onListing, onOrder }: {
  role: Role;
  listings: Listing[];
  orders: Order[];
  notify: Notify;
  onShowPassport: (batchId: string) => void;
  onListing: (listing: Listing) => void;
  onOrder: (order: Order) => void;
}) {
  const canOrder = can(role, 'market.order');
  const canModerate = can(role, 'market.moderate');
  const pinCode = listings[0]?.pinCode ?? '400012';
  const myOrders = orders.filter((o) => o.buyer === ROLES[role].persona);

  return (
    <section data-tour="marketplace-orders" className="panel flex flex-col p-5">
      <PanelHeader
        title="Nursery orders"
        description={
          <>
            Surplus pooled for nurseries and urban farms in pin code <span className="num">{pinCode}</span>.
          </>
        }
        action={!canOrder ? <span className="text-2xs text-muted">Switch to Buyer to place orders.</span> : undefined}
      />
      <ul className="mt-4 grid gap-3 sm:grid-cols-2 2xl:grid-cols-3">
        {listings.map((listing) => (
          <li key={listing.id}>
            <ListingCard
              listing={listing}
              canOrder={canOrder}
              canModerate={canModerate}
              buyer={ROLES[role].persona}
              notify={notify}
              onShowPassport={onShowPassport}
              onListing={onListing}
              onOrder={onOrder}
            />
          </li>
        ))}
      </ul>

      {canOrder && (
        <div className="mt-5 border-t border-hairline pt-4">
          <h3 className="text-[13px] font-semibold text-ink">Your orders</h3>
          {myOrders.length ? (
            <ul className="mt-2 divide-y divide-hairline">
              {myOrders.map((o) => (
                <li key={o.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2 text-[13px]">
                  <span className="min-w-0">
                    <span className="num text-ink">{o.id}</span>
                    <span className="ml-2 text-muted">
                      {o.bags} × {o.listingTitle}
                    </span>
                  </span>
                  <span className="flex items-baseline gap-3">
                    <Chip tone={o.status === 'confirmed' ? 'neutral' : 'good'}>{o.status === 'confirmed' ? 'Confirmed' : o.status === 'ready_for_pickup' ? 'Ready for pickup' : 'Delivered'}</Chip>
                    <span className="tnum font-medium text-ink">{formatInr(o.totalInr)}</span>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1.5 text-[13px] text-muted">No orders yet. Pick a bag size above to place your first one.</p>
          )}
        </div>
      )}
    </section>
  );
}

function ListingCard({ listing, canOrder, canModerate, buyer, notify, onShowPassport, onListing, onOrder }: {
  listing: Listing;
  canOrder: boolean;
  canModerate: boolean;
  buyer: string;
  notify: Notify;
  onShowPassport: (batchId: string) => void;
  onListing: (listing: Listing) => void;
  onOrder: (order: Order) => void;
}) {
  const [bags, setBags] = useState(1);
  const [busy, setBusy] = useState(false);
  const soldOut = listing.bagsAvailable === 0;
  const unavailable = soldOut || listing.paused;

  useEffect(() => {
    if (bags > listing.bagsAvailable) setBags(Math.max(1, listing.bagsAvailable));
  }, [listing.bagsAvailable, bags]);

  const order = async () => {
    setBusy(true);
    try {
      const placed = await api.placeOrder({ listingId: listing.id, bags, buyer });
      onOrder(placed);
      setBags(1);
      notify(`Order ${placed.id} placed: ${placed.bags} × ${listing.bagKg} kg bags for ${formatInr(placed.totalInr)}.`, 'good');
    } catch (e) {
      notify(errorMessage(e), 'warn');
    } finally {
      setBusy(false);
    }
  };

  const togglePause = async () => {
    setBusy(true);
    try {
      const updated = await api.setListingPaused(listing.id, !listing.paused);
      onListing(updated);
      notify(updated.paused ? `${listing.title} paused. Buyers can’t order it.` : `${listing.title} is open for orders again.`, updated.paused ? 'warn' : 'good');
    } catch (e) {
      notify(errorMessage(e), 'warn');
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className={cx('flex h-full flex-col rounded-control border border-hairline bg-card p-4', listing.paused && 'bg-canvas')}>
      <div className="flex items-start gap-3">
        <span className="grid h-11 w-10 shrink-0 place-items-center rounded-[7px] bg-[#EFE7DA] text-[#7A5B3E]" aria-hidden>
          <Package size={19} />
        </span>
        <div className="min-w-0">
          <h3 className="text-[14px] font-semibold leading-5 text-ink">{listing.title}</h3>
          <p className="text-2xs text-muted">{listing.bagKg} kg bag</p>
        </div>
      </div>

      <div className="mt-3 flex items-baseline gap-1">
        <span className="tnum text-[20px] font-semibold tracking-[-0.02em] text-ink">{formatInr(listing.priceInr)}</span>
        <span className="text-[13px] text-muted">per bag</span>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <Chip tone="neutral" dot={false}>
          {listing.tag}
        </Chip>
        {listing.paused ? <Chip tone="warn">Paused</Chip> : soldOut ? <Chip tone="warn">Sold out</Chip> : <Chip tone="good">{listing.bagsAvailable} bags left</Chip>}
      </div>

      <p className="mt-3 text-2xs text-muted">
        From{' '}
        {listing.sourceBatchIds.map((id, i) => (
          <span key={id}>
            {i > 0 && ', '}
            <button type="button" className="num text-ink underline decoration-hairline underline-offset-2 hover:decoration-sage" onClick={() => onShowPassport(id)}>
              #{id}
            </button>
          </span>
        ))}
      </p>

      <div className="mt-auto pt-4">
        {canOrder && (
          <div className="flex items-center gap-2">
            <div className="flex h-9 items-center rounded-control border border-hairline">
              <button type="button" className="grid h-full w-8 place-items-center text-muted hover:text-ink disabled:text-muted-light" onClick={() => setBags((b) => Math.max(1, b - 1))} disabled={bags <= 1 || unavailable} aria-label="One bag fewer">
                <Minus size={14} />
              </button>
              <span className="tnum w-6 text-center text-[13px] font-medium text-ink" aria-live="polite" aria-label={`${bags} bags`}>
                {bags}
              </span>
              <button
                type="button"
                className="grid h-full w-8 place-items-center text-muted hover:text-ink disabled:text-muted-light"
                onClick={() => setBags((b) => Math.min(listing.bagsAvailable, b + 1))}
                disabled={bags >= listing.bagsAvailable || unavailable}
                aria-label="One bag more"
              >
                <Plus size={14} />
              </button>
            </div>
            <Button variant="primary" size="sm" className="flex-1" onClick={() => void order()} disabled={unavailable || busy}>
              {busy ? 'Ordering…' : `Order for ${formatInr(bags * listing.priceInr)}`}
            </Button>
          </div>
        )}
        {canModerate && (
          <Button size="sm" className="w-full" onClick={() => void togglePause()} disabled={busy} icon={listing.paused ? <PlayCircle size={15} /> : <PauseCircle size={15} />}>
            {listing.paused ? 'Resume listing' : 'Pause listing'}
          </Button>
        )}
      </div>
    </article>
  );
}
