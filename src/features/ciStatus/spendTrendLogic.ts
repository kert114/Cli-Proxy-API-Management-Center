import type { SpendDay, SpendTrend } from '@/services/api/ciStatus';

export type SpendMetric = 'per_pr' | 'total';
export type SpendPeriod = 'day' | 'week' | 'month';
export type SpendGap = 'missing' | 'few_prs';

/** Below this many product PRs in a window, a per-PR ratio is noise and is not drawn. */
export const MIN_PRODUCT_PRS = 20;
const DAY_MS = 86_400_000;
const TRAILING_DAYS = 7;

/** Money in whole cents, so sums and differences of reported amounts are exact. */
const cents = (dollars: number) => Math.round(dollars * 100);
const toMs = (date: string) => Date.parse(`${date}T00:00:00Z`);
const toDate = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const addDays = (date: string, days: number) => toDate(toMs(date) + days * DAY_MS);

function datesBetween(start: string, end: string) {
  const dates: string[] = [];
  for (let date = start; date <= end; date = addDays(date, 1)) dates.push(date);
  return dates;
}

export interface SpendWindow {
  start: string;
  end: string;
  /** Contains the in-progress day reported as `partial_date`. */
  partial: boolean;
}

export interface SpendSums {
  total: number | null;
  branch: number | null;
  prs: number | null;
}

export interface SpendPoint extends SpendWindow {
  /** Burden per product PR, or total spend. */
  upper: number | null;
  /** Direct cost per product PR, or overhead spend. */
  lower: number | null;
  prs: number | null;
  gap?: SpendGap;
}

/**
 * Sums a window up to the last reported day; a day that is absent or reports null for a field
 * makes that sum null. An in-progress week or month therefore sums the days reported so far.
 */
export function sumWindow(
  days: Map<string, SpendDay>,
  window: SpendWindow,
  end: string
): SpendSums {
  const last = window.end < end ? window.end : end;
  const list = datesBetween(window.start, last).map((date) => days.get(date));
  const sum = (pick: (day: SpendDay) => number | null) => {
    let total = 0;
    for (const day of list) {
      const value = day ? pick(day) : null;
      if (value === null) return null;
      total += cents(value);
    }
    return list.length ? total / 100 : null;
  };
  return {
    total: sum((day) => day.total),
    branch: sum((day) => day.productBranch),
    prs: sum((day) => day.productPrs),
  };
}

function periodStart(date: string, period: 'week' | 'month') {
  if (period === 'month') return `${date.slice(0, 7)}-01`;
  return addDays(date, -((new Date(toMs(date)).getUTCDay() + 6) % 7));
}

function periodEnd(start: string, period: 'week' | 'month') {
  if (period === 'week') return addDays(start, 6);
  const at = new Date(toMs(start));
  return toDate(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 0));
}

/**
 * Windows for one chart. Weeks run Monday to Sunday and months are calendar months, both UTC;
 * a week or month cut off by the start or end of the range is left out, except the one holding
 * `partial_date`, which is kept and marked partial. Day windows are single days, or the trailing
 * seven days ending that day when `trailing` is set.
 */
export function spendWindows(
  trend: Pick<SpendTrend, 'start' | 'end' | 'partialDate'>,
  period: SpendPeriod,
  trailing = false
): SpendWindow[] {
  const partial = (window: { start: string; end: string }) =>
    !!trend.partialDate && window.start <= trend.partialDate && trend.partialDate <= window.end;
  const dates = datesBetween(trend.start, trend.end);
  if (period === 'day') {
    return dates.map((end) => {
      const start = trailing ? addDays(end, 1 - TRAILING_DAYS) : end;
      return { start, end, partial: partial({ start, end }) };
    });
  }
  const starts = [...new Set(dates.map((date) => periodStart(date, period)))];
  return starts
    .filter((start) => start >= trend.start)
    .map((start) => {
      const end = periodEnd(start, period);
      return { start, end, partial: partial({ start, end }) };
    })
    .filter((window) => window.partial || window.end <= trend.end);
}

export function spendPoint(sums: SpendSums, window: SpendWindow, metric: SpendMetric): SpendPoint {
  const { total, branch, prs } = sums;
  const point = { ...window, prs, upper: null, lower: null };
  if (total === null || branch === null || prs === null) return { ...point, gap: 'missing' };
  if (metric === 'total') return { ...point, upper: total, lower: total - branch };
  if (prs < MIN_PRODUCT_PRS) return { ...point, gap: 'few_prs' };
  return { ...point, upper: total / prs, lower: branch / prs };
}

export function dayIndex(days: SpendDay[]) {
  return new Map(days.map((day) => [day.date, day]));
}

/** Points for one repo. Per-PR days use a trailing seven-day ratio of sums; totals are raw days. */
export function spendSeries(
  trend: Pick<SpendTrend, 'start' | 'end' | 'partialDate'>,
  days: SpendDay[],
  metric: SpendMetric,
  period: SpendPeriod
): SpendPoint[] {
  const index = dayIndex(days);
  return spendWindows(trend, period, metric === 'per_pr').map((window) =>
    spendPoint(sumWindow(index, window, trend.end), window, metric)
  );
}

