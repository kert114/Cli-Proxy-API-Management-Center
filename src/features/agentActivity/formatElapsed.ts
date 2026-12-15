const formatters = new Map<string, Intl.NumberFormat>();

function unit(value: number, name: 'second' | 'minute' | 'hour', locale?: string) {
  const key = `${locale ?? ''}:${name}`;
  let formatter = formatters.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, { style: 'unit', unit: name, unitDisplay: 'narrow' });
    formatters.set(key, formatter);
  }
  return formatter.format(value);
}

/** Compact time in state, e.g. `45s`, `12m`, `1h 2m`. Minutes are enough once past a minute. */
export function formatElapsed(seconds: number, locale?: string): string {
  const whole = Math.floor(seconds);
  if (whole < 60) return unit(whole, 'second', locale);
  const minutes = Math.floor(whole / 60);
  if (minutes < 60) return unit(minutes, 'minute', locale);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest && hours < 24
    ? `${unit(hours, 'hour', locale)} ${unit(rest, 'minute', locale)}`
    : unit(hours, 'hour', locale);
}
