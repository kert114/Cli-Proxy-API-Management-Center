import type { ReactNode } from 'react';
import { Button } from '@/components/ui/Button';
import type { CiLocal, CiRunnerCost, CiSnapshot, CiWindow } from '@/services/api/ciStatus';
import { describeRunner, windowPair, type CiRange } from './ciStatusLogic';
import { Delta, Section } from './CiStatusParts';
import { useFormatters } from './useCiFormatters';
import styles from './CiStatusPage.module.scss';

const COST_LIMIT = 8;
const LIMIT_KEYS = ['price', 'overlap', 'changes', 'runs', 'local', 'cadence'] as const;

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

function RunnerName({ name }: { name: string }) {
  const { t } = useFormatters();
  const runner = describeRunner(name);
  if (runner.kind === 'unknown') return <code>{name}</code>;
  const base =
    runner.kind === 'blacksmith'
      ? t('ci_status.observed.runner_blacksmith', { cpu: runner.cpu, os: runner.os })
      : t('ci_status.observed.runner_github', { os: runner.os });
  return (
    <>
      <strong>{runner.arm ? t('ci_status.observed.runner_arm', { name: base }) : base}</strong>
      <code>{name}</code>
    </>
  );
}

function ObservedActivity({
  local,
  runners,
  previousRunners,
  range,
  previousLabel,
}: {
  local: CiLocal[];
  runners?: CiRunnerCost[];
  previousRunners?: CiRunnerCost[];
  range: CiRange;
  previousLabel: string;
}) {
  const { t, money, count, seconds } = useFormatters();
  const head = (first: string, last: string) => (
    <thead className={styles.srOnly}>
      <tr>
        <th scope="col">{first}</th>
        <th scope="col">{t('ci_status.observed.jobs')}</th>
        <th scope="col">{t('ci_status.observed.time')}</th>
        <th scope="col">{last}</th>
      </tr>
    </thead>
  );
  return (
    <Section title={t('ci_status.observed.title')} hint={t('ci_status.observed.hint')}>
      <div className={styles.observed}>
        <div>
          <h3>{t('ci_status.observed.local')}</h3>
          {local.length ? (
            <table className={styles.activity}>
              {head(t('ci_status.observed.machine'), t('ci_status.observed.non_pass'))}
              <tbody>
                {local.map((host) => (
                  <tr key={host.host}>
                    <th scope="row">
                      <strong>{host.host}</strong>
                    </th>
                    <td>{t('ci_status.jobs_count', { value: count(host.jobs) })}</td>
                    <td>{seconds(host.seconds)}</td>
                    <td title={t('ci_status.non_pass_hint')}>
                      {t('ci_status.non_pass_count', { value: count(host.failed) })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className={styles.muted}>{t('ci_status.no_local')}</p>
          )}
          <p className={styles.note}>{t('ci_status.non_pass_hint')}</p>
        </div>
        <div>
          <h3>{t(`ci_status.observed.runners_${range}`)}</h3>
          {runners?.length ? (
            <table className={styles.activity}>
              {head(t('ci_status.observed.runner'), t('ci_status.observed.cost'))}
              <tbody>
                {runners.map((runner) => (
                  <tr key={runner.name}>
                    <th scope="row">
                      <RunnerName name={runner.name} />
                    </th>
                    <td>{t('ci_status.jobs_count', { value: count(runner.jobs) })}</td>
                    <td>{seconds(runner.minutes == null ? null : runner.minutes * 60)}</td>
                    <td>
                      <strong>{money(runner.cost)}</strong>
                      <Delta
                        current={runner.cost}
                        previous={previousRunners?.find((item) => item.name === runner.name)?.cost}
                        format={money}
                        label={previousLabel}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className={styles.muted}>{t('ci_status.no_runners')}</p>
          )}
        </div>
      </div>
    </Section>
  );
}

/** Everything needed to look into a cost change, folded away until someone asks. */
export function CostDetails({
  snapshot,
  range,
  onRangeChange,
}: {
  snapshot: CiSnapshot;
  range: CiRange;
  onRangeChange: (range: CiRange) => void;
}) {
  const { t, count } = useFormatters();
  const { current, previous } = windowPair(snapshot, range);
  const previousLabel = t(`ci_status.vs_previous_${range}`);
  const changes = new Map(current?.repos.map((repo) => [repo.name, repo.changes]));
  return (
    <details className={styles.details}>
      <summary>
        {t('ci_status.details_title')}
        <span className={styles.muted}>{t('ci_status.details_hint')}</span>
      </summary>
      <div className={styles.detailsBody}>
        <Section title={t(`ci_status.window_${range}`)} hint={t('ci_status.costs_hint')}>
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
          {current ? (
            <SummaryTiles current={current} previous={previous} previousLabel={previousLabel} />
          ) : (
            <p className={styles.muted}>{t('ci_status.window_missing')}</p>
          )}
        </Section>
        <div className={styles.grid}>
          <Section title={t('ci_status.repos_title')} hint={t('ci_status.changes_hint')}>
            <CostList
              rows={current?.repos ?? []}
              previous={new Map(previous?.repos.map((repo) => [repo.name, repo.cost]))}
              previousLabel={previousLabel}
              extra={(name) =>
                ` · ${t('ci_status.changes_count', { value: count(changes.get(name)) })}`
              }
            />
          </Section>
          <Section title={t('ci_status.workflows_title')}>
            <CostList
              rows={current?.workflows ?? []}
              previous={new Map(previous?.workflows.map((item) => [item.name, item.cost]))}
              previousLabel={previousLabel}
            />
          </Section>
        </div>
        <ObservedActivity
          local={snapshot.local}
          runners={current?.runners}
          previousRunners={previous?.runners}
          range={range}
          previousLabel={previousLabel}
        />
        <Section title={t('ci_status.limits_title')}>
          <ul className={styles.limits}>
            {LIMIT_KEYS.map((key) => (
              <li key={key}>{t(`ci_status.limits.${key}`)}</li>
            ))}
            {snapshot.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </Section>
      </div>
    </details>
  );
}
