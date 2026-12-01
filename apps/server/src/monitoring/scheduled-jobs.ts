import { randomUUID } from 'node:crypto';
import { and, desc, eq, isNull, lt, lte, or, sql } from 'drizzle-orm';
import type { Logger } from 'pino';
import type { Database } from '../db/client.js';
import { monitorChecks, scheduledJobs, type ScheduledJobRow } from '../db/schema.js';
import { safeError } from '../safe-error.js';
import { isValidTimeZone, nextCronRun, parseCronExpression } from './cron-schedule.js';

export interface ScheduledJobDefinition {
  name: string;
  cronExpression: string;
  timezone: string;
  enabled: boolean;
  run: (ctx: { logger: Logger; now: Date }) => Promise<Record<string, unknown> | void>;
}

export interface ClaimedScheduledJob {
  name: string;
  cronExpression: string;
  timezone: string;
  leaseToken: string;
  scheduledFor: Date;
}

export interface ScheduledJobStore {
  sync(definitions: readonly ScheduledJobDefinition[], now: Date): Promise<void>;
  claimDue(limit: number, leaseSeconds: number, now: Date): Promise<ClaimedScheduledJob[]>;
  complete(
    claim: ClaimedScheduledJob,
    outcome: { status: 'SUCCEEDED' | 'FAILED'; error?: string; nextRunAt: Date; finishedAt: Date },
  ): Promise<boolean>;
}

export function createPgScheduledJobStore(db: Database): ScheduledJobStore {
  return {
    async sync(definitions, now) {
      for (const def of definitions) {
        parseCronExpression(def.cronExpression);
        if (!isValidTimeZone(def.timezone)) {
          throw new RangeError(`Invalid IANA time zone "${def.timezone}"`);
        }
        const initialNext = nextCronRun(def.cronExpression, now, def.timezone);
        // Preserve existing next_run_at so process restarts immediately recover overdue/missed jobs.
        await db
          .insert(scheduledJobs)
          .values({
            name: def.name,
            cronExpression: def.cronExpression,
            timezone: def.timezone,
            enabled: def.enabled,
            nextRunAt: initialNext,
          })
          .onConflictDoUpdate({
            target: scheduledJobs.name,
            set: {
              cronExpression: def.cronExpression,
              timezone: def.timezone,
              enabled: def.enabled,
              updatedAt: now,
            },
          });
      }
    },

    async claimDue(limit, leaseSeconds, now) {
      return db.transaction(async (tx) => {
        const due = await tx
          .select()
          .from(scheduledJobs)
          .where(
            and(
              eq(scheduledJobs.enabled, true),
              lte(scheduledJobs.nextRunAt, now),
              or(isNull(scheduledJobs.leaseUntil), lte(scheduledJobs.leaseUntil, now)),
            ),
          )
          .orderBy(scheduledJobs.nextRunAt)
          .limit(limit)
          .for('update', { skipLocked: true });

        const leaseUntil = new Date(now.getTime() + leaseSeconds * 1000);
        const claimed: ClaimedScheduledJob[] = [];
        for (const row of due) {
          const leaseToken = randomUUID();
          await tx
            .update(scheduledJobs)
            .set({ leaseToken, leaseUntil, updatedAt: now })
            .where(eq(scheduledJobs.name, row.name));
          claimed.push({
            name: row.name,
            cronExpression: row.cronExpression,
            timezone: row.timezone,
            leaseToken,
            scheduledFor: row.nextRunAt,
          });
        }
        return claimed;
      });
    },

    async complete(claim, outcome) {
      const updated = await db
        .update(scheduledJobs)
        .set({
          leaseToken: null,
          leaseUntil: null,
          lastRunAt: outcome.finishedAt,
          lastStatus: outcome.status,
          lastError: outcome.status === 'FAILED' ? (outcome.error ?? 'Unknown error') : null,
          nextRunAt: outcome.nextRunAt,
          runCount: sql`${scheduledJobs.runCount} + 1`,
          updatedAt: outcome.finishedAt,
        })
        .where(
          and(eq(scheduledJobs.name, claim.name), eq(scheduledJobs.leaseToken, claim.leaseToken)),
        )
        .returning({ name: scheduledJobs.name });
      return updated.length > 0;
    },
  };
}

/**
 * Deletes `monitor_checks` rows older than `retentionDays`. Safe because `incidents` deliberately
 * decouples `trigger_check_id` / `resolved_by_check_id` from foreign keys onto `monitor_checks`.
 */
