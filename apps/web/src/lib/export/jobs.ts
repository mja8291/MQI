import { useSyncExternalStore } from 'react';

/**
 * W124 (2026-12-05): reports being made, each with its own progress bar under the Online/Offline tag.
 * A job is keyed by what it makes (e.g. "pdf:<surveyId>"): pressing the same button again while that
 * report is still being made is ignored (the same job carries on); different buttons make separate jobs,
 * each with its own bar.
 */
export interface Job {
  key: string;
  /** e.g. "Campus report PDF · OGS Trust Campus". */
  label: string;
  /** e.g. "Fetching photos 34 of 120". */
  stage: string;
  /** 0–1, or null while the amount of work isn't known yet (the bar then moves on its own). */
  progress: number | null;
  state: 'running' | 'done' | 'failed';
}

export interface JobControl {
  /** Names what is happening now; progress 0–1 or null (unknown). */
  update(stage: string, progress?: number | null): void;
  /** The job's label once known (e.g. the campus name after the survey is loaded). */
  rename(label: string): void;
}

/** How long a finished bar stays ("Ready" / "Couldn't make the report"). */
const DONE_MS = 2_500;
const FAILED_MS = 6_000;

let jobs: Job[] = [];
const running = new Map<string, Promise<unknown>>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function patch(key: string, change: Partial<Job>) {
  jobs = jobs.map((j) => (j.key === key ? { ...j, ...change } : j));
  emit();
}

export function isRunning(key: string): boolean {
  return running.has(key);
}

/**
 * Runs `work` as the job `key` with a progress bar. While a job with this key is running, another call
 * gets that same job back and starts nothing (the repeated tap is ignored).
 */
export function runJob<T>(key: string, label: string, work: (job: JobControl) => Promise<T>): Promise<T> {
  const existing = running.get(key);
  if (existing) return existing as Promise<T>;
  jobs = [...jobs.filter((j) => j.key !== key), { key, label, stage: 'Starting…', progress: null, state: 'running' }];
  emit();
  const control: JobControl = {
    update: (stage, progress = null) => patch(key, { stage, progress: progress === null ? null : Math.max(0, Math.min(1, progress)) }),
    rename: (l) => patch(key, { label: l }),
  };
  const p = (async () => {
    try {
      const out = await work(control);
      patch(key, { state: 'done', stage: 'Ready: saved to Downloads', progress: 1 });
      setTimeout(() => remove(key), DONE_MS);
      return out;
    } catch (e) {
      patch(key, { state: 'failed', stage: "Couldn't make the report. Check the connection and try again." });
      setTimeout(() => remove(key), FAILED_MS);
      throw e;
    } finally {
      running.delete(key);
      emit();
    }
  })();
  running.set(key, p);
  return p;
}

function remove(key: string) {
  // A new job with the same key may have started since: only a finished one goes.
  jobs = jobs.filter((j) => j.key !== key || j.state === 'running');
  emit();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function useJobs(): Job[] {
  return useSyncExternalStore(subscribe, () => jobs, () => jobs);
}

/** Whether the job `key` is being made (for a button's "Preparing…" and to disable it). */
export function useJobRunning(key: string): boolean {
  return useSyncExternalStore(subscribe, () => running.has(key), () => false);
}

/** The reports being made now (outside React). */
export function currentJobs(): readonly Job[] {
  return jobs;
}

/** Test hook. */
export function resetJobs(): void {
  jobs = [];
  running.clear();
  emit();
}
