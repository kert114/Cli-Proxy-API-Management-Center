import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import i18n from '../src/i18n/index';
import { apiClient } from '../src/services/api/client';
import { ciStatusApi, parseCiSnapshot } from '../src/services/api/ciStatus';
import {
  CI_POLL_MS,
  CI_STALE_MS,
  ciAttention,
  defaultRunFilter,
  describeRunner,
  filterRuns,
  groupLocations,
  compareValues,
  isCiStale,
  orderRuns,
  startCiPolling,
  trendPoints,
  windowPair,
} from '../src/features/ciStatus/ciStatusLogic';
import { CiStatusView } from '../src/features/ciStatus/CiStatusView';

const GENERATED = '2026-12-15T10:00:00Z';
const NOW = Date.parse(GENERATED) + 5 * 60_000;
const window = (
  label: string,
  start: string,
  end: string,
  extra: Record<string, unknown> = {}
) => ({
  label,
  start,
  end,
  summary: { cost: 12.5, jobs: 40, minutes: 310, failed: 1.25, cancelled: 0.5, rerun: 0.75 },
  repos: [
    { name: 'sample-api', cost: 9, jobs: 30, changes: 4 },
    { name: 'sample-web', cost: 3.5, jobs: 10, changes: null },
  ],
  workflows: [
    { name: 'CI', cost: 10, jobs: 35 },
    { name: 'Release', cost: 2.5, jobs: 5 },
  ],
  daily: [{ date: '2026-12-15', cost: 12.5 }],
  ...extra,
});
const fixture = {
  generated_at: GENERATED,
  errors: [],
  notes: ['Sampled from the synthetic fixture'],
  windows: [
    window('Last 24 hours', '2026-12-14T10:00:00Z', GENERATED, {
      runners: [{ name: 'blacksmith-4vcpu-ubuntu-2404', cost: 8, jobs: 20, minutes: 200 }],
    }),
    window('Previous 24 hours', '2026-12-13T10:00:00Z', '2026-12-14T10:00:00Z', {
      summary: { cost: 10, jobs: 32, minutes: 250, failed: 0, cancelled: 0, rerun: 0 },
      repos: [{ name: 'sample-api', cost: 6, jobs: 20, changes: 2 }],
    }),
    window('Last 7 days', '2026-12-08T10:00:00Z', GENERATED, {
      daily: [
        { date: '2026-12-13', cost: 10 },
        { date: '2026-12-14', cost: 11 },
        { date: '2026-12-15', cost: 12.5 },
      ],
    }),
    window('Previous 7 days', '2026-12-01T10:00:00Z', '2026-12-08T10:00:00Z', {
      summary: null,
      daily: [{ date: '2026-12-07', cost: 7 }],
    }),
  ],
  runs: [
    {
      repo: 'sample-api',
      workflow: 'CI',
      event: 'push',
      kind: 'branch',
      sha: '0123456789abcdef0123456789abcdef01234567',
      status: 'completed',
      conclusion: 'success',
      url: 'https://github.com/60xAI/sample-api/actions/runs/101',
      created: '2026-12-15T09:00:00Z',
      updated: '2026-12-15T09:10:00Z',
      seconds: 600,
    },
    {
      repo: '60xAI/sample-web',
      workflow: 'CI',
      event: 'pull_request',
      kind: 'pr',
      sha: 'abcdef0123456789',
      status: 'completed',
      conclusion: 'failure',
      url: 'https://github.com/60xAI/sample-web/actions/runs/102/attempts/2',
      created: '2026-12-15T09:30:00Z',
      updated: '2026-12-15T09:40:00Z',
      seconds: 400,
    },
    {
      repo: 'sample-api',
      workflow: 'Release',
      event: 'workflow_dispatch',
      kind: 'manual',
      sha: 'fedcba9876543210',
      status: 'in_progress',
      conclusion: null,
      url: 'https://github.com/60xAI/sample-api/actions/runs/103',
      created: '2026-12-15T09:50:00Z',
      updated: '2026-12-15T09:55:00Z',
      seconds: 300,
    },
  ],
  local: [
    { host: 'build-vm', jobs: 14, seconds: 3600, failed: 2 },
    { host: 'workstation', jobs: 3, seconds: 120, failed: null },
  ],
  review: {
    generated_at: '2026-12-15T09:45:00Z',
    summary: 'Release workflow cost rose after cache misses.',
    findings: ['Cache key changes on every push.'],
  },
  locations: [{ name: 'Unit tests', where: 'Blacksmith 4 vCPU', when: 'Every push' }],
};

const snapshot = () => parseCiSnapshot(structuredClone(fixture));