export interface SpendSplit {
  /** Change explained by shipping more or fewer product PRs at the mean direct cost. */
  prs: number;
  /** Change explained by direct cost per product PR at the mean PR count. */
  perPr: number;
  overhead: number;
}

export interface SpendHeadline {
  current: SpendWindow;
  previous: SpendWindow;
  delta: number | null;
  percent: number | null;
  split?: SpendSplit;
}

/**
 * Splits the change in spend S = N·d + O between the last two complete periods, where N is
 * product PRs, d is direct cost per product PR and O is overhead. Using the means of N and d
 * makes ΔN·d̄ + Δd·N̄ + ΔO equal ΔS exactly. Days compare the trailing seven days ending at the
 * last complete day with the seven days before.
 */
export function spendHeadline(
  trend: Pick<SpendTrend, 'start' | 'end' | 'partialDate'>,
  days: SpendDay[],
  period: SpendPeriod
): SpendHeadline | null {
  const complete = spendWindows(trend, period, true).filter((window) => !window.partial);
  const step = period === 'day' ? TRAILING_DAYS : 1;
  const current = complete[complete.length - 1];
  const previous = complete[complete.length - 1 - step];
  if (!current || !previous || previous.start < trend.start) return null;
  const index = dayIndex(days);
  const now = sumWindow(index, current, trend.end);
  const before = sumWindow(index, previous, trend.end);
  const delta =
    now.total !== null && before.total !== null
      ? (cents(now.total) - cents(before.total)) / 100
      : null;
  const headline: SpendHeadline = {
    current,
    previous,
    delta,
    percent:
      delta !== null && before.total !== null && before.total > 0
        ? roundAway((delta / before.total) * 100)
        : null,
  };
  if (
    delta === null ||
    now.branch === null ||
    before.branch === null ||
    now.prs === null ||
    before.prs === null ||
    now.prs < MIN_PRODUCT_PRS ||
    before.prs < MIN_PRODUCT_PRS
  )
    return headline;
  const d1 = before.branch / before.prs;
  const d2 = now.branch / now.prs;
  return {
    ...headline,
    split: {
      prs: (now.prs - before.prs) * ((d1 + d2) / 2),
      perPr: (d2 - d1) * ((now.prs + before.prs) / 2),
      overhead:
        (cents(now.total!) - cents(now.branch) - (cents(before.total!) - cents(before.branch))) /
        100,
    },
  };
}

/**
 * Rounds half away from zero, as `Intl.NumberFormat` does, so −$100.50 and +$100.50 match. A
 * fraction within float noise of .5, such as −0.4999999999999982, counts as the tie it stands for.
 */
export function roundAway(value: number) {
  const abs = Math.abs(value);
  const floor = Math.floor(abs);
  const tie = Math.abs(abs - floor - 0.5) <= 1e-9 * Math.max(1, abs);
  return Math.sign(value) * (tie ? floor + 1 : Math.round(abs));
}

/** Shared precision for a change and its split: whole dollars from $100, else cents. */
export const spendDigits = (delta: number): 0 | 2 =>
  Math.abs(roundAway(delta * 100)) >= 10_000 ? 0 : 2;

/** Rounds a dollar amount to `digits` decimals, half away from zero. */
export const roundDollars = (value: number, digits: 0 | 2) =>
  roundAway(value * 10 ** digits) / 10 ** digits;

export interface RoundedSplit extends SpendSplit {
  delta: number;
  digits: 0 | 2;
}

/**
 * Rounds the change and its split to one shared precision so the shown terms add up exactly to
 * the shown change. The rounding residual goes to the largest term, where it matters least, so a
 * tiny term never flips sign or grows to a whole unit.
 */
export function roundSplit(delta: number, split: SpendSplit): RoundedSplit {
  const digits = spendDigits(delta);
  const unit = 10 ** digits;
  const units = (value: number) => roundAway(value * unit);
  const keys = ['prs', 'perPr', 'overhead'] as const;
  const rounded = {
    prs: units(split.prs),
    perPr: units(split.perPr),
    overhead: units(split.overhead),
  };
  const largest = keys.reduce((a, b) => (Math.abs(split[b]) > Math.abs(split[a]) ? b : a));
  rounded[largest] += units(delta) - rounded.prs - rounded.perPr - rounded.overhead;
  return {
    digits,
    delta: units(delta) / unit,
    prs: rounded.prs / unit,
    perPr: rounded.perPr / unit,
    overhead: rounded.overhead / unit,
  };
}

/** Top of a y axis with `intervals` even steps of 1, 2, 2.5 or 5 × 10ⁿ. */
export function spendAxisTop(peak: number, intervals: number) {
  if (!(peak > 0)) return intervals;
  const raw = peak / intervals;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].find((factor) => factor * magnitude >= raw)! * magnitude;
  return step * intervals;
}

/**
 * Left edge, in pixels, of a tooltip for a point at `pointX` in a plot `width` wide: right of the
 * point when it fits, else left of it, clamped inside the plot.
 */
export function tooltipLeft(pointX: number, width: number, tooltipWidth: number, gap = 10) {
  if (pointX + gap + tooltipWidth <= width) return pointX + gap;
  return Math.max(0, Math.min(width - tooltipWidth, pointX - gap - tooltipWidth));
}
