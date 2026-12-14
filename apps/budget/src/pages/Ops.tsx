import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { OPS_STATE_LABEL, applySwaps, can, regionView, siblingsOf } from '@mqi/shared';
import type { OpsRegionStatus, OpsReview, OpsReviewDetail, OpsSwap, OpsUnit, Scenario, SessionUser } from '@mqi/shared';
import { api, errorText } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useData } from '../lib/data';
import { dateTime, download, slug } from '../lib/format';

/**
 * W133 (2026-12-14): the Operations review of the R&M shortlist. Campuses and units only: Operations
 * never see costs, rates or the budget.
 */

const STATE_TONE: Record<OpsRegionStatus['state'], string> = {
  reviewing: 'bg-amber-tint text-amber',
  submitted: 'bg-brand-tint text-brand-deep',
  approved: 'bg-brand text-white',
  applied: 'bg-paper text-ink-soft border border-border',
};

export function StateChip({ s }: { s: OpsRegionStatus['state'] }) {
  return <span className={`inline-block rounded-full px-2.5 py-0.5 text-[11.5px] font-semibold ${STATE_TONE[s]}`}>{OPS_STATE_LABEL[s]}</span>;
}

/** The reviews this account can open: on Home for Engineering, the whole page for Operations. */
export function OpsReviewList({ title = 'Operations reviews' }: { title?: string }) {
  const [reviews, setReviews] = useState<OpsReview[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api<{ reviews: OpsReview[] }>('ops.list')
      .then((r) => setReviews(r.reviews))
      .catch((e) => setError(errorText(e)));
  }, []);
  return (
    <section className="card p-5" data-testid="ops-reviews">
      <h2 className="text-lg font-semibold text-brand-deep">{title}</h2>
      <p className="text-[13px] text-ink-soft mb-3">The shortlist Engineering sends through the MQI process. Regions review and swap campuses; zones approve; Engineering applies the swaps.</p>
      {error ? <p className="text-warn" role="alert">{error}</p> : null}
      {!reviews ? (
        error ? null : <p className="text-ink-soft">Loading…</p>
      ) : !reviews.length ? (
        <p className="text-ink-soft text-[13px]">No shortlist has been sent for review yet.</p>
      ) : (
        <table className="tbl">
          <thead>
            <tr>
              <th>Shortlist</th>
              <th>Sent</th>
              <th>Regions</th>
            </tr>
          </thead>
          <tbody>
            {reviews.map((r) => (
              <tr key={r.id}>
                <td>
                  <Link to={`/ops/${r.id}`} className="font-semibold text-brand-deep underline">
                    {r.cycleName} · {r.scenarioName}
                  </Link>
                  {r.status === 'closed' ? <span className="ml-2 text-[11.5px] text-ink-faint">closed</span> : null}
                </td>
                <td className="text-[12.5px]">
                  {dateTime(r.sentAt)} by {r.sentBy}
                </td>
                <td className="text-[12.5px]">
                  {(['reviewing', 'submitted', 'approved', 'applied'] as const)
                    .map((s) => [s, r.regions.filter((x) => x.state === s).length] as const)
                    .filter(([, n]) => n)
                    .map(([s, n]) => `${n} ${OPS_STATE_LABEL[s].toLowerCase()}`)
                    .join(' · ')}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function mayEdit(u: SessionUser, s: OpsRegionStatus['state']): boolean {
  if (u.role === 'REGIONAL_OPS') return s === 'reviewing';
  if (u.role === 'ZONAL_OPS') return s === 'reviewing' || s === 'submitted';
  return false;
}

const unsafeText = (u: string) => (u === 'critical' ? 'Critically Unsafe' : u === 'partial' ? 'Partially Unsafe' : '');
const scoreText = (n: number | null) => (n === null ? 'No survey' : `${Math.round(n)}%`);

export function OpsReviewPage() {
  const { reviewId = '' } = useParams();
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const [d, setD] = useState<OpsReviewDetail | null>(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      setD(await api<OpsReviewDetail>('ops.get', { reviewId }));
      setError('');
    } catch (e) {
      setError(errorText(e));
    }
  }, [reviewId]);
  useEffect(() => {
    void load();
  }, [load]);

  const regions = useMemo(() => (d ? d.review.regions.map((r) => r.region).sort() : []), [d]);
  const region = params.get('region') && regions.includes(params.get('region')!) ? params.get('region')! : (regions[0] ?? '');
  const status = d?.review.regions.find((r) => r.region === region);
  const view = useMemo(() => (d && region ? regionView(d.units, d.swaps, region) : null), [d, region]);
  const swaps = d ? d.swaps.filter((s) => s.region === region) : [];

  if (error) return <p className="text-warn" role="alert">{error}</p>;
  if (!d || !user) return <p className="text-ink-soft">Loading…</p>;
  const eng = can(user.role, 'budget');
  const closed = d.review.status === 'closed';
  const editable = !!status && !closed && mayEdit(user, status.state);

  const act = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setMsg('');
    try {
      await fn();
      await load();
      setMsg(done);
    } catch (e) {
      setMsg(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const move = (action: 'submit' | 'approve' | 'return' | 'applied', note = '') =>
    act(() => api('ops.region', { reviewId, region, action, note }), action === 'submit' ? 'Submitted to the zone.' : action === 'approve' ? 'Approved: sent to Engineering.' : action === 'return' ? 'Sent back.' : 'Marked as applied.');
  const exportXlsx = async (which: string[]) => {
    setBusy(true);
    try {
      const blob = await (await import('../export/ops')).opsXlsx(d, which);
      download(blob, `Shortlist-review-${slug(d.review.scenarioName)}-${slug(which.length === 1 ? which[0]! : 'all-regions')}.xlsx`);
    } catch (e) {
      setMsg(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <nav className="text-[13px] text-ink-soft">
        <Link to="/" className="underline">
          {eng ? 'Cycles' : 'Reviews'}
        </Link>{' '}
        / Operations review
      </nav>
      <section className="card p-5">
        <h1 className="text-lg font-semibold text-brand-deep">
          Shortlist review · {d.review.cycleName} · {d.review.scenarioName}
        </h1>
        <p className="text-[13px] text-ink-soft">
          Sent {dateTime(d.review.sentAt)} by {d.review.sentBy}.{d.review.note ? ` “${d.review.note}”` : ''}
          {closed ? ' This review is closed.' : ''}
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <label className="text-[13px]">
            Region{' '}
            <select className="cell" aria-label="Region" value={region} onChange={(e) => setParams({ region: e.target.value }, { replace: true })}>
              {d.review.regions
                .slice()
                .sort((a, b) => a.region.localeCompare(b.region))
                .map((r) => (
                  <option key={r.region} value={r.region}>
                    {r.region}
                    {r.zone ? ` (${r.zone})` : ''} · {OPS_STATE_LABEL[r.state]}
                  </option>
                ))}
            </select>
          </label>
          {status ? <StateChip s={status.state} /> : null}
          <span className="flex-1" />
          <button type="button" className="btn" disabled={busy || !region} onClick={() => void exportXlsx([region])} data-testid="ops-export">
            Excel: this region
          </button>
          {regions.length > 1 ? (
            <button type="button" className="btn" disabled={busy} onClick={() => void exportXlsx(regions)}>
              Excel: all {regions.length} regions
            </button>
          ) : null}
        </div>
        {status?.note ? (
          <p className="mt-3 rounded-lg bg-amber-tint px-3 py-2 text-[13px]" data-testid="ops-note">
            <b>Note</b> from {status.by} ({dateTime(status.at)}): {status.note}
          </p>
        ) : null}
      </section>

      {view ? (
        <section className="grid gap-3 sm:grid-cols-3" data-testid="ops-counts">
          {(['mainStream', 'siblings', 'units'] as const).map((k) => (
            <div key={k} className="card p-4">
              <div className="text-[12px] text-ink-soft">{k === 'mainStream' ? 'Main Stream campuses' : k === 'siblings' ? 'Sibling campuses' : 'Units shortlisted'}</div>
              <div className="text-2xl font-semibold text-brand-deep">{view.now[k]}</div>
              <div className="text-[12px] text-ink-faint">sent: {view.sent[k]}</div>
            </div>
          ))}
        </section>
      ) : null}

      {status && !closed ? <RegionActions user={user} status={status} busy={busy} onMove={move} /> : null}
      {eng && status && !closed ? <EngineeringApply review={d.review} swaps={swaps} status={status} busy={busy} onApplied={() => move('applied')} setMsg={setMsg} /> : null}
      {msg ? (
        <p className="text-[13px]" role="status">
          {msg}
        </p>
      ) : null}

      {view && editable ? <SwapPanel reviewId={reviewId} units={d.units} region={region} view={view} busy={busy} onSwapped={() => act(async () => undefined, 'Swap saved.')} /> : null}

      {swaps.length ? (
        <section className="card p-5 overflow-x-auto">
          <h2 className="font-semibold text-brand-deep mb-2">Swaps in {region}</h2>
          <table className="tbl" data-testid="ops-swaps">
            <thead>
              <tr>
                <th>Out (with siblings)</th>
                <th>In (with siblings)</th>
                <th>Reason</th>
                <th>By</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {swaps.map((s) => (
                <tr key={s.id}>
                  <td>
                    {s.outName} <span className="text-ink-faint">({s.outId})</span>
                    {s.outSiblings.length ? <div className="text-[12px] text-ink-soft">+ {s.outSiblings.map((x) => x.name).join(', ')}</div> : null}
                  </td>
                  <td>
                    {s.inName} <span className="text-ink-faint">({s.inId})</span>
                    {s.inSiblings.length ? <div className="text-[12px] text-ink-soft">+ {s.inSiblings.map((x) => x.name).join(', ')}</div> : null}
                  </td>
                  <td className="text-[12.5px]">{s.reason}</td>
                  <td className="text-[12px]">
                    {s.by}
                    <div className="text-ink-faint">{dateTime(s.at)}</div>
                  </td>
                  <td>
                    {editable ? (
                      <button type="button" className="btn" disabled={busy} onClick={() => act(() => api('ops.withdraw', { reviewId, swapId: s.id }), 'Swap withdrawn.')}>
                        Withdraw
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}

      {view ? (
        <section className="card p-5 overflow-x-auto">
          <h2 className="font-semibold text-brand-deep mb-2">Shortlist in {region}</h2>
          <table className="tbl" data-testid="ops-list">
            <thead>
              <tr>
                <th>Campus</th>
                <th>Area</th>
                <th>E-compound</th>
                <th>Category</th>
                <th className="num">MQI</th>
                <th>Band</th>
                <th>Unsafe</th>
                <th className="num">Units</th>
              </tr>
            </thead>
            <tbody>
              {view.groups.map((g) => (
                <tr key={g.main.campusId} className={g.swappedIn ? 'bg-brand-tint/40' : ''}>
                  <td>
                    <b>{g.main.name}</b> <span className="text-ink-faint">({g.main.campusId})</span>
                    {g.swappedIn ? <span className="ml-1 text-[11px] font-semibold text-brand">swapped in</span> : null}
                    {g.siblings.length ? <div className="text-[12px] text-ink-soft">Siblings: {g.siblings.map((s) => `${s.name} (${s.campusId})`).join(', ')}</div> : null}
                  </td>
                  <td className="text-[12.5px]">{g.main.area}</td>
                  <td className="text-[12.5px]">{g.main.eCompoundNo}</td>
                  <td className="text-[12.5px]">{g.main.categoryName}</td>
                  <td className="num">{scoreText(g.main.score)}</td>
                  <td className="text-[12.5px]">{g.main.band}</td>
                  <td className="text-[12.5px]">{unsafeText(g.main.unsafe)}</td>
                  <td className="num">{1 + g.siblings.length}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!view.groups.length ? <p className="text-ink-soft text-[13px]">No campus of {region} is on the shortlist.</p> : null}
        </section>
      ) : null}
    </div>
  );
}

function RegionActions({ user, status, busy, onMove }: { user: SessionUser; status: OpsRegionStatus; busy: boolean; onMove: (a: 'submit' | 'approve' | 'return', note?: string) => void }) {
  const [note, setNote] = useState('');
  const s = status.state;
  const zone = user.role === 'ZONAL_OPS';
  const eng = can(user.role, 'budget');
  const canSubmit = (user.role === 'REGIONAL_OPS' || zone) && s === 'reviewing';
  const canApprove = zone && (s === 'submitted' || s === 'reviewing');
  const canReturn = (zone && s === 'submitted') || (eng && s === 'approved');
  if (!canSubmit && !canApprove && !canReturn) {
    const wait = s === 'submitted' ? 'It is with the zone for approval.' : s === 'approved' ? 'Approved by the zone: Engineering is reviewing it.' : s === 'applied' ? 'Engineering has applied it to the budget.' : 'The region is reviewing it.';
    return <p className="text-[13px] text-ink-soft">{wait}</p>;
  }
  return (
    <section className="card p-4 flex flex-wrap items-end gap-2" data-testid="ops-actions">
      <label className="text-[13px] flex-1 min-w-64">
        Note {canReturn ? '(needed to send it back)' : '(optional)'}
        <input className="cell mt-1 w-full" aria-label="Note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
      </label>
      {canSubmit ? (
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => onMove('submit', note)}>
          Submit to the zone
        </button>
      ) : null}
      {canApprove ? (
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => onMove('approve', note)}>
          Approve: send to Engineering
        </button>
      ) : null}
      {canReturn ? (
        <button type="button" className="btn" disabled={busy || note.trim().length < 3} onClick={() => onMove('return', note)}>
          Send back to the region
        </button>
      ) : null}
    </section>
  );
}

/** Engineering: an approved region's swaps go into the scenario (campuses in or out of their category), then it is marked applied. */
function EngineeringApply({ review, swaps, status, busy, onApplied, setMsg }: { review: OpsReview; swaps: OpsSwap[]; status: OpsRegionStatus; busy: boolean; onApplied: () => Promise<void>; setMsg: (m: string) => void }) {
  const { state, putScenario } = useData();
  const [working, setWorking] = useState(false);
  if (status.state !== 'approved') return null;
  const scenario = state?.scenarios.find((s) => s.id === review.scenarioId);
  const apply = async () => {
    if (!scenario) return;
    setWorking(true);
    try {
      if (swaps.length) {
        const s = await api<Scenario>('budget.scenario.save', { id: scenario.id, cycleId: scenario.cycleId, name: scenario.name, config: applySwaps(scenario.config, swaps), ...(scenario.updatedAt ? { baseUpdatedAt: scenario.updatedAt } : {}) });
        putScenario(s);
      }
      await onApplied();
    } catch (e) {
      setMsg(errorText(e));
    } finally {
      setWorking(false);
    }
  };
  return (
    <section className="card p-4 text-[13px]" data-testid="ops-apply">
      <p className="mb-2">
        {status.region} is approved by the zone with {swaps.length} swap{swaps.length === 1 ? '' : 's'}.{' '}
        {scenario ? (
          <>
            Applying puts each campus swapped in into its category of “{scenario.name}” and keeps each campus swapped out (with its siblings) out of every category.{' '}
            <Link to={`/scenario/${scenario.id}`} className="underline">
              Open the scenario
            </Link>
          </>
        ) : (
          'The scenario was deleted: the swaps cannot be applied.'
        )}
      </p>
      <button type="button" className="btn btn-primary" disabled={busy || working || !scenario} onClick={() => void apply()}>
        {working ? 'Applying…' : swaps.length ? 'Apply the swaps to the scenario' : 'Accept (no swaps)'}
      </button>
    </section>
  );
}

function SwapPanel({ reviewId, units, region, view, busy, onSwapped }: { reviewId: string; units: OpsUnit[]; region: string; view: ReturnType<typeof regionView>; busy: boolean; onSwapped: () => void }) {
  const [outId, setOutId] = useState('');
  const [inId, setInId] = useState('');
  const [find, setFind] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const outs = view.groups.filter((g) => !g.swappedIn);
  const out = outs.find((g) => g.main.campusId === outId);
  const q = find.trim().toLowerCase();
  const pool = view.pool.filter((u) => !q || u.name.toLowerCase().includes(q) || u.campusId.includes(q) || u.area.toLowerCase().includes(q)).slice(0, 200);
  const into = view.pool.find((u) => u.campusId === inId);
  const inSibs = into ? siblingsOf(units, into.campusId, ['pool']).filter((u) => view.pool.some((p) => p.campusId === u.campusId)) : [];
  const save = async () => {
    setSaving(true);
    setError('');
    try {
      await api('ops.swap', { reviewId, outId, inId, reason });
      setOutId('');
      setInId('');
      setReason('');
      setFind('');
      onSwapped();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <section className="card p-5 space-y-3" data-testid="ops-swap">
      <h2 className="font-semibold text-brand-deep">Swap a Main Stream campus in {region}</h2>
      <p className="text-[13px] text-ink-soft">The campus swapped out leaves the shortlist with its sibling campuses in the same e-compound; the campus swapped in comes with its own siblings.</p>
      <div className="grid gap-3 lg:grid-cols-2">
        <label className="text-[13px]">
          Swap out
          <select className="cell mt-1 w-full" aria-label="Campus to swap out" value={outId} onChange={(e) => setOutId(e.target.value)}>
            <option value="">Choose a shortlisted campus…</option>
            {outs.map((g) => (
              <option key={g.main.campusId} value={g.main.campusId}>
                {g.main.name} ({g.main.campusId}){g.siblings.length ? ` + ${g.siblings.length} sibling${g.siblings.length === 1 ? '' : 's'}` : ''}
              </option>
            ))}
          </select>
          {out?.siblings.length ? <span className="block mt-1 text-[12px] text-ink-soft">Siblings leaving with it: {out.siblings.map((s) => s.name).join(', ')}</span> : null}
        </label>
        <div className="text-[13px]">
          Swap in
          <input className="cell mt-1 w-full" aria-label="Find a campus to swap in" placeholder="Search name, ID or area" value={find} onChange={(e) => setFind(e.target.value)} />
          <select className="cell mt-1 w-full" aria-label="Campus to swap in" value={inId} onChange={(e) => setInId(e.target.value)} size={Math.min(6, Math.max(2, pool.length + 1))}>
            <option value="">Choose a campus not on the shortlist…</option>
            {pool.map((u) => (
              <option key={u.campusId} value={u.campusId}>
                {u.name} ({u.campusId}) · {u.area} · {scoreText(u.score)} {u.band}
                {u.unsafe ? ` · ${unsafeText(u.unsafe)}` : ''}
              </option>
            ))}
          </select>
          {inSibs.length ? <span className="block mt-1 text-[12px] text-ink-soft">Siblings coming with it: {inSibs.map((s) => s.name).join(', ')}</span> : null}
        </div>
      </div>
      <label className="block text-[13px]">
        Reason
        <input className="cell mt-1 w-full" aria-label="Reason for the swap" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
      </label>
      {error ? (
        <p className="text-warn text-[13px]" role="alert">
          {error}
        </p>
      ) : null}
      <button type="button" className="btn btn-primary" disabled={busy || saving || !outId || !inId || reason.trim().length < 3} onClick={() => void save()}>
        {saving ? 'Saving…' : 'Save the swap'}
      </button>
    </section>
  );
}

/** Engineering, on a scenario: send its shortlist (after the cut) to Operations. */
export function SendToOps({ scenario, units, dirty }: { scenario: Scenario; units: () => OpsUnit[]; dirty: boolean }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [sent, setSent] = useState<OpsReview | null>(null);
  const send = async () => {
    setBusy(true);
    setMsg('');
    try {
      setSent(await api<OpsReview>('ops.send', { scenarioId: scenario.id, note, units: units() }));
      setOpen(false);
    } catch (e) {
      setMsg(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  if (sent)
    return (
      <span className="text-[12.5px] text-brand" role="status">
        Sent to {sent.regions.length} regions.{' '}
        <Link to={`/ops/${sent.id}`} className="underline">
          Open the review
        </Link>
      </span>
    );
  if (!open)
    return (
      <button type="button" className="btn" disabled={dirty} title={dirty ? 'Save the scenario first' : undefined} onClick={() => setOpen(true)} data-testid="ops-send-open">
        Send for Operations review
      </button>
    );
  return (
    <span className="inline-flex flex-wrap items-center gap-2" data-testid="ops-send">
      <input className="cell w-72" aria-label="Note to Operations" placeholder="Note to Operations (optional)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
      <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void send()}>
        {busy ? 'Sending…' : 'Send the shortlist'}
      </button>
      <button type="button" className="btn" onClick={() => setOpen(false)}>
        Cancel
      </button>
      <span className="text-[12px] text-ink-faint">Campuses and units only, no costs. A review already open for this scenario is replaced.</span>
      {msg ? <span className="text-warn text-[12.5px]">{msg}</span> : null}
    </span>
  );
}
