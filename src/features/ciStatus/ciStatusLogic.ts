import type { CiFlow, CiRun, CiSnapshot } from '@/services/api/ciStatus';

export const CI_POLL_MS = 60_000;
export const CI_STALE_MS = 30 * 60_000;

export type CiRange = '24h' | '7d';

const RANGE_LABELS = {
  '24h': ['Last 24 hours', 'Previous 24 hours'],
  '7d': ['Last 7 days', 'Previous 7 days'],
} as const;

const FAILED_CONCLUSIONS = new Set(['failure', 'timed_out', 'startup_failure', 'action_required']);

export const isCiStale = (generatedAt: number, now: number) => now - generatedAt > CI_STALE_MS;

export function windowPair(snapshot: CiSnapshot, range: CiRange) {
  const [current, previous] = RANGE_LABELS[range];
  return { current: snapshot.windows[current], previous: snapshot.windows[previous] };
}

export function compareValues(
  current: number | null | undefined,
  previous: number | null | undefined
) {
  if (current == null || previous == null) return null;
  const delta = current - previous;
  return { delta, percent: previous > 0 ? Math.round((delta / previous) * 100) : null };
}

export const isRunFailed = (run: CiRun) =>
  run.status === 'completed' && FAILED_CONCLUSIONS.has(run.conclusion ?? '');
export const isRunActive = (run: CiRun) => run.status !== 'completed';

const runTime = (run: CiRun) => run.updated ?? run.created ?? 0;
const runRank = (run: CiRun) => (isRunFailed(run) ? 0 : isRunActive(run) ? 1 : 2);

export function orderRuns(runs: CiRun[]) {
  return [...runs].sort((a, b) => runRank(a) - runRank(b) || runTime(b) - runTime(a));
}

export type CiAttentionTone = 'failed' | 'active' | 'partial' | 'unavailable' | 'clear';

/**
 * Summarizes the run sample. The page never reports a clear feed from an
 * incomplete one: no runs at all is "unavailable", some runs is "partial".
 */
export function ciAttention(runs: CiRun[], incomplete = false) {
  const failed = runs.filter(isRunFailed).length;
  const active = runs.filter(isRunActive).length;
  const partial = incomplete && runs.length > 0;
  const tone: CiAttentionTone = failed
    ? 'failed'
    : active
      ? 'active'
      : incomplete
        ? partial
          ? 'partial'
          : 'unavailable'
        : 'clear';
  return { failed, active, tone, partial };
}

export type CiRunFilter = 'failed' | 'active' | 'latest';

export function filterRuns(runs: CiRun[], filter: CiRunFilter) {
  const matching =
    filter === 'failed'
      ? runs.filter(isRunFailed)
      : filter === 'active'
        ? runs.filter(isRunActive)
        : runs;
  return [...matching].sort((a, b) => runTime(b) - runTime(a));
}

export const defaultRunFilter = (runs: CiRun[]): CiRunFilter =>
  runs.some(isRunFailed) ? 'failed' : runs.some(isRunActive) ? 'active' : 'latest';

const newest = (sorted: CiRun[]) => sorted.filter((run) => run.created === sorted[0].created);

/**
 * Repositories whose last pass or failure of any workflow on `development` was a failure.
 * `passed` also needs every newest finished run to be a success: a newer cancelled or skipped
 * run means the latest code has no result. Runs that started at the same moment and disagree
 * have no newest result either.
 */
export function developmentHealth(runs: CiRun[]) {
  const finished = new Map<string, CiRun[]>();
  for (const run of runs) {
    if (run.event !== 'push' || run.branch !== 'development' || isRunActive(run)) continue;
    const key = `${run.repo}/${run.workflow}`;
    finished.set(key, [...(finished.get(key) ?? []), run]);
  }
  const failing = new Set<string>();
  let passed = finished.size > 0;
  for (const group of finished.values()) {
    group.sort((a, b) => (b.created ?? 0) - (a.created ?? 0));
    // Without a start time, nobody can say which result is newest.
    if (
      group.some((run) => run.created === undefined) ||
      newest(group).some((run) => run.conclusion !== 'success')
    )
      passed = false;
    const last = newest(group.filter((run) => isRunFailed(run) || run.conclusion === 'success'));
    if (last.length && last.every(isRunFailed)) failing.add(last[0].repo);
  }
  return { passed, failing: [...failing].sort() };
}

export type CiHeadline =
  | { kind: 'failing' | 'tests_off_some'; repos: string[] }
  | { kind: 'tests_off'; total: number }
  | { kind: 'passing' | 'unknown' };

/**
 * The one thing to know first. Switched-off tests come before a passing branch, because an old
 * pass says nothing about code that nobody tested. `reliable` is false when the data is old or
 * incomplete: the page then never claims a pass.
 */
