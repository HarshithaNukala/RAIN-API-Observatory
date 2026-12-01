import { randomUUID } from 'node:crypto';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { nextCronRun } from './cron-schedule.js';
import {
  createScheduledJobRunner,
  type ClaimedScheduledJob,
  type ScheduledJobDefinition,
  type ScheduledJobStore,
} from './scheduled-jobs.js';

interface MemoryJobRecord {
  name: string;
  cronExpression: string;
  timezone: string;
  enabled: boolean;
  nextRunAt: Date;
  leaseUntil: Date | null;
  leaseToken: string | null;
  lastStatus: 'SUCCEEDED' | 'FAILED' | null;
  lastError: string | null;
  runCount: number;
}

function createMemoryScheduledJobStore(): {
  store: ScheduledJobStore;
  rows: Map<string, MemoryJobRecord>;
} {
  const rows = new Map<string, MemoryJobRecord>();
  const store: ScheduledJobStore = {
    async sync(definitions, now) {
      for (const def of definitions) {
        const existing = rows.get(def.name);
        if (existing) {
          existing.cronExpression = def.cronExpression;
          existing.timezone = def.timezone;
          existing.enabled = def.enabled;
        } else {
          rows.set(def.name, {
            name: def.name,
            cronExpression: def.cronExpression,
            timezone: def.timezone,
            enabled: def.enabled,
            nextRunAt: nextCronRun(def.cronExpression, now, def.timezone),
            leaseUntil: null,
            leaseToken: null,
            lastStatus: null,
            lastError: null,
            runCount: 0,
          });
        }
      }
    },

    async claimDue(limit, leaseSeconds, now) {
      const claims: ClaimedScheduledJob[] = [];
      for (const row of rows.values()) {
        if (claims.length >= limit) break;
        const leaseFree = row.leaseUntil === null || row.leaseUntil <= now;
        if (row.enabled && row.nextRunAt <= now && leaseFree) {
          const leaseToken = randomUUID();
          row.leaseToken = leaseToken;
          row.leaseUntil = new Date(now.getTime() + leaseSeconds * 1000);
          claims.push({
            name: row.name,
            cronExpression: row.cronExpression,
            timezone: row.timezone,
            leaseToken,
            scheduledFor: row.nextRunAt,
          });
        }
      }
      return claims;
    },

    async complete(claim, outcome) {
      const row = rows.get(claim.name);
      if (!row || row.leaseToken !== claim.leaseToken) return false;
      row.leaseToken = null;
      row.leaseUntil = null;
      row.lastStatus = outcome.status;
      row.lastError = outcome.status === 'FAILED' ? (outcome.error ?? 'Unknown') : null;
      row.nextRunAt = outcome.nextRunAt;
      row.runCount += 1;
      return true;
    },
  };
  return { store, rows };
}

describe('persistent scheduled job runner', () => {
  it('prevents duplicate execution across concurrent workers, isolates errors, and recovers missed runs', async () => {
    const { store, rows } = createMemoryScheduledJobStore();
    let current = new Date('2026-06-01T02:00:00.000Z');
    const logger = pino({ level: 'silent' });
    let healthyRuns = 0;

    const jobs: ScheduledJobDefinition[] = [
      {
        name: 'failing_job',
        cronExpression: '0 * * * *',
        timezone: 'UTC',
        enabled: true,
        async run() {
          throw new Error('transient cleanup error');
        },
      },
      {
        name: 'healthy_job',
        cronExpression: '0 * * * *',
        timezone: 'UTC',
        enabled: true,
        async run() {
          healthyRuns += 1;
        },
      },
    ];

    const workerA = createScheduledJobRunner({ store, jobs, logger, now: () => current });
    const workerB = createScheduledJobRunner({ store, jobs, logger, now: () => current });

    await store.sync(jobs, current);
    expect(rows.get('healthy_job')?.nextRunAt.toISOString()).toBe('2026-06-01T03:00:00.000Z');

    // Before due time, nothing runs.
    expect(await workerA.tick()).toEqual({ claimed: 0, succeeded: 0, failed: 0 });

    // Simulate downtime recovery: clock restarts past 03:00 -> sync preserves overdue nextRunAt!
    current = new Date('2026-06-01T03:05:00.000Z');
    await store.sync(jobs, current);

    // Concurrent workers race on the same tick: only one executes healthy_job.
    const [resA, resB] = await Promise.all([workerA.tick(), workerB.tick()]);
    expect(resA.claimed + resB.claimed).toBe(2);
    expect(healthyRuns).toBe(1);
    expect(rows.get('failing_job')?.lastStatus).toBe('FAILED');
    expect(rows.get('failing_job')?.lastError).toContain('transient cleanup error');
    expect(rows.get('healthy_job')?.lastStatus).toBe('SUCCEEDED');
    expect(rows.get('healthy_job')?.nextRunAt.toISOString()).toBe('2026-06-01T04:00:00.000Z');
  });
});