describe('CI snapshot parsing', () => {
  test('normalizes windows, runs, local executions, review and locations', () => {
    const parsed = snapshot();
    expect(parsed.generatedAt).toBe(Date.parse(GENERATED));
    expect(parsed.windows['Last 24 hours']?.runners).toEqual([
      { name: 'blacksmith-4vcpu-ubuntu-2404', cost: 8, jobs: 20, minutes: 200 },
    ]);
    expect(parsed.runs[0]).toMatchObject({
      repo: 'sample-api',
      sha: '0123456',
      url: 'https://github.com/60xAI/sample-api/actions/runs/101',
      seconds: 600,
    });
    expect(parsed.runs[1].repo).toBe('sample-web');
    expect(parsed.local[1]).toEqual({ host: 'workstation', jobs: 3, seconds: 120, failed: null });
    expect(parsed.review?.findings).toEqual(['Cache key changes on every push.']);
    expect(parsed.locations).toEqual([
      { name: 'Unit tests', where: 'Blacksmith 4 vCPU', when: 'Every push' },
    ]);
  });

  test('keeps missing values missing instead of inventing zeros', () => {
    const parsed = snapshot();
    expect(parsed.windows['Previous 7 days']?.summary).toBeNull();
    expect(parsed.windows['Last 24 hours']?.repos[1].changes).toBeNull();
    const partial = parseCiSnapshot({
      ...fixture,
      windows: [{ ...fixture.windows[0], summary: { cost: 'n/a', jobs: 3 } }],
      runs: [{ ...fixture.runs[0], seconds: null }],
    });
    expect(partial.windows['Last 24 hours']?.summary).toMatchObject({ cost: null, jobs: 3 });
    expect(partial.runs[0].seconds).toBeNull();
  });

  test('drops links outside 60xAI GitHub Actions runs for the same repository', () => {
    const urls = [
      'javascript:alert(1)',
      'http://github.com/60xAI/sample-api/actions/runs/101',
      'https://github.com/other/sample-api/actions/runs/101',
      'https://github.com/60xAI/other-repo/actions/runs/101',
      'https://github.com/60xAI/sample-api/pull/1',
      'https://github.com.evil.test/60xAI/sample-api/actions/runs/101',
      'https://github.com/60xAI/sample-api/actions/runs/101?next=https://evil.test',
    ];
    const parsed = parseCiSnapshot({
      ...fixture,
      runs: urls.map((url) => ({ ...fixture.runs[0], url })),
    });
    expect(parsed.runs.map((run) => run.url)).toEqual(urls.map(() => undefined));
  });

  test('drops invalid SHAs and ignores unknown window labels', () => {
    const parsed = parseCiSnapshot({
      ...fixture,
      windows: [...fixture.windows, { ...fixture.windows[0], label: 'Last year' }],
      runs: [{ ...fixture.runs[0], sha: 'not-a-sha<script>' }],
    });
    expect(parsed.runs[0].sha).toBeUndefined();
    expect(Object.keys(parsed.windows)).toHaveLength(4);
  });

  test('rejects payloads without a timestamp, windows or runs', () => {
    for (const payload of [
      null,
      { ...fixture, generated_at: 'yesterday' },
      { ...fixture, windows: undefined },
      { ...fixture, runs: 'none' },
    ]) {
      expect(() => parseCiSnapshot(payload)).toThrow();
    }
  });
});

test('fetches the snapshot with an authenticated v8 GET', async () => {
  const requests: unknown[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      requests.push({
        path: new URL(request.url).pathname,
        method: request.method,
        authorization: request.headers.get('Authorization'),
      });
      return Response.json(fixture);
    },
  });
  try {
    apiClient.setConfig({ apiBase: server.url.origin, managementKey: 'synthetic-ci-fixture' });
    const result = await ciStatusApi.snapshot(new AbortController().signal);
    expect(requests).toEqual([
      {
        path: '/v8/management/observability/ci',
        method: 'GET',
        authorization: 'Bearer synthetic-ci-fixture',
      },
    ]);
    expect(result.runs).toHaveLength(3);
  } finally {
    server.stop(true);
    apiClient.setConfig({ apiBase: '', managementKey: '' });
  }
});

describe('CI status logic', () => {
  test('marks data stale only after 30 minutes', () => {
    expect(CI_STALE_MS).toBe(30 * 60_000);
    expect(isCiStale(Date.parse(GENERATED), Date.parse(GENERATED) + CI_STALE_MS)).toBe(false);
    expect(isCiStale(Date.parse(GENERATED), Date.parse(GENERATED) + CI_STALE_MS + 1)).toBe(true);
  });

  test('pairs each range with its adjacent previous window', () => {
    const parsed = snapshot();
    expect(windowPair(parsed, '24h').current?.label).toBe('Last 24 hours');
    expect(windowPair(parsed, '24h').previous?.label).toBe('Previous 24 hours');
    expect(windowPair(parsed, '7d').previous?.label).toBe('Previous 7 days');
  });

  test('compares only when both sides are reported', () => {
    expect(compareValues(12.5, 10)).toEqual({ delta: 2.5, percent: 25 });
    expect(compareValues(3, 0)).toEqual({ delta: 3, percent: null });
    expect(compareValues(3, null)).toBeNull();
    expect(compareValues(null, 3)).toBeNull();
  });

  test('puts failed and active runs before successful ones', () => {
    const ordered = orderRuns(snapshot().runs);
    expect(ordered.map((run) => run.conclusion ?? run.status)).toEqual([
      'failure',
      'in_progress',
      'success',
    ]);
    expect(ciAttention(snapshot().runs)).toEqual({
      failed: 1,
      active: 1,
      tone: 'failed',
      partial: false,
    });
    expect(ciAttention([]).tone).toBe('clear');
  });

  test('joins previous and current daily costs into one ordered trend', () => {
    const parsed = snapshot();
    const { current, previous } = windowPair(parsed, '7d');
    expect(trendPoints(current, previous)).toEqual([
      { date: '2026-12-07', cost: 7 },
      { date: '2026-12-13', cost: 10 },
      { date: '2026-12-14', cost: 11 },
      { date: '2026-12-15', cost: 12.5 },
    ]);
  });
});

class FakeDocument extends EventTarget {
  hidden = false;
}

