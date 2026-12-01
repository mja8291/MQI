import { Fragment, useState } from 'react';
import type { ReactNode } from 'react';
import type { BudgetCut, CutUnit } from '@mqi/shared';
import { int, rs, score } from '../lib/format';

const BAND_ORDER = ['Good', 'Excellent', 'Average', 'Poor', 'No survey'];

interface CutRow {
  campusId: string;
  name: string;
  band: string;
  score: number | null;
  region: string;
  role: 'primary' | 'sibling';
  cost: number;
  category: string;
  /** For a sibling: the Main Stream campus it went with; for a main campus: its siblings. */
  with: string;
  order: number;
}

function rowsOf(units: CutUnit[]): CutRow[] {
  return units.flatMap((u, i) => {
    const mains = u.campuses.filter((c) => c.role === 'primary');
    const sibs = u.campuses.filter((c) => c.role === 'sibling');
    return u.campuses.map((c) => ({
      ...c,
      category: u.categoryName,
      with: c.role === 'sibling' ? mains.map((m) => m.name).join(', ') || u.name : sibs.map((s) => `${s.name} (${s.band})`).join(', '),
      order: i + 1,
    }));
  });
}

/**
 * W120: the budget cut's campuses as a summary in the manner of the sibling table: Main Stream campuses
 * and siblings, each split by MQI band, with a list view per line and the whole cut in cut order.
 */
