import type { CiFlow, CiFlowRun, CiFlowStep, CiGate } from '@/services/api/ciStatus';
import { Section, Time } from './CiStatusParts';
import { useFormatters } from './useCiFormatters';
import styles from './CiStatusPage.module.scss';

function RunLine({ run, now }: { run: CiFlowRun; now: number }) {
  const { t, money, count, minutes } = useFormatters();
  const { size } = run;
  return (
    <li data-state={run.state} data-warn={run.warn || undefined}>
      <strong>{run.scope}</strong>
      <span>
        {run.state && (
          <em className={styles.flowState}>
            {t(run.state === 'off' ? 'ci_status.flow.off' : 'ci_status.flow.not_checked')}
          </em>
        )}{' '}
        {run.what}
        {run.offIn.length > 0 && (
          <span className={styles.flowPartial}>
            {t('ci_status.flow.off_in', { repos: run.offIn.join(', ') })}
          </span>
        )}
        {run.unknownIn.length > 0 && (
          <span className={styles.flowPartial}>
            {t('ci_status.flow.not_checked_in', { repos: run.unknownIn.join(', ') })}
          </span>
        )}
        {run.last !== undefined && (
          <span className={styles.flowSize}>
            {t('ci_status.flow.last_moved')} <Time ms={run.last} now={now} />
          </span>
        )}
        {size && (
          <span className={styles.flowSize}>
            {size.label && `${size.label}: `}
            {minutes(size.minutes)} ·{' '}
            {t('ci_status.jobs_count', { value: count(Math.round(size.jobs)) })} ·{' '}
            {money(size.cost)}
            <span className={styles.muted}>
              {' · '}
              {t('ci_status.flow.sample', { value: count(size.sample) })}
            </span>
          </span>
        )}
      </span>
    </li>
  );
}

function Gate({ gate }: { gate: CiGate | null }) {
  const { t } = useFormatters();
  if (!gate) return <span data-tone="warn">{t('ci_status.flow.rules_unavailable')}</span>;
  const [main, ...others] = gate.groups;
  const rule = (value: string | null) => value ?? t('ci_status.flow.nothing_required');
  return (
    <>
      <strong>{rule(main.rule)}</strong>
      {others.map((group) => (
        <span key={group.repos.join()}>
          {group.repos.join(', ')}: {rule(group.rule)}
        </span>
      ))}
      {gate.tests && (
        <span data-tone={gate.tests.length ? undefined : 'warn'}>
          {gate.tests.length
            ? t('ci_status.flow.tests_required', { repos: gate.tests.join(', ') })
            : t('ci_status.flow.tests_optional')}
        </span>
      )}
    </>
  );
}

function Runs({ step, now, compact }: { step: CiFlowStep; now: number; compact: boolean }) {
  const { t, count } = useFormatters();
  const list = (
    <ul className={styles.flowRuns}>
      {step.runs.map((run) => (
        <RunLine key={`${run.scope}|${run.what}`} run={run} now={now} />
      ))}
    </ul>
  );
  if (!compact) {
    return (
      <div>
        <h4 className={styles.flowLabel}>{t('ci_status.flow.runs')}</h4>
        {list}
      </div>
    );
  }
  // Phones start folded, except where something is off or behaves unexpectedly.
  const open = step.runs.some(
    (run) => run.warn || run.state || run.offIn.length > 0 || run.unknownIn.length > 0
  );
  const label = `${t('ci_status.flow.runs')} (${count(step.runs.length)})`;
  return (
    <details className={styles.flowFold} open={open}>
      <summary aria-label={`${label}: ${step.name}`}>{label}</summary>
      {list}
    </details>
  );
}

function Step({ step, now, compact }: { step: CiFlowStep; now: number; compact: boolean }) {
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
      <Runs step={step} now={now} compact={compact} />
      <div className={styles.flowStops}>
        <h4 className={styles.flowLabel}>{t('ci_status.flow.stops')}</h4>
        {step.gate !== undefined && <Gate gate={step.gate} />}
        {step.stops && <span>{step.stops}</span>}
      </div>
    </li>
  );
}

/** One change, top to bottom: what runs at each step, where, how much and what can stop it. */
export function CodeFlow({
  flow,
  now,
  compact = false,
}: {
  flow?: CiFlow;
  now: number;
  compact?: boolean;
}) {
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
        flow.readAt !== undefined && (
          <>
            {t('ci_status.flow.read')} <Time ms={flow.readAt} now={now} />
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
      {flow.unread.length > 0 && (
        <p className={styles.flowChanged}>
          {t('ci_status.flow.unread', { value: count(flow.unread.length) })}
        </p>
      )}
      <ol className={styles.flow}>
        {flow.steps.map((step) => (
          <Step key={`${step.step}|${step.name}`} step={step} now={now} compact={compact} />
        ))}
      </ol>
      {flow.steps.some((step) => step.runs.some((run) => run.size)) && (
        <p className={styles.note}>{t('ci_status.flow.size_note')}</p>
      )}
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