function pollingHarness(fetcher: (signal: AbortSignal) => Promise<unknown>) {
  const doc = new FakeDocument();
  const timers = new Map<number, { delay: number; fn: () => void }>();
  let nextId = 1;
  const received: unknown[] = [];
  const failures: unknown[] = [];
  const poller = startCiPolling({
    fetch: fetcher,
    onData: (value) => received.push(value),
    onError: (error) => failures.push(error),
    onLoading: () => {},
    document: doc,
    setTimer: (fn, delay) => {
      const id = nextId++;
      timers.set(id, { fn, delay });
      return id;
    },
    clearTimer: (id) => timers.delete(id as number),
  });
  return { doc, timers, received, failures, poller };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('CI polling', () => {
  test('loads immediately, then every 60 seconds while visible', async () => {
    let calls = 0;
    const { timers, received } = pollingHarness(async () => ++calls);
    await flush();
    expect(calls).toBe(1);
    expect(received).toEqual([1]);
    expect([...timers.values()].map((timer) => timer.delay)).toEqual([CI_POLL_MS]);
    expect(CI_POLL_MS).toBe(60_000);
    [...timers.values()][0].fn();
    await flush();
    expect(received).toEqual([1, 2]);
  });

  test('pauses while hidden and refreshes on return', async () => {
    let calls = 0;
    const { doc, timers } = pollingHarness(async () => ++calls);
    await flush();
    doc.hidden = true;
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(timers.size).toBe(0);
    doc.hidden = false;
    doc.dispatchEvent(new Event('visibilitychange'));
    await flush();
    expect(calls).toBe(2);
  });

  test('reports errors without clearing data and stops on leave', async () => {
    let calls = 0;
    let signal: AbortSignal | undefined;
    const { received, failures, poller, timers, doc } = pollingHarness(async (value) => {
      signal = value;
      calls += 1;
      if (calls === 2) throw new Error('offline');
      return calls;
    });
    await flush();
    await expect(poller.refresh()).rejects.toThrow('offline');
    expect(received).toEqual([1]);
    expect(failures).toHaveLength(1);
    poller.stop();
    expect(signal?.aborted).toBe(true);
    expect(timers.size).toBe(0);
    doc.dispatchEvent(new Event('visibilitychange'));
    await poller.refresh();
    expect(calls).toBe(2);
  });
});

describe('CI refresh failures', () => {
  test('rejects a manual refresh that fails so the header reports it', async () => {
    let calls = 0;
    const { received, failures, poller } = pollingHarness(async () => {
      calls += 1;
      if (calls === 2) throw new Error('CI snapshot unavailable');
      return calls;
    });
    await flush();
    const settled = await Promise.allSettled([poller.refresh()]);
    expect(settled[0].status).toBe('rejected');
    expect(received).toEqual([1]);
    expect(failures).toHaveLength(1);
    await expect(poller.refresh()).resolves.toBeUndefined();
    expect(received).toEqual([1, 3]);
    poller.stop();
  });

  test('rejects a refresh that joins a failing in-flight load', async () => {
    let fail: (error: Error) => void = () => {};
    const { failures, poller } = pollingHarness(() => new Promise((_, reject) => (fail = reject)));
    const joined = poller.refresh();
    fail(new Error('503'));
    await expect(joined).rejects.toThrow('503');
    expect(failures).toHaveLength(1);
    poller.stop();
  });

  test('keeps automatic loads from rejecting when they fail', async () => {
    let calls = 0;
    const { timers, failures, doc, poller } = pollingHarness(async () => {
      calls += 1;
      throw new Error('offline');
    });
    await flush();
    [...timers.values()][0].fn();
    await flush();
    doc.hidden = true;
    doc.dispatchEvent(new Event('visibilitychange'));
    doc.hidden = false;
    doc.dispatchEvent(new Event('visibilitychange'));
    await flush();
    expect(calls).toBe(3);
    expect(failures).toHaveLength(3);
    poller.stop();
  });

  test('wires the page so header refresh rejects and the local button swallows it', () => {
    const page = readFileSync('src/features/ciStatus/CiStatusPage.tsx', 'utf8');
    expect(page).toContain('useHeaderRefresh(refresh, active)');
    expect(page).toMatch(/onRefresh=\{\(\) => void refresh\(\)\?\.catch\(/);
  });
});

describe('CI status view', () => {
  const render = (props: Partial<Parameters<typeof CiStatusView>[0]> = {}) =>
    renderToStaticMarkup(
      createElement(CiStatusView, {
        snapshot: snapshot(),
        now: NOW,
        range: '24h',
        onRangeChange: () => {},
        ...props,
      })
    );

  test('shows actionable failed and active runs before costs', async () => {
    await i18n.changeLanguage('en');
    const markup = render();
    expect(markup).toContain('1 failed run');
    expect(markup).toContain('1 run in progress');
    expect(markup.indexOf('sample-web')).toBeLessThan(markup.indexOf('Costs by repository'));
    expect(markup).toContain(
      'href="https://github.com/60xAI/sample-web/actions/runs/102/attempts/2"'
    );
    expect(markup).toContain('rel="noopener noreferrer"');
    expect(markup).toContain('abcdef0');
    expect(markup).toContain('pull_request');
  });

  test('shows where jobs run, runner SKUs, the review and source limits', async () => {
    await i18n.changeLanguage('en');
    const markup = render();
    expect(markup).toContain('build-vm');
    expect(markup).toContain('blacksmith-4vcpu-ubuntu-2404');
    expect(markup).toContain('Blacksmith 4 vCPU');
    expect(markup).toContain('Release workflow cost rose after cache misses.');
    expect(markup).toContain('Cache key changes on every push.');
    expect(markup).toContain('Blacksmith list price');
    expect(markup).toContain('Sampled from the synthetic fixture');
    expect(markup).toContain('+25%');
  });

  test('shows unreported values as unavailable, never as zero', async () => {
    await i18n.changeLanguage('en');
    const markup = render({ range: '7d' });
    expect(markup).toContain('Not reported');
    expect(markup).not.toContain('$0.00');
  });

  test('keeps the last good data visible with stale and error notices', async () => {
    await i18n.changeLanguage('en');
    const markup = render({
      now: Date.parse(GENERATED) + 45 * 60_000,
      error: 'offline',
      snapshot: parseCiSnapshot({ ...fixture, errors: ['GitHub rate limited'] }),
    });
    expect(markup).toContain('Stale');
    expect(markup).toContain('Showing the last good data');
    expect(markup).toContain('GitHub rate limited');
    expect(markup).toContain('sample-web');
  });

  test('names an unknown refresh failure instead of hiding it', async () => {
    await i18n.changeLanguage('en');
    expect(render({ error: '' })).toContain('Refresh failed: Request failed.');
    expect(render({ error: '', snapshot: undefined })).toContain('CI status unavailable');
  });

  test('renders in every locale without missing keys', async () => {
    for (const language of ['en', 'zh-CN', 'zh-TW', 'ru', 'vi', 'ko']) {
      await i18n.changeLanguage(language);
      expect(render()).not.toContain('ci_status.');
    }
    await i18n.changeLanguage('en');
  });
});

test('every locale defines the same CI status keys', () => {
  const keys = (value: unknown, prefix = ''): string[] =>
    value && typeof value === 'object'
      ? Object.entries(value).flatMap(([key, child]) => keys(child, `${prefix}${key}.`))
      : [prefix.slice(0, -1).replace(/_(zero|one|two|few|many|other)$/, '')];
  const locale = (name: string) =>
    JSON.parse(readFileSync(`src/i18n/locales/${name}.json`, 'utf8')) as Record<
      string,
      Record<string, unknown>
    >;
  const english = locale('en');
  const expected = [...new Set(keys(english.ci_status))].sort();
  expect(expected.length).toBeGreaterThan(10);
  for (const name of ['zh-CN', 'zh-TW', 'ru', 'vi', 'ko']) {
    const translated = locale(name);
    expect([...new Set(keys(translated.ci_status))].sort()).toEqual(expected);
    expect(translated.nav.ci_status).toBeString();
    expect(translated.nav_meta.ci_status).toBeString();
  }
});

test('routes /ci under Observe directly after Agent Activity', () => {
  const routes = readFileSync('src/router/MainRoutes.tsx', 'utf8');
  expect(routes).toContain("{ path: '/ci', element: <CiStatusPage /> }");
  const layout = readFileSync('src/components/layout/MainLayout.tsx', 'utf8');
  const observe = layout.slice(layout.indexOf("id: 'observe'"), layout.indexOf("id: 'control'"));
  const order = ["'/quota'", "'/agent-activity'", "'/ci'", "'/logs'"].map((path) =>
    observe.indexOf(path)
  );
  expect(order.every((index) => index >= 0)).toBe(true);
  expect([...order].sort((a, b) => a - b)).toEqual(order);
});

describe('CI review fixes', () => {
  const win = (
    label: string,
    start: string | undefined,
    end: string | undefined,
    daily: { date: string; cost: number }[]
  ) =>
    parseCiSnapshot({
      ...fixture,
      windows: [{ ...fixture.windows[0], label, start, end, daily }],
    }).windows[label as 'Last 24 hours'];

  test('sums the shared UTC date when rolling 24h windows touch', () => {
    const previous = win('Previous 24 hours', '2026-12-13T10:00:00Z', '2026-12-14T10:00:00Z', [
      { date: '2026-12-13', cost: 3 },
      { date: '2026-12-14', cost: 4 },
    ]);
    const current = win('Last 24 hours', '2026-12-14T10:00:00Z', '2026-12-15T10:00:00Z', [
      { date: '2026-12-14', cost: 6 },
      { date: '2026-12-15', cost: 2 },
    ]);
    expect(trendPoints(current, previous).map((point) => point.cost)).toEqual([3, 10, 2]);
  });

  test('sums the shared UTC date when rolling 7d windows touch', () => {
    const previous = win('Previous 7 days', '2026-12-01T10:00:00Z', '2026-12-08T10:00:00Z', [
      { date: '2026-12-07', cost: 5 },
      { date: '2026-12-08', cost: 1.5 },
    ]);
    const current = win('Last 7 days', '2026-12-08T10:00:00Z', '2026-12-15T10:00:00Z', [
      { date: '2026-12-08', cost: 2 },
      { date: '2026-12-15', cost: 4 },
    ]);
    expect(trendPoints(current, previous)).toEqual([
      { date: '2026-12-07', cost: 5 },
      { date: '2026-12-08', cost: 3.5 },
      { date: '2026-12-15', cost: 4 },
    ]);
  });

  test('shows only the current window when cached windows do not touch', () => {
    const current = win('Last 24 hours', '2026-12-14T10:00:00Z', '2026-12-15T10:00:00Z', [
      { date: '2026-12-14', cost: 6 },
      { date: '2026-12-15', cost: 2 },
    ]);
    const stale = win('Previous 24 hours', '2026-12-13T09:50:00Z', '2026-12-14T09:50:00Z', [
      { date: '2026-12-13', cost: 3 },
      { date: '2026-12-14', cost: 4 },
    ]);
    const undated = win('Previous 24 hours', undefined, undefined, [
      { date: '2026-12-14', cost: 4 },
    ]);
    for (const previous of [stale, undated, undefined]) {
      expect(trendPoints(current, previous).map((point) => point.cost)).toEqual([6, 2]);
    }
  });

  test('never reports a clear feed when the GitHub feed failed with no runs', () => {
    expect(ciAttention([], ['GitHub API rate limited'])).toMatchObject({
      tone: 'unavailable',
      partial: false,
    });
    expect(ciAttention([], [])).toMatchObject({ tone: 'clear', partial: false });
    const runs = snapshot().runs;
    expect(ciAttention(runs, ['GitHub API rate limited'])).toMatchObject({
      failed: 1,
      tone: 'failed',
      partial: true,
    });
    const successes = runs.filter((run) => run.conclusion === 'success');
    expect(ciAttention(successes, ['GitHub API rate limited']).tone).toBe('partial');
  });

  test('filters runs into failed, active and latest views', () => {
    const runs = snapshot().runs;
    expect(filterRuns(runs, 'failed').map((run) => run.repo)).toEqual(['sample-web']);
    expect(filterRuns(runs, 'active').map((run) => run.workflow)).toEqual(['Release']);
    expect(filterRuns(runs, 'latest').map((run) => run.conclusion ?? run.status)).toEqual([
      'in_progress',
      'failure',
      'success',
    ]);
    expect(defaultRunFilter(runs)).toBe('failed');
    expect(defaultRunFilter(runs.filter((run) => run.status !== 'completed'))).toBe('active');
    expect(defaultRunFilter(runs.filter((run) => run.conclusion === 'success'))).toBe('latest');
  });
});

describe('CI status view review fixes', () => {
  const render = (props: Partial<Parameters<typeof CiStatusView>[0]> = {}) =>
    renderToStaticMarkup(
      createElement(CiStatusView, {
        snapshot: snapshot(),
        now: NOW,
        range: '24h',
        onRangeChange: () => {},
        ...props,
      })
    );
  const runRows = (markup: string) =>
    markup.match(/<li data-tone="(bad|active|good|neutral)"/g) ?? [];

  test('renders a neutral unavailable state instead of green when the feed failed', async () => {
    await i18n.changeLanguage('en');
    const markup = render({
      snapshot: parseCiSnapshot({ ...fixture, runs: [], errors: ['GitHub API rate limited'] }),
    });
    expect(markup).toContain('data-tone="unavailable"');
    expect(markup).toContain('GitHub run status unavailable');
    expect(markup).not.toContain('No failed or active runs');
    expect(markup).toContain('GitHub API rate limited');
    const empty = render({ snapshot: parseCiSnapshot({ ...fixture, runs: [] }) });
    expect(empty).toContain('data-tone="clear"');
    expect(empty).toContain('No failed or active runs');
  });

  test('keeps failed status and marks partial data when the feed reports errors', async () => {
    await i18n.changeLanguage('en');
    const markup = render({
      snapshot: parseCiSnapshot({ ...fixture, errors: ['GitHub API rate limited'] }),
    });
    expect(markup).toContain('data-tone="failed"');
    expect(markup).toContain('1 failed run');
    expect(markup).toContain('Partial data');
  });

  test('keeps active runs one click away when failures fill the sample', async () => {
    await i18n.changeLanguage('en');
    const many = [
      ...Array.from({ length: 16 }, (_, index) => ({
        ...fixture.runs[1],
        workflow: `Failing ${index}`,
      })),
      ...Array.from({ length: 21 }, (_, index) => ({
        ...fixture.runs[2],
        workflow: `Active ${index}`,
      })),
      fixture.runs[0],
    ];
    const markup = render({ snapshot: parseCiSnapshot({ ...fixture, runs: many }) });
    const tab = (pressed: boolean, label: string, count: number) =>
      new RegExp(`aria-pressed="${pressed}"[^>]*>(?:<[^>]+>)*${label}(?:<[^>]+>)+${count}<`);
    expect(markup).toMatch(tab(true, 'Failed', 16));
    expect(markup).toMatch(tab(false, 'Active', 21));
    expect(markup).toMatch(tab(false, 'Latest', 38));
    expect(runRows(markup)).toHaveLength(6);
    expect(markup).toContain('Show all 16');
  });

  test('puts the latest agent assessment next to the top status', async () => {
    await i18n.changeLanguage('en');
    const markup = render();
    const review = markup.indexOf('Release workflow cost rose after cache misses.');
    expect(review).toBeGreaterThan(markup.indexOf('1 failed run'));
    expect(review).toBeLessThan(markup.indexOf('Sampled runs'));
  });

  test('compares runner cost by name and shows missing previous runners as unknown', async () => {
    await i18n.changeLanguage('en');
    const withPrevious = parseCiSnapshot({
      ...fixture,
      windows: [
        fixture.windows[0],
        {
          ...fixture.windows[1],
          runners: [{ name: 'blacksmith-4vcpu-ubuntu-2404', cost: 4, jobs: 10, minutes: 100 }],
        },
      ],
    });
    const runnerSection = (markup: string) =>
      markup.slice(markup.indexOf('Runners'), markup.indexOf('<h2>Last 24 hours</h2>'));
    expect(runnerSection(render({ snapshot: withPrevious }))).toContain('+100%');
    const missing = runnerSection(render());
    expect(missing).toContain('No previous data');
    expect(missing).not.toContain('%');
  });

  test('explains that local non-pass counts are not CI failures', async () => {
    await i18n.changeLanguage('en');
    const markup = render();
    expect(markup).toContain('2 non-pass');
    expect(markup).toContain('deliberate red tests, timeouts and cancellations');
    expect(markup).not.toContain('2 failed');
  });
});

const REAL_LOCATIONS = [
  { name: 'Commit and push', where: 'Developer checkout', when: 'Every commit and push' },
  { name: 'Affected tests', where: 'Checkout or eligible Linux worker', when: 'Before push' },
  { name: 'Heavy work', where: 'Eligible Linux worker', when: 'Long local jobs' },
  {
    name: 'Platform PR and development',
    where: 'GitHub Actions on Blacksmith',
    when: 'Pull requests and development',
  },
  {
    name: 'Pipelines PR and development',
    where: 'GitHub Actions on GitHub-hosted runners',
    when: 'Pull requests and development',
  },
  { name: 'PostgreSQL', where: 'Service-backed PostgreSQL job', when: 'Full CI only' },
  {
    name: 'Platform browser gate',
    where: 'Playwright Chromium on Blacksmith 8 vCPU',
    when: 'Full CI only',
  },
  { name: 'Hosted-dev smoke', where: 'Hosted dev, read-only', when: 'Manual' },
  {
    name: 'AI Brain release rehearsal',
    where: 'Isolated browser on the deployed build',
    when: 'Release candidates',
  },
  { name: 'Cost coverage', where: 'Blacksmith and GitHub runners', when: 'Every window' },
];

describe('CI job routing', () => {
  test('groups reported locations into flow steps, keeps unknown entries and drops duplicates', () => {
    const { reported, groups } = groupLocations([
      ...REAL_LOCATIONS,
      { name: 'Nightly fuzzing', where: 'Somewhere new', when: '' },
      { name: '  postgresql ', where: 'Service-backed PostgreSQL job', when: 'Full CI only' },
    ]);
    expect(reported).toBe(true);
    const names = (key: keyof typeof groups) => groups[key].map((item) => item.name);
    expect(names('local')).toEqual(['Commit and push', 'Affected tests', 'Heavy work']);
    expect(names('pr')).toEqual(['Platform PR and development', 'Pipelines PR and development']);
    expect(names('full')).toEqual(['PostgreSQL', 'Platform browser gate']);
    expect(names('release')).toEqual(['AI Brain release rehearsal']);
    expect(names('manual')).toEqual(['Hosted-dev smoke']);
    expect(names('coverage')).toEqual(['Cost coverage']);
    expect(names('other')).toEqual(['Nightly fuzzing']);
  });

  test('keeps routes named like Object prototype members visible under Other', () => {
    const { groups } = groupLocations([
      { name: 'constructor', where: 'Somewhere new', when: '' },
      { name: '__proto__', where: 'Somewhere else', when: '' },
      { name: 'toString', where: 'Elsewhere', when: '' },
    ]);
    expect(groups.other.map((item) => item.name)).toEqual(['constructor', '__proto__', 'toString']);
  });

  test('reports missing or empty routing as not reported', () => {
    expect(groupLocations(undefined).reported).toBe(false);
    expect(groupLocations([]).reported).toBe(false);
    expect(Object.values(groupLocations(undefined).groups).flat()).toEqual([]);
  });

  test('describes runner labels in plain terms and leaves unknown labels alone', () => {
    expect(describeRunner('blacksmith-4vcpu-ubuntu-2404')).toEqual({
      kind: 'blacksmith',
      cpu: 4,
      os: 'Ubuntu 24.04',
      arm: false,
    });
    expect(describeRunner('blacksmith-8vcpu-ubuntu-2204-arm')).toEqual({
      kind: 'blacksmith',
      cpu: 8,
      os: 'Ubuntu 22.04',
      arm: true,
    });
    expect(describeRunner('ubuntu-latest')).toEqual({ kind: 'github', os: 'Ubuntu', arm: false });
    expect(describeRunner('ubuntu-24.04-arm')).toEqual({
      kind: 'github',
      os: 'Ubuntu 24.04',
      arm: true,
    });
    expect(describeRunner('my-self-hosted')).toEqual({ kind: 'unknown' });
  });
});

describe('CI job flow view', () => {
  const realSnapshot = (extra: Record<string, unknown> = {}) =>
    parseCiSnapshot({ ...structuredClone(fixture), locations: REAL_LOCATIONS, ...extra });
  const render = (props: Partial<Parameters<typeof CiStatusView>[0]> = {}) =>
    renderToStaticMarkup(
      createElement(CiStatusView, {
        snapshot: realSnapshot(),
        now: NOW,
        range: '24h',
        onRangeChange: () => {},
        ...props,
      })
    );
  const between = (markup: string, from: string, to: string) =>
    markup.slice(markup.indexOf(from), markup.indexOf(to, markup.indexOf(from) + 1));

  test('shows the job flow after the runs and before spend', async () => {
    await i18n.changeLanguage('en');
    const markup = render();
    const flow = markup.indexOf('How jobs flow');
    expect(flow).toBeGreaterThan(markup.indexOf('Sampled runs'));
    expect(flow).toBeLessThan(markup.indexOf('Last 24 hours'));
    expect(markup).not.toContain('Where jobs run');
    for (const step of ['Before push', 'Pull request and development', 'Release']) {
      expect(markup).toContain(step);
    }
    expect(markup).toContain('Full CI');
    expect(markup).toContain('Conditional');
    expect(markup).toContain('Optional, manual');
    expect(markup.match(/<ol>/g)).toHaveLength(1);
    expect(markup.match(/<ol[ >]/g)).toHaveLength(2);
  });

  test('puts each exact route behind its own step disclosure without duplication', async () => {
    await i18n.changeLanguage('en');
    const markup = render();
    const release = between(markup, 'data-step="release"', 'data-step="manual"');
    expect(release).toContain('<details');
    expect(release).toContain('AI Brain release rehearsal');
    expect(release).toContain('Isolated browser on the deployed build');
    expect(release).toContain('Release candidates');
    expect(markup.split('Playwright Chromium on Blacksmith 8 vCPU')).toHaveLength(2);
    expect(between(markup, 'data-step="local"', 'data-step="pr"')).toContain('Heavy work');
    expect(markup).toContain('Cost coverage');
  });

  test('keeps unknown routes and says when routing detail is missing', async () => {
    await i18n.changeLanguage('en');
    const unknown = render({
      snapshot: realSnapshot({
        locations: [{ name: 'Nightly fuzzing', where: 'Somewhere new', when: 'Nightly' }],
      }),
    });
    expect(unknown).toContain('Other reported routes');
    expect(unknown).toContain('Somewhere new');
    const missing = render({ snapshot: realSnapshot({ locations: undefined }) });
    expect(missing).toContain('How jobs flow');
    expect(missing).toContain('The collector did not report exact routing');
    expect(missing).not.toContain('Other reported routes');
  });

  test('separates observed activity from typical routing with readable runner names', async () => {
    await i18n.changeLanguage('en');
    const markup = render();
    const observed = between(markup, 'Observed activity', 'Last 24 hours</h2>');
    expect(observed).toContain('cannot attribute');
    expect(observed).toContain('Local machines');
    expect(observed).toContain('build-vm');
    expect(observed).toContain('2 non-pass');
    expect(observed).toContain('Blacksmith · 4 vCPU · Ubuntu 24.04');
    expect(observed).toContain('<code>blacksmith-4vcpu-ubuntu-2404</code>');
    expect(observed).toContain('$8.00');
    expect(observed).toContain('No previous data');
    expect(observed).toContain('Not reported');
  });

  test('collapses source limits but keeps collector errors visible', async () => {
    await i18n.changeLanguage('en');
    const markup = render({ snapshot: realSnapshot({ errors: ['GitHub rate limited'] }) });
    expect(markup).toMatch(/<details[^>]*><summary[^>]*>Source limits and notes/);
    expect(markup).not.toContain('<details open');
    expect(markup.indexOf('GitHub rate limited')).toBeLessThan(markup.indexOf('How jobs flow'));
  });
});

describe('CI job flow copy and interpolation', () => {
  const LOCALES = ['en', 'zh-CN', 'zh-TW', 'ru', 'vi', 'ko'];
  const locale = (name: string) =>
    JSON.parse(readFileSync(`src/i18n/locales/${name}.json`, 'utf8')) as Record<
      string,
      Record<string, unknown>
    >;
  const placeholders = (value: unknown, prefix = ''): Record<string, string[]> =>
    value && typeof value === 'object'
      ? Object.assign(
          {},
          ...Object.entries(value).map(([key, child]) => placeholders(child, `${prefix}${key}.`))
        )
      : {
          [prefix.slice(0, -1)]: [
            ...new Set(String(value).match(/\{\{\s*[\w.]+\s*\}\}/g) ?? []),
          ].sort(),
        };
  const render = (language: string, locations = REAL_LOCATIONS) =>
    i18n.changeLanguage(language).then(() =>
      renderToStaticMarkup(
        createElement(CiStatusView, {
          snapshot: parseCiSnapshot({ ...structuredClone(fixture), locations }),
          now: NOW,
          range: '24h',
          onRangeChange: () => {},
        })
      )
    );
  const withUnknown = [
    ...REAL_LOCATIONS,
    { name: 'Nightly fuzzing', where: 'Somewhere new', when: 'Nightly' },
  ];

  test('fills every placeholder in rendered strings in every locale', async () => {
    for (const language of LOCALES) {
      const markup = await render(language, withUnknown);
      expect(markup).not.toMatch(/\{\{|\}\}/);
    }
    const english = await render('en', withUnknown);
    expect(english).toContain('Exact routing (3)');
    expect(english).toContain('Exact routing (2)');
    expect(english).toContain('Other reported routes (1)');
  });

  test('uses the same placeholders in every locale', () => {
    const english = placeholders(locale('en').ci_status);
    for (const name of LOCALES.slice(1)) {
      const translated = placeholders(locale(name).ci_status);
      for (const [key, names] of Object.entries(english)) {
        expect({ key, names: translated[key] }).toEqual({ key, names });
      }
    }
  });

  test('passes exactly the placeholders each CI status string uses', () => {
    const english = placeholders(locale('en').ci_status);
    const sources = ['CiJobFlow.tsx', 'CiStatusView.tsx', 'CiStatusParts.tsx'].map((file) =>
      readFileSync(`src/features/ciStatus/${file}`, 'utf8')
    );
    const calls = sources.flatMap((source) => [
      ...source.matchAll(/\bt\(\s*'ci_status\.([\w.]+)',\s*\{([\s\S]*?)\}\s*\)/g),
    ]);
    expect(calls.length).toBeGreaterThan(10);
    for (const [, key, body] of calls) {
      const passed = [...body.matchAll(/(?:^|,)\s*(\w+)\s*(?=[:,]|$)/g)].map(([, name]) => name);
      const expected = english[key] ?? [
        ...new Set([...(english[`${key}_one`] ?? []), ...(english[`${key}_other`] ?? [])]),
      ];
      expect(expected.length).toBeGreaterThan(0);
      for (const name of expected.map((item) => item.replace(/[{}\s]/g, ''))) {
        expect({ key, passed: passed.includes(name) }).toEqual({ key, passed: true });
      }
    }
  });

  test('states when Full CI is required and where its jobs run', async () => {
    const markup = await render('en');
    const full = markup.slice(markup.indexOf('data-kind="full"'));
    expect(markup).not.toContain('not a required step');
    expect(full).not.toContain('Also runs on full-ci or manual validation');
    expect(full).toContain(
      'High-risk Platform changes require the full-ci label. You can also request full CI manually.'
    );
    expect(full).toContain('<code>full-ci</code>');
    expect(full).toContain('PostgreSQL service tests · Platform and Pipelines');
    expect(full).toContain('Playwright Chromium tests · Platform only');
    expect(full).toMatch(/Blacksmith 8 vCPU runner/);
    expect(full).toContain('mocked API');
  });

  test('says concretely where each step runs', async () => {
    const markup = await render('en');
    expect(markup).not.toContain('Started by hand when wanted');
    const local = markup.slice(markup.indexOf('data-step="local"'));
    expect(local).toContain('Git hooks run in your checkout');
    expect(local).toContain('vm1 or vm2');
    const release = markup.slice(markup.indexOf('data-step="release"'));
    expect(release).toContain('Pre-release rehearsal');
    expect(release).toContain('An isolated browser on hosted dev, outside GitHub Actions');
    expect(release).toContain('Required before marking a release candidate ready');
    const sequence = release.slice(release.indexOf('<ol'), release.indexOf('</ol>'));
    const order = ['Upload', 'Wait for processing', 'Ask', 'Open cited source', 'Cleanup'].map(
      (job) => sequence.indexOf(`>${job}<`)
    );
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    const manual = markup.slice(markup.indexOf('data-step="manual"'));
    expect(manual).toContain('Optional manual GitHub Actions run on Blacksmith');
    expect(manual).toContain('against hosted dev');
    expect(manual).toContain('Signs in and checks pages');
    expect(manual).toContain('read-only');
  });

  test('places the release rehearsal outside GitHub Actions in every locale', () => {
    for (const name of LOCALES) {
      const { flow } = locale(name).ci_status as {
        flow: { steps: Record<string, Record<string, string>>; jobs: Record<string, string> };
      };
      const where = flow.steps.release.where;
      expect({ name, runsInActions: /^GitHub Actions/.test(where) }).toEqual({
        name,
        runsInActions: false,
      });
      expect({ name, namesActions: where.includes('GitHub Actions') }).toEqual({
        name,
        namesActions: true,
      });
      expect({ name, open: typeof flow.jobs.open_source }).toEqual({ name, open: 'string' });
    }
    const english = (
      locale('en').ci_status as { flow: { steps: Record<string, Record<string, string>> } }
    ).flow.steps.release;
    expect(english.where).toBe('An isolated browser on hosted dev, outside GitHub Actions');
    expect(english.trigger).toBe('Required before marking a release candidate ready');
  });

  test('describes Full CI as a PostgreSQL service and Playwright Chromium', async () => {
    const markup = await render('en');
    const full = markup.slice(markup.indexOf('data-kind="full"'));
    expect(full).toContain('PostgreSQL service');
    expect(full).toContain('Playwright Chromium');
  });

  test('renders routes named like Object prototype members under Other', async () => {
    const markup = await render('en', [
      ...REAL_LOCATIONS,
      { name: 'constructor', where: 'Somewhere new', when: '' },
      { name: '__proto__', where: 'Somewhere else', when: '' },
    ]);
    const other = markup.slice(markup.indexOf('Other reported routes (2)'));
    expect(markup).toContain('Other reported routes (2)');
    expect(other).toContain('<dt>constructor</dt>');
    expect(other).toContain('<dt>__proto__</dt>');
  });

  test('gives small flow labels and branch notes secondary text contrast', () => {
    const scss = readFileSync('src/features/ciStatus/CiStatusPage.module.scss', 'utf8');
    const facts = scss.slice(scss.indexOf('.stepFacts {'), scss.indexOf('.chips {'));
    expect(facts).toMatch(/dt \{[^}]*color: var\(--text-secondary\)/);
    expect(scss).toMatch(/\.branchNote \{[^}]*color: var\(--text-secondary\)/);
  });

  test('keeps Full CI attached to step 2 as a side branch, not a gate before release', async () => {
    const markup = await render('en');
    const pr = markup.slice(
      markup.indexOf('data-step="pr"'),
      markup.indexOf('data-step="release"')
    );
    expect(pr).toContain('data-kind="full"');
    expect(pr).toContain('Branch of step 2');
    expect(pr).toContain('Release does not wait for it unless it is required');
    const scss = readFileSync('src/features/ciStatus/CiStatusPage.module.scss', 'utf8');
    const desktop = scss.slice(scss.indexOf('.flow {'), scss.indexOf('@media'));
    expect(desktop).not.toContain('grid-row: span 2');
    expect(desktop).toMatch(/\.branch \{[^}]*grid-column: 1 \/ -1/);
  });
});

describe('CI observed activity at narrow widths', () => {
  test('lets runner comparisons wrap instead of overflowing', () => {
    const scss = readFileSync('src/features/ciStatus/CiStatusPage.module.scss', 'utf8');
    const activity = scss.slice(scss.indexOf('.activity {'), scss.indexOf('.limitsDisclosure'));
    expect(activity).not.toMatch(/td \{[^}]*white-space: nowrap/);
    expect(activity).toMatch(/\.delta \{[^}]*white-space: normal/);
    expect(activity).toMatch(/overflow-wrap: anywhere/);
  });

  test('lets narrow local machine cells wrap instead of overflowing the panel', () => {
    const scss = readFileSync('src/features/ciStatus/CiStatusPage.module.scss', 'utf8');
    const narrow = scss.slice(scss.indexOf('@media (max-width: 600px)'));
    const activity = narrow.slice(narrow.indexOf('.activity {'));
    expect(activity).toMatch(
      /td:not\(:has\(\.delta\)\),\s*td > :not\(\.delta\) \{[^}]*white-space: normal/
    );
  });

  test('lets long step tags wrap inside narrow cards', () => {
    const scss = readFileSync('src/features/ciStatus/CiStatusPage.module.scss', 'utf8');
    expect(scss).toMatch(/\.stepHead \{[^}]*flex-wrap: wrap/);
    const pill = scss.slice(scss.indexOf('.stepPill {'), scss.indexOf('.stepTrigger {'));
    expect(pill).not.toContain('flex: none');
    expect(pill).toContain('overflow-wrap: anywhere');
  });
});
