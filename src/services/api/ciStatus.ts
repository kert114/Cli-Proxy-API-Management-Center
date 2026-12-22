import { isRecord } from '@/utils/helpers';
import { apiClient } from './client';

export const CI_ORGANIZATION = '60xAI';
export const CI_WINDOW_LABELS = [
  'Last 24 hours',
  'Previous 24 hours',
  'Last 7 days',
  'Previous 7 days',
] as const;

export type CiWindowLabel = (typeof CI_WINDOW_LABELS)[number];
type Num = number | null;

export interface CiSummary {
  cost: Num;
  jobs: Num;
  minutes: Num;
  failed: Num;
  cancelled: Num;
  rerun: Num;
}

export interface CiRepoCost {
  name: string;
  cost: Num;
  jobs: Num;
  changes: Num;
}

export interface CiWorkflowCost {
  name: string;
  cost: Num;
  jobs: Num;
}

export interface CiRunnerCost extends CiWorkflowCost {
  minutes: Num;
}

export interface CiWindow {
  label: CiWindowLabel;
  start?: number;
  end?: number;
  summary: CiSummary | null;
  repos: CiRepoCost[];
  workflows: CiWorkflowCost[];
  runners?: CiRunnerCost[];
}

export interface CiRun {
  repo: string;
  workflow: string;
  event?: string;
  /** Only reported for the integration branch, `development`. */
  branch?: string;
  kind?: string;
  sha?: string;
  status: string;
  conclusion: string | null;
  url?: string;
  created?: number;
  updated?: number;
  seconds: Num;
}

export interface CiLocal {
  host: string;
  jobs: Num;
  seconds: Num;
  failed: Num;
}

/** Middle values over recent runs of one route. */
export interface CiRunSize {
  minutes: number;
  jobs: number;
  cost: Num;
  sample: number;
  /** Which runs were measured, when that is not obvious from the row. */
  label?: string;
}

export interface CiFlowRun {
  scope: string;
  what: string;
  /** `off`: it no longer starts by itself. `unknown`: its switch could not be read. */
  state?: 'off' | 'unknown';
  /** Repositories in a shared row that are switched off or could not be read. */
  offIn: string[];
  unknownIn: string[];
  /** When this last changed what is deployed. */
  last?: number;
  /** Something here does not work the way a reader would expect. */
  warn: boolean;
  size?: CiRunSize;
}

export interface CiGate {
  /** Repositories grouped by what GitHub requires, biggest group first. Null: nothing. */
  groups: { repos: string[]; rule: string | null }[];
  /** Repositories that require a test or lint result. Null when a check is not recognised. */
  tests: string[] | null;
}

export interface CiFlowStep {
  step: number;
  /** An optional extra on top of the numbered step, not a step of its own. */
  branch: boolean;
  name: string;
  when: string;
  where: string;
  runs: CiFlowRun[];
  stops?: string;
  /** Null when the step has merge rules but they could not be read. */
  gate?: CiGate | null;
}

export interface CiFlow {
  checked?: string;
  /** Oldest live reading of switches and merge rules in use. */
  readAt?: number;
  /** Repositories whose test suite does not start on pull requests. Missing when unusable. */
  tests?: { off: string[]; unknown: string[]; total: number };
  changed: string[];
  /** Workflow files behind this text that could not be read. */
  unread: string[];
  steps: CiFlowStep[];
  extras: { name: string; when: string; where: string }[];
}

export interface SpendDay {
  date: string;
  total: Num;
  productBranch: Num;
  productPrs: Num;
}

export interface SpendTrend {
  start: string;
  end: string;
  partialDate?: string;
  repos: { name: string; days: SpendDay[] }[];
}

export interface CiSnapshot {
  generatedAt: number;
  errors: string[];
  /** The collector reported errors, or some of its runs are missing or lack key fields. */
  incomplete: boolean;
  notes: string[];
  windows: Partial<Record<CiWindowLabel, CiWindow>>;
  runs: CiRun[];
  local: CiLocal[];
  flow?: CiFlow;
  spendTrend?: SpendTrend;
}

const text = (value: unknown) =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;
const num = (value: unknown): Num =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const time = (value: unknown) => {
  const parsed = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) ? parsed : undefined;
};
const texts = (value: unknown) =>
  Array.isArray(value) ? value.flatMap((item) => text(item) ?? []) : [];
/** Every item, trimmed, or nothing when any of them is unusable. */
const textList = (value: unknown) =>
  Array.isArray(value) && texts(value).length === value.length ? texts(value) : undefined;
