/**
 * Lightweight, zero-dependency 5-field cron expression parser and IANA timezone evaluator
 * (`minute hour dayOfMonth month dayOfWeek`).
 */

export interface ParsedCron {
  expression: string;
  minutes: Set<number>;
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
}

function parseField(raw: string, min: number, max: number, normalizeSeven = false): Set<number> {
  const result = new Set<number>();
  for (const part of raw.split(',')) {
    const [rangePart, stepPart] = part.split('/');
    if (!rangePart || part.split('/').length > 2) {
      throw new RangeError(`Invalid cron field segment: "${part}"`);
    }
    const step = stepPart === undefined ? 1 : Number(stepPart);
    if (!Number.isInteger(step) || step < 1) {
      throw new RangeError(`Invalid cron step "${stepPart}"`);
    }

    let start: number;
    let end: number;
    if (rangePart === '*') {
      start = min;
      end = max;
    } else if (rangePart.includes('-')) {
      const bounds = rangePart.split('-');
      if (bounds.length !== 2) throw new RangeError(`Invalid cron range "${rangePart}"`);
      start = Number(bounds[0]);
      end = Number(bounds[1]);
    } else {
      start = Number(rangePart);
      end = start;
    }

    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < min ||
      end > max ||
      start > end
    ) {
      throw new RangeError(`Cron value "${rangePart}" out of range [${min}, ${max}]`);
    }
    for (let v = start; v <= end; v += step) {
      result.add(normalizeSeven && v === 7 ? 0 : v);
    }
  }
  if (result.size === 0) throw new RangeError(`Empty cron field "${raw}"`);
  return result;
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

export function parseCronExpression(expression: string): ParsedCron {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) {
    throw new RangeError(`Cron expression must have 5 fields, got ${parts.length}`);
  }
  const [minRaw, hourRaw, domRaw, monRaw, dowRaw] = parts as [
    string,
    string,
    string,
    string,
    string,
  ];
  return {
    expression: parts.join(' '),
    minutes: parseField(minRaw, 0, 59),
    hours: parseField(hourRaw, 0, 23),
    daysOfMonth: parseField(domRaw, 1, 31),
    months: parseField(monRaw, 1, 12),
    daysOfWeek: parseField(dowRaw, 0, 7, true),
  };
}

const WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

function datePartsInZone(date: Date, formatter: Intl.DateTimeFormat) {
  const parts = formatter.formatToParts(date);
  let month = 0;
  let day = 0;
  let hour = 0;
  let minute = 0;
  let weekday = 0;
  for (const p of parts) {
    if (p.type === 'month') month = Number(p.value);
    else if (p.type === 'day') day = Number(p.value);
    else if (p.type === 'hour') hour = Number(p.value) % 24;
    else if (p.type === 'minute') minute = Number(p.value);
    else if (p.type === 'weekday') weekday = WEEKDAY_INDEX[p.value] ?? 0;
  }
  return { month, day, hour, minute, weekday };
}

/**
 * Computes the next UTC instant at or strictly after `after` matching `expression` in `timeZone`.
 * Searches minute-by-minute up to 366 days ahead.
 */
export function nextCronRun(expression: string, after: Date, timeZone = 'UTC'): Date {
  if (!isValidTimeZone(timeZone)) {
    throw new RangeError(`Unsupported timezone "${timeZone}"`);
  }
  const cron = parseCronExpression(expression);
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    weekday: 'short',
    hour12: false,
  });

  // Start on the next whole minute strictly after `after`.
  const startMs = (Math.floor(after.getTime() / 60_000) + 1) * 60_000;
  const maxMinutes = 366 * 24 * 60;
  for (let i = 0; i < maxMinutes; i++) {
    const candidate = new Date(startMs + i * 60_000);
    const p = datePartsInZone(candidate, formatter);
    if (
      cron.minutes.has(p.minute) &&
      cron.hours.has(p.hour) &&
      cron.daysOfMonth.has(p.day) &&
      cron.months.has(p.month) &&
      cron.daysOfWeek.has(p.weekday)
    ) {
      return candidate;
    }
  }
  throw new RangeError(`No cron occurrence found within 366 days for "${expression}"`);
}
