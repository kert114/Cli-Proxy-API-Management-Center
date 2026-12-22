import type { CiFlow, CiFlowRun, CiFlowStep, CiGate } from '@/services/api/ciStatus';
import { Section, Time } from './CiStatusParts';
import { useFormatters } from './useCiFormatters';
import styles from './CiStatusPage.module.scss';

function RunLine({ run }: { run: CiFlowRun }) {
  const { t, money, count, minutes } = useFormatters();
  return (
    <li data-off={run.off || undefined}>
      <strong>{run.scope}</strong>
      <span>
        {run.off && <em className={styles.flowOff}>{t('ci_status.flow.off')}</em>} {run.what}
        {run.size && (
          <span
            className={styles.flowSize}
            title={t('ci_status.flow.size_hint', { value: count(run.size.sample) })}
          >
            {minutes(run.size.minutes)} ·{' '}
            {t('ci_status.jobs_count', { value: count(Math.round(run.size.jobs)) })} ·{' '}
            {money(run.size.cost)}
          </span>
        )}
      </span>
    </li>
  );
}

function Gate({ gate }: { gate: CiGate }) {
  const { t } = useFormatters();
  const [main, ...others] = gate.groups;
  const checks = (names: string[]) =>
    names.length ? names.join(', ') : t('ci_status.flow.nothing_required');
  return (
    <>
      {main && <strong>{checks(main.checks)}</strong>}
      {others.map((group) => (
        <span key={group.repos.join()}>
          {group.repos.join(', ')}: {checks(group.checks)}
        </span>
      ))}
      <span data-tone={gate.tests.length ? undefined : 'warn'}>
        {gate.tests.length
          ? t('ci_status.flow.tests_required', { repos: gate.tests.join(', ') })
          : t('ci_status.flow.tests_optional')}
      </span>
    </>
  );
}

function Step({ step }: { step: CiFlowStep }) {
  const { t } = useFormatters();
  return (
    <li className={styles.flowStep} data-branch={step.branch || undefined}>
      <span className={styles.flowNumber} aria-hidden="true">
        {step.branch ? '+' : step.step}
      </span>
      <div className={styles.flowHead}>
        <h3>
          {step.name}
          {step.branch && <span className={styles.flowPill}>{t('ci_status.flow.optional')}</span>}
        </h3>
        <dl>
          <div>
            <dt>{t('ci_status.flow.when')}</dt>
            <dd>{step.when}</dd>
          </div>
          <div>
            <dt>{t('ci_status.flow.where')}</dt>
            <dd>{step.where}</dd>
          </div>
        </dl>
      </div>
      <div>
        <h4 className={styles.flowLabel}>{t('ci_status.flow.runs')}</h4>
        <ul className={styles.flowRuns}>
          {step.runs.map((run) => (
            <RunLine key={`${run.scope}|${run.what}`} run={run} />
          ))}
        </ul>
      </div>
      <div className={styles.flowStops}>
        <h4 className={styles.flowLabel}>{t('ci_status.flow.stops')}</h4>
        {step.gate && <Gate gate={step.gate} />}
        {step.stops && <span>{step.stops}</span>}
      </div>
    </li>
  );
}

/** One change, top to bottom: what runs at each step, where, how much and what can stop it. */
export function CodeFlow({ flow, now }: { flow?: CiFlow; now: number }) {
  const { t, count } = useFormatters();
  if (!flow) {
    return (
      <Section title={t('ci_status.flow.title')}>
        <p className={styles.muted}>{t('ci_status.flow.not_reported')}</p>
      </Section>
    );
  }
  return (
    <Section
      title={t('ci_status.flow.title')}
      hint={
        flow.rulesAt !== undefined && (
          <>
            {t('ci_status.flow.rules_read')} <Time ms={flow.rulesAt} now={now} />
          </>
        )
      }
    >
      {flow.changed.length > 0 && (
        <p className={styles.flowChanged}>
          {t('ci_status.flow.changed', {
            files: flow.changed.join(', '),
            date: flow.checked ?? '',
          })}
        </p>
      )}
      <ol className={styles.flow}>
        {flow.steps.map((step) => (
          <Step key={`${step.step}|${step.name}`} step={step} />
        ))}
      </ol>
      <p className={styles.note}>{t('ci_status.flow.size_note')}</p>
      {flow.extras.length > 0 && (
        <details className={styles.flowExtras}>
          <summary>{t('ci_status.flow.extras', { value: count(flow.extras.length) })}</summary>
          <ul>
            {flow.extras.map((item) => (
              <li key={item.name}>
                <strong>{item.name}</strong>
                <span>{item.when}</span>
                <span>{item.where}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </Section>
  );
}
