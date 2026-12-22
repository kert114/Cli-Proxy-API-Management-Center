import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconExternalLink, IconRefreshCw } from '@/components/ui/icons';
import pageStyles from '@/features/dashboard/WorkDashboard.module.scss';
import type { CiRun, CiSnapshot } from '@/services/api/ciStatus';
import {
  ciAttention,
  ciHeadline,
  defaultRunFilter,
  filterRuns,
  isCiStale,
  isRunActive,
  isRunFailed,
  type CiHeadline,
  type CiRange,
  type CiRunFilter,
} from './ciStatusLogic';
import { CostDetails } from './CiCostDetails';
import { CodeFlow } from './CiCodeFlow';
import { Section, Time, type Tone } from './CiStatusParts';
import { SpendTrendPanel } from './SpendTrendPanel';
import { useFormatters } from './useCiFormatters';
import styles from './CiStatusPage.module.scss';

const RUN_PAGE = 6;
const RUN_FILTERS = ['failed', 'active', 'latest'] as const;
const HEADLINE_TONES: Record<CiHeadline['kind'], string> = {
  failing: 'failed',
  tests_off: 'active',
  tests_off_some: 'active',
  // A sampled pass is history, not proof about the newest commit, so it is not green.
  passing: 'partial',
  unknown: 'partial',
};

export interface CiStatusViewProps {
  snapshot?: CiSnapshot;
  now: number;
  range: CiRange;
  onRangeChange: (range: CiRange) => void;
  error?: string;
  loading?: boolean;
  compact?: boolean;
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

function StatusCard({
  snapshot,
  now,
  error,
}: {
  snapshot: CiSnapshot;
  now: number;
  error?: string;
}) {
  const { t, count, relative } = useFormatters();
  const attention = ciAttention(snapshot.runs, snapshot.incomplete);
  const stale = isCiStale(snapshot.generatedAt, now);
  const reliable = !stale && error === undefined && !snapshot.incomplete;
  // Switches can be older than the snapshot when only their own refresh failed.
  const { flow } = snapshot;
  const current = flow?.readAt !== undefined && !isCiStale(flow.readAt, now);
  const headline = ciHeadline(snapshot.runs, current ? flow : undefined, reliable);
  const sampled = [...new Set(snapshot.runs.map((run) => run.repo))].sort().join(', ');
  const unavailable = attention.tone === 'unavailable';
  const counts =
    attention.failed || attention.active
      ? [
          attention.failed ? t('ci_status.attention.failed', { count: attention.failed }) : '',
          attention.active ? t('ci_status.attention.active', { count: attention.active }) : '',
        ]
          .filter(Boolean)
          .join(' · ')
      : t(`ci_status.attention.${attention.tone}`);
  const tone = unavailable ? 'unavailable' : HEADLINE_TONES[headline.kind];
  const title = !snapshot.runs.length && headline.kind === 'unknown' ? 'no_runs' : headline.kind;
  return (
    <section className={styles.status} data-tone={tone} role="status">
      <div className={styles.statusMain}>
        <span className={styles.dot} aria-hidden="true" />
        <div>
          <h2>
            {unavailable
              ? counts
              : t(`ci_status.headline.${title}`, {
                  repos: 'repos' in headline ? headline.repos.join(', ') : '',
                  value: 'total' in headline ? count(headline.total) : '',
                })}
          </h2>
          <p>
            {snapshot.runs.length > 0 && `${counts}. `}
            {unavailable
              ? t('ci_status.attention.unavailable_detail')
              : t('ci_status.attention.sample', { count: snapshot.runs.length })}
            {sampled && ` (${sampled})`}
            {!reliable && current && headline.kind.startsWith('tests_off') && (
              <>
                {'. '}
                {t('ci_status.flow.read')} <Time ms={flow?.readAt} now={now} />
              </>
            )}
          </p>
        </div>
      </div>
      {(stale || error !== undefined || attention.partial || snapshot.errors.length > 0) && (
        <ul className={styles.alerts}>
          {stale && (
            <li data-tone="warn">
              <strong>{t('ci_status.stale')}</strong>{' '}
              {t('ci_status.stale_detail', { age: relative(snapshot.generatedAt, now) })}
            </li>
          )}
          {error !== undefined && (
            <li data-tone="bad">{t('ci_status.refresh_failed', { message: error })}</li>
          )}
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
  );
}

export function CiStatusView({
  snapshot,
  now,
  range,
  onRangeChange,
  error,
  loading = false,
  compact,
  onRefresh,
}: CiStatusViewProps) {
  const { t, absolute } = useFormatters();
  const failed = error !== undefined;
  const message = error || t('ci_status.unknown_error');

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
        {onRefresh && (
          <div className={styles.controls}>
            <Button variant="secondary" size="sm" onClick={onRefresh} loading={loading}>
              {!loading && <IconRefreshCw size={14} aria-hidden="true" />} {t('common.refresh')}
            </Button>
          </div>
        )}
      </header>

      {snapshot ? (
        <>
          <StatusCard snapshot={snapshot} now={now} error={failed ? message : undefined} />
          <CodeFlow flow={snapshot.flow} now={now} compact={compact} />
          <Section title={t('ci_status.runs_title')} hint={t('ci_status.runs_hint')}>
            <RunPanel runs={snapshot.runs} now={now} />
          </Section>
          <SpendTrendPanel trend={snapshot.spendTrend} />
          <CostDetails snapshot={snapshot} range={range} onRangeChange={onRangeChange} />
        </>
      ) : (
        <div role="status">
          <EmptyState
            title={failed ? t('ci_status.unavailable') : t('common.loading')}
            description={failed ? t('ci_status.error', { message }) : undefined}
          />
        </div>
      )}
    </div>
  );
}
