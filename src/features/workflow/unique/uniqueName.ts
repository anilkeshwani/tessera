import { formatDate } from '../shared/dates';

/** A note name from the timestamp format that `exists` does not report as taken; collisions get "-2", "-3" and so on. */
export function uniqueNoteName(format: string, now: Date, exists: (name: string) => boolean): string {
  const base = formatDate(now, format, 'YYYYMMDDHHmm');
  if (!exists(base)) return base;
  for (let i = 2; ; i++) {
    const name = `${base}-${i}`;
    if (!exists(name)) return name;
  }
}
