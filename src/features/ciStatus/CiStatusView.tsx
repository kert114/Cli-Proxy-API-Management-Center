import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconExternalLink, IconRefreshCw } from '@/components/ui/icons';
import { Sparkline } from '@/features/dashboard/components/Sparkline';
import pageStyles from '@/features/dashboard/WorkDashboard.module.scss';
import type { CiRun, CiSnapshot, CiWindow } from '@/services/api/ciStatus';
import { formatRelativeInstant } from '@/utils/quota/relativeTime';
import {
  ciAttention,
  compareValues,
  defaultRunFilter,
  filterRuns,
  isCiStale,
  isRunActive,
  isRunFailed,
  trendPoints,
  windowPair,
  type CiRange,
  type CiRunFilter,
} from './ciStatusLogic';
import styles from './CiStatusPage.module.scss';

const RUN_PAGE = 6;
const RUN_FILTERS = ['failed', 'active', 'latest'] as const;
const COST_LIMIT = 8;

export interface CiStatusViewProps {
  snapshot?: CiSnapshot;
  now: number;
  range: CiRange;
  onRangeChange: (range: CiRange) => void;
  error?: string;
  loading?: boolean;
  onRefresh?: () => void;
}

type Tone = 'good' | 'bad' | 'neutral';

function useFormatters() {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const missing = t('ci_status.not_reported');
  const money = (value: number | null | undefined) =>
    value == null
      ? missing
      : new Intl.NumberFormat(locale, {
          style: 'currency',
          currency: 'USD',
          maximumFractionDigits: 2,
        }).format(value);
  const count = (value: number | null | undefined) =>
    value == null ? missing : new Intl.NumberFormat(locale).format(value);
  const unit = (value: number, name: 'second' | 'minute' | 'hour') =>
    new Intl.NumberFormat(locale, {
      style: 'unit',
      unit: name,
      unitDisplay: 'short',
      maximumFractionDigits: name === 'hour' ? 1 : 0,
    }).format(value);
  const seconds = (value: number | null | undefined) =>
    value == null
      ? missing
      : value < 60
        ? unit(value, 'second')
        : value < 3600
          ? unit(Math.round(value / 60), 'minute')
          : unit(value / 3600, 'hour');
  const minutes = (value: number | null | undefined) =>
    value == null ? missing : seconds(value * 60);
  const absolute = (ms: number) =>
    new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(ms);
  const relative = (ms: number, now: number) => formatRelativeInstant(ms, now, locale);
  return { t, locale, money, count, seconds, minutes, absolute, relative, missing };
}

function Time({ ms, now }: { ms?: number; now: number }) {
  const { absolute, relative, missing } = useFormatters();
  if (ms === undefined) return <span>{missing}</span>;
  return (
    <time dateTime={new Date(ms).toISOString()} title={absolute(ms)}>
      {relative(ms, now)}
    </time>
  );
}

function Delta({
  current,
  previous,
  format,
  label,
}: {
  current: number | null | undefined;
  previous: number | null | undefined;
  format: (value: number) => string;
  label: string;
}) {
  const { t } = useFormatters();
  const comparison = compareValues(current, previous);
  if (!comparison) return <span className={styles.delta}>{t('ci_status.no_comparison')}</span>;
  const { delta, percent } = comparison;
  const sign = delta > 0 ? '+' : delta < 0 ? '−' : '';
  const value =
    delta === 0
      ? t('ci_status.no_change')
      : percent !== null
        ? `${sign}${Math.abs(percent)}%`
        : `${sign}${format(Math.abs(delta))}`;
  return (
    <span
      className={styles.delta}
      data-tone={delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat'}
      title={label}
    >
      {value} <span className={styles.muted}>{label}</span>
    </span>
  );
}

function Section({
  title,
  hint,
  children,
  className,
}: {
  title: string;
  hint?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={[styles.panel, className].filter(Boolean).join(' ')}>
      <div className={styles.panelHeading}>
        <h2>{title}</h2>
        {hint && <p>{hint}</p>}
      </div>
      {children}
    </section>
  );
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
  const { t, money, count, seconds, absolute, relative } = useFormatters();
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

          <Section title={t('ci_status.runs_title')} hint={t('ci_status.runs_hint')}>
            <RunPanel runs={snapshot.runs} now={now} />
          </Section>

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

          <Section title={t('ci_status.where_title')} hint={t('ci_status.where_hint')}>
            <div className={styles.where}>
              <div>
                <h3>{t('ci_status.local_title')}</h3>
                <p className={styles.note}>{t('ci_status.non_pass_hint')}</p>
                {snapshot.local.length ? (
                  <ul className={styles.facts}>
                    {snapshot.local.map((host) => (
                      <li key={host.host}>
                        <strong>{host.host}</strong>
                        <span>{t('ci_status.jobs_count', { value: count(host.jobs) })}</span>
                        <span>{seconds(host.seconds)}</span>
                        <span title={t('ci_status.non_pass_hint')}>
                          {t('ci_status.non_pass_count', { value: count(host.failed) })}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className={styles.muted}>{t('ci_status.no_local')}</p>
                )}
              </div>
              <div>
                <h3>{t('ci_status.runners_title')}</h3>
                {runners?.length ? (
                  <ul className={styles.facts}>
                    {runners.map((runner) => (
                      <li key={runner.name}>
                        <code title={runner.name}>{runner.name}</code>
                        <span>{t('ci_status.jobs_count', { value: count(runner.jobs) })}</span>
                        <span>{seconds(runner.minutes == null ? null : runner.minutes * 60)}</span>
                        <span className={styles.runnerCost}>
                          {money(runner.cost)}{' '}
                          <Delta
                            current={runner.cost}
                            previous={
                              previousRunners?.find((item) => item.name === runner.name)?.cost
                            }
                            format={money}
                            label={previousLabel}
                          />
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className={styles.muted}>{t('ci_status.no_runners')}</p>
                )}
              </div>
              {snapshot.locations && snapshot.locations.length > 0 && (
                <div className={styles.wide}>
                  <h3>{t('ci_status.locations_title')}</h3>
                  <ul className={styles.facts}>
                    {snapshot.locations.map((location) => (
                      <li key={`${location.name}-${location.where}`}>
                        <strong>{location.name}</strong>
                        <span>{location.where}</span>
                        {location.when && <span className={styles.muted}>{location.when}</span>}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </Section>

          <Section title={t('ci_status.limits_title')}>
            <ul className={styles.limits}>
              {(['price', 'overlap', 'changes', 'runs', 'local', 'cadence'] as const).map((key) => (
                <li key={key}>{t(`ci_status.limits.${key}`)}</li>
              ))}
              {snapshot.notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          </Section>
        </>
      )}
    </div>
  );
}
