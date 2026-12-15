import type { ReactNode } from 'react';
import { compareValues } from './ciStatusLogic';
import { useFormatters } from './useCiFormatters';
import styles from './CiStatusPage.module.scss';

export type Tone = 'good' | 'bad' | 'neutral';

export function Time({ ms, now }: { ms?: number; now: number }) {
  const { absolute, relative, missing } = useFormatters();
  if (ms === undefined) return <span>{missing}</span>;
  return (
    <time dateTime={new Date(ms).toISOString()} title={absolute(ms)}>
      {relative(ms, now)}
    </time>
  );
}

export function Delta({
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

export function Section({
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