export function BudgetCutSection({ cut, done, badge, onToggle }: { cut: BudgetCut; done: boolean; badge: ReactNode; onToggle: () => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const rows = rowsOf(cut.units);
  const groups: { key: 'primary' | 'sibling'; title: string; hint: string }[] = [
    { key: 'primary', title: 'Main Stream campuses — by MQI band', hint: 'the campuses picked by the cut' },
    { key: 'sibling', title: 'Sibling campuses — by their own MQI band', hint: 'taken out with their main campus (same e-compound)' },
  ];
  const sum = (list: CutRow[]) => list.reduce((t, r) => t + r.cost, 0);
  const main = rows.filter((r) => r.role === 'primary');
  const sibs = rows.filter((r) => r.role === 'sibling');
  const listBtn = (key: string) => (
    <button type="button" className="btn" aria-expanded={open === key} onClick={() => setOpen(open === key ? null : key)}>
      {open === key ? 'Close list' : 'List view'}
    </button>
  );
  const list = (key: string, items: CutRow[]) =>
    open === key ? (
      <tr>
        <td colSpan={4} className="bg-surface/40">
          <CutList rows={items} />
        </td>
      </tr>
    ) : null;

  return (
    <section id="set-cut" className="card p-4 overflow-x-auto scroll-mt-32" data-testid="budget-cut">
      <div className="mb-1 flex flex-wrap items-center gap-3">
        <h2 className="font-semibold text-brand-deep">Budget cut: trade-off campuses</h2>
        {badge ?? <span className="rounded-full bg-amber-tint px-2.5 py-0.5 text-[12px] font-semibold text-amber">Proposed, not implemented</span>}
        <div className="flex-1" />
        {/* W118: implementing takes these campuses out of Main Stream and the sibling table; reverting puts them back. */}
        <button type="button" className={`btn ${done ? '' : 'btn-primary'}`} disabled={!cut.units.length} onClick={onToggle} data-testid="cut-toggle">
          {done ? 'Revert budget cut' : 'Implement budget cut'}
        </button>
      </div>
      <p className="text-ink-soft mb-2">
        {cut.mode === 'ceiling' ? (
          <>
            Cut by the ceiling: the budget was <b>Rs {rs(cut.before)}M</b>, <b>Rs {rs(cut.target)}M</b> over the ceiling;{' '}
          </>
        ) : (
          <>
            Cut asked for <b>Rs {rs(cut.target)}M</b>;{' '}
          </>
        )}
        {done ? 'cut made' : 'cut proposed'} <b>Rs {rs(cut.achieved)}M</b> ({int(main.length)} Main Stream {main.length === 1 ? 'campus' : 'campuses'}
        {sibs.length ? ` + ${int(sibs.length)} siblings` : ''}), whole campuses only. Taken from Main Stream: every Good campus first, then Average, then Poor, highest MQI first within each, each with its
        e-compound siblings; the Unsafe categories are never cut.
        {done ? ' Implemented: these campuses are out of Main Stream and the sibling table.' : ' Not implemented yet: Main Stream, the siblings and the totals still include them.'}
      </p>
      {cut.short ? (
        <p className="mb-2 rounded-lg bg-warn-tint p-2 text-[13px] text-warn" role="alert">
          Every Main Stream campus outside the Unsafe categories {done ? 'has been' : 'would be'} taken and the cut is still Rs {rs(cut.target - cut.achieved)}M short.
        </p>
      ) : null}
      <table className="tbl" data-testid="cut-summary">
        <thead>
          <tr>
            <th>Line</th>
            <th className="num">Campuses</th>
            <th className="num">Saved (Rs M)</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {groups.map((g) => {
            const inGroup = rows.filter((r) => r.role === g.key);
            const bands = BAND_ORDER.filter((b) => inGroup.some((r) => r.band === b));
            return (
              <Fragment key={g.key}>
                <tr className="bg-surface/40">
                  <td className="font-semibold">
                    {g.title} <span className="font-normal text-ink-faint">({g.hint})</span>
                  </td>
                  <td className="num font-semibold">{int(inGroup.length)}</td>
                  <td className="num font-semibold">{rs(sum(inGroup))}</td>
                  <td />
                </tr>
                {bands.length ? null : (
                  <tr>
                    <td colSpan={4} className="pl-4 text-ink-faint">
                      None.
                    </td>
                  </tr>
                )}
                {bands.map((b) => {
                  const key = `${g.key}:${b}`;
                  const items = inGroup.filter((r) => r.band === b);
                  return (
                    <Fragment key={key}>
                      <tr>
                        <td className="pl-4">{b}</td>
                        <td className="num" data-testid={`cut-count-${key}`}>
                          {int(items.length)}
                        </td>
                        <td className="num font-semibold">{rs(sum(items))}</td>
                        <td>{listBtn(key)}</td>
                      </tr>
                      {list(key, items)}
                    </Fragment>
                  );
                })}
              </Fragment>
            );
          })}
          <tr className="font-semibold bg-surface/60">
            <td>Total cut (all campuses, in cut order)</td>
            <td className="num">{int(rows.length)}</td>
            <td className="num">{rs(cut.achieved)}</td>
            <td>{listBtn('all')}</td>
          </tr>
          {list('all', rows)}
        </tbody>
      </table>
    </section>
  );
}

function CutList({ rows }: { rows: CutRow[] }) {
  if (!rows.length) return <p className="text-ink-soft">No campuses.</p>;
  return (
    <table className="tbl">
      <thead>
        <tr>
          <th className="num">Cut #</th>
          <th>Campus</th>
          <th>Campus ID</th>
          <th className="num">MQI</th>
          <th>Band</th>
          <th>Main Stream / sibling</th>
          <th>Category</th>
          <th>Went with</th>
          <th>Region</th>
          <th className="num">Saved (Rs M)</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.campusId}>
            <td className="num text-ink-faint">{r.order}</td>
            <td className={r.role === 'primary' ? 'font-semibold' : ''}>{r.name}</td>
            <td>{r.campusId}</td>
            <td className="num">{score(r.score)}</td>
            <td>{r.band}</td>
            <td>{r.role === 'primary' ? 'Main Stream' : 'Sibling'}</td>
            <td>{r.category}</td>
            <td className="text-ink-soft">{r.with}</td>
            <td>{r.region}</td>
            <td className="num">{rs(r.cost)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
