import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Button } from '@/components/ui/Button';
import type { SpendTrend } from '@/services/api/ciStatus';
import { Section } from './CiStatusParts';
import {
  roundDollars,
  roundSplit,
  spendAxisTop,
  spendDigits,
  spendHeadline,
  spendSeries,
  tooltipLeft,
  type SpendHeadline,
  type SpendMetric,
  type SpendPeriod,
  type SpendPoint,
  type SpendWindow,
} from './spendTrendLogic';
import { useFormatters } from './useCiFormatters';
import styles from './CiStatusPage.module.scss';

const METRICS: SpendMetric[] = ['per_pr', 'total'];
const PERIODS: SpendPeriod[] = ['day', 'week', 'month'];
const LINES = { per_pr: ['burden', 'direct'], total: ['total', 'overhead'] } as const;
/** Minimum vertical distance, in percent of the plot, between the two end labels. */
const LABEL_GAP = 14;

const repoLabel = (name: string) => {
  const short = name.replace(/^ai-brain-/, '');
  return short.charAt(0).toUpperCase() + short.slice(1);
};

function useSpendFormatters() {
  const { t, locale } = useFormatters();
  const utc = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' });
  const day = utc({ day: 'numeric', month: 'short' });
  const month = utc({ month: 'short', year: 'numeric' });
  const at = (date: string) => Date.parse(`${date}T00:00:00Z`);
  const dollars = (value: number, signed = false, fixed?: 0 | 2) => {
    const digits = fixed ?? (Math.abs(value) >= 10 || Number.isInteger(value) ? 0 : 2);
    const text = new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(Math.abs(value));
    return `${value < 0 ? '−' : signed && value > 0 ? '+' : ''}${text}`;
  };
  const range = (window: SpendWindow) =>
    window.start === window.end
      ? day.format(at(window.start))
      : `${day.format(at(window.start))} – ${day.format(at(window.end))}`;
  const tick = (window: SpendWindow, period: SpendPeriod) =>
    period === 'month'
      ? month.format(at(window.start))
      : day.format(at(period === 'week' ? window.start : window.end));
  const label = (window: SpendWindow, period: SpendPeriod) =>
    period === 'month' ? month.format(at(window.start)) : range(window);
  return { t, dollars, range, tick, label };
}

function Headline({ headline, period }: { headline: SpendHeadline | null; period: SpendPeriod }) {
  const { t, dollars, label } = useSpendFormatters();
  if (!headline) return <span className={styles.muted}>{t('ci_status.spend.no_history')}</span>;
  const { delta, percent, split } = headline;
  const rounded = delta !== null && split ? roundSplit(delta, split) : null;
  const percentText =
    percent !== null ? ` (${percent > 0 ? '+' : percent < 0 ? '−' : ''}${Math.abs(percent)}%)` : '';
  // Format the already-rounded amount with fixed digits so the formatter never rounds again.
  const digits = delta === null ? 0 : spendDigits(delta);
  const change =
    delta === null
      ? t('ci_status.not_reported')
      : `${dollars(rounded?.delta ?? roundDollars(delta, digits), true, digits)}${percentText}`;
  // A term that rounds to $0 is left out; the remaining terms still sum to the shown change.
  const terms = rounded
    ? (['prs', 'per_pr', 'overhead'] as const)
        .map((key) => [key, rounded[key === 'per_pr' ? 'perPr' : key]] as const)
        .filter(([, value]) => value !== 0)
        .map(([key, value]) =>
          t(`ci_status.spend.split.${key}_${value > 0 ? 'up' : 'down'}`, {
            value: dollars(value, true, rounded.digits),
          })
        )
    : null;
  return (
    <>
      {t('ci_status.spend.metric_total')} <strong>{change}</strong>
      {headline.gap
        ? `: ${t(headline.gap === 'missing' ? 'ci_status.spend.incomplete' : 'ci_status.spend.no_split')}`
        : terms?.length
          ? ': '
          : null}
      {terms?.map((term, index) => (
        <span key={term}>
          {index > 0 && ' · '}
          <span className={styles.spendTerm}>{term}</span>
        </span>
      ))}{' '}
      <span className={styles.muted}>
        {t('ci_status.spend.compared', {
          current: label(headline.current, period),
          previous: label(headline.previous, period),
        })}
      </span>
    </>
  );
}

