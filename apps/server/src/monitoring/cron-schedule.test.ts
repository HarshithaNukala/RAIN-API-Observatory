import { describe, expect, it } from 'vitest';
import { isValidTimeZone, nextCronRun, parseCronExpression } from './cron-schedule.js';

describe('cron-schedule', () => {
  it('validates 5-field cron expressions and IANA timezones', () => {
    const parsed = parseCronExpression('*/15 2-4 * * 1-5');
    expect(parsed.minutes).toEqual(new Set([0, 15, 30, 45]));
    expect(parsed.hours).toEqual(new Set([2, 3, 4]));
    expect(parsed.daysOfWeek).toEqual(new Set([1, 2, 3, 4, 5]));

    expect(isValidTimeZone('UTC')).toBe(true);
    expect(isValidTimeZone('Asia/Kolkata')).toBe(true);
    expect(isValidTimeZone('Invalid/Zone')).toBe(false);
    expect(() => parseCronExpression('* * *')).toThrow();
    expect(() => parseCronExpression('65 * * * *')).toThrow();
  });

  it('computes the next UTC and timezone-aware run accurately', () => {
    // 03:00 Asia/Kolkata (UTC+05:30) == 21:30 UTC the previous day.
    const after = new Date('2026-12-01T21:00:00.000Z');
    const nextKolkata = nextCronRun('0 3 * * *', after, 'Asia/Kolkata');
    expect(nextKolkata.toISOString()).toBe('2026-12-01T21:30:00.000Z');

    const nextUtc = nextCronRun('0 3 * * *', after, 'UTC');
    expect(nextUtc.toISOString()).toBe('2026-12-02T03:00:00.000Z');
  });
});
