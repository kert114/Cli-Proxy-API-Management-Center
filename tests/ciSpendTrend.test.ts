import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import i18n from '../src/i18n/index';
import { parseCiSnapshot, type SpendDay } from '../src/services/api/ciStatus';
import {
  addDays,
  spendHeadline,
  spendSeries,
  spendWindows,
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

  test('a period running past the reported end is partial even without partial_date', () => {
    const [, last] = spendWindows({ start: '2026-11-01', end: '2026-12-10' }, 'month');
    expect(last.partial).toBe(true);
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
    expect(markup).toMatch(
      /Platform<\/span> <strong>−\$\d+ \(−\d+%\)<\/strong>: <span><span[^>]*>−\$[\d.]+ fewer product PRs/
    );
    expect(markup).toContain('Pipelines');
    expect(markup.match(/role="group" aria-label="[^"]+CI spend/g)).toHaveLength(2);
    expect(markup).toContain('aria-pressed="true"><span>Per product PR');
    expect(markup).toContain('aria-pressed="true"><span>Week');
    expect(markup).toContain('Overhead = development pushes');
  });

  test('says quietly when the feed is not reported', async () => {
    await i18n.changeLanguage('en');
    const markup = renderToStaticMarkup(createElement(SpendTrendPanel, {}));
    expect(markup).toContain('Spend trend is not reported yet.');
    expect(markup).not.toContain('<svg');
  });
});
