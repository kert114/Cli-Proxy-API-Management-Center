import { useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconExternalLink, IconRefreshCw } from '@/components/ui/icons';
import { Sparkline } from '@/features/dashboard/components/Sparkline';
import pageStyles from '@/features/dashboard/WorkDashboard.module.scss';
import type { CiRun, CiSnapshot, CiWindow } from '@/services/api/ciStatus';
import {
  ciAttention,
  defaultRunFilter,
  filterRuns,
  groupLocations,
  isCiStale,
  isRunActive,
  isRunFailed,
  trendPoints,
  windowPair,
  type CiRange,
  type CiRunFilter,
} from './ciStatusLogic';
import { JobFlow, ObservedActivity } from './CiJobFlow';
import { Delta, Section, Time, type Tone } from './CiStatusParts';
import { SpendTrendPanel } from './SpendTrendPanel';
import { useFormatters } from './useCiFormatters';
import styles from './CiStatusPage.module.scss';

const RUN_PAGE = 6;
const RUN_FILTERS = ['failed', 'active', 'latest'] as const;
const COST_LIMIT = 8;
const LIMIT_KEYS = ['price', 'overlap', 'changes', 'runs', 'local', 'cadence'] as const;

export interface CiStatusViewProps {
  snapshot?: CiSnapshot;
  now: number;
  range: CiRange;
  onRangeChange: (range: CiRange) => void;
  error?: string;
  loading?: boolean;
  onRefresh?: () => void;
}

function runTone(run: CiRun): Tone | 'active' {
  if (isRunFailed(run)) return 'bad';
  if (isRunActive(run)) return 'active';
  return run.conclusion === 'success' ? 'good' : 'neutral';
}

