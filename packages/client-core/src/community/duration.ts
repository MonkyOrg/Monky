export type DurationUnit = 'minutes' | 'hours' | 'days';

export const DURATION_UNITS: readonly DurationUnit[] = ['minutes', 'hours', 'days'];
const MINUTES: Readonly<Record<DurationUnit, number>> = { minutes: 1, hours: 60, days: 1440 };
/** Each unit reaches the same longest duration: 30 days. */
const LONGEST: Readonly<Record<DurationUnit, number>> = { minutes: 43_200, hours: 720, days: 30 };

export function isDurationUnit(value: string | undefined): value is DurationUnit {
  return DURATION_UNITS.some(unit => unit === value);
}

/** How many minutes `value` of `unit` lasts. */
export function durationMinutes(value: string, unit: DurationUnit): number {
  return Number(value) * MINUTES[unit];
}

/** The largest value the duration field accepts in `unit`. */
export function longestDuration(unit: DurationUnit): number {
  return LONGEST[unit];
}

/** Time left until `closesAt` in the largest unit that keeps it readable; none when there is no deadline. */
export function remainingDuration(closesAt: number | null, now = Date.now()): { duration: string; unit: DurationUnit } {
  if (closesAt === null) return { duration: '', unit: 'hours' };
  const minutes = Math.max(1, Math.ceil((closesAt - now) / 60_000));
  if (minutes >= 2 * 1440) return { duration: String(Math.ceil(minutes / 1440)), unit: 'days' };
  if (minutes >= 120) return { duration: String(Math.ceil(minutes / 60)), unit: 'hours' };
  return { duration: String(minutes), unit: 'minutes' };
}