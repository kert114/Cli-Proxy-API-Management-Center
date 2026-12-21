import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import i18n from '../src/i18n/index';
import { parseCiSnapshot, type SpendDay } from '../src/services/api/ciStatus';
import {
  addDays,
  roundSplit,
  spendHeadline,
  spendSeries,
  spendWindows,
  tooltipLeft,
} from '../src/features/ciStatus/spendTrendLogic';
import { SpendTrendPanel } from '../src/features/ciStatus/SpendTrendPanel';
import { spendTrendFixture } from './fixtures/spendTrend';

const snapshotWith = (spendTrend: unknown) =>
  parseCiSnapshot({
    generated_at: '2026-12-21T11:30:00Z',
    windows: [],
    runs: [],
    spend_trend: spendTrend,
  });
const parsed = () => snapshotWith(spendTrendFixture()).spendTrend!;

/** Days from `start` with the same values, overridable per date. */
function days(
  start: string,
  count: number,
  value: Omit<SpendDay, 'date'>,
  overrides: Record<string, Partial<SpendDay>> = {}
): SpendDay[] {
  return Array.from({ length: count }, (_, index) => {
    const date = addDays(start, index);
    return { date, ...value, ...overrides[date] };
  });
}

describe('spend trend parsing', () => {
  test('treats an absent, null or malformed spend_trend as not reported', () => {
    expect(snapshotWith(undefined).spendTrend).toBeUndefined();
    expect(snapshotWith(null).spendTrend).toBeUndefined();
    expect(
      snapshotWith({ start: 'soon', end: '2026-12-21', repos: [] }).spendTrend
    ).toBeUndefined();
  });

  test('keeps unknown and invalid values as null, never 0', () => {
    const trend = snapshotWith({
      start: '2026-12-20',
      end: '2026-12-21',
      partial_date: '2026-12-21',
      repos: [
        {
          name: 'ai-brain-platform',
          days: [
            { date: '2026-12-20', total: 4.53, product_branch: null, product_prs: -1 },
            { date: 'yesterday', total: 1 },
          ],
        },
      ],
    }).spendTrend!;
    expect(trend.partialDate).toBe('2026-12-21');
    expect(trend.repos[0].days).toEqual([
      { date: '2026-12-20', total: 4.53, productBranch: null, productPrs: null },
    ]);
  });
});

describe('spend trend periods', () => {
  test('weeks run Monday to Sunday UTC and drop a week cut off by the range start', () => {
    const windows = spendWindows(
      { start: '2026-12-02', end: '2026-12-21', partialDate: '2026-12-21' },
      'week'
    );
    expect(windows).toEqual([
      { start: '2026-12-07', end: '2026-12-13', partial: false },
      { start: '2026-12-14', end: '2026-12-20', partial: false },
      { start: '2026-12-21', end: '2026-12-27', partial: true },
    ]);
  });

  test('months are calendar months UTC, including month lengths and leap years', () => {
    const windows = spendWindows({ start: '2028-01-01', end: '2028-03-31' }, 'month');
    expect(windows.map(({ start, end }) => `${start}..${end}`)).toEqual([
      '2028-01-01..2028-01-31',
      '2028-02-01..2028-02-29',
      '2028-03-01..2028-03-31',
    ]);
    expect(windows.every((window) => !window.partial)).toBe(true);
  });

  test('without partial_date a period cut off by the reported end is left out, not dashed', () => {
    const months = spendWindows({ start: '2026-11-01', end: '2026-12-10' }, 'month');
    expect(months).toEqual([{ start: '2026-11-01', end: '2026-11-30', partial: false }]);
    const weeks = spendWindows({ start: '2026-11-30', end: '2026-12-17' }, 'week');
    expect(weeks.map(({ start, partial }) => [start, partial])).toEqual([
      ['2026-11-30', false],
      ['2026-12-07', false],
    ]);
  });
});