const records = (value: unknown) => (Array.isArray(value) ? value.filter(isRecord) : []);

const isoDate = (value: unknown) => {
  const date = text(value);
  return date && /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(date))
    ? date
    : undefined;
};

const REPO_NAME = /^[A-Za-z0-9_.-]{1,100}$/;
const RUN_URL =
  /^https:\/\/github\.com\/60xAI\/([A-Za-z0-9_.-]{1,100})\/actions\/runs\/\d+(?:\/attempts\/\d+|\/job\/\d+)?$/;

function repoName(value: unknown) {
  const name = text(value)?.replace(new RegExp(`^${CI_ORGANIZATION}/`), '');
  return name && REPO_NAME.test(name) ? name : undefined;
}

function runUrl(value: unknown, repo: string) {
  const url = text(value);
  const match = url ? RUN_URL.exec(url) : null;
  return match && match[1] === repo ? url : undefined;
}

function parseSummary(value: unknown): CiSummary | null {
  if (!isRecord(value)) return null;
  return {
    cost: num(value.cost),
    jobs: num(value.jobs),
    minutes: num(value.minutes),
    failed: num(value.failed),
    cancelled: num(value.cancelled),
    rerun: num(value.rerun),
  };
}

function parseWindow(value: Record<string, unknown>): CiWindow | undefined {
  const label = CI_WINDOW_LABELS.find((candidate) => candidate === value.label);
  if (!label) return undefined;
  const named =
    <T>(parse: (item: Record<string, unknown>, name: string) => T) =>
    (items: unknown) =>
      records(items).flatMap((item) => {
        const name = text(item.name);
        return name ? [parse(item, name)] : [];
      });
  const workflow = (item: Record<string, unknown>, name: string) => ({
    name,
    cost: num(item.cost),
    jobs: num(item.jobs),
  });
  return {
    label,
    start: time(value.start),
    end: time(value.end),
    summary: parseSummary(value.summary),
    repos: named((item, name) => ({ ...workflow(item, name), changes: num(item.changes) }))(
      value.repos
    ),
    workflows: named(workflow)(value.workflows),
    runners: Array.isArray(value.runners)
      ? named((item, name) => ({ ...workflow(item, name), minutes: num(item.minutes) }))(
          value.runners
        )
      : undefined,
  };
}

function parseSpendTrend(value: unknown): SpendTrend | undefined {
  if (!isRecord(value)) return undefined;
  const start = isoDate(value.start);
  const end = isoDate(value.end);
  if (!start || !end || start > end) return undefined;
  const repos = records(value.repos).flatMap((repo) => {
    const name = repoName(repo.name);
    if (!name) return [];
    const days = records(repo.days).flatMap((day) => {
      const date = isoDate(day.date);
      return date
        ? [
            {
              date,
              total: num(day.total),
              productBranch: num(day.product_branch),
              productPrs: Number.isSafeInteger(day.product_prs) ? num(day.product_prs) : null,
            },
          ]
        : [];
    });
    return [{ name, days }];
  });
  return repos.length ? { start, end, partialDate: isoDate(value.partial_date), repos } : undefined;
}

function parseSize(value: unknown): CiRunSize | undefined {
  if (!isRecord(value)) return undefined;
  const minutes = num(value.minutes);
  const jobs = num(value.jobs);
  const sample = num(value.sample);
  return minutes === null || jobs === null || !sample
    ? undefined
    : { minutes, jobs, cost: num(value.cost), sample, label: text(value.label) };
}

/** A malformed gate must read as unavailable, never as "nothing is required". */
function parseGate(value: unknown): CiGate | null {
  if (!isRecord(value) || !Array.isArray(value.groups) || !value.groups.length) return null;
  const groups = records(value.groups).flatMap((group) => {
    const repos = textList(group.repos);
    return repos?.length && (group.rule === null || text(group.rule))
      ? [{ repos, rule: text(group.rule) ?? null }]
      : [];
  });
  if (groups.length !== value.groups.length) return null;
  return { groups, tests: textList(value.tests) ?? null };
}

