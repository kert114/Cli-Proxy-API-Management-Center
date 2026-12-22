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
  ciHeadline,
  developmentHealth,
  compareValues,
  isCiStale,
  orderRuns,
  startCiPolling,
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
const SCAN = 'The PR must pass the secret scan.';
const LOCATIONS = [
  {
    kind: 'meta',
    name: 'Code flow',
    where: '',
    when: '',
    checked: '2026-12-15',
    read_at: '2026-12-15T09:58:00Z',
    tests_off: [],
    tests_unknown: [],
    tests_total: 2,
    changed: [],
    unread: [],
  },
  {
    kind: 'step',
    step: 1,
    name: 'Pull request',
    when: 'Every push',
    where: 'GitHub Actions',
    runs: [
      {
        scope: 'Sample API',
        what: 'Unit tests.',
        size: { minutes: 6.4, jobs: 19, cost: 0.09, sample: 30 },
      },
      { scope: 'Sample web', what: 'Lint.', state: 'off' },
    ],
    gate: {
      groups: [
        { repos: ['sample-api', 'sample-web'], rule: SCAN },
        { repos: ['sample-lab'], rule: null },
      ],
      tests: [],
    },
  },
  {
    kind: 'branch',
    step: 1,
    name: 'Full label',
    when: 'On request',
    where: 'GitHub Actions',
    runs: [{ scope: 'Sample API', what: 'Database tests.' }],
    stops: 'Same rule.',
  },
  {
    kind: 'step',
    step: 2,
    name: 'Production',
    when: 'On merge to main',
    where: 'Cloud Build',
    runs: [{ scope: 'Deploy', what: 'Builds main.' }],
    gate: { groups: [{ repos: ['sample-api'], rule: SCAN }], tests: ['sample-api'] },
  },
  { kind: 'extra', name: 'Weekly scan', when: 'Mondays', where: 'GitHub Actions' },
];
const withMeta = (extra: Record<string, unknown>) => [
  { ...LOCATIONS[0], ...extra },
  ...LOCATIONS.slice(1),
];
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
      branch: 'development',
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
  locations: LOCATIONS,
};

const snapshot = () => parseCiSnapshot(structuredClone(fixture));

