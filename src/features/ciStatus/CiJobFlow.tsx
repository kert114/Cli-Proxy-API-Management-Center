import type { CiLocation, CiLocal, CiRunnerCost } from '@/services/api/ciStatus';
import {
  describeRunner,
  type CiRange,
  type CiRouteStage,
  type groupLocations,
} from './ciStatusLogic';
import { Delta, Section } from './CiStatusParts';
import { useFormatters } from './useCiFormatters';
import styles from './CiStatusPage.module.scss';

type FlowStep = Exclude<CiRouteStage, 'coverage'>;

/** Typical route: main steps in order, with optional branches hanging off a step. */
const MAIN_STEPS = [
  { step: 'local', branch: undefined },
  { step: 'pr', branch: 'full' },
  { step: 'release', branch: undefined },
] as const satisfies readonly { step: FlowStep; branch?: FlowStep }[];

const STEP_JOBS: Record<FlowStep, readonly string[]> = {
  local: ['checks', 'affected', 'heavy'],
  pr: ['unit', 'static'],
  full: ['postgres', 'browser'],
  release: ['upload', 'processed', 'ask', 'open_source', 'cleanup'],
  manual: ['sign_in', 'pages'],
};

/** Steps whose jobs run one after another; shown as an ordered sequence. */
const SEQUENCE_STEPS: ReadonlySet<FlowStep> = new Set(['release']);

/** GitHub labels that start a step, shown verbatim. */
const STEP_LABELS: Partial<Record<FlowStep, string>> = { full: 'full-ci' };

function RouteDetails({ items, reported }: { items: CiLocation[]; reported: boolean }) {
  const { t, count } = useFormatters();
  if (!items.length) {
    return reported ? <p className={styles.stepEmpty}>{t('ci_status.flow.no_exact')}</p> : null;
  }
  return (
    <details className={styles.routeDetails}>
      <summary>{t('ci_status.flow.exact', { value: count(items.length) })}</summary>
      <RouteList items={items} />
    </details>
  );
}

function RouteList({ items }: { items: CiLocation[] }) {
  const { t } = useFormatters();
  return (
    <dl className={styles.routes}>
      {items.map((item) => (
        <div key={`${item.name}|${item.where}|${item.when}`}>
          <dt>{item.name}</dt>
          <dd>{item.where}</dd>
          {item.when && (
            <dd className={styles.muted}>
              <span className={styles.srOnly}>{t('ci_status.flow.when')}: </span>
              {item.when}
            </dd>
          )}
        </div>
      ))}
    </dl>
  );
}

function StepCard({
  step,
  index,
  items,
  reported,
}: {
  step: FlowStep;
  index?: number;
  items: CiLocation[];
  reported: boolean;
}) {
  const { t } = useFormatters();
  const branch = index === undefined;
  const label = STEP_LABELS[step];
  const jobs = STEP_JOBS[step].map((job) => (
    <li key={job} className={styles.chip}>
      {t(`ci_status.flow.jobs.${job}`)}
    </li>
  ));
  return (
    <div className={styles.stepCard} data-kind={branch ? step : 'main'}>
      <div className={styles.stepHead}>
        <span className={styles.stepNumber} aria-hidden="true">
          {branch ? '+' : index}
        </span>
        <h3>
          {step === 'full' && (
            <span className={styles.srOnly}>{t('ci_status.flow.branch_of_pr')}: </span>
          )}
          {t(`ci_status.flow.steps.${step}.title`)}
        </h3>
        {branch && (
          <span className={styles.stepPill}>{t(`ci_status.flow.steps.${step}.pill`)}</span>
        )}
      </div>
      <p className={styles.stepTrigger}>{t(`ci_status.flow.steps.${step}.trigger`)}</p>
      <dl className={styles.stepFacts}>
        <div>
          <dt>{t('ci_status.flow.runs')}</dt>
          <dd>
            {SEQUENCE_STEPS.has(step) ? (
              <ol className={styles.chips} data-sequence="true">
                {jobs}
              </ol>
            ) : (
              <ul className={styles.chips}>{jobs}</ul>
            )}
          </dd>
        </div>
        {label && (
          <div>
            <dt>{t('ci_status.flow.label')}</dt>
            <dd>
              <code className={styles.chip}>{label}</code>
            </dd>
          </div>
        )}
        <div>
          <dt>{t('ci_status.flow.where')}</dt>
          <dd>{t(`ci_status.flow.steps.${step}.where`)}</dd>
        </div>
      </dl>
      <RouteDetails items={items} reported={reported} />
    </div>
  );
}

export function JobFlow({ routing }: { routing: ReturnType<typeof groupLocations> }) {
  const { t, count } = useFormatters();
  const { reported, groups } = routing;
  return (
    <Section title={t('ci_status.flow.title')} hint={t('ci_status.flow.hint')}>
      <ol className={styles.flow}>
        {MAIN_STEPS.map(({ step, branch }, index) => (
          <li key={step} className={styles.step} data-step={step}>
            <StepCard step={step} index={index + 1} items={groups[step]} reported={reported} />
            {branch && (
              <div className={styles.branch} data-kind={branch}>
                <StepCard step={branch} items={groups[branch]} reported={reported} />
                <p className={styles.branchNote}>{t('ci_status.flow.branch_note')}</p>
              </div>
            )}
          </li>
        ))}
      </ol>
      <div className={styles.flowAside} data-step="manual">
        <StepCard step="manual" items={groups.manual} reported={reported} />
      </div>
      {!reported && <p className={styles.flowNote}>{t('ci_status.flow.not_reported')}</p>}
      {groups.other.length > 0 && (
        <details className={styles.routeDetails}>
          <summary>{t('ci_status.flow.other', { value: count(groups.other.length) })}</summary>
          <RouteList items={groups.other} />
        </details>
      )}
    </Section>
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

export function ObservedActivity({
  local,
  runners,
  previousRunners,
  coverage,
  range,
  previousLabel,
}: {
  local: CiLocal[];
  runners?: CiRunnerCost[];
  previousRunners?: CiRunnerCost[];
  coverage: CiLocation[];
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
          {coverage.map((item) => (
            <p key={`${item.name}|${item.where}|${item.when}`} className={styles.note}>
              <strong>{item.name}:</strong> {item.where}
              {item.when && ` · ${item.when}`}
            </p>
          ))}
        </div>
      </div>
    </Section>
  );
}