function parseStep(item: Record<string, unknown>): CiFlowStep | undefined {
  const name = text(item.name);
  const step = num(item.step);
  if (!name || step === null) return undefined;
  return {
    step,
    branch: item.kind === 'branch',
    name,
    when: text(item.when) ?? '',
    where: text(item.where) ?? '',
    runs: records(item.runs).flatMap((run) => {
      const scope = text(run.scope);
      const what = text(run.what);
      return scope && what
        ? [
            {
              scope,
              what,
              state: run.state === 'off' || run.state === 'unknown' ? run.state : undefined,
              offIn: texts(run.off_in),
              unknownIn: texts(run.unknown_in),
              last: time(run.last),
              warn: run.warn === true,
              size: parseSize(run.size),
            },
          ]
        : [];
    }),
    stops: text(item.stops),
    gate: 'gate' in item ? parseGate(item.gate) : undefined,
  };
}

/** Lists that overlap, repeat or exceed the total would support a false claim, so drop them. */
function parseTests(meta: Record<string, unknown>): CiFlow['tests'] {
  const total = meta.tests_total;
  const off = textList(meta.tests_off);
  const unknown = textList(meta.tests_unknown);
  if (!off || !unknown || !textList(meta.unread) || !Number.isSafeInteger(total)) return undefined;
  const names = [...off, ...unknown];
  return new Set(names).size === names.length && Number(total) >= Math.max(names.length, 1)
    ? { off, unknown, total: Number(total) }
    : undefined;
}

/** The backend passes `locations` through unchanged, so the code flow travels in it. */
function parseFlow(value: unknown): CiFlow | undefined {
  const items = records(value);
  const steps = items.flatMap((item) =>
    item.kind === 'step' || item.kind === 'branch' ? (parseStep(item) ?? []) : []
  );
  if (!steps.length) return undefined;
  const meta = items.find((item) => item.kind === 'meta') ?? {};
  return {
    checked: isoDate(meta.checked),
    readAt: time(meta.read_at),
    tests: parseTests(meta),
    changed: texts(meta.changed),
    unread: texts(meta.unread),
    steps,
    extras: items.flatMap((item) => {
      const name = item.kind === 'extra' ? text(item.name) : undefined;
      return name ? [{ name, when: text(item.when) ?? '', where: text(item.where) ?? '' }] : [];
    }),
  };
}

function parseRun(value: Record<string, unknown>): CiRun | undefined {
  const repo = repoName(value.repo);
  const workflow = text(value.workflow);
  const status = text(value.status);
  if (!repo || !workflow || !status) return undefined;
  const sha = text(value.sha);
  return {
    repo,
    workflow,
    event: text(value.event),
    branch: text(value.branch),
    kind: text(value.kind),
    sha: sha && /^[0-9a-f]{7,40}$/i.test(sha) ? sha.slice(0, 7).toLowerCase() : undefined,
    status,
    conclusion: text(value.conclusion) ?? null,
    url: runUrl(value.url, repo),
    created: time(value.created),
    updated: time(value.updated),
    seconds: num(value.seconds),
  };
}

export function parseCiSnapshot(payload: unknown): CiSnapshot {
  if (!isRecord(payload)) throw new Error('Invalid CI snapshot');
  const generatedAt = time(payload.generated_at);
  if (generatedAt === undefined || !Array.isArray(payload.windows) || !Array.isArray(payload.runs))
    throw new Error('Invalid CI snapshot');

  const windows: CiSnapshot['windows'] = {};
  for (const item of records(payload.windows)) {
    const parsed = parseWindow(item);
    if (parsed && !windows[parsed.label]) windows[parsed.label] = parsed;
  }
  const errors = texts(payload.errors);
  const rows = records(payload.runs);
  const runs = rows.flatMap((item) => parseRun(item) ?? []);
  // The collector sends `branch: null` for other branches. A push without either is unreadable.
  const unclear = rows.some(
    ({ event, branch }) => !text(event) || (event === 'push' && branch !== null && !text(branch))
  );
  return {
    generatedAt,
    errors,
    incomplete: errors.length > 0 || unclear || runs.length < payload.runs.length,
    notes: texts(payload.notes),
    windows,
    runs,
    local: records(payload.local).flatMap((item) => {
      const host = text(item.host);
      return host
        ? [{ host, jobs: num(item.jobs), seconds: num(item.seconds), failed: num(item.failed) }]
        : [];
    }),
    flow: parseFlow(payload.locations),
    spendTrend: parseSpendTrend(payload.spend_trend),
  };
}

export const ciStatusApi = {
  async snapshot(signal: AbortSignal): Promise<CiSnapshot> {
    return parseCiSnapshot(await apiClient.get<unknown>('/observability/ci', { signal }));
  },
};
