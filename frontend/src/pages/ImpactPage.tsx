import { useMemo, useState } from 'react';
import { CheckCircle2, CircleDashed, Download } from 'lucide-react';
import { api } from '../api';
import { errorMessage, formatInr, formatNumber } from '../format';
import type { Notify } from '../hooks';
import { useResource } from '../hooks';
import { can } from '../roles';
import type { ImpactSummary, Role, Wing } from '../types';
import { DiversionBars } from '../components/charts';
import { Button, Chip, cx, LoadingPanel, PanelHeader } from '../components/ui';

interface ImpactPageProps {
  role: Role;
  notify: Notify;
}

function summarize(impact: ImpactSummary) {
  const months = impact.monthly;
  const latest = months[months.length - 1];
  const generated = months.reduce((s, m) => s + m.generatedKg, 0);
  const diverted = months.reduce((s, m) => s + m.divertedKg, 0);
  const compost = months.reduce((s, m) => s + m.compostKg, 0);
  const flats = impact.wings.flatMap((w) => w.flats);
  const participating = flats.filter((f) => f.participating).length;
  const rollingPct = (diverted / generated) * 100;
  const latestPct = (latest.divertedKg / latest.generatedKg) * 100;
  const co2e = diverted * impact.emissionFactorKgCo2ePerKg;
  const r = impact.rebate;
  const criteria = [
    {
      label: `At least ${r.minDiversionPct}% of wet waste composted on-site`,
      detail: `${rollingPct.toFixed(1)}% over the last ${months.length} months`,
      passed: rollingPct >= r.minDiversionPct,
    },
    {
      label: `Segregation compliance of ${r.minSegregationPct}% or more`,
      detail: `${impact.segregationCompliancePct}% of collections were correctly separated`,
      passed: impact.segregationCompliancePct >= r.minSegregationPct,
    },
    {
      label: `${r.minRecordMonths} months of processing records`,
      detail: `${months.length} months logged by the unit and operators`,
      passed: months.length >= r.minRecordMonths,
    },
  ];
  const perFlat = r.avgAnnualTaxPerFlatInr * (r.ratePct / 100);
  return { latest, generated, diverted, compost, participating, totalFlats: flats.length, rollingPct, latestPct, co2e, criteria, perFlat, total: perFlat * flats.length };
}

function buildCsv(impact: ImpactSummary): string {
  const header = ['month', 'generated_kg', 'composted_kg', 'diversion_rate_pct', 'compost_produced_kg', 'co2e_avoided_kg', 'partial_month'];
  const rows = impact.monthly.map((m) => [
    m.month,
    m.generatedKg,
    m.divertedKg,
    ((m.divertedKg / m.generatedKg) * 100).toFixed(1),
    m.compostKg,
    (m.divertedKg * impact.emissionFactorKgCo2ePerKg).toFixed(0),
    m.partial ? 'yes' : 'no',
  ]);
  return [header, ...rows].map((r) => r.join(',')).join('\n');
}