function linePaths(points: SpendPoint[], pick: (point: SpendPoint) => number | null, top: number) {
  const x = (index: number) => (points.length > 1 ? (index / (points.length - 1)) * 100 : 50);
  const y = (value: number) => 100 - (value / top) * 100;
  let solid = '';
  let dashed = '';
  points.forEach((point, index) => {
    const value = pick(point);
    if (value === null) return;
    const previous = index > 0 ? pick(points[index - 1]) : null;
    const next = index < points.length - 1 ? pick(points[index + 1]) : null;
    if (previous !== null) {
      const segment = `M${x(index - 1)} ${y(previous)}L${x(index)} ${y(value)}`;
      if (point.partial || points[index - 1].partial) dashed += segment;
      else solid += segment;
    } else if (next === null) {
      // An isolated point has no neighbour to join; a zero-length round-capped line marks it.
      const dot = `M${x(index)} ${y(value)}l0 0`;
      if (point.partial) dashed += dot;
      else solid += dot;
    }
  });
  return { solid, dashed };
}

function SpendChart({
  name,
  points,
  metric,
  period,
}: {
  name: string;
  points: SpendPoint[];
  metric: SpendMetric;
  period: SpendPeriod;
}) {
  const { t, dollars, tick, label } = useSpendFormatters();
  const [active, setActive] = useState<number | null>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const [upperKey, lowerKey] = LINES[metric];
  const peak = Math.max(0, ...points.map((point) => Math.max(point.upper ?? 0, point.lower ?? 0)));
  const intervals = spendAxisTop(peak, 4) < spendAxisTop(peak, 3) ? 4 : 3;
  const top = spendAxisTop(peak, intervals);
  const x = (index: number) => (points.length > 1 ? (index / (points.length - 1)) * 100 : 50);
  const y = (value: number) => 100 - (value / top) * 100;
  const lines = [
    { key: upperKey, pick: (point: SpendPoint) => point.upper },
    { key: lowerKey, pick: (point: SpendPoint) => point.lower },
  ];
  const ends = lines.map(({ pick }) => {
    const last = [...points].reverse().find((point) => pick(point) !== null);
    return last ? y(pick(last)!) : null;
  });
  if (ends[0] !== null && ends[1] !== null && ends[1] - ends[0] < LABEL_GAP) {
    const middle = Math.min(100 - LABEL_GAP / 2, Math.max(LABEL_GAP / 2, (ends[0] + ends[1]) / 2));
    ends[0] = middle - LABEL_GAP / 2;
    ends[1] = middle + LABEL_GAP / 2;
  }
  const xTicks = [...new Set([0, Math.floor((points.length - 1) / 2), points.length - 1])].filter(
    (index) => index >= 0
  );
  const point = active === null ? undefined : points[active];
  const move = (next: number) => setActive(Math.max(0, Math.min(points.length - 1, next)));
  const onKeyDown = (event: KeyboardEvent) => {
    const keys: Record<string, number> = {
      ArrowLeft: (active ?? points.length) - 1,
      ArrowRight: (active ?? -1) + 1,
      Home: 0,
      End: points.length - 1,
    };
    if (!(event.key in keys)) return;
    event.preventDefault();
    move(keys[event.key]);
  };
  const onPointer = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width > 0)
      move(Math.round(((event.clientX - box.left) / box.width) * (points.length - 1)));
  };
  // Place the tooltip by measured space so it never leaves the plot, whatever the point count.
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const tooltip = tooltipRef.current;
    if (active === null || !canvas || !tooltip) return;
    const width = canvas.clientWidth;
    tooltip.style.left = `${tooltipLeft((x(active) / 100) * width, width, tooltip.offsetWidth)}px`;
  });
  const value = (amount: number | null) =>
    amount === null ? t('ci_status.not_reported') : dollars(amount, false, 2);

  return (
    <figure className={styles.spendChart}>
      <div className={styles.spendPlot}>
        <div className={styles.spendYAxis} aria-hidden="true">
          {Array.from({ length: intervals + 1 }, (_, index) => (top / intervals) * index).map(
            (amount) => (
              <span key={amount} style={{ top: `${y(amount)}%` }}>
                {dollars(amount)}
              </span>
            )
          )}
        </div>
        <div
          ref={canvasRef}
          className={styles.spendCanvas}
          tabIndex={0}
          role="group"
          aria-label={t('ci_status.spend.chart_label', {
            repo: repoLabel(name),
            metric: t(`ci_status.spend.metric_${metric}`),
            period: t(`ci_status.spend.period_${period}`),
          })}
          onKeyDown={onKeyDown}
          onFocus={() => setActive((current) => current ?? points.length - 1)}
          onBlur={() => setActive(null)}
          onPointerMove={onPointer}
          onPointerDown={onPointer}
          onPointerLeave={() => setActive(null)}
        >
          {Array.from({ length: intervals + 1 }, (_, index) => (
            <span
              key={index}
              className={styles.spendGridline}
              data-base={index === intervals || undefined}
              style={{ top: `${(index / intervals) * 100}%` }}
              aria-hidden="true"
            />
          ))}
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            {lines.map(({ key, pick }) => {
              const paths = linePaths(points, pick, top);
              return (
                <g key={key} data-line={key}>
                  <path d={paths.solid} />
                  <path d={paths.dashed} strokeDasharray="4 4" />
                </g>
              );
            })}
          </svg>
          {lines.map(({ key, pick }) =>
            points.map((partial, index) =>
              partial.partial && pick(partial) !== null ? (
                <span
                  key={`${key}-${index}`}
                  className={styles.spendPartial}
                  data-line={key}
                  style={{ left: `${x(index)}%`, top: `${y(pick(partial)!)}%` }}
                  aria-hidden="true"
                />
              ) : null
            )
          )}
          {point && (
            <>
              <span
                className={styles.spendGuide}
                style={{ left: `${x(active!)}%` }}
                aria-hidden="true"
              />
              {lines.map(({ key, pick }) =>
                pick(point) === null ? null : (
                  <span
                    key={key}
                    className={styles.spendDot}
                    data-line={key}
                    style={{ left: `${x(active!)}%`, top: `${y(pick(point)!)}%` }}
                    aria-hidden="true"
                  />
                )
              )}
              <div ref={tooltipRef} className={styles.spendTooltip} role="status">
                <strong>
                  {metric === 'per_pr' && period === 'day'
                    ? t('ci_status.spend.trailing', { range: label(point, period) })
                    : label(point, period)}
                </strong>
                {lines.map(({ key, pick }) => (
                  <span key={key} className={styles.spendTooltipRow}>
                    <span className={styles.spendSwatch} data-line={key} aria-hidden="true" />
                    {t(`ci_status.spend.line.${key}`)}
                    <b>{value(pick(point))}</b>
                  </span>
                ))}
                <span className={styles.spendTooltipRow}>
                  {t('ci_status.spend.product_prs')}
                  <b>{point.prs ?? t('ci_status.not_reported')}</b>
                </span>
                {(point.gap || point.partial) && (
                  // One short note line keeps the tooltip inside the plot's height.
                  <em>
                    {[
                      point.gap && t(`ci_status.spend.gap_${point.gap}`),
                      point.partial && t('ci_status.spend.partial'),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </em>
                )}
              </div>
            </>
          )}
        </div>
        <div className={styles.spendLabels} aria-hidden="true">
          {lines.map(({ key }, index) =>
            ends[index] === null ? null : (
              <span key={key} data-line={key} style={{ top: `${ends[index]}%` }}>
                {t(`ci_status.spend.line.${key}`)}
              </span>
            )
          )}
        </div>
      </div>
      <div className={styles.spendXAxis} aria-hidden="true">
        {xTicks.map((index) => (
          <span
            key={index}
            style={{ left: `${x(index)}%` }}
            data-edge={index === 0 ? 'start' : index === points.length - 1 ? 'end' : undefined}
          >
            {tick(points[index], period)}
          </span>
        ))}
      </div>
    </figure>
  );
}

export function SpendTrendPanel({ trend }: { trend?: SpendTrend }) {
  const { t } = useFormatters();
  const [metric, setMetric] = useState<SpendMetric>('per_pr');
  const [period, setPeriod] = useState<SpendPeriod>('week');
  const charts = trend?.repos.map((repo) => {
    const points = spendSeries(trend, repo.days, metric, period);
    // The first six trailing windows precede the feed. Keep gaps within the history.
    return { repo, points: points.filter((point) => point.start >= trend.start) };
  });
  const missing = charts?.some(({ points }) =>
    points.some((point) => point.gap === 'missing' && point.upper !== null)
  );
  const toggle = <T extends string>(
    name: 'metric' | 'period',
    values: T[],
    current: T,
    set: (value: T) => void
  ) => (
    <div className={styles.toggle} role="group" aria-label={t(`ci_status.spend.${name}`)}>
      {values.map((value) => (
        <Button
          key={value}
          size="sm"
          variant={current === value ? 'secondary' : 'ghost'}
          aria-pressed={current === value}
          onClick={() => set(value)}
        >
          {t(`ci_status.spend.${name}_${value}`)}
        </Button>
      ))}
    </div>
  );

  return (
    <Section
      title={t('ci_status.spend.title')}
      hint={
        charts?.some(({ points }) =>
          points.some((p) => p.partial && (p.upper !== null || p.lower !== null))
        )
          ? t('ci_status.spend.hint')
          : undefined
      }
    >
      {trend ? (
        <>
          <div className={`${styles.controls} ${styles.spendControls}`}>
            {toggle('metric', METRICS, metric, setMetric)}
            {toggle('period', PERIODS, period, setPeriod)}
            <span className={styles.spendAxisTitle}>
              {t(`ci_status.spend.axis_${metric}`)}
              {metric === 'per_pr' && period === 'day' && ' · ' + t('ci_status.spend.rolling')}
              {metric === 'per_pr' && ' · ' + t('ci_status.spend.minimum')}
              {missing && ' · ' + t('ci_status.spend.coverage')}
            </span>
          </div>
          <div className={styles.spendRepos}>
            {charts?.map(({ repo, points }) => {
              const drawable = points.some((p) => p.upper !== null || p.lower !== null);
              return (
                <div key={repo.name} className={styles.spendRepo}>
                  <p className={styles.spendHeadline}>
                    <span className={styles.spendRepoName}>{repoLabel(repo.name)}</span>{' '}
                    <Headline headline={spendHeadline(trend, repo.days, period)} period={period} />
                  </p>
                  {drawable ? (
                    <SpendChart name={repo.name} points={points} metric={metric} period={period} />
                  ) : (
                    <p className={`${styles.spendHeadline} ${styles.muted}`}>
                      {t(
                        points.length
                          ? points.every((p) => p.gap === 'few_prs')
                            ? 'ci_status.spend.gap_few_prs'
                            : 'ci_status.spend.incomplete'
                          : 'ci_status.spend.no_points'
                      )}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
          <p className={styles.spendFootnote}>{t('ci_status.spend.footnote')}</p>
        </>
      ) : (
        <p className={styles.muted}>{t('ci_status.spend.not_reported')}</p>
      )}
    </Section>
  );
}
