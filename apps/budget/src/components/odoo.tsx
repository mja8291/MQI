import { Fragment, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { ChevronRight, PanelLeftClose, PanelLeftOpen } from 'lucide-react';

/**
 * W117: layout pieces in the manner of Odoo's web client: a control panel (breadcrumbs, record
 * buttons, view switcher), stat ("smart") buttons, progress bars and a view switcher. Plain React and
 * Tailwind; no Odoo code.
 */

export interface Crumb {
  label: string;
  to?: string;
}

/** Odoo's control panel: breadcrumbs on the left (the last one is the page title), actions under them, views on the right. */
export function ControlPanel({ crumbs, actions, status, views, extra }: { crumbs: Crumb[]; actions?: ReactNode; status?: ReactNode; views?: ReactNode; extra?: ReactNode }) {
  return (
    <div className="sticky top-0 z-20 -mx-4 border-b border-border bg-white px-4 py-2.5 shadow-[0_1px_0_rgba(0,0,0,0.02)]">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <nav aria-label="Breadcrumb" className="min-w-0">
          <ol className="flex flex-wrap items-center gap-1 text-[13px]">
            {crumbs.map((c, i) => {
              const last = i === crumbs.length - 1;
              return (
                <Fragment key={`${c.label}-${i}`}>
                  {i ? <ChevronRight size={14} className="text-ink-faint" aria-hidden /> : null}
                  <li className={last ? 'text-[18px] font-semibold text-ink' : ''} aria-current={last ? 'page' : undefined}>
                    {c.to && !last ? (
                      <Link to={c.to} className="text-brand hover:underline">
                        {c.label}
                      </Link>
                    ) : (
                      c.label
                    )}
                  </li>
                </Fragment>
              );
            })}
          </ol>
        </nav>
        {status}
        <div className="flex-1" />
        {views}
      </div>
      {actions || extra ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {actions}
          <div className="flex-1" />
          {extra}
        </div>
      ) : null}
    </div>
  );
}

export interface ViewOption<T extends string> {
  id: T;
  label: string;
  icon: ReactNode;
}

