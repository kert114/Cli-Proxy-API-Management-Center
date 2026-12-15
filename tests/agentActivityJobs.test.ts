import { beforeAll, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import i18n from '@/i18n';
import { AgentActivityHostCard } from '@/features/agentActivity/AgentActivityHostCard';
import { formatElapsed } from '@/features/agentActivity/formatElapsed';
import { parseAgentActivity } from '@/services/api/agentActivity';

const CANARY = 'SECRET-CANARY-ARG';
const NESTED_ID =
  'thread:provider:claudeAgent:native-thread:provider-thread%3Apending%253Arun%253Aa1214da34ae488ed1';

const hostWith = (running: unknown[], queued: unknown[] = [], extra: object = {}) =>
  parseAgentActivity({
    hosts: [
      {
        alias: 'workstation',
        ...extra,
        snapshot: { host: 'workstation', ts: 1795615203, jobs: { status: 'ok', running, queued } },
      },
    ],
  })[0];

beforeAll(async () => {
  await i18n.changeLanguage('en');
});

test('keeps only the named safe job fields and drops raw arguments', () => {
  const host = hostWith([
    {
      job_id: 'run-1',
      label: 'go test ./...',
      kind: 'heavy',
      detail: 'go test ./internal/retry/...',
      thread_title: 'Fix flaky retry test',
      thread_url: 't3-thread://v2/sample/thread-1',
      t3_thread_id: 'thread-1',
      age_seconds: 754.2,
      argv: ['go', 'test', CANARY],
      command: `go test ${CANARY}`,
    },
  ]);
  expect(host.jobs.running?.[0]).toEqual({
    id: 'run-1',
    label: 'go test ./...',
    repo: undefined,
    waitReason: undefined,
    kind: 'heavy',
    detail: 'go test ./internal/retry/...',
    threadTitle: 'Fix flaky retry test',
    threadUrl: 't3-thread://v2/sample/thread-1',
    threadId: 'thread-1',
    rootThreadId: undefined,
    rootThreadTitle: undefined,
    rootThreadUrl: undefined,
    ageSeconds: 754.2,
  });
  expect(JSON.stringify(host)).not.toContain(CANARY);
  expect(renderToStaticMarkup(createElement(AgentActivityHostCard, { host }))).not.toContain(
    CANARY
  );
});

test.each([
  'javascript:alert(1)',
  'https://example.com/thread',
  't3-thread://v1/sample/thread-1',
  ' t3-thread://v2/sample/thread-1',
  't3-thread://v2/',
  't3-thread://v2/sample thread',
  't3-thread://v2/sample\nthread',
  'T3-THREAD://v2/sample/thread-1',
])('ignores the unsafe or invalid thread link %p', (threadUrl) => {
  const host = hostWith([{ job_id: 'run-1', thread_title: 'Owner', thread_url: threadUrl }]);
  expect(host.jobs.running?.[0].threadUrl).toBeUndefined();
  const markup = renderToStaticMarkup(createElement(AgentActivityHostCard, { host }));
  expect(markup).not.toContain('href');
  expect(markup).toContain('Owner');
});

test.each([
  'javascript:alert(1)',
  'https://example.com/root',
  't3-thread://v1/sample/root-1',
  't3-thread://v2/sample root',
])('ignores the unsafe or invalid top-level thread link %p', (rootUrl) => {
  const host = hostWith([
    {
      job_id: 'run-1',
      t3_thread_id: 'child-1',
      root_thread_id: 'root-1',
      root_thread_title: 'Root owner',
      root_thread_url: rootUrl,
    },
  ]);
  expect(host.jobs.running?.[0].rootThreadUrl).toBeUndefined();
  const markup = renderToStaticMarkup(createElement(AgentActivityHostCard, { host }));
  expect(markup).not.toContain('href');
  expect(markup).toContain('>Root owner</span>');
});

const rootMarkup = (job: object) =>
  renderToStaticMarkup(
    createElement(AgentActivityHostCard, { host: hostWith([{ job_id: 'run-1', ...job }]) })
  );

test('shows the top-level thread beside the immediate thread of a nested job', () => {
  const markup = rootMarkup({
    thread_title: 'Fix retry test',
    thread_url: 't3-thread://v2/sample/child-1',
    t3_thread_id: 'child-1',
    root_thread_id: 'root-1',
    root_thread_title: 'Ship retry fix',
    root_thread_url: 't3-thread://v2/sample/root-1',
  });
  expect(markup).toContain('>Thread</span>');
  expect(markup).toContain('>Fix retry test</a>');
  expect(markup).toContain('>Top-level thread</span>');
  expect(markup).toContain('href="t3-thread://v2/sample/root-1"');
  expect(markup).toContain('aria-label="Open thread Ship retry fix in T3 Code"');
  expect(markup).toContain('>Ship retry fix</a>');
  expect(markup.indexOf('>Thread<')).toBeLessThan(markup.indexOf('>Top-level thread<'));
});

test('names an untitled top-level thread by ID tail or as Untitled', () => {
  const byId = rootMarkup({ t3_thread_id: 'child-1', root_thread_id: NESTED_ID });
  expect(byId).toContain('>Top-level thread</span>');
  expect(byId).toContain('>…e488ed1</span>');
  expect(byId).not.toContain(NESTED_ID);

  const byUrl = rootMarkup({
    thread_url: 't3-thread://v2/sample/child-1',
    root_thread_url: 't3-thread://v2/sample/root-9',
  });
  expect(byUrl).toContain('href="t3-thread://v2/sample/root-9"');
  expect(byUrl).toContain('>Untitled</a>');
});

test('shows a matching title when the top-level thread ID differs', () => {
  const markup = rootMarkup({
    thread_title: 'Same name',
    t3_thread_id: 'child-1',
    root_thread_id: 'root-1',
    root_thread_title: 'Same name',
  });
  expect(markup).toContain('>Top-level thread</span>');
});

test.each([
  [
    'a direct job whose root ID is its own thread',
    {
      t3_thread_id: 'thread-1',
      root_thread_id: 'thread-1',
      root_thread_title: 'Owner',
    },
  ],
  [
    'a direct job whose root URL is its own thread',
    {
      thread_url: 't3-thread://v2/sample/thread-1',
      root_thread_url: 't3-thread://v2/sample/thread-1',
    },
  ],
  [
    'a direct job whose root ID matches but URL is absent',
    {
      t3_thread_id: 'thread-1',
      thread_url: 't3-thread://v2/sample/thread-1',
      root_thread_id: 'thread-1',
    },
  ],
  ['a legacy job without root fields', { t3_thread_id: 'thread-1' }],
  ['a root with only a title', { t3_thread_id: 'thread-1', root_thread_title: 'Guess' }],
  ['a root with only an unsafe URL', { root_thread_url: 'javascript:alert(1)' }],
])('adds no top-level thread row for %s', (_, job) => {
  const host = hostWith([{ job_id: 'run-1', ...job }]);
  expect(host.jobs.running?.[0].rootThreadId).toBeUndefined();
  expect(host.jobs.running?.[0].rootThreadUrl).toBeUndefined();
  expect(rootMarkup(job)).not.toContain('Top-level thread');
});

test('ignores negative or non-numeric ages', () => {
  const host = hostWith([
    { job_id: 'a', age_seconds: -5 },
    { job_id: 'b', age_seconds: '60' },
  ]);
  expect(host.jobs.running?.map((job) => job.ageSeconds)).toEqual([undefined, undefined]);
});

test('formats compact elapsed durations', () => {
  expect(formatElapsed(0, 'en')).toBe('0s');
  expect(formatElapsed(45.9, 'en')).toBe('45s');
  expect(formatElapsed(754.2, 'en')).toBe('12m');
  expect(formatElapsed(3725, 'en')).toBe('1h 2m');
  expect(formatElapsed(3600 * 26, 'en')).toBe('26h');
});

test('shows the owning thread, command detail and time in state for each job', () => {
  const host = hostWith(
    [
      {
        job_id: 'run-1',
        label: 'go test ./...',
        repo: 'sample-api',
        kind: 'heavy',
        detail: 'go test ./internal/retry/... -run TestBackoff',
        thread_title: 'Fix flaky retry test',
        thread_url: 't3-thread://v2/sample/thread-1',
        age_seconds: 754.2,
      },
      { job_id: 'run-2', label: 'bun run build', t3_thread_id: NESTED_ID, age_seconds: 12 },
    ],
    [{ job_id: 'q-1', label: 'pytest', wait_reason: 'CPU load', age_seconds: 3725 }]
  );
  const markup = renderToStaticMarkup(createElement(AgentActivityHostCard, { host }));

  expect(markup).toContain('href="t3-thread://v2/sample/thread-1"');
  expect(markup).toContain('aria-label="Open thread Fix flaky retry test in T3 Code"');
  expect(markup).toContain('>Fix flaky retry test</a>');
  expect(markup).toContain('go test ./internal/retry/... -run TestBackoff');
  expect(markup).toContain('Running for 12m · Heavy');
  expect(markup).toContain('Running for 12s');
  expect(markup).toContain('Waiting for 1h 2m · CPU load');
  // A known thread without title or link shows a short, readable tail of its ID.
  expect(markup).toContain('>…e488ed1</span>');
  expect(markup).not.toContain(NESTED_ID);
  // A job without any thread says so instead of leaving a gap.
  expect(markup).toContain('>Unavailable</span>');
});

test('links a thread that has a URL but no title or ID', () => {
  const host = hostWith([{ job_id: 'run-1', thread_url: 't3-thread://v2/sample/thread-9' }]);
  const markup = renderToStaticMarkup(createElement(AgentActivityHostCard, { host }));
  expect(markup).toContain('href="t3-thread://v2/sample/thread-9"');
  expect(markup).toContain('>Untitled</a>');
});

test('marks job durations as of the last sample when the host is stale', () => {
  const host = hostWith([{ job_id: 'run-1', label: 'make check', age_seconds: 2400 }], [], {
    stale: true,
  });
  const markup = renderToStaticMarkup(
    createElement(AgentActivityHostCard, { host, receivedAt: 1795615503000 })
  );
  expect(markup).toContain('Running for 40m at last sample');
  expect(markup).toContain('Stale · sampled 5 minutes ago');
});

test('marks job durations as of the last sample when refreshes are failing', () => {
  const host = hostWith([{ job_id: 'run-1', label: 'make check', age_seconds: 60 }]);
  const markup = renderToStaticMarkup(
    createElement(AgentActivityHostCard, { host, sampleStale: true })
  );
  expect(markup).toContain('Running for 1m at last sample');
});

test('ages a stale host through ten minutes of failed refreshes', () => {
  const host = hostWith([], [], { stale: true });
  const markup = renderToStaticMarkup(
    createElement(AgentActivityHostCard, {
      host,
      receivedAt: 1795615503000,
      elapsedSinceSample: 600_000,
      sampleStale: true,
    })
  );
  expect(markup).toContain('Stale · sampled 15 minutes ago');
});

test('marks retained jobs on unavailable hosts before the stale threshold', () => {
  const host = hostWith([{ job_id: 'run', age_seconds: 3 }], [], { status: 'unavailable' });
  const markup = renderToStaticMarkup(createElement(AgentActivityHostCard, { host }));
  expect(markup).toContain('Running for 3s at last sample');
});
