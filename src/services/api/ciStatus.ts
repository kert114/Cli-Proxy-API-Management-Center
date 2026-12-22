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
}

export interface CiFlowRun {
  scope: string;
  what: string;
  /** The workflow exists but no longer starts by itself. */
  off: boolean;
  size?: CiRunSize;
}

export interface CiGate {
  /** Repositories grouped by the checks GitHub requires, biggest group first. */
  groups: { repos: string[]; checks: string[] }[];
  /** Repositories where a test or lint result is among the required checks. */
  tests: string[];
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
  gate?: CiGate;
}

export interface CiFlow {
  checked?: string;
  rulesAt?: number;
  testsOff: string[];
  testsTotal: number;
  changed: string[];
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
    : { minutes, jobs, cost: num(value.cost), sample };
}

function parseStep(item: Record<string, unknown>): CiFlowStep | undefined {
  const name = text(item.name);
  const step = num(item.step);
  if (!name || step === null) return undefined;
  const gate = isRecord(item.gate) ? item.gate : undefined;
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
        ? [{ scope, what, off: run.off === true, size: parseSize(run.size) }]
        : [];
    }),
    stops: text(item.stops),
    gate: gate && {
      groups: records(gate.groups).map((group) => ({
        repos: texts(group.repos),
        checks: texts(group.checks),
      })),
      tests: texts(gate.tests),
    },
  };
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
    rulesAt: time(meta.rules_at),
    testsOff: texts(meta.tests_off),
    testsTotal: num(meta.tests_total) ?? 0,
    changed: texts(meta.changed),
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
  return {
    generatedAt,
    errors: texts(payload.errors),
    notes: texts(payload.notes),
    windows,
    runs: records(payload.runs).flatMap((item) => parseRun(item) ?? []),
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
