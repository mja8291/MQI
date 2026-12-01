import { Fragment, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { AlertTriangle, BarChart3, ChevronDown, ChevronRight, Gauge, LayoutGrid, List, School, TrendingDown, TrendingUp, Wallet } from 'lucide-react';
import type { BudgetResult, CategoryResult, Scenario } from '@mqi/shared';
import { int, rs, signed } from '../lib/format';
import { CAP_LABEL, CapBadge } from './CapBadge';
import { BandBreakdown } from './BandBreakdown';
import { ProgressBar, ShareBar, StatButton, ViewSwitcher, useLocalChoice } from './odoo';

type CatView = 'list' | 'cards' | 'chart';
const CAT_VIEWS = ['list', 'cards', 'chart'] as const;

/**
 * W117: the scenario dashboard in the manner of Odoo: stat buttons on top, the budget's make-up
 * against the ceiling, categories in a list, cards (kanban) or chart view, and regions grouped by zone
 * (collapsible groups with totals).
 */
export function Dashboard({ scenario, result, onSettings }: { scenario: Scenario; result: BudgetResult; onSettings: () => void }) {
  const selected = result.categories.reduce((n, c) => n + c.selected.length, 0);
  const waiting = result.categories.reduce((n, c) => n + c.waitlist.length, 0);
  const last = result.lastYearTotal;
  const [showWarnings, setShowWarnings] = useState(true);
  const [view, setView] = useLocalChoice<CatView>('budget.catView', 'list', CAT_VIEWS);
  const ceiling = result.ceiling;
  const over = !!ceiling && ceiling.overrun > 0;

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        <StatButton
          icon={<Wallet size={18} />}
          value={rs(result.total)}
          label="Total budget (Rs M)"
          testId="total"
          sub={result.cut ? (result.cut.applied ? `After a cut of Rs ${rs(result.cut.achieved)}M (${int(result.cut.units.length)} campuses)` : `Cut of Rs ${rs(result.cut.achieved)}M proposed, not implemented`) : undefined}
          onClick={result.cut ? onSettings : undefined}
        />
        <StatButton
          icon={last && result.total < last ? <TrendingDown size={18} /> : <TrendingUp size={18} />}
          value={last ? signed(result.total - last) : '–'}
          label={last ? `vs last year (Rs ${rs(last)}M)` : 'vs last year'}
          sub={last ? `${(((result.total - last) / last) * 100).toFixed(1)}%` : 'Enter last year’s total in Settings'}
          tone={last ? (result.total > last ? 'amber' : 'brand') : 'muted'}
          onClick={last ? undefined : onSettings}
        />
        <StatButton icon={<School size={18} />} value={int(selected)} label="Campuses selected (incl. siblings)" sub={waiting ? `${int(waiting)} on waitlists` : 'No waitlist'} />
        <StatButton
          icon={<Gauge size={18} />}
          value={ceiling ? (over ? `Over by ${rs(ceiling.overrun)}` : 'Within') : 'Not set'}
          label="Overall ceiling"
          sub={ceiling ? `Ceiling Rs ${rs(ceiling.ceilingRs)}M · ${((result.total / ceiling.ceilingRs) * 100).toFixed(1)}% used` : 'Set one in Settings'}
          tone={over ? 'warn' : ceiling ? 'brand' : 'muted'}
          onClick={ceiling ? undefined : onSettings}
        />
        <StatButton
          icon={<AlertTriangle size={18} />}
          value={int(result.warnings.length)}
          label={result.warnings.length === 1 ? 'Warning' : 'Warnings'}
          sub={result.warnings.length ? (showWarnings ? 'Click to hide' : 'Click to show') : 'All clear'}
          tone={result.warnings.length ? 'amber' : 'muted'}
          onClick={result.warnings.length ? () => setShowWarnings(!showWarnings) : undefined}
        />
      </div>

      {result.warnings.length && showWarnings ? (
        <ul className="rounded-xl border border-warn bg-warn-tint p-3 text-[13px] text-warn list-disc pl-6" role="alert">
          {result.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      ) : null}

      <MakeUp result={result} />

      <section className="card overflow-hidden" aria-labelledby="cat-h">
        <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-2.5">
          <h2 id="cat-h" className="font-semibold text-brand-deep">
            Categories
          </h2>
          <span className="text-[12px] text-ink-faint">{int(result.categories.length)}</span>
          <div className="flex-1" />
          <ViewSwitcher<CatView>
            label="Category view"
            value={view}
            onChange={setView}
            options={[
              { id: 'list', label: 'List', icon: <List size={15} aria-hidden /> },
              { id: 'cards', label: 'Cards', icon: <LayoutGrid size={15} aria-hidden /> },
              { id: 'chart', label: 'Chart', icon: <BarChart3 size={15} aria-hidden /> },
            ]}
          />
        </div>
        <div className="p-4 overflow-x-auto">
          {view === 'cards' ? <CategoryCards scenario={scenario} result={result} /> : view === 'chart' ? <CategoryChart scenario={scenario} result={result} /> : <CategoryList scenario={scenario} result={result} />}
          {result.unplaced ? <p className="mt-2 text-[12px] text-ink-soft">{int(result.unplaced)} surveyed campuses are in no category (e.g. Excellent, or Good beyond the bottom N).</p> : null}
          <p className="mt-1 text-[12px] text-ink-faint">
            Cap status:{' '}
            {Object.values(CAP_LABEL)
              .map((v) => `${v.label} = ${v.hint}`)
              .filter((_, i) => i > 0)
              .join('; ')}
            .
          </p>
        </div>
      </section>

      <RegionsByZone result={result} />
    </div>
  );
}

const catLink = (scenario: Scenario, c: CategoryResult, children: ReactNode, cls = 'text-brand font-semibold hover:underline') =>
  c.category.kind === 'campus' ? (
    <Link to={`/scenario/${scenario.id}/category/${c.category.id}`} className={cls}>
      {children}
    </Link>
  ) : (
    <span className="font-semibold">{children}</span>
  );

const dot = (c: CategoryResult) => <span className="inline-block h-2.5 w-2.5 shrink-0 rounded-full align-middle" style={{ background: c.category.colour ?? '#999' }} aria-hidden />;

const countCell = (c: CategoryResult) => (c.category.kind === 'campus' ? int(c.primaries) : c.category.lumpSum != null ? 'Lump sum' : int(c.anticipatedCount));
const rateCell = (c: CategoryResult) =>
  c.category.kind === 'anticipated' && c.category.lumpSum != null ? '' : c.category.lastYearRate === null ? <span className="text-warn">not set</span> : rs(c.rate);

/** How full a category's cap is: projects (campuses + TBD) and Rs, whichever are set. */
function capUse(c: CategoryResult): { label: string; value: number; max: number }[] {
  const out: { label: string; value: number; max: number }[] = [];
  if (c.category.capCount != null) out.push({ label: 'projects', value: c.selected.length + c.tbd, max: c.category.capCount });
  if (c.category.capRs != null) out.push({ label: 'Rs M', value: c.budget, max: c.category.capRs });
  return out;
}

function CapMeter({ c }: { c: CategoryResult }) {
  const use = capUse(c);
  if (!use.length) return null;
  return (
    <div className="mt-1 space-y-1">
      {use.map((u) => (
        <div key={u.label} className="flex items-center gap-2 text-[11px] text-ink-soft">
          <div className="w-20">
            <ProgressBar compact value={u.value} max={u.max} label={`${c.category.name}: cap ${u.label}`} />
          </div>
          <span className="tabular-nums whitespace-nowrap">
            {u.label === 'Rs M' ? `${rs(u.value)} / ${rs(u.max)}` : `${int(u.value)} / ${int(u.max)}`} {u.label}
          </span>
        </div>
      ))}
    </div>
  );
}

function CategoryList({ scenario, result }: { scenario: Scenario; result: BudgetResult }) {
  return (
    <table className="tbl" data-testid="category-table">
      <thead>
        <tr>
          <th>#</th>
          <th>Category</th>
          <th className="num">Campuses</th>
          <th className="num">Siblings</th>
          <th className="num">TBD</th>
          <th className="num">Rate (Rs M)</th>
          <th className="num">Budget (Rs M)</th>
          <th>Share</th>
          <th>Cap</th>
          <th className="num">Waitlist</th>
        </tr>
      </thead>
      <tbody>
        {result.categories.map((c) => (
          <tr key={c.category.id} className="hover:bg-surface/60">
            <td className="text-ink-faint">{c.precedence ?? ''}</td>
            <td>
              <span className="inline-flex items-center gap-2">
                {dot(c)}
                {catLink(scenario, c, c.category.name)}
              </span>
              <BandBreakdown result={c} />
            </td>
            <td className="num">{countCell(c)}</td>
            <td className="num">{c.category.kind === 'campus' ? int(c.siblings) : ''}</td>
            <td className="num">{c.category.kind === 'campus' ? int(c.tbd) : ''}</td>
            <td className="num">{rateCell(c)}</td>
            <td className="num font-semibold">{rs(c.budget)}</td>
            <td>
              <ShareBar share={result.total ? c.budget / result.total : 0} colour={c.category.colour} />
            </td>
            <td>
              <CapBadge status={c.capStatus} category={c.category} />
              <CapMeter c={c} />
            </td>
            <td className="num">{c.waitlist.length ? int(c.waitlist.length) : ''}</td>
          </tr>
        ))}
        <tr className="font-semibold bg-surface/60">
          <td />
          <td>Total</td>
          <td className="num">{int(result.categories.reduce((n, c) => n + c.primaries, 0))}</td>
          <td className="num">{int(result.categories.reduce((n, c) => n + c.siblings, 0))}</td>
          <td className="num">{int(result.categories.reduce((n, c) => n + c.tbd, 0))}</td>
          <td />
          <td className="num">{rs(result.total)}</td>
          <td />
          <td />
          <td className="num">{int(result.categories.reduce((n, c) => n + c.waitlist.length, 0)) || ''}</td>
        </tr>
      </tbody>
    </table>
  );
}

/** Odoo kanban: one card per category, colour band on the left, figures and the cap bar. */
function CategoryCards({ scenario, result }: { scenario: Scenario; result: BudgetResult }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4" data-testid="category-cards">
      {result.categories.map((c) => (
        <article key={c.category.id} aria-label={c.category.name} className="relative overflow-hidden rounded-xl border border-border bg-white p-3.5 pl-4 hover:shadow-sm">
          <span className="absolute inset-y-0 left-0 w-1.5" style={{ background: c.category.colour ?? '#999' }} aria-hidden />
          <div className="flex items-start gap-2">
            <h3 className="min-w-0 flex-1 text-[14px] leading-snug">{catLink(scenario, c, c.category.name)}</h3>
            {c.precedence != null ? <span className="rounded bg-surface px-1.5 text-[11px] text-ink-faint">#{c.precedence}</span> : null}
          </div>
          <div className="mt-2 flex items-baseline gap-1.5">
            <span className="text-[20px] font-semibold text-ink tabular-nums">{rs(c.budget)}</span>
            <span className="text-[12px] text-ink-soft">Rs M</span>
            <span className="ml-auto text-[12px] text-ink-faint tabular-nums">{result.total ? ((c.budget / result.total) * 100).toFixed(1) : '0.0'}%</span>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5 text-[11.5px]">
            {c.category.kind === 'campus' ? (
              <>
                <Chip>{int(c.primaries)} campuses</Chip>
                {c.siblings ? <Chip>{int(c.siblings)} siblings</Chip> : null}
                {c.tbd ? <Chip>{int(c.tbd)} TBD</Chip> : null}
                {c.waitlist.length ? <Chip tone="amber">{int(c.waitlist.length)} waiting</Chip> : null}
              </>
            ) : (
              <Chip>{c.category.lumpSum != null ? 'Lump sum' : `${int(c.anticipatedCount)} items`}</Chip>
            )}
            {c.category.kind === 'anticipated' && c.category.lumpSum != null ? null : <Chip>Rate {rateCell(c)}</Chip>}
          </div>
          <BandBreakdown result={c} />
          {capUse(c).length || c.capStatus !== 'none' ? (
            <div className="mt-2.5 border-t border-border pt-2">
              <CapBadge status={c.capStatus} category={c.category} />
              <CapMeter c={c} />
            </div>
          ) : null}
        </article>
      ))}
    </div>
  );
}

function Chip({ children, tone }: { children: ReactNode; tone?: 'amber' }) {
  return <span className={`rounded-full px-2 py-0.5 ${tone === 'amber' ? 'bg-amber-tint text-amber font-semibold' : 'bg-surface text-ink-soft'}`}>{children}</span>;
}

/** Odoo graph view (bar): each category's budget as a bar, largest scale = the biggest category. */
function CategoryChart({ scenario, result }: { scenario: Scenario; result: BudgetResult }) {
  const max = Math.max(...result.categories.map((c) => c.budget), 0);
  return (
    <figure data-testid="category-chart">
      <ul className="space-y-1.5">
        {result.categories.map((c) => (
          <li key={c.category.id} className="grid grid-cols-[minmax(140px,240px)_1fr_auto] items-center gap-3 text-[12.5px]">
            <span className="flex min-w-0 items-center gap-2 truncate">
              {dot(c)}
              <span className="truncate">{catLink(scenario, c, c.category.name, 'text-ink hover:text-brand hover:underline')}</span>
            </span>
            <span className="h-5 rounded bg-surface" title={`${c.category.name}: Rs ${rs(c.budget)}M`}>
              <span className="block h-full rounded" style={{ width: `${max ? (c.budget / max) * 100 : 0}%`, background: c.category.colour ?? 'var(--brand)', minWidth: c.budget ? 2 : 0 }} />
            </span>
            <span className="w-28 text-right font-semibold tabular-nums">
              {rs(c.budget)} <span className="font-normal text-ink-faint">({result.total ? ((c.budget / result.total) * 100).toFixed(1) : '0.0'}%)</span>
            </span>
          </li>
        ))}
      </ul>
      <figcaption className="mt-2 text-[11.5px] text-ink-faint">Budget by category (Rs M), share of the total in brackets.</figcaption>
    </figure>
  );
}

/** The budget's make-up: one stacked bar of the categories, measured against the ceiling when one is set. */
function MakeUp({ result }: { result: BudgetResult }) {
  const parts = result.categories.filter((c) => c.budget > 0);
  if (!parts.length) return null;
  const ceiling = result.ceiling?.ceilingRs ?? 0;
  const scale = Math.max(result.total, ceiling) || 1;
  return (
    <section className="card p-4" aria-label="Budget make-up">
      <div className="mb-2 flex flex-wrap items-baseline gap-x-3 text-[13px]">
        <h2 className="font-semibold text-brand-deep">Budget make-up</h2>
        <span className="text-ink-soft">
          Rs {rs(result.total)}M{ceiling ? ` of a Rs ${rs(ceiling)}M ceiling` : ''}
        </span>
      </div>
      <div className="relative h-6 w-full overflow-hidden rounded-md bg-surface">
        <div className="flex h-full" style={{ width: `${(result.total / scale) * 100}%` }}>
          {parts.map((c) => (
            <span key={c.category.id} className="h-full border-r border-white/70 last:border-r-0" style={{ width: `${(c.budget / result.total) * 100}%`, background: c.category.colour ?? '#999' }} title={`${c.category.name}: Rs ${rs(c.budget)}M`} />
          ))}
        </div>
        {ceiling ? <span className="absolute inset-y-0 w-0.5 bg-ink" style={{ left: `${Math.min(100, (ceiling / scale) * 100)}%` }} title={`Ceiling Rs ${rs(ceiling)}M`} aria-hidden /> : null}
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11.5px] text-ink-soft">
        {parts.map((c) => (
          <li key={c.category.id} className="inline-flex items-center gap-1.5">
            {dot(c)}
            {c.category.name} <span className="tabular-nums text-ink-faint">{rs(c.budget)}</span>
          </li>
        ))}
        {ceiling ? (
          <li className="inline-flex items-center gap-1.5">
            <span className="inline-block h-3 w-0.5 bg-ink" aria-hidden /> Ceiling
          </li>
        ) : null}
      </ul>
    </section>
  );
}