describe('spend trend points', () => {
  const trend = { start: '2026-11-30', end: '2026-12-21', partialDate: '2026-12-21' };

  test('per-PR days are a trailing seven-day ratio of sums', () => {
    const series = days(
      '2026-11-30',
      22,
      { total: 7, productBranch: 3, productPrs: 4 },
      {
        '2026-12-14': { total: 70, productBranch: 30, productPrs: 4 },
      }
    );
    const points = spendSeries(trend, series, 'per_pr', 'day');
    const at = (date: string) => points.find((point) => point.end === date)!;
    // The first six days have no full trailing week inside the range.
    expect(at('2026-12-05')).toMatchObject({ upper: null, lower: null, gap: 'missing' });
    // 7 days ending 12-20: totals 6×7 + 70 = 112, branch 6×3 + 30 = 48, product PRs 28.
    expect(at('2026-12-20')).toMatchObject({ upper: 4, lower: 48 / 28, prs: 28 });
    expect(at('2026-12-20').start).toBe('2026-12-14');
    expect(at('2026-12-21').partial).toBe(true);
  });

  test('total spend uses raw days and overhead is total minus product branch', () => {
    const series = days('2026-11-30', 22, { total: 7, productBranch: 3, productPrs: 1 });
    const point = spendSeries(trend, series, 'total', 'day')[0];
    expect(point).toMatchObject({ upper: 7, lower: 4, prs: 1 });
    expect(point.gap).toBeUndefined();
  });

  test('the in-progress week sums the days reported so far and is marked partial', () => {
    const series = days('2026-11-30', 22, { total: 7, productBranch: 3, productPrs: 1 });
    const last = spendSeries(trend, series, 'total', 'week').at(-1)!;
    expect(last).toMatchObject({ start: '2026-12-21', partial: true, upper: 7, lower: 4 });
  });

  test('fewer than 20 product PRs or any null input leaves a gap, never 0', () => {
    const series = days(
      '2026-11-30',
      22,
      { total: 70, productBranch: 30, productPrs: 3 },
      {
        '2026-12-09': { productBranch: null },
        '2026-12-15': { productPrs: 0 },
      }
    );
    const weeks = spendSeries(trend, series, 'per_pr', 'week');
    expect(weeks.map((point) => [point.upper, point.gap])).toEqual([
      [490 / 21, undefined],
      [null, 'missing'],
      [null, 'few_prs'],
      [null, 'few_prs'],
    ]);
    // Total spend has no PR denominator, so few PRs still draw; null inputs do not.
    const totals = spendSeries(trend, series, 'total', 'week');
    expect(totals.map((point) => point.upper)).toEqual([490, null, 490, 70]);
  });
});