function RunList({ runs, now }: { runs: CiRun[]; now: number }) {
  const { t, seconds } = useFormatters();
  return (
    <ul className={styles.runs}>
      {runs.map((run, index) => {
        const state = isRunActive(run) ? run.status : (run.conclusion ?? run.status);
        return (
          <li
            key={`${run.repo}-${run.workflow}-${run.sha ?? ''}-${index}`}
            data-tone={runTone(run)}
          >
            <span className={styles.dot} aria-hidden="true" />
            <div className={styles.runMain}>
              <div className={styles.runTitle}>
                <strong>{run.repo}</strong>
                <span>{run.workflow}</span>
              </div>
              <div className={styles.runMeta}>
                <span className={styles.badge} data-tone={runTone(run)}>
                  {state.replace(/_/g, ' ')}
                </span>
                {run.sha && <code>{run.sha}</code>}
                {run.event && <span>{run.event}</span>}
                {run.kind && <span>{run.kind}</span>}
                <span>
                  {t('ci_status.updated')} <Time ms={run.updated ?? run.created} now={now} />
                </span>
                <span title={t('ci_status.duration_hint')}>{seconds(run.seconds)}</span>
              </div>
            </div>
            {run.url && (
              <a
                className={styles.runLink}
                href={run.url}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={t('ci_status.open_run_named', {
                  repo: run.repo,
                  workflow: run.workflow,
                })}
              >
                <IconExternalLink size={14} aria-hidden="true" />
                <span>{t('ci_status.open_run')}</span>
              </a>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function RunPanel({ runs, now }: { runs: CiRun[]; now: number }) {
  const { t, count } = useFormatters();
  const [filter, setFilter] = useState<CiRunFilter>(() => defaultRunFilter(runs));
  const [expanded, setExpanded] = useState(false);
  const visible = filterRuns(runs, filter);
  const shown = expanded ? visible : visible.slice(0, RUN_PAGE);
  return (
    <>
      <div className={styles.runFilters} role="group" aria-label={t('ci_status.run_filter')}>
        {RUN_FILTERS.map((value) => (
          <Button
            key={value}
            size="sm"
            variant={filter === value ? 'secondary' : 'ghost'}
            aria-pressed={filter === value}
            onClick={() => {
              setFilter(value);
              setExpanded(false);
            }}
          >
            {t(`ci_status.filter.${value}`)}
            <span className={styles.filterCount}>{count(filterRuns(runs, value).length)}</span>
          </Button>
        ))}
      </div>
      {shown.length ? (
        <RunList runs={shown} now={now} />
      ) : (
        <p className={styles.muted}>{t(`ci_status.no_runs_${filter}`)}</p>
      )}
      {visible.length > RUN_PAGE && (
        <Button
          className={styles.showMore}
          size="sm"
          variant="ghost"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded
            ? t('ci_status.show_fewer')
            : t('ci_status.show_all', { value: count(visible.length) })}
        </Button>
      )}
    </>
  );
}

function SummaryTiles({
  current,
  previous,
  previousLabel,
}: {
  current?: CiWindow;
  previous?: CiWindow;
  previousLabel: string;
}) {
  const { t, money, count, minutes } = useFormatters();
  const now = current?.summary;
  const before = previous?.summary;
  const tiles = [
    { key: 'cost', value: money(now?.cost), current: now?.cost, previous: before?.cost, f: money },
    { key: 'jobs', value: count(now?.jobs), current: now?.jobs, previous: before?.jobs, f: count },
    {
      key: 'minutes',
      value: minutes(now?.minutes),
      current: now?.minutes,
      previous: before?.minutes,
      f: minutes,
    },
    {
      key: 'failed',
      value: money(now?.failed),
      current: now?.failed,
      previous: before?.failed,
      f: money,
    },
    {
      key: 'cancelled',
      value: money(now?.cancelled),
      current: now?.cancelled,
      previous: before?.cancelled,
      f: money,
    },
    {
      key: 'rerun',
      value: money(now?.rerun),
      current: now?.rerun,
      previous: before?.rerun,
      f: money,
    },
  ] as const;
  return (
    <dl className={styles.tiles}>
      {tiles.map((tile) => (
        <div key={tile.key} className={styles.tile}>
          <dt>{t(`ci_status.summary.${tile.key}`)}</dt>
          <dd>
            <strong>{tile.value}</strong>
            <Delta
              current={tile.current}
              previous={tile.previous}
              format={(value) => tile.f(value)}
              label={previousLabel}
            />
          </dd>
        </div>
      ))}
    </dl>
  );
}

function CostList({
  rows,
  previous,
  previousLabel,
  extra,
}: {
  rows: { name: string; cost: number | null; jobs: number | null; meta?: string }[];
  previous?: Map<string, number | null>;
  previousLabel: string;
  extra?: (name: string) => ReactNode;
}) {
  const { t, money, count } = useFormatters();
  if (rows.length === 0) return <p className={styles.muted}>{t('ci_status.no_costs')}</p>;
  const sorted = [...rows].sort((a, b) => (b.cost ?? -1) - (a.cost ?? -1)).slice(0, COST_LIMIT);
  const max = Math.max(0, ...sorted.map((row) => row.cost ?? 0));
  return (
    <ul className={styles.costs}>
      {sorted.map((row) => (
        <li key={row.name}>
          <div className={styles.costName}>
            <strong title={row.name}>{row.name}</strong>
            <span className={styles.muted}>
              {t('ci_status.jobs_count', { value: count(row.jobs) })}
              {row.meta && ` · ${row.meta}`}
              {extra?.(row.name)}
            </span>
          </div>
          <div className={styles.costValue}>
            <strong>{money(row.cost)}</strong>
            <Delta
              current={row.cost}
              previous={previous?.get(row.name) ?? null}
              format={money}
              label={previousLabel}
            />
          </div>
          <span className={styles.bar} aria-hidden="true">
            <span style={{ width: `${max > 0 && row.cost ? (row.cost / max) * 100 : 0}%` }} />
          </span>
        </li>
      ))}
    </ul>
  );
}

export function CiStatusView({
  snapshot,
  now,
  range,
  onRangeChange,
  error,
  loading = false,
  onRefresh,
}: CiStatusViewProps) {
  const { t, money, count, absolute, relative } = useFormatters();
  const failed = error !== undefined;
  const message = error || t('ci_status.unknown_error');
  const pair = snapshot ? windowPair(snapshot, range) : { current: undefined, previous: undefined };
  const previousLabel = t(`ci_status.vs_previous_${range}`);
  const attention = ciAttention(snapshot?.runs ?? [], snapshot?.errors ?? []);
  const stale = snapshot ? isCiStale(snapshot.generatedAt, now) : false;
  const points = trendPoints(pair.current, pair.previous);
  const repoChanges = new Map(pair.current?.repos.map((repo) => [repo.name, repo.changes]));
  const runners = pair.current?.runners;
  const previousRunners = pair.previous?.runners;
  const routing = groupLocations(snapshot?.locations);
  const headline =
    attention.tone === 'clear' || attention.tone === 'partial' || attention.tone === 'unavailable'
      ? t(`ci_status.attention.${attention.tone}`)
      : [
          attention.failed ? t('ci_status.attention.failed', { count: attention.failed }) : '',
          attention.active ? t('ci_status.attention.active', { count: attention.active }) : '',
        ]
          .filter(Boolean)
          .join(' · ');

  return (
    <div className={pageStyles.page}>
      <header className={pageStyles.header}>
        <div>
          <h1>{t('nav.ci_status')}</h1>
          <p>
            {snapshot
              ? t('ci_status.generated', { time: absolute(snapshot.generatedAt) })
              : t('ci_status.subtitle')}
          </p>
        </div>
        <div className={styles.controls}>
          <div className={styles.toggle} role="group" aria-label={t('ci_status.range')}>
            {(['24h', '7d'] as const).map((value) => (
              <Button
                key={value}
                size="sm"
                variant={range === value ? 'secondary' : 'ghost'}
                aria-pressed={range === value}
                onClick={() => onRangeChange(value)}
              >
                {t(`ci_status.range_${value}`)}
              </Button>
            ))}
          </div>
          {onRefresh && (
            <Button variant="secondary" size="sm" onClick={onRefresh} loading={loading}>
              {!loading && <IconRefreshCw size={14} aria-hidden="true" />} {t('common.refresh')}
            </Button>
          )}
        </div>
      </header>

      {!snapshot && (
        <div role="status">
          <EmptyState
            title={failed ? t('ci_status.unavailable') : t('common.loading')}
            description={failed ? t('ci_status.error', { message }) : undefined}
          />
        </div>
      )}

      {snapshot && (
        <>
          <div className={styles.top}>
            <section className={styles.status} data-tone={attention.tone} role="status">
              <div className={styles.statusMain}>
                <span className={styles.dot} aria-hidden="true" />
                <div>
                  <h2>{headline}</h2>
                  <p>
                    {attention.tone === 'unavailable'
                      ? t('ci_status.attention.unavailable_detail')
                      : t('ci_status.attention.sample', { count: snapshot.runs.length })}
                  </p>
                </div>
              </div>
              {(stale || failed || attention.partial || snapshot.errors.length > 0) && (
                <ul className={styles.alerts}>
                  {stale && (
                    <li data-tone="warn">
                      <strong>{t('ci_status.stale')}</strong>{' '}
                      {t('ci_status.stale_detail', {
                        age: relative(snapshot.generatedAt, now),
                      })}
                    </li>
                  )}
                  {failed && <li data-tone="bad">{t('ci_status.refresh_failed', { message })}</li>}
                  {attention.partial && (
                    <li data-tone="warn">
                      <strong>{t('ci_status.partial')}</strong> {t('ci_status.partial_detail')}
                    </li>
                  )}
                  {snapshot.errors.map((item) => (
                    <li key={item} data-tone="bad">
                      {item}
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <Section
              title={t('ci_status.review_title')}
              hint={
                snapshot.review?.generatedAt !== undefined ? (
                  <Time ms={snapshot.review.generatedAt} now={now} />
                ) : undefined
              }
            >
              {snapshot.review ? (
                <div className={styles.review}>
                  <p>{snapshot.review.summary}</p>
                  {snapshot.review.findings.length > 0 && (
                    <ul>
                      {snapshot.review.findings.map((finding) => (
                        <li key={finding}>{finding}</li>
                      ))}
                    </ul>
                  )}
                </div>
              ) : (
                <p className={styles.muted}>{t('ci_status.no_review')}</p>
              )}
            </Section>
          </div>

          <SpendTrendPanel trend={snapshot.spendTrend} />

          <Section title={t('ci_status.runs_title')} hint={t('ci_status.runs_hint')}>
            <RunPanel runs={snapshot.runs} now={now} />
          </Section>

          <JobFlow routing={routing} />

          <ObservedActivity
            local={snapshot.local}
            runners={runners}
            previousRunners={previousRunners}
            coverage={routing.groups.coverage}
            range={range}
            previousLabel={previousLabel}
          />

          <Section title={t(`ci_status.window_${range}`)} hint={t('ci_status.costs_hint')}>
            {pair.current ? (
              <>
                <SummaryTiles
                  current={pair.current}
                  previous={pair.previous}
                  previousLabel={previousLabel}
                />
                <div className={styles.trend}>
                  <div className={styles.trendHeading}>
                    <span>{t('ci_status.trend')}</span>
                    {points.length > 0 && (
                      <span className={styles.muted}>
                        {points[0].date} → {points[points.length - 1].date}
                      </span>
                    )}
                  </div>
                  {points.length > 1 ? (
                    <Sparkline
                      points={points.map((point) => point.cost)}
                      ariaLabel={t('ci_status.trend_label', {
                        values: points
                          .map((point) => `${point.date} ${money(point.cost)}`)
                          .join(', '),
                      })}
                    />
                  ) : (
                    <p className={styles.muted}>{t('ci_status.no_trend')}</p>
                  )}
                </div>
              </>
            ) : (
              <p className={styles.muted}>{t('ci_status.window_missing')}</p>
            )}
          </Section>

          <div className={styles.grid}>
            <Section title={t('ci_status.repos_title')} hint={t('ci_status.changes_hint')}>
              <CostList
                rows={pair.current?.repos ?? []}
                previous={new Map(pair.previous?.repos.map((repo) => [repo.name, repo.cost]))}
                previousLabel={previousLabel}
                extra={(name) =>
                  ` · ${t('ci_status.changes_count', { value: count(repoChanges.get(name)) })}`
                }
              />
            </Section>
            <Section title={t('ci_status.workflows_title')}>
              <CostList
                rows={pair.current?.workflows ?? []}
                previous={new Map(pair.previous?.workflows.map((item) => [item.name, item.cost]))}
                previousLabel={previousLabel}
              />
            </Section>
          </div>

          <section className={styles.panel}>
            <details className={styles.limitsDisclosure}>
              <summary>
                {t('ci_status.limits_title')}{' '}
                <span className={styles.muted}>
                  ({count(LIMIT_KEYS.length + snapshot.notes.length)})
                </span>
              </summary>
              <ul className={styles.limits}>
                {LIMIT_KEYS.map((key) => (
                  <li key={key}>{t(`ci_status.limits.${key}`)}</li>
                ))}
                {snapshot.notes.map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            </details>
          </section>
        </>
      )}
    </div>
  );
}
