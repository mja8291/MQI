import { useEffect, useMemo, useState } from 'react';
import { ClipboardList, LayoutDashboard, Settings2 } from 'lucide-react';
import { Link, useParams, useSearchParams } from 'react-router';
import { listAssumptions, runBudget, shortlistUnits } from '@mqi/shared';
import { SendToOps } from './Ops';
import type { AssumptionMeta, Scenario, ScenarioConfig } from '@mqi/shared';
import { api, errorText } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useCycleCampuses, useData } from '../lib/data';
import { dateTime } from '../lib/format';
import { SettingsEditor } from '../components/SettingsEditor';
import { ExportButtons } from '../components/ExportButtons';
import { ControlPanel, ViewSwitcher } from '../components/odoo';
import { Dashboard } from '../components/Dashboard';

type Tab = 'dashboard' | 'settings' | 'assumptions';

export function ScenarioPage() {
  const { scenarioId } = useParams();
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as Tab | null) ?? 'dashboard';
  const { state, putScenario } = useData();
  const scenario = state?.scenarios.find((s) => s.id === scenarioId);
  const cycle = state?.cycles.find((c) => c.id === scenario?.cycleId);
  const campuses = useCycleCampuses(scenario?.cycleId);
  // W82: an edit belongs to one scenario at one saved version. Moving to another scenario, or a newer
  // save arriving, never carries an edit across (it falls back to that scenario's saved settings); a
  // background refresh of the same version keeps the edit.
  const version = scenario ? `${scenario.id}@${scenario.updatedAt ?? ''}` : '';
  const [edit, setEdit] = useState<{ version: string; config: ScenarioConfig } | null>(null);
  const draft: ScenarioConfig | null = edit && edit.version === version ? edit.config : (scenario?.config ?? null);
  const setDraft = (config: ScenarioConfig) => setEdit({ version, config });
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState('');
  const [pulling, setPulling] = useState(false);
  const pull = async () => {
    setPulling(true);
    try {
      await campuses.pull();
    } finally {
      setPulling(false);
    }
  };

  const dirty = useMemo(() => !!scenario && !!draft && JSON.stringify(draft) !== JSON.stringify(scenario.config), [scenario, draft]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const result = useMemo(() => (draft && campuses.data ? runBudget(campuses.data.campuses, draft, state?.regionZones ?? []) : null), [draft, campuses.data, state?.regionZones]);

  if (!state) return <p className="text-ink-soft">Loading…</p>;
  if (!scenario || !cycle || !draft) return <p>Scenario not found. <Link to="/" className="underline">Home</Link></p>;

  const save = async () => {
    setSaving(true);
    setMsg('');
    try {
      const s = await api<Scenario>('budget.scenario.save', { id: scenario.id, cycleId: scenario.cycleId, name: scenario.name, config: draft, ...(scenario.updatedAt ? { baseUpdatedAt: scenario.updatedAt } : {}) });
      putScenario(s);
      setEdit(null);
      setMsg('Saved.');
    } catch (e) {
      setMsg(errorText(e));
    } finally {
      setSaving(false);
    }
  };
  const setTab = (t: Tab) => setParams(t === 'dashboard' ? {} : { tab: t }, { replace: true });

  // W117: Odoo-style control panel: breadcrumbs (the scenario is the title), record buttons, views.
  return (
    <div className="space-y-4">
      <ControlPanel
        crumbs={[{ label: 'Cycles', to: '/' }, { label: cycle.name, to: `/cycle/${cycle.id}` }, { label: scenario.name }]}
        status={
          dirty ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-tint px-2.5 py-0.5 text-[12px] font-semibold text-amber">
              <span className="h-2 w-2 rounded-full bg-amber" aria-hidden /> Unsaved changes
            </span>
          ) : null
        }
        views={
          <ViewSwitcher<Tab>
            asTabs
            label="Scenario views"
            value={tab}
            onChange={setTab}
            options={[
              { id: 'dashboard', label: 'Dashboard', icon: <LayoutDashboard size={15} aria-hidden /> },
              { id: 'settings', label: 'Settings', icon: <Settings2 size={15} aria-hidden /> },
              { id: 'assumptions', label: 'Assumption register', icon: <ClipboardList size={15} aria-hidden /> },
            ]}
          />
        }
        actions={
          <>
            <button type="button" className="btn btn-primary" disabled={!dirty || saving} onClick={save}>
              {saving ? 'Saving…' : 'Save'}
            </button>
            <button type="button" className="btn" disabled={!dirty} onClick={() => setEdit(null)}>
              Discard changes
            </button>
            {msg ? (
              <span className={`text-[12.5px] ${msg === 'Saved.' ? 'text-brand' : 'text-warn'}`} role="status">
                {msg}
              </span>
            ) : null}
            {result && campuses.data ? <SendToOps scenario={scenario} dirty={dirty} units={() => shortlistUnits(result, campuses.data!.campuses)} /> : null}
            <span className="text-[12px] text-ink-faint">
              Last saved {dateTime(scenario.updatedAt ?? '')} {scenario.updatedBy ? `by ${scenario.updatedBy}` : ''}. Figures update as you edit; Save keeps them.
            </span>
          </>
        }
        extra={campuses.data ? <ExportButtons cycle={cycle} scenarios={[{ ...scenario, config: draft }]} campuses={campuses.data} zones={state.regionZones} /> : null}
      />
      {campuses.error ? <p className="text-warn" role="alert">{campuses.error}</p> : null}
      {tab === 'settings' ? (
        <SettingsEditor
          config={draft}
          onChange={setDraft}
          regions={state.master.regions}
          result={result}
          campuses={campuses.data?.campuses ?? []}
          onPull={() => void pull()}
          pulling={pulling}
          mqiAsOf={campuses.data?.generatedAt ?? ''}
        />
      ) : tab === 'assumptions' ? (
        <Assumptions config={draft} onChange={setDraft} />
      ) : result ? (
        <Dashboard scenario={scenario} result={result} onSettings={() => setTab('settings')} />
      ) : (
        <p className="text-ink-soft">Loading campuses…</p>
      )}
    </div>
  );
}