describe('CI snapshot parsing', () => {
  test('normalizes windows, runs, local executions and the code flow', () => {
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
    expect(parsed.flow).toMatchObject({
      checked: '2026-12-15',
      tests: { off: [], unknown: [], total: 2 },
    });
    expect(parsed.flow?.steps.map(({ step, branch }) => [step, branch])).toEqual([
      [1, false],
      [1, true],
      [2, false],
    ]);
    expect(parsed.flow?.steps[0].runs).toMatchObject([
      { scope: 'Sample API', state: undefined, size: { minutes: 6.4, jobs: 19, sample: 30 } },
      { scope: 'Sample web', state: 'off', offIn: [], unknownIn: [], warn: false },
    ]);
    expect(parsed.flow?.extras).toEqual([
      { name: 'Weekly scan', when: 'Mondays', where: 'GitHub Actions' },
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

  test('treats a missing or older location list as no code flow', () => {
    for (const locations of [undefined, [], [{ name: 'Old', where: 'x', when: 'y' }]]) {
      expect(parseCiSnapshot({ ...fixture, locations }).flow).toBeUndefined();
    }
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

  test('shows where jobs run, runner SKUs and source limits', async () => {
    await i18n.changeLanguage('en');
    const markup = render();
    expect(markup).toContain('build-vm');
    expect(markup).toContain('blacksmith-4vcpu-ubuntu-2404');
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
  test('never reports a clear feed when the GitHub feed failed with no runs', () => {
    expect(ciAttention([], true)).toMatchObject({
      tone: 'unavailable',
      partial: false,
    });
    expect(ciAttention([], false)).toMatchObject({ tone: 'clear', partial: false });
    const runs = snapshot().runs;
    expect(ciAttention(runs, true)).toMatchObject({
      failed: 1,
      tone: 'failed',
      partial: true,
    });
    const successes = runs.filter((run) => run.conclusion === 'success');
    expect(ciAttention(successes, true).tone).toBe('partial');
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
    expect(empty).toContain('data-tone="partial" role="status"');
    expect(empty).toContain('No GitHub runs sampled');
    expect(empty).not.toContain('No failed or active runs');
    // Runs from pull requests alone say nothing about development.
    const other = render({
      snapshot: parseCiSnapshot({
        ...fixture,
        runs: [{ ...fixture.runs[0], event: 'pull_request' }],
      }),
    });
    expect(other).toContain('data-tone="partial" role="status"');
    expect(other).toContain('Development status not confirmed');
  });

  test('keeps the failure count and marks partial data when the feed reports errors', async () => {
    await i18n.changeLanguage('en');
    const markup = render({
      snapshot: parseCiSnapshot({ ...fixture, errors: ['GitHub API rate limited'] }),
    });
    expect(markup).toContain('data-tone="partial" role="status"');
    expect(markup).toContain('1 failed run');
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
      markup.slice(markup.indexOf('Runners'), markup.indexOf('Source limits'));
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

describe('CI runner names', () => {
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

describe('CI code flow view', () => {
  const render = (extra: Record<string, unknown> = {}) =>
    renderToStaticMarkup(
      createElement(CiStatusView, {
        snapshot: parseCiSnapshot({ ...structuredClone(fixture), ...extra }),
        now: NOW,
        range: '24h',
        onRangeChange: () => {},
      })
    );

  test('puts the code flow right after the status, before runs, spend and folded costs', async () => {
    await i18n.changeLanguage('en');
    const markup = render();
    const order = [
      'role="status"',
      'How a change reaches production',
      'Sampled runs',
      'CI spend trend',
      'Costs and machines',
      'Observed activity',
    ].map((text) => markup.indexOf(text));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(markup).not.toContain('<details open');
  });

  test('says what runs, where, when, how much and what can stop each step', async () => {
    await i18n.changeLanguage('en');
    const markup = render();
    const step = markup.slice(markup.indexOf('Pull request'), markup.indexOf('Full label'));
    for (const text of ['Every push', 'GitHub Actions', 'Unit tests.', '6 min', '19 jobs', '$0.09'])
      expect(step).toContain(text);
    expect(step).toContain('sample of 30');
    expect(step).toMatch(/data-state="off".*Off.*Lint\./);
    expect(step).toContain('<strong>The PR must pass the secret scan.</strong>');
    expect(step).toContain('sample-lab: No required checks');
    expect(step).toContain('GitHub does not require test results');
    const production = markup.slice(markup.indexOf('Production'));
    expect(production).toContain('Tests must pass in sample-api');
    expect(markup).toMatch(/data-branch="true".*Full label.*Optional/);
  });

  test('warns when the described workflows changed later', async () => {
    await i18n.changeLanguage('en');
    expect(render()).not.toContain('may be out of date');
    const markup = render({ locations: withMeta({ changed: ['sample-api/ci.yml'] }) });
    expect(markup).toContain('Changed since 2026-12-15: sample-api/ci.yml');
  });

  test('counts workflow files it could not read', async () => {
    await i18n.changeLanguage('en');
    expect(render()).not.toContain('could not be read');
    const markup = render({ locations: withMeta({ unread: ['sample-api/ci.yml'] }) });
    expect(markup).toContain('Workflow files that could not be read: 1');
  });

  test('says when the collector sent no code flow', async () => {
    await i18n.changeLanguage('en');
    expect(render({ locations: undefined })).toContain('The code flow is not reported yet.');
  });

  test('leads with switched-off tests, then a failing branch, then a pass', async () => {
    const push = (repo: string, conclusion: string, created: string) => ({
      ...fixture.runs[0],
      repo,
      conclusion,
      created,
    });
    const passed = [push('sample-api', 'success', '2026-12-15T09:00:00Z')];
    const failed = [...passed, push('sample-api', 'failure', '2026-12-15T09:30:00Z')];
    const parse = (runs: unknown[], meta = {}) =>
      parseCiSnapshot({ ...fixture, runs, locations: withMeta(meta) });
    const headline = (value: ReturnType<typeof parse>, reliable = true) =>
      ciHeadline(value.runs, value.flow, reliable);
    const allOff = { tests_off: ['sample-api', 'sample-web'] };
    expect(headline(parse(failed, allOff))).toEqual({ kind: 'tests_off', total: 2 });
    expect(headline(parse(failed, { tests_off: ['sample-web'] }))).toEqual({
      kind: 'failing',
      repos: ['sample-api'],
    });
    expect(headline(parse(passed, { tests_off: ['sample-web'] }))).toEqual({
      kind: 'tests_off_some',
      repos: ['sample-web'],
    });
    expect(headline(parse(passed))).toEqual({ kind: 'passing' });
    expect(headline(parse([]))).toEqual({ kind: 'unknown' });
    // Nothing old, incomplete, unread or from another branch may claim a pass.
    expect(headline(parse(passed), false)).toEqual({ kind: 'unknown' });
    expect(headline(parse(passed, { tests_unknown: ['sample-web'] }))).toEqual({ kind: 'unknown' });
    for (const broken of [
      { tests_total: 0 },
      { tests_total: 11, tests_off: undefined, tests_unknown: undefined },
      { tests_off: ['sample-web', 'sample-web'] },
      { tests_off: ['sample-web'], tests_unknown: ['sample-web'] },
      { tests_off: ['sample-web', ' sample-web '] },
      { unread: ['sample-web/ci.yml'] },
      { unread: 'sample-web/ci.yml' },
    ]) {
      expect(headline(parse(passed, broken))).toEqual({ kind: 'unknown' });
    }
    expect(ciHeadline(parse(passed).runs, undefined, true)).toEqual({ kind: 'unknown' });
    const elsewhere = [{ ...failed[1], branch: null }];
    expect(headline(parse([...passed, ...elsewhere]))).toEqual({ kind: 'passing' });
    // A cancelled or running newer push does not hide the last real result.
    const cancelled = push('sample-api', 'cancelled', '2026-12-15T09:45:00Z');
    expect(developmentHealth(parse([...failed, cancelled]).runs).failing).toEqual(['sample-api']);
    expect(headline(parse([...passed, cancelled]))).toEqual({ kind: 'unknown' });
    const undated = push('sample-api', 'failure', 'not a time');
    expect(headline(parse([...passed, undated]))).toEqual({ kind: 'unknown' });
    // Same start time, different results: neither one is the newest, whatever the order.
    const tied = [...passed, push('sample-api', 'failure', '2026-12-15T09:00:00Z')];
    expect(headline(parse(tied))).toEqual({ kind: 'unknown' });
    expect(headline(parse([...tied].reverse()))).toEqual({ kind: 'unknown' });

    await i18n.changeLanguage('en');
    expect(render({ locations: withMeta(allOff) })).toContain(
      'Main test suites are off for development PRs in all 2 tracked repos'
    );
    // After a failed refresh the switches are the last good reading, so date them up front.
    const card = (errors: string[]) =>
      render({ locations: withMeta(allOff), errors }).split('How a change reaches production')[0];
    expect(card([])).not.toContain('Switches and merge rules read');
    expect(card(['Workflow files unavailable'])).toContain('Switches and merge rules read');
  });

  test('never claims a pass from stale, failed or incomplete data', async () => {
    await i18n.changeLanguage('en');
    const pass = 'Latest completed checks on sampled development pushes passed';
    const passed = { ...fixture, runs: [fixture.runs[0]] };
    const view = (extra: Record<string, unknown>, props = {}) =>
      renderToStaticMarkup(
        createElement(CiStatusView, {
          snapshot: parseCiSnapshot({ ...passed, ...extra }),
          now: NOW,
          range: '24h',
          onRangeChange: () => {},
          ...props,
        })
      );
    expect(view({})).toContain(pass);
    expect(view({})).toContain('Based on 1 sampled run (sample-api)');
    expect(view({}, { now: NOW + CI_STALE_MS })).not.toContain(pass);
    expect(view({}, { error: 'offline' })).not.toContain(pass);
    expect(view({ errors: ['GitHub rate limited'] })).not.toContain(pass);
    // Runs on other branches are complete readings.
    expect(view({ runs: [fixture.runs[0], { ...fixture.runs[0], branch: null }] })).toContain(pass);
    // A run that cannot be read may be the failure.
    const failure = { ...fixture.runs[0], conclusion: 'failure' };
    for (const unreadable of [
      { ...failure, status: null },
      { ...failure, event: null },
      { ...failure, branch: undefined },
      'x',
    ]) {
      const markup = view({ runs: [fixture.runs[0], unreadable] });
      expect(markup).not.toContain(pass);
      expect(markup).toContain('Some runs may be missing.');
    }
    const old = { read_at: '2026-12-15T09:00:00Z' };
    expect(view({ locations: withMeta(old) })).not.toContain(pass);
    expect(view({ locations: withMeta({ read_at: null }) })).not.toContain(pass);
    // Neither reading is stale next to the other, but the switches are stale by now.
    const apart = {
      generated_at: new Date(NOW - 20 * 60_000).toISOString(),
      locations: withMeta({ read_at: new Date(NOW - 40 * 60_000).toISOString() }),
    };
    expect(view(apart)).not.toContain(pass);
  });

  test('says unavailable when merge rules are missing or malformed', async () => {
    await i18n.changeLanguage('en');
    const withGate = (gate: unknown) =>
      render({ locations: [LOCATIONS[0], { ...LOCATIONS[1], gate }] });
    const broken = [
      null,
      'x',
      {},
      { groups: [] },
      { groups: [{ repos: ['sample-api'] }], tests: [] },
      { groups: [{ repos: ['sample-api'], rule: '' }], tests: [] },
    ];
    for (const gate of broken) {
      const markup = withGate(gate);
      expect(markup).toContain('Merge rules unavailable');
      expect(markup).not.toContain('No required checks');
    }
    const unclear = withGate({
      groups: [{ repos: ['sample-api'], rule: 'The PR must pass X.' }],
      tests: null,
    });
    expect(unclear).toContain('The PR must pass X.');
    expect(unclear).not.toContain('GitHub does not require test results');
  });

  test('marks unread, partly off, surprising and thinly measured rows', async () => {
    await i18n.changeLanguage('en');
    const size = { minutes: 4, jobs: 16, cost: 0.1, sample: 2, label: 'Past runs' };
    const runs = [
      { scope: 'A', what: 'One.', state: 'unknown' },
      { scope: 'B', what: 'Two.', off_in: ['sample-web'], unknown_in: ['sample-lab'] },
      { scope: 'C', what: 'Three.', last: '2026-12-15T09:05:00Z', warn: true, size },
    ];
    const locations = [LOCATIONS[0], { ...LOCATIONS[1], runs }];
    const markup = render({ locations });
    expect(markup).toMatch(/data-state="unknown".*Not checked.*One\./);
    expect(markup).toContain('Off in sample-web');
    expect(markup).toContain('Not checked in sample-lab');
    expect(markup).toMatch(/data-warn="true".*Three\..*Last branch update.*1 hour ago/);
    expect(markup).toMatch(/Past runs: 4 min · 16 jobs · \$0\.10.*sample of 2/);
  });

  test('folds what runs on phones, but not where something is off', async () => {
    await i18n.changeLanguage('en');
    const markup = renderToStaticMarkup(
      createElement(CiStatusView, {
        snapshot: snapshot(),
        now: NOW,
        range: '24h',
        onRangeChange: () => {},
        compact: true,
      })
    );
    expect(markup).toMatch(
      /<details[^>]*open=""[^>]*><summary aria-label="What runs \(2\): Pull request">What runs \(2\)/
    );
    expect(markup).toMatch(/<details(?![^>]*open)[^>]*><summary[^>]*>What runs \(1\)/);
  });

  test('keeps collector errors visible above the flow', async () => {
    await i18n.changeLanguage('en');
    const markup = render({ errors: ['GitHub rate limited'] });
    expect(markup.indexOf('GitHub rate limited')).toBeLessThan(
      markup.indexOf('How a change reaches production')
    );
  });

  test('shows observed activity with readable runner names', async () => {
    await i18n.changeLanguage('en');
    const markup = render();
    const observed = markup.slice(markup.indexOf('Observed activity'));
    expect(observed).toContain('Local machines');
    expect(observed).toContain('build-vm');
    expect(observed).toContain('2 non-pass');
    expect(observed).toContain('Blacksmith · 4 vCPU · Ubuntu 24.04');
    expect(observed).toContain('<code>blacksmith-4vcpu-ubuntu-2404</code>');
    expect(observed).toContain('$8.00');
    expect(observed).toContain('No previous data');
    expect(observed).toContain('Not reported');
  });
});

describe('CI copy and interpolation', () => {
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

  test('fills every placeholder in rendered strings in every locale', async () => {
    const meta = { changed: ['sample-api/ci.yml'], tests_off: ['sample-web'] };
    for (const language of LOCALES) {
      await i18n.changeLanguage(language);
      const markup = renderToStaticMarkup(
        createElement(CiStatusView, {
          snapshot: parseCiSnapshot({ ...structuredClone(fixture), locations: withMeta(meta) }),
          now: NOW,
          range: '24h',
          onRangeChange: () => {},
        })
      );
      expect(markup).not.toMatch(/\{\{|\}\}/);
    }
    await i18n.changeLanguage('en');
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
    const sources = [
      'CiCodeFlow.tsx',
      'CiCostDetails.tsx',
      'CiStatusView.tsx',
      'CiStatusParts.tsx',
    ].map((file) => readFileSync(`src/features/ciStatus/${file}`, 'utf8'));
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
});

describe('CI observed activity at narrow widths', () => {
  test('lets runner comparisons wrap instead of overflowing', () => {
    const scss = readFileSync('src/features/ciStatus/CiStatusPage.module.scss', 'utf8');
    const activity = scss.slice(
      scss.indexOf('.activity {'),
      scss.indexOf('@container (max-width: 800px)')
    );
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
});
