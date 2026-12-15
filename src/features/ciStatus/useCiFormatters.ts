import { useTranslation } from 'react-i18next';
import { formatRelativeInstant } from '@/utils/quota/relativeTime';

export function useFormatters() {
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