function Assumptions({ config, onChange }: { config: ScenarioConfig; onChange: (c: ScenarioConfig) => void }) {
  const { user } = useAuth();
  const rows = listAssumptions(config);
  const set = (key: string, patch: Partial<AssumptionMeta>) => {
    const current = config.assumptions[key] ?? { source: '', owner: '', date: '', note: '' };
    onChange({ ...config, assumptions: { ...config.assumptions, [key]: { ...current, ...patch } } });
  };
  const stamp = (key: string) => set(key, { owner: config.assumptions[key]?.owner || user?.name || '', date: new Date().toISOString().slice(0, 10) });
  return (
    <section className="card p-4 overflow-x-auto">
      <h2 className="font-semibold text-brand-deep mb-1">Assumption register</h2>
      <p className="text-[13px] text-ink-soft mb-3">Every rate, inflation figure, cap, N and TBD count with where it came from. Included in the budget book.</p>
      <table className="tbl" data-testid="assumptions">
        <thead>
          <tr>
            <th>Item</th>
            <th className="num">Value</th>
            <th>Source</th>
            <th>Owner</th>
            <th>Date</th>
            <th>Note</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <td>{r.item}</td>
              <td className="num">{r.value}</td>
              <td>
                <input className="cell w-44" aria-label={`Source of ${r.item}`} value={r.meta.source} onChange={(e) => set(r.key, { source: e.target.value })} />
              </td>
              <td>
                <input className="cell w-32" aria-label={`Owner of ${r.item}`} value={r.meta.owner} onChange={(e) => set(r.key, { owner: e.target.value })} />
              </td>
              <td>
                <input className="cell w-36" type="date" aria-label={`Date of ${r.item}`} value={r.meta.date} onChange={(e) => set(r.key, { date: e.target.value })} />
              </td>
              <td>
                <input className="cell w-56" aria-label={`Note on ${r.item}`} value={r.meta.note} onChange={(e) => set(r.key, { note: e.target.value })} />
              </td>
              <td>
                <button type="button" className="btn" onClick={() => stamp(r.key)} title="Fill owner (you) and today's date">
                  Me, today
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