export default function ImpactPage({ role, notify }: ImpactPageProps) {
  const { data: impact, loading, error, reload } = useResource(() => api.getImpact());
  const [exporting, setExporting] = useState(false);
  const s = useMemo(() => (impact ? summarize(impact) : null), [impact]);
  const canExport = can(role, 'impact.export');

  if (loading && !impact) return <LoadingPanel label="Loading impact figures" />;
  if ((error && !impact) || !impact || !s) {
    return (
      <div className="panel p-6 text-sm text-ink">
        Impact figures didn’t load{error ? `: ${error}` : ''}.{' '}
        <button type="button" className="font-semibold text-sage-deep underline" onClick={() => void reload()}>
          Try again
        </button>
      </div>
    );
  }

  const exportCsv = async () => {
    setExporting(true);
    try {
      const slug = impact.societyName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
      const source = await api.downloadImpactCsv(`compostiq-impact-${slug}-${s.latest.month}.csv`, () => buildCsv(impact));
      notify(source === 'server' ? 'Report downloaded from the backend.' : 'Report downloaded. Built locally while the backend is offline.', 'good');
    } catch (e) {
      notify(errorMessage(e), 'warn');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        <FlatGrid wings={impact.wings} participating={s.participating} total={s.totalFlats} />

        <section data-tour="impact-kpis" className="panel flex flex-col p-5">
          <PanelHeader title={`${s.latest.label} so far`} description="Share of the society’s wet waste composted on-site instead of going to the municipal truck." />
          <p className="mt-4 text-[52px] font-semibold leading-none tracking-[-0.04em] text-ink">{s.latestPct.toFixed(1)}%</p>
          <p className="mt-2 text-[13px] text-muted">
            <span className="font-medium text-ink">{formatNumber(s.latest.divertedKg)} kg</span> of {formatNumber(s.latest.generatedKg)} kg generated this month.
          </p>

          <dl className="mt-6 grid grid-cols-2 gap-x-5 gap-y-4 border-t border-hairline pt-4">
            <div>
              <dt className="text-2xs text-muted">Composted, {impact.monthly.length} months</dt>
              <dd className="mt-0.5 text-[17px] font-medium text-ink">{formatNumber(s.diverted)} kg</dd>
            </div>
            <div>
              <dt className="text-2xs text-muted">Compost produced</dt>
              <dd className="mt-0.5 text-[17px] font-medium text-ink">{formatNumber(s.compost)} kg</dd>
            </div>
            <div>
              <dt className="text-2xs text-muted">Segregation compliance</dt>
              <dd className="mt-0.5 text-[17px] font-medium text-ink">{impact.segregationCompliancePct}%</dd>
            </div>
            <div>
              <dt className="text-2xs text-muted">CO₂e kept out of the air</dt>
              <dd className="mt-0.5 text-[17px] font-medium text-ink">≈ {formatNumber(s.co2e)} kg</dd>
            </div>
          </dl>
          <p className="num mt-3 rounded-control bg-canvas px-3 py-2 text-2xs text-muted">
            CO₂e = {formatNumber(s.diverted)} kg × {impact.emissionFactorKgCo2ePerKg} kg CO₂e/kg
          </p>
          <p className="mt-2 text-2xs text-muted">The emission factor is a demo assumption for landfill methane avoided. Swap in your city’s factor before reporting.</p>
        </section>
      </div>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        <section className="panel min-w-0 p-5">
          <PanelHeader
            title="Monthly diversion"
            description="Wet waste generated by all 100 flats, and how much of it the society composted."
            action={
              <Button
                size="sm"
                variant={canExport ? 'primary' : 'secondary'}
                icon={<Download size={15} />}
                onClick={() => void exportCsv()}
                disabled={!canExport || exporting}
                title={canExport ? undefined : 'Society and platform admins can download reports'}
              >
                {exporting ? 'Preparing…' : 'Download CSV report'}
              </Button>
            }
          />
          <div className="mt-4">
            <DiversionBars data={impact.monthly} />
          </div>
          <div className="mt-4 overflow-x-auto rounded-control border border-hairline">
            <table className="w-full min-w-[520px] text-left text-[13px]">
              <caption className="sr-only">Monthly wet waste and diversion figures</caption>
              <thead className="bg-canvas text-2xs text-muted">
                <tr>
                  <th className="px-3 py-2 font-medium">Month</th>
                  <th className="px-3 py-2 text-right font-medium">Generated</th>
                  <th className="px-3 py-2 text-right font-medium">Composted</th>
                  <th className="px-3 py-2 text-right font-medium">Diversion</th>
                  <th className="px-3 py-2 text-right font-medium">Compost out</th>
                </tr>
              </thead>
              <tbody>
                {impact.monthly.map((m) => (
                  <tr key={m.month} className="border-t border-hairline text-ink">
                    <td className="px-3 py-2">
                      {m.label} {m.month.slice(0, 4)}
                      {m.partial && <span className="ml-1.5 text-2xs text-muted">to date</span>}
                    </td>
                    <td className="tnum px-3 py-2 text-right">{formatNumber(m.generatedKg)} kg</td>
                    <td className="tnum px-3 py-2 text-right">{formatNumber(m.divertedKg)} kg</td>
                    <td className="tnum px-3 py-2 text-right">{((m.divertedKg / m.generatedKg) * 100).toFixed(1)}%</td>
                    <td className="tnum px-3 py-2 text-right">{formatNumber(m.compostKg)} kg</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!canExport && <p className="mt-2 text-2xs text-muted">Society and platform admins can download this as a CSV.</p>}
        </section>

        <RebatePanel impact={impact} summary={s} />
      </div>
    </div>
  );
}

// ── 100 flats, one square each ───────────────────────────────

function FlatGrid({ wings, participating, total }: { wings: Wing[]; participating: number; total: number }) {
  const missing = wings.flatMap((w) => w.flats.filter((f) => !f.participating).map((f) => f.number));
  const worst = [...wings].sort((a, b) => a.flats.filter((f) => f.participating).length - b.flats.filter((f) => f.participating).length)[0];
  const worstMissing = worst ? worst.flats.filter((f) => !f.participating).length : 0;

  return (
    <section className="panel min-w-0 p-5" aria-labelledby="flat-grid-title">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="flat-grid-title" className="section-title">
            Flats separating wet waste
          </h2>
          <p className="mt-1 text-[13px] text-muted">One square per flat, top floor first. Filled squares hand over segregated wet waste daily.</p>
        </div>
        <p className="text-[13px] text-muted">
          <span className="text-[28px] font-semibold leading-none tracking-[-0.03em] text-ink">{participating}</span> of {total} flats
        </p>
      </div>

      <div className="mt-5 grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4">
        {wings.map((wing) => {
          const count = wing.flats.filter((f) => f.participating).length;
          const floors = [5, 4, 3, 2, 1];
          return (
            <div key={wing.wing}>
              <div className="grid grid-cols-5 gap-[5px]" role="img" aria-label={`${wing.wing} wing: ${count} of ${wing.flats.length} flats taking part`}>
                {floors.flatMap((floor) =>
                  wing.flats
                    .filter((f) => f.number.split('-')[1].startsWith(String(floor)))
                    .map((f) => (
                      <span
                        key={f.number}
                        title={`${f.number}: ${f.participating ? 'taking part' : 'not taking part yet'}`}
                        className={cx('aspect-square rounded-[4px]', f.participating ? 'bg-sage' : 'border-[1.5px] border-terracotta/70 bg-terracotta-wash')}
                      />
                    )),
                )}
              </div>
              <p className="mt-2 text-[13px] text-ink">
                <span className="font-semibold">{wing.wing} wing</span>{' '}
                <span className="text-muted">
                  {count} of {wing.flats.length}
                </span>
              </p>
            </div>
          );
        })}
      </div>

      {missing.length > 0 && (
        <div className="mt-5 border-t border-hairline pt-4">
          <p className="text-[13px] text-ink">
            {missing.length} flats aren’t taking part yet.{' '}
            {worst && worstMissing > 2 && (
              <span className="text-muted">
                {worst.wing} wing has the most ({worstMissing}), so start the follow-up there.
              </span>
            )}
          </p>
          <ul className="mt-2.5 flex flex-wrap gap-1.5" aria-label="Flats not taking part">
            {missing.map((n) => (
              <li key={n} className="num rounded-full border border-hairline bg-canvas px-2 py-0.5 text-2xs text-ink">
                {n}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

// ── Property-tax rebate ──────────────────────────────────────

function RebatePanel({ impact, summary }: { impact: ImpactSummary; summary: ReturnType<typeof summarize> }) {
  const r = impact.rebate;
  const eligible = summary.criteria.every((c) => c.passed);
  return (
    <section data-tour="impact-rebate" className="panel flex flex-col p-5">
      <PanelHeader
        title="SWM property-tax rebate"
        description="Municipal rebate for societies that process their own wet waste."
        action={<Chip tone={eligible ? 'good' : 'warn'}>{eligible ? 'Eligible' : 'Not eligible yet'}</Chip>}
      />
      <ul className="mt-4 space-y-3">
        {summary.criteria.map((c) => (
          <li key={c.label} className="flex gap-2.5">
            {c.passed ? <CheckCircle2 size={17} className="mt-px shrink-0 text-sage" /> : <CircleDashed size={17} className="mt-px shrink-0 text-terracotta" />}
            <div>
              <p className="text-[13px] font-medium text-ink">{c.label}</p>
              <p className="text-2xs text-muted">{c.detail}</p>
            </div>
          </li>
        ))}
      </ul>

      <div className="mt-5 rounded-control bg-canvas p-4">
        <p className="text-2xs text-muted">Estimated rebate</p>
        <p className="mt-1 text-[30px] font-semibold leading-none tracking-[-0.03em] text-ink">
          {formatInr(summary.total)}
          <span className="ml-1.5 text-[13px] font-normal tracking-normal text-muted">a year for the society</span>
        </p>
        <div className="num mt-3 space-y-1 text-2xs text-muted">
          <p>
            per flat = {formatInr(r.avgAnnualTaxPerFlatInr)} × {r.ratePct}% = <span className="text-ink">{formatInr(summary.perFlat)}</span>
          </p>
          <p>
            society = {formatInr(summary.perFlat)} × {summary.totalFlats} flats = <span className="text-ink">{formatInr(summary.total)}</span>
          </p>
        </div>
      </div>
      <p className="mt-3 text-2xs leading-5 text-muted">
        Rate, average tax and criteria are demo assumptions. Rebate rules differ by municipal corporation, so check the current SWM notification for your ward before filing.
      </p>
    </section>
  );
}
