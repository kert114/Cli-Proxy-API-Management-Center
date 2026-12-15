import { useTranslation } from 'react-i18next';
import { Card } from '@/components/ui/Card';
import { Meter } from '@/features/dashboard/components/Meter';
import type { MeterTone } from '@/features/dashboard/utils';
import {
  AGENT_STATES,
  type ActivityHost,
  type ActivityJob,
  type ActivityMetric,
} from '@/services/api/agentActivity';
import { formatRelativeInstant } from '@/utils/quota/relativeTime';
import { formatElapsed } from './formatElapsed';
import styles from './AgentActivityPage.module.scss';

const METRICS = ['cpu', 'memory', 'swap', 'disk'] as const;
const GIB = 1024 ** 3;

function MetricRow({
  metric,
  usage,
  detail,
  critical,
}: {
  metric: (typeof METRICS)[number];
  usage: ActivityMetric;
  detail?: string;
  critical: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { percent, cores, usedBytes, totalBytes, reason } = usage;
  const label = t(`agent_activity.metrics.${metric}`);
  const decimal = (value: number) =>
    value.toLocaleString(i18n.language, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const amount =
    cores !== undefined
      ? t('agent_activity.cores', { count: cores })
      : usedBytes !== undefined && totalBytes !== undefined
        ? t('agent_activity.capacity', {
            used: decimal(usedBytes / GIB),
            total: decimal(totalBytes / GIB),
          })
        : undefined;
  const tone: MeterTone =
    critical || (percent ?? 0) > 90 ? 'critical' : (percent ?? 0) >= 70 ? 'warning' : 'good';

  return (
    <div className={styles.metric}>
      <dt>{label}</dt>
      <dd>
        {percent === undefined ? (
          <span className={styles.detail}>
            {reason
              ? t('agent_activity.unavailable_reason', { reason })
              : t('agent_activity.unavailable')}
          </span>
        ) : (
          <>
            <span className={styles.value}>
              {[t('agent_activity.percent', { value: decimal(percent) }), amount]
                .filter(Boolean)
                .join(' · ')}
            </span>
            <Meter
              value={percent}
              tone={tone}
              ariaLabel={t('agent_activity.usage', { metric: label })}
            />
          </>
        )}
        {detail && <p className={styles.detail}>{detail}</p>}
      </dd>
    </div>
  );
}

function ThreadLine({
  label,
  title,
  id,
  url,
}: {
  label: string;
  title?: string;
  id?: string;
  url?: string;
}) {
  const { t } = useTranslation();
  const name =
    title ??
    (id
      ? t('agent_activity.thread_id', { id: id.slice(-7) })
      : url && t('agent_activity.thread_untitled'));

  return (
    <span className={styles.threadLine}>
      <span className={styles.detail}>{label}</span>
      {url && name ? (
        <a
          className={styles.thread}
          href={url}
          title={name}
          aria-label={t('agent_activity.open_thread', { title: name })}
        >
          {name}
        </a>
      ) : (
        <span className={styles.thread} title={name}>
          {name ?? t('agent_activity.unavailable')}
        </span>
      )}
    </span>
  );
}

function JobItem({
  job,
  status,
  asOfSample,
}: {
  job: ActivityJob;
  status: 'queued' | 'running';
  asOfSample: boolean;
}) {
  const { t, i18n } = useTranslation();
  const name = [job.label, job.repo].filter(Boolean).join(' · ') || t('agent_activity.unnamed_job');
  const state =
    job.ageSeconds === undefined
      ? t(`agent_activity.agent_states.${status}`)
      : t(`agent_activity.${status}_for`, {
          duration: formatElapsed(job.ageSeconds, i18n.resolvedLanguage),
        });
  const meta = [
    asOfSample && job.ageSeconds !== undefined
      ? t('agent_activity.at_last_sample', { state })
      : state,
    job.waitReason,
    job.kind && t(`agent_activity.job_kinds.${job.kind}`, { defaultValue: job.kind }),
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <li>
      <strong>{name}</strong>
      {job.detail && job.detail !== job.label && (
        <code className={styles.command} title={job.detail}>
          {job.detail}
        </code>
      )}
      <span className={status === 'queued' ? styles.notice : styles.detail}>{meta}</span>
      <ThreadLine
        label={t('agent_activity.thread')}
        title={job.threadTitle}
        id={job.threadId}
        url={job.threadUrl}
      />
      {(job.rootThreadId || job.rootThreadUrl) && (
        <ThreadLine
          label={t('agent_activity.root_thread')}
          title={job.rootThreadTitle}
          id={job.rootThreadId}
          url={job.rootThreadUrl}
        />
      )}
    </li>
  );
}

export function AgentActivityHostCard({
  host,
  receivedAt,
  elapsedSinceSample = 0,
  sampleStale = false,
}: {
  host: ActivityHost;
  /** Wall-clock time the snapshot arrived, used to age a stale host's sample. */
  receivedAt?: number;
  elapsedSinceSample?: number;
  /** The page's refreshes are failing, so every value is from the last good sample. */
  sampleStale?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const pressure = host.pressure?.memory;
  const memoryCritical =
    pressure !== undefined &&
    ('level' in pressure ? pressure.level === 4 : pressure.fullAvg10 >= 10);
  const available = (reason?: string) =>
    reason ? t('agent_activity.unavailable_reason', { reason }) : t('agent_activity.unavailable');
  const memoryDetail = pressure
    ? 'level' in pressure
      ? t('agent_activity.pressure_level', {
          level: t(`agent_activity.pressure_levels.${pressure.level}`, {
            defaultValue: String(pressure.level),
          }),
        })
      : t('agent_activity.pressure_stalls', {
          some: pressure.someAvg10.toLocaleString(i18n.language, { minimumFractionDigits: 2 }),
          full: pressure.fullAvg10.toLocaleString(i18n.language, { minimumFractionDigits: 2 }),
        })
    : host.pressure?.memoryReason
      ? t('agent_activity.pressure_unavailable', { reason: host.pressure.memoryReason })
      : undefined;
  const load = host.pressure?.load;
  const cores = host.cpu.cores;
  const decimal = (value: number) =>
    value.toLocaleString(i18n.language, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const loadDetail =
    load === undefined ? undefined : t('agent_activity.load', { value: decimal(load) });
  const cpuDetail =
    load !== undefined && cores && load > cores
      ? t('agent_activity.load_oversubscribed', { load: loadDetail, ratio: decimal(load / cores) })
      : loadDetail;
  const sampledAt =
    host.sampledAt === undefined
      ? undefined
      : t('agent_activity.sampled', {
          time: new Date(host.sampledAt).toLocaleTimeString(i18n.language),
        });
  const hostDetails = [host.host === host.name ? undefined : host.host, host.os, sampledAt]
    .filter(Boolean)
    .join(' · ');
  const { queued, running, reason: jobsReason } = host.jobs;
  const jobs = [
    ...(queued ?? []).map((job) => ({ ...job, status: 'queued' as const })),
    ...(running ?? []).map((job) => ({ ...job, status: 'running' as const })),
  ];

  return (
    <article className={styles.host}>
      <Card title={<h2>{host.name}</h2>}>
        {hostDetails && <p className={styles.detail}>{hostDetails}</p>}
        {host.unavailable && <p className={styles.notice}>{available(host.reason)}</p>}
        {host.stale && (
          <p className={styles.notice}>
            {host.sampledAt !== undefined && receivedAt !== undefined
              ? t('agent_activity.stale_age', {
                  age: formatRelativeInstant(
                    host.sampledAt,
                    receivedAt + elapsedSinceSample,
                    i18n.resolvedLanguage
                  ),
                })
              : t('agent_activity.stale')}
          </p>
        )}
        {host.hasSnapshot && (
          <>
            <dl className={styles.metrics}>
              {METRICS.map((metric) => (
                <MetricRow
                  key={metric}
                  metric={metric}
                  usage={host[metric]}
                  detail={
                    metric === 'cpu' ? cpuDetail : metric === 'memory' ? memoryDetail : undefined
                  }
                  critical={metric === 'memory' && memoryCritical}
                />
              ))}
            </dl>
            <section className={styles.section}>
              <h3>{t('agent_activity.agents')}</h3>
              {host.agents.counts ? (
                <dl className={styles.counts}>
                  {[
                    // Starting is a brief hand-off between Preparing and Running.
                    ...AGENT_STATES.filter((state) => state !== 'starting').map(
                      (state) => [state, host.agents.counts?.[state]] as const
                    ),
                    // Agent counts are T3 runs; these are the commands those agents queued in run-capped.
                    ['jobs_queued', queued?.length] as const,
                    ['jobs_running', running?.length] as const,
                  ].map(
                    ([state, count]) =>
                      count !== undefined && (
                        <div key={state}>
                          <dt>{t(`agent_activity.agent_states.${state}`)}</dt>
                          <dd>{count.toLocaleString(i18n.language)}</dd>
                        </div>
                      )
                  )}
                </dl>
              ) : (
                <p className={styles.detail}>{available(host.agents.reason)}</p>
              )}
            </section>
            <section className={styles.section}>
              <h3>{t('agent_activity.jobs')}</h3>
              {jobs.length > 0 && (
                <ul className={styles.jobs}>
                  {jobs.map((job) => (
                    <JobItem
                      key={job.id}
                      job={job}
                      status={job.status}
                      asOfSample={host.stale || host.unavailable || sampleStale}
                    />
                  ))}
                </ul>
              )}
              {running && queued && jobs.length === 0 && (
                <p className={styles.detail}>{t('agent_activity.no_jobs')}</p>
              )}
              {!running && !queued ? (
                <p className={styles.detail}>{available(jobsReason)}</p>
              ) : (
                <>
                  {!running && (
                    <p className={styles.detail}>{t('agent_activity.running_jobs_unavailable')}</p>
                  )}
                  {!queued && (
                    <p className={styles.detail}>{t('agent_activity.queued_jobs_unavailable')}</p>
                  )}
                </>
              )}
            </section>
          </>
        )}
      </Card>
    </article>
  );
}