export async function pruneExpiredMonitorChecks(
  db: Database,
  retentionDays: number,
  now: Date,
): Promise<{ deletedCount: number; cutoffIso: string }> {
  const cutoff = new Date(now.getTime() - retentionDays * 86_400_000);
  const deleted = await db
    .delete(monitorChecks)
    .where(lt(monitorChecks.checkedAt, cutoff))
    .returning({ id: monitorChecks.id });
  return { deletedCount: deleted.length, cutoffIso: cutoff.toISOString() };
}

export async function listScheduledJobsForDiagnostics(db: Database): Promise<ScheduledJobRow[]> {
  return db.select().from(scheduledJobs).orderBy(desc(scheduledJobs.updatedAt));
}

export interface ScheduledJobRunner {
  start(): Promise<void>;
  stop(): Promise<void>;
  tick(): Promise<{ claimed: number; succeeded: number; failed: number }>;
}

export interface ScheduledJobRunnerOptions {
  store: ScheduledJobStore;
  jobs: ScheduledJobDefinition[];
  logger: Logger;
  pollIntervalMs?: number;
  leaseSeconds?: number;
  now?: () => Date;
}

/**
 * Persistent cron scheduler integrated directly into RAIN's worker process. Uses PostgreSQL row
 * leases (`FOR UPDATE SKIP LOCKED`) so multiple workers never run duplicate scheduled ticks,
 * recovers due runs after restarts, and isolates errors between jobs.
 */
export function createScheduledJobRunner(options: ScheduledJobRunnerOptions): ScheduledJobRunner {
  const pollIntervalMs = options.pollIntervalMs ?? 15_000;
  const leaseSeconds = options.leaseSeconds ?? 120;
  const now = options.now ?? (() => new Date());
  const byName = new Map(options.jobs.map((j) => [j.name, j]));

  let timer: NodeJS.Timeout | null = null;
  let running = false;
  let inFlight: Promise<unknown> | null = null;

  async function runOne(claim: ClaimedScheduledJob): Promise<'SUCCEEDED' | 'FAILED'> {
    const def = byName.get(claim.name);
    const log = options.logger.child({ job: claim.name, timezone: claim.timezone });
    const startedAt = now();
    let status: 'SUCCEEDED' | 'FAILED' = 'SUCCEEDED';
    let errorMessage: string | undefined;

    if (!def) {
      status = 'FAILED';
      errorMessage = `No handler registered for job "${claim.name}"`;
      log.warn(errorMessage);
    } else {
      try {
        const meta = await def.run({ logger: log, now: startedAt });
        log.info(
          { durationMs: now().getTime() - startedAt.getTime(), ...meta },
          'cron job completed',
        );
      } catch (err) {
        status = 'FAILED';
        errorMessage = err instanceof Error ? err.message : String(err);
        log.error({ error: safeError(err) }, 'cron job failed; isolated from other jobs');
      }
    }

    const finishedAt = now();
    const nextRunAt = nextCronRun(claim.cronExpression, finishedAt, claim.timezone);
    await options.store.complete(claim, { status, error: errorMessage, nextRunAt, finishedAt });
    return status;
  }

  async function tick(): Promise<{ claimed: number; succeeded: number; failed: number }> {
    const current = now();
    const claims = await options.store.claimDue(options.jobs.length || 10, leaseSeconds, current);
    if (claims.length === 0) return { claimed: 0, succeeded: 0, failed: 0 };

    const outcomes = await Promise.all(claims.map(runOne));
    const succeeded = outcomes.filter((o) => o === 'SUCCEEDED').length;
    const failed = outcomes.length - succeeded;
    return { claimed: outcomes.length, succeeded, failed };
  }

  return {
    tick,

    async start() {
      if (running) return;
      await options.store.sync(options.jobs, now());
      running = true;
      options.logger.info(
        {
          jobs: options.jobs.map((j) => ({ name: j.name, cron: j.cronExpression, tz: j.timezone })),
        },
        'scheduled job runner started',
      );
      const loop = () => {
        if (!running) return;
        inFlight = tick()
          .catch((err) => {
            options.logger.warn({ error: safeError(err) }, 'scheduled job tick failed');
          })
          .finally(() => {
            inFlight = null;
          });
      };
      loop();
      timer = setInterval(loop, pollIntervalMs);
      timer.unref();
    },

    async stop() {
      running = false;
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      if (inFlight) await inFlight;
    },
  };
}
