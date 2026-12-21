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
  daily: { date: string; cost: number }[];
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

export interface CiReview {
  generatedAt?: number;
  summary: string;
  findings: string[];
}

export interface CiLocation {
  name: string;
  where: string;
  when: string;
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
  review?: CiReview;
  locations?: CiLocation[];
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
    daily: records(value.daily).flatMap((item) => {
      const date = text(item.date);
      const cost = num(item.cost);
      return date && /^\d{4}-\d{2}-\d{2}$/.test(date) && cost !== null ? [{ date, cost }] : [];
    }),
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
  const review = isRecord(payload.review) ? payload.review : undefined;
  const reviewSummary = text(review?.summary);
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
    review:
      review && reviewSummary
        ? {
            generatedAt: time(review.generated_at),
            summary: reviewSummary,
            findings: texts(review.findings),
          }
        : undefined,
    locations: Array.isArray(payload.locations)
      ? records(payload.locations).flatMap((item) => {
          const name = text(item.name);
          const where = text(item.where);
          return name && where ? [{ name, where, when: text(item.when) ?? '' }] : [];
        })
      : undefined,
    spendTrend: parseSpendTrend(payload.spend_trend),
  };
}

export const ciStatusApi = {
  async snapshot(signal: AbortSignal): Promise<CiSnapshot> {
    return parseCiSnapshot(await apiClient.get<unknown>('/observability/ci', { signal }));
  },
};
