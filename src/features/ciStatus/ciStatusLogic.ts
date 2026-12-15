import type { CiRun, CiSnapshot, CiWindow } from '@/services/api/ciStatus';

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

const runRank = (run: CiRun) => (isRunFailed(run) ? 0 : isRunActive(run) ? 1 : 2);

export function orderRuns(runs: CiRun[]) {
  return [...runs].sort(
    (a, b) =>
      runRank(a) - runRank(b) || (b.updated ?? b.created ?? 0) - (a.updated ?? a.created ?? 0)
  );
}

export function ciAttention(runs: CiRun[]) {
  const failed = runs.filter(isRunFailed).length;
  const active = runs.filter(isRunActive).length;
  const tone: 'failed' | 'active' | 'clear' = failed ? 'failed' : active ? 'active' : 'clear';
  return { failed, active, tone };
}

export function trendPoints(current?: CiWindow, previous?: CiWindow) {
  const byDate = new Map<string, number>();
  for (const point of [...(previous?.daily ?? []), ...(current?.daily ?? [])]) {
    byDate.set(point.date, point.cost);
  }
  return [...byDate].sort(([a], [b]) => a.localeCompare(b)).map(([date, cost]) => ({ date, cost }));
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

/**
 * Polls while the document is visible, refreshes when it becomes visible again and
 * aborts the in-flight request on stop. Failures leave previously delivered data alone.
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
  let inFlight: Promise<void> | undefined;
  const cancelTimer = () => {
    if (timer !== undefined) clearTimer(timer);
    timer = undefined;
  };
  const load = (): Promise<void> => {
    if (controller.signal.aborted || doc.hidden) return Promise.resolve();
    if (inFlight) return inFlight;
    cancelTimer();
    onLoading(true);
    inFlight = (async () => {
      try {
        const value = await fetch(controller.signal);
        if (!controller.signal.aborted) onData(value);
      } catch (error) {
        if (!controller.signal.aborted) onError(error);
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
    refresh: load,
    stop: () => {
      controller.abort();
      cancelTimer();
      doc.removeEventListener('visibilitychange', onVisibility);
    },
  };
}