/** Odoo's view switcher: a row of icon buttons; the current one is pressed. Also usable as tabs. */
export function ViewSwitcher<T extends string>({ value, options, onChange, label, asTabs }: { value: T; options: ViewOption<T>[]; onChange: (v: T) => void; label: string; asTabs?: boolean }) {
  return (
    <div role={asTabs ? 'tablist' : 'group'} aria-label={label} className="inline-flex overflow-hidden rounded-lg border border-border bg-white text-[13px]">
      {options.map((o, i) => {
        const on = o.id === value;
        return (
          <button
            key={o.id}
            type="button"
            {...(asTabs ? { role: 'tab', 'aria-selected': on } : { 'aria-pressed': on })}
            title={o.label}
            onClick={() => onChange(o.id)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 font-semibold ${i ? 'border-l border-border' : ''} ${on ? 'bg-brand-tint text-brand-deep' : 'text-ink-soft hover:bg-surface'}`}
          >
            {o.icon}
            <span>{o.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/** Odoo's stat button: an icon, a figure and a label; it can be a link or a button. */
export function StatButton({ icon, value, label, sub, tone = 'brand', onClick, to, testId }: { icon: ReactNode; value: string; label: string; sub?: ReactNode; tone?: 'brand' | 'warn' | 'amber' | 'muted'; onClick?: () => void; to?: string; testId?: string }) {
  const toneCls = { brand: 'text-brand', warn: 'text-warn', amber: 'text-amber', muted: 'text-ink-faint' }[tone];
  const body = (
    <>
      <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-surface ${toneCls}`} aria-hidden>
        {icon}
      </span>
      <span className="min-w-0 text-left">
        <span className={`block text-[19px] font-semibold leading-tight ${tone === 'warn' ? 'text-warn' : 'text-ink'}`} data-testid={testId}>
          {value}
        </span>
        <span className="block text-[12px] leading-snug text-ink-soft">{label}</span>
        {sub ? <span className="block text-[11.5px] leading-snug text-ink-faint">{sub}</span> : null}
      </span>
    </>
  );
  const cls = `card flex items-center gap-3 px-3.5 py-3 ${tone === 'warn' ? 'border-warn bg-warn-tint' : ''} ${onClick || to ? 'hover:border-brand hover:shadow-sm transition-colors' : ''}`;
  if (to)
    return (
      <Link to={to} className={cls}>
        {body}
      </Link>
    );
  if (onClick)
    return (
      <button type="button" onClick={onClick} className={cls}>
        {body}
      </button>
    );
  return <div className={cls}>{body}</div>;
}

/** Odoo's progress bar widget: value against a maximum, turning amber near it and red past it. */
export function ProgressBar({ value, max, label, compact, colour }: { value: number; max: number; label?: string; compact?: boolean; colour?: string }) {
  const share = max > 0 ? value / max : 0;
  const pct = Math.min(100, Math.max(0, share * 100));
  const tone = share > 1 + 1e-9 ? 'bg-warn' : share >= 0.9 ? 'bg-amber' : 'bg-brand';
  return (
    <div className="min-w-0" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={Number(value.toFixed(2))}>
      <div className={`overflow-hidden rounded-full bg-border/70 ${compact ? 'h-1.5' : 'h-2.5'}`}>
        <div className={`h-full rounded-full ${colour ? '' : tone}`} style={{ width: `${pct}%`, ...(colour ? { background: colour } : {}) }} />
      </div>
    </div>
  );
}

/** A share bar used inside list rows (part of the whole). */
export function ShareBar({ share, colour }: { share: number; colour?: string }) {
  const pct = Math.min(100, Math.max(0, share * 100));
  return (
    <div className="flex items-center gap-2">
      <div className="h-1.5 w-20 overflow-hidden rounded-full bg-border/70">
        <div className="h-full rounded-full bg-brand" style={{ width: `${pct}%`, ...(colour ? { background: colour } : {}) }} />
      </div>
      <span className="w-11 text-right text-[11.5px] tabular-nums text-ink-soft">{pct.toFixed(1)}%</span>
    </div>
  );
}

/** Remembers a small per-viewer choice (a view or a fold) in this browser; never required. */
export function useLocalChoice<T extends string>(key: string, fallback: T, allowed: readonly T[]): [T, (v: T) => void] {
  const [v, setV] = useState<T>(() => {
    try {
      const s = localStorage.getItem(key) as T | null;
      return s && allowed.includes(s) ? s : fallback;
    } catch {
      return fallback;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(key, v);
    } catch {
      /* private window: fine */
    }
  }, [key, v]);
  return [v, setV];
}

/** Odoo settings: a sticky menu of the page's sections; the one in view is marked. */
export function SectionMenu({ sections }: { sections: { id: string; label: string }[] }) {
  const [active, setActive] = useState(sections[0]?.id ?? '');
  // W119: the menu folds to a narrow strip (remembered in this browser) to give the tables more room.
  const [fold, setFold] = useLocalChoice<'open' | 'closed'>('budget.sectionMenu', 'open', ['open', 'closed']);
  const closed = fold === 'closed';
  const ids = sections.map((s) => s.id).join('|');
  useEffect(() => {
    const els = ids
      .split('|')
      .map((id) => document.getElementById(id))
      .filter((e): e is HTMLElement => !!e);
    if (!els.length) return;
    const io = new IntersectionObserver(
      (entries) => {
        const seen = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (seen[0]) setActive(seen[0].target.id);
      },
      { rootMargin: '-120px 0px -55% 0px' },
    );
    els.forEach((e) => io.observe(e));
    return () => io.disconnect();
  }, [ids]);
  if (closed)
    return (
      <nav aria-label="Settings sections" className="sticky top-28 hidden w-9 self-start lg:block">
        <button type="button" onClick={() => setFold('open')} aria-expanded={false} title="Show the section menu" aria-label="Show the section menu" className="grid h-9 w-9 place-items-center rounded-lg border border-border bg-white text-ink-soft hover:text-brand">
          <PanelLeftOpen size={17} aria-hidden />
        </button>
      </nav>
    );
  return (
    <nav aria-label="Settings sections" className="sticky top-28 hidden w-[190px] self-start lg:block">
      <div className="mb-1 flex items-center justify-between pl-3">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-ink-faint">Sections</span>
        <button type="button" onClick={() => setFold('closed')} aria-expanded title="Hide the section menu" aria-label="Hide the section menu" className="grid h-7 w-7 place-items-center rounded-md text-ink-soft hover:bg-white hover:text-brand">
          <PanelLeftClose size={16} aria-hidden />
        </button>
      </div>
      <ul className="space-y-0.5 text-[13px]">
        {sections.map((s) => (
          <li key={s.id}>
            <a
              href={`#${s.id}`}
              onClick={(e) => {
                e.preventDefault();
                document.getElementById(s.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                setActive(s.id);
              }}
              aria-current={active === s.id ? 'true' : undefined}
              className={`block rounded-md border-l-[3px] px-3 py-1.5 ${active === s.id ? 'border-brand bg-brand-tint font-semibold text-brand-deep' : 'border-transparent text-ink-soft hover:bg-white'}`}
            >
              {s.label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