/** Odoo grouped list: zones as collapsible group rows with totals, their regions underneath. */
function RegionsByZone({ result }: { result: BudgetResult }) {
  const groups = useMemo(() => {
    // Lines with no zone (anticipated categories, unallocated TBD) stand on their own after the zones.
    const by = new Map<string, typeof result.regions>();
    for (const r of result.regions) if (r.zone) by.set(r.zone, [...(by.get(r.zone) ?? []), r]);
    const zoneOrder = result.zones.map((z) => z.zone);
    return [...by.entries()].sort((a, b) => {
      const ia = zoneOrder.indexOf(a[0]);
      const ib = zoneOrder.indexOf(b[0]);
      return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib) || a[0].localeCompare(b[0]);
    });
  }, [result]);
  const loose = result.regions.filter((r) => !r.zone);
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const toggle = (z: string) => setClosed((s) => (s.has(z) ? new Set([...s].filter((x) => x !== z)) : new Set([...s, z])));
  const allClosed = groups.every(([z]) => closed.has(z));
  const total = result.total || 1;
  return (
    <section className="card overflow-hidden" aria-labelledby="reg-h">
      <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-2.5">
        <h2 id="reg-h" className="font-semibold text-brand-deep">
          By zone and region
        </h2>
        <div className="flex-1" />
        {groups.length ? <button type="button" className="btn" onClick={() => setClosed(allClosed ? new Set() : new Set(groups.map(([z]) => z)))}>
          {allClosed ? 'Expand all' : 'Collapse all'}
        </button> : null}
      </div>
      <div className="p-4 overflow-x-auto">
        <table className="tbl" data-testid="region-table">
          <thead>
            <tr>
              <th>Zone / Region</th>
              <th className="num">Campuses</th>
              <th className="num">TBD</th>
              <th className="num">Budget (Rs M)</th>
              <th>Share</th>
            </tr>
          </thead>
          <tbody>
            {groups.map(([zone, regions]) => {
              const open = !closed.has(zone);
              const sum = regions.reduce((t, r) => ({ campuses: t.campuses + r.campuses, tbd: t.tbd + r.tbd, budget: t.budget + r.budget }), { campuses: 0, tbd: 0, budget: 0 });
              return (
                <Fragment key={zone}>
                  <tr className="bg-surface/60 font-semibold">
                    <td>
                      <button type="button" aria-expanded={open} onClick={() => toggle(zone)} className="inline-flex items-center gap-1 text-ink hover:text-brand">
                        {open ? <ChevronDown size={15} aria-hidden /> : <ChevronRight size={15} aria-hidden />}
                        {zone} <span className="font-normal text-ink-faint">({regions.length})</span>
                      </button>
                    </td>
                    <td className="num">{sum.campuses ? int(sum.campuses) : ''}</td>
                    <td className="num">{sum.tbd ? int(sum.tbd) : ''}</td>
                    <td className="num">{rs(sum.budget)}</td>
                    <td>
                      <ShareBar share={sum.budget / total} />
                    </td>
                  </tr>
                  {open
                    ? regions.map((r) => (
                        <tr key={r.region} className="hover:bg-surface/40">
                          <td className="pl-9">{r.region}</td>
                          <td className="num">{r.campuses ? int(r.campuses) : ''}</td>
                          <td className="num">{r.tbd ? int(r.tbd) : ''}</td>
                          <td className="num">{rs(r.budget)}</td>
                          <td>
                            <ShareBar share={r.budget / total} colour="var(--ink-faint)" />
                          </td>
                        </tr>
                      ))
                    : null}
                </Fragment>
              );
            })}
            {loose.map((r) => (
              <tr key={r.region} className="italic text-ink-soft">
                <td>{r.region}</td>
                <td className="num">{r.campuses ? int(r.campuses) : ''}</td>
                <td className="num">{r.tbd ? int(r.tbd) : ''}</td>
                <td className="num">{rs(r.budget)}</td>
                <td>
                  <ShareBar share={r.budget / total} colour="var(--ink-faint)" />
                </td>
              </tr>
            ))}
            <tr className="font-semibold">
              <td>Total</td>
              <td className="num">{int(result.regions.reduce((n, r) => n + r.campuses, 0))}</td>
              <td className="num">{int(result.regions.reduce((n, r) => n + r.tbd, 0))}</td>
              <td className="num">{rs(result.regions.reduce((n, r) => n + r.budget, 0))}</td>
              <td />
            </tr>
          </tbody>
        </table>
        {result.ceiling && result.ceiling.overrun > 0 ? <p className="mt-3 text-[13px] text-warn">Over the ceiling by Rs {rs(result.ceiling.overrun)}M. Nothing is trimmed automatically: lower caps or rates in Settings.</p> : null}
      </div>
    </section>
  );
}