export function ciHeadline(runs: CiRun[], flow: CiFlow | undefined, reliable: boolean): CiHeadline {
  const { off, unknown, total } = flow?.tests ?? { off: [], unknown: [], total: 0 };
  if (total > 0 && off.length === total) return { kind: 'tests_off', total };
  const health = developmentHealth(runs);
  if (health.failing.length) return { kind: 'failing', repos: health.failing };
  if (off.length) return { kind: 'tests_off_some', repos: off };
  const known = total > 0 && !unknown.length && !flow?.unread.length;
  return { kind: reliable && known && health.passed ? 'passing' : 'unknown' };
}

export type CiRunnerDescription =
  | { kind: 'blacksmith'; cpu: number; os: string; arm: boolean }
  | { kind: 'github'; os: string; arm: boolean }
  | { kind: 'unknown' };

const OS_NAMES: Record<string, string> = { ubuntu: 'Ubuntu', windows: 'Windows', macos: 'macOS' };

function osLabel(family: string, version: string) {
  const name = OS_NAMES[family];
  if (version === 'latest') return name;
  const dotted =
    family === 'ubuntu' && /^\d{4}$/.test(version) ? version.replace(/^(\d\d)/, '$1.') : version;
  return `${name} ${dotted}`;
}

/** Turns runner labels such as `blacksmith-4vcpu-ubuntu-2404` into readable parts. */
export function describeRunner(name: string): CiRunnerDescription {
  const blacksmith = /^blacksmith-(\d+)vcpu-(ubuntu|windows|macos)-([\d.]+)(-arm)?$/i.exec(name);
  if (blacksmith) {
    const [, cpu, family, version, arm] = blacksmith;
    return {
      kind: 'blacksmith',
      cpu: Number(cpu),
      os: osLabel(family.toLowerCase(), version),
      arm: Boolean(arm),
    };
  }
  const github = /^(ubuntu|windows|macos)-(latest|[\d.]+)(-arm)?$/i.exec(name);
  if (github) {
    const [, family, version, arm] = github;
    return { kind: 'github', os: osLabel(family.toLowerCase(), version), arm: Boolean(arm) };
  }
  return { kind: 'unknown' };
}

type TimerId = ReturnType<typeof setTimeout> | number;

export interface CiPollingOptions<T> {
  fetch: (signal: AbortSignal) => Promise<T>;
  onData: (value: T) => void;
  onError: (error: unknown) => void;
  onLoading: (loading: boolean) => void;
  document?: Pick<Document, 'hidden' | 'addEventListener' | 'removeEventListener'>;
  setTimer?: (fn: () => void, delay: number) => TimerId;
  clearTimer?: (id: TimerId) => void;
  intervalMs?: number;
}

type LoadResult = { ok: true } | { ok: false; error: unknown };

/**
 * Polls while the document is visible, refreshes when it becomes visible again and
 * aborts the in-flight request on stop. Failures leave previously delivered data alone.
 * Background loads never reject; `refresh` rejects with the failure so callers such as
 * the header's Refresh All can report it.
 */
export function startCiPolling<T>({
  fetch,
  onData,
  onError,
  onLoading,
  document: doc = document,
  setTimer = (fn, delay) => setTimeout(fn, delay),
  clearTimer = (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
  intervalMs = CI_POLL_MS,
}: CiPollingOptions<T>) {
  const controller = new AbortController();
  let timer: TimerId | undefined;
  let inFlight: Promise<LoadResult> | undefined;
  const cancelTimer = () => {
    if (timer !== undefined) clearTimer(timer);
    timer = undefined;
  };
  const load = (): Promise<LoadResult> => {
    if (controller.signal.aborted || doc.hidden) return Promise.resolve({ ok: true });
    if (inFlight) return inFlight;
    cancelTimer();
    onLoading(true);
    inFlight = (async (): Promise<LoadResult> => {
      try {
        const value = await fetch(controller.signal);
        if (!controller.signal.aborted) onData(value);
        return { ok: true };
      } catch (error) {
        if (controller.signal.aborted) return { ok: true };
        onError(error);
        return { ok: false, error };
      } finally {
        inFlight = undefined;
        if (!controller.signal.aborted) {
          onLoading(false);
          if (!doc.hidden) timer = setTimer(() => void load(), intervalMs);
        }
      }
    })();
    return inFlight;
  };
  const onVisibility = () => {
    if (doc.hidden) cancelTimer();
    else void load();
  };
  doc.addEventListener('visibilitychange', onVisibility);
  void load();
  return {
    refresh: async () => {
      const result = await load();
      if (!result.ok) throw result.error;
    },
    stop: () => {
      controller.abort();
      cancelTimer();
      doc.removeEventListener('visibilitychange', onVisibility);
    },
  };
}