describe('spend trend headline', () => {
  test('compares the last two complete periods and excludes the partial one', () => {
    const series = days(
      '2026-11-30',
      22,
      { total: 10, productBranch: 4, productPrs: 3 },
      {
        '2026-12-21': { total: 1000, productBranch: 1000, productPrs: 1000 },
      }
    );
    const headline = spendHeadline(
      { start: '2026-11-30', end: '2026-12-21', partialDate: '2026-12-21' },
      series,
      'week'
    )!;
    expect(headline.current.start).toBe('2026-12-14');
    expect(headline.previous.start).toBe('2026-12-07');
    expect(headline.delta).toBe(0);
  });

  test('day compares the seven days ending yesterday with the seven before', () => {
    const series = days('2026-11-30', 22, { total: 10, productBranch: 4, productPrs: 3 });
    const headline = spendHeadline(
      { start: '2026-11-30', end: '2026-12-21', partialDate: '2026-12-21' },
      series,
      'day'
    )!;
    expect([headline.previous.start, headline.previous.end]).toEqual(['2026-12-07', '2026-12-13']);
    expect([headline.current.start, headline.current.end]).toEqual(['2026-12-14', '2026-12-20']);
  });

  test('the three terms add up to the change in spend within a cent', () => {
    const trend = parsed();
    for (const repo of trend.repos) {
      for (const period of ['day', 'week', 'month'] as const) {
        const headline = spendHeadline(trend, repo.days, period)!;
        expect(headline.split).toBeDefined();
        const { prs, perPr, overhead } = headline.split!;
        expect(Math.abs(prs + perPr + overhead - headline.delta!)).toBeLessThan(0.01);
      }
    }
    const platform = spendHeadline(trend, trend.repos[0].days, 'week')!;
    expect(platform.delta!).toBeLessThan(0);
    expect(platform.split!.prs).toBeLessThan(0);
  });

  test('falls back to the total change when either period has too few product PRs', () => {
    const series = days(
      '2026-11-30',
      21,
      { total: 10, productBranch: 4, productPrs: 2 },
      {
        '2026-12-14': { total: 24 },
      }
    );
    const headline = spendHeadline({ start: '2026-11-30', end: '2026-12-20' }, series, 'week')!;
    expect(headline).toMatchObject({ delta: 14, percent: 20 });
    expect(headline.split).toBeUndefined();
  });

  test('shown amounts share one precision and the terms add up exactly to the change', () => {
    expect(roundSplit(-31.72, { prs: -9.594, perPr: -7.126, overhead: -15.0 })).toEqual({
      digits: 2,
      delta: -31.72,
      prs: -9.59,
      perPr: -7.13,
      overhead: -15,
    });
    const big = roundSplit(1234.4, { prs: 400.4, perPr: 600.4, overhead: 233.6 });
    expect(big).toMatchObject({ digits: 0, delta: 1234, prs: 400, perPr: 600, overhead: 234 });
    expect(big.prs + big.perPr + big.overhead).toBe(big.delta);
  });

  test('the rounding residual goes to the largest term, so a tiny term keeps its sign', () => {
    // 199 = 100 + 100 − 1 if overhead took the residual; a real +$0.01 must not read "−$1".
    const split = roundSplit(199.4, { prs: 99.6, perPr: 99.79, overhead: 0.01 });
    expect(split).toEqual({ digits: 0, delta: 199, prs: 100, perPr: 99, overhead: 0 });
  });

  test('negative half-dollar ties round away from zero like the currency formatter', () => {
    expect(roundSplit(-100.5, { prs: 0, perPr: 0, overhead: -100.5 })).toMatchObject({
      delta: -101,
      overhead: -101,
    });
    expect(roundSplit(-0.125, { prs: 0, perPr: 0, overhead: -0.125 }).delta).toBe(-0.13);
  });

  test('sums money in cents, so equal totals give the same half-dollar headline', async () => {
    await i18n.changeLanguage('en');
    // Both previous weeks total $200.50 and the current week $100; floats made one −$100.
    const week = (first: number, last: number) =>
      days(
        '2026-11-30',
        7,
        { total: first, productBranch: 1, productPrs: 30 },
        {
          '2026-12-06': { total: last },
        }
      );
    const current = days(
      '2026-12-07',
      7,
      { total: 14, productBranch: 1, productPrs: 30 },
      {
        '2026-12-13': { total: 16 },
      }
    );
    const trend = { start: '2026-11-30', end: '2026-12-13' };
    for (const previous of [week(28.04, 32.26), week(28, 32.5)]) {
      const series = [...previous, ...current];
      expect(spendHeadline(trend, series, 'week')!.delta).toBe(-100.5);
      const markup = renderToStaticMarkup(
        createElement(SpendTrendPanel, {
          trend: { ...trend, repos: [{ name: 'x', days: series }] },
        })
      );
      expect(markup).toContain('<strong>−$101 (−50%)</strong>');
    }
  });

  test('only float noise counts as a half, not a genuine value just under it', () => {
    // Product PRs 90 → 151, direct $90.61 → $152.65, total $150 → $300: per-PR term $0.49999963.
    const week = (start: string, prs: number, direct: number, total: number) =>
      days(
        start,
        7,
        { total: 0, productBranch: 0, productPrs: 0 },
        { [start]: { total, productBranch: direct, productPrs: prs } }
      );
    const a = (start: string) => week(start, 90, 90.61, 150);
    const b = (start: string) => week(start, 151, 152.65, 300);
    const trend = { start: '2026-12-07', end: '2026-12-20' };
    for (const [series, sign] of [
      [[...a('2026-12-07'), ...b('2026-12-14')], 1],
      [[...b('2026-12-07'), ...a('2026-12-14')], -1],
    ] as const) {
      const headline = spendHeadline(trend, [...series], 'week')!;
      expect(roundSplit(headline.delta!, headline.split!)).toMatchObject({
        delta: sign * 150,
        prs: sign * 62,
        overhead: sign * 88,
      });
      expect(roundSplit(headline.delta!, headline.split!).perPr).toBeCloseTo(0, 9);
    }
    // ±$50 against $10,000.01 is 0.4999995%, which shows as 0%.
    for (const total of [10_050.01, 9_950.01]) {
      const series = [...week('2026-12-07', 30, 1, 10_000.01), ...week('2026-12-14', 30, 1, total)];
      expect(Math.abs(spendHeadline(trend, series, 'week')!.percent!)).toBe(0);
    }
  });

  test('needs two complete periods', () => {
    const series = days('2026-12-14', 8, { total: 10, productBranch: 4, productPrs: 30 });
    expect(spendHeadline({ start: '2026-12-14', end: '2026-12-21' }, series, 'week')).toBeNull();
  });
});

