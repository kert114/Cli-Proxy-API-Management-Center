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
    expect(ciAttention(snapshot().runs)).toEqual({ failed: 1, active: 1, tone: 'failed' });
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
    await poller.refresh();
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