describe('spend trend panel', () => {
  test('renders a headline and chart per repo, defaulting to per product PR by week', async () => {
    await i18n.changeLanguage('en');
    const markup = renderToStaticMarkup(createElement(SpendTrendPanel, { trend: parsed() }));
    expect(markup).toContain('$ per product PR (list price)');
    const platform = markup.match(
      /Platform<\/span> <strong>−\$([\d.]+) \(−\d+%\)<\/strong>: <span><span[^>]*>−\$([\d.]+) fewer product PRs.*?−\$([\d.]+) cheaper per PR.*?−\$([\d.]+) less overhead/
    )!;
    const [total, ...parts] = platform.slice(1).map((text) => Math.round(Number(text) * 100));
    expect(parts.reduce((sum, part) => sum + part, 0)).toBe(total);
    expect(markup).toContain('Pipelines');
    expect(markup.match(/role="group" aria-label="[^"]+CI spend/g)).toHaveLength(2);
    expect(markup).toContain('aria-pressed="true"><span>Per product PR');
    expect(markup).toContain('aria-pressed="true"><span>Week');
    expect(markup).toContain('Overhead = development pushes');
  });

  test('a term worth $0 is left out and the wording follows its sign', async () => {
    await i18n.changeLanguage('en');
    // Week of 12-07: 21 PRs, $84 direct, $126 total. Week of 12-14: same PRs and direct, more overhead.
    const series = days(
      '2026-12-07',
      14,
      { total: 18, productBranch: 12, productPrs: 3 },
      Object.fromEntries(
        Array.from({ length: 7 }, (_, i) => [addDays('2026-12-14', i), { total: 20 }])
      )
    );
    const trend = {
      start: '2026-12-07',
      end: '2026-12-20',
      repos: [{ name: 'ai-brain-platform', days: series }],
    };
    const markup = renderToStaticMarkup(createElement(SpendTrendPanel, { trend }));
    expect(markup).toContain('<strong>+$14.00 (+11%)</strong>: <span><span');
    expect(markup).toContain('+$14.00 more overhead');
    expect(markup).not.toContain('product PRs<');
    expect(markup).not.toContain('per PR<');
  });

  test('a range too short for a full week shows a note instead of a chart', async () => {
    await i18n.changeLanguage('en');
    const trend = {
      start: '2026-12-15',
      end: '2026-12-20',
      repos: [
        {
          name: 'ai-brain-platform',
          days: days('2026-12-15', 6, { total: 7, productBranch: 3, productPrs: 4 }),
        },
      ],
    };
    const markup = renderToStaticMarkup(createElement(SpendTrendPanel, { trend }));
    expect(markup).toContain('Not enough history yet');
    expect(markup).not.toContain('<svg');
  });

  test('a negative half-dollar change and its terms show the same rounded amount', async () => {
    await i18n.changeLanguage('en');
    // Weekly totals $200.50 → $100 with direct cost and 21 product PRs unchanged.
    const series = days(
      '2026-12-07',
      14,
      { total: 28, productBranch: 4, productPrs: 3 },
      {
        '2026-12-13': { total: 32.5 },
        ...Object.fromEntries(
          Array.from({ length: 7 }, (_, i) => [addDays('2026-12-14', i), { total: i ? 14 : 16 }])
        ),
      }
    );
    const trend = {
      start: '2026-12-07',
      end: '2026-12-20',
      repos: [{ name: 'ai-brain-platform', days: series }],
    };
    const markup = renderToStaticMarkup(createElement(SpendTrendPanel, { trend }));
    expect(markup).toContain('<strong>−$101 (−50%)</strong>');
    expect(markup).toContain('−$101 less overhead');
  });

  test('a half-dollar per-PR term survives float noise whatever the daily split', async () => {
    await i18n.changeLanguage('en');
    // 21 PRs a week; total $275 → $125, direct $100 → $99.50. Floats made the per-PR term −0.4999….
    const previous = days(
      '2026-12-07',
      7,
      { total: 39, productBranch: 14, productPrs: 3 },
      { '2026-12-13': { total: 41, productBranch: 16 } }
    );
    const current = (direct: number, last: number) =>
      days(
        '2026-12-14',
        7,
        { total: 18, productBranch: direct, productPrs: 3 },
        { '2026-12-20': { total: 17, productBranch: last } }
      );
    const trend = { start: '2026-12-07', end: '2026-12-20' };
    for (const week of [current(14.02, 15.38), current(14.25, 14)]) {
      const markup = renderToStaticMarkup(
        createElement(SpendTrendPanel, {
          trend: { ...trend, repos: [{ name: 'x', days: [...previous, ...week] }] },
        })
      );
      expect(markup).toContain('<strong>−$150 (−55%)</strong>');
      expect(markup).toContain('−$1 cheaper per PR');
      expect(markup).toContain('−$149 less overhead');
    }
  });

  test('a series with no drawable values shows a note instead of an empty chart', async () => {
    await i18n.changeLanguage('en');
    // Two full weeks, but 7 product PRs a week is below the per-PR minimum, so every point is a gap.
    const trend = {
      start: '2026-12-07',
      end: '2026-12-20',
      repos: [
        {
          name: 'ai-brain-platform',
          days: days('2026-12-07', 14, { total: 7, productBranch: 3, productPrs: 1 }),
        },
      ],
    };
    const markup = renderToStaticMarkup(createElement(SpendTrendPanel, { trend }));
    expect(markup).toContain('Not enough history yet');
    expect(markup).not.toContain('<svg');
  });

  test('the tooltip sits right of a point when it fits, else flips left inside the plot', () => {
    // Two points across a 360px plot: the end point is at 360px.
    expect(tooltipLeft(0, 360, 150)).toBe(10);
    expect(tooltipLeft(360, 360, 150)).toBe(200);
    expect(tooltipLeft(250, 360, 150)).toBe(90);
    // A plot narrower than the tooltip pins it to the left edge.
    expect(tooltipLeft(100, 120, 150)).toBe(0);
  });

  test('says quietly when the feed is not reported', async () => {
    await i18n.changeLanguage('en');
    const markup = renderToStaticMarkup(createElement(SpendTrendPanel, {}));
    expect(markup).toContain('Spend trend is not reported yet.');
    expect(markup).not.toContain('<svg');
  });
});
