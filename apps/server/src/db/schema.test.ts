import { INCIDENT_LIMITS, MONITOR_LIMITS, STATUS_PAGE_LIMITS } from '@rain/shared';
import { getTableConfig } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import {
  billingOrders,
  billingOrdersRelations,
  billingSubscriptions,
  billingSubscriptionsRelations,
  billingWebhookEvents,
  billingWebhookEventsRelations,
  incidentEvents,
  incidentEventsRelations,
  incidents,
  incidentsRelations,
  monitorChecks,
  monitorChecksRelations,
  monitorHeaders,
  monitorHeadersRelations,
  monitorNotificationSettings,
  monitorNotificationSettingsRelations,
  monitors,
  monitorsRelations,
  notificationAttempts,
  notificationAttemptsRelations,
  notificationDeliveries,
  notificationDeliveriesRelations,
  profiles,
  profilesRelations,
  scheduledJobs,
  statusPageMonitors,
  statusPageMonitorsRelations,
  statusPages,
  statusPagesRelations,
} from './schema.js';

const ALL_TABLES = [
  profiles,
  monitors,
  monitorHeaders,
  monitorChecks,
  incidents,
  incidentEvents,
  monitorNotificationSettings,
  notificationDeliveries,
  notificationAttempts,
  statusPages,
  statusPageMonitors,
  scheduledJobs,
  billingSubscriptions,
  billingOrders,
  billingWebhookEvents,
] as const;

describe('PostgreSQL Drizzle schema modeling', () => {
  it('defines all 15 application tables with RLS enabled and explicit primary keys', () => {
    const names = ALL_TABLES.map((t) => getTableConfig(t).name);
    expect(names).toEqual([
      'profiles',
      'monitors',
      'monitor_headers',
      'monitor_checks',
      'incidents',
      'incident_events',
      'monitor_notification_settings',
      'notification_deliveries',
      'notification_attempts',
      'status_pages',
      'status_page_monitors',
      'scheduled_jobs',
      'billing_subscriptions',
      'billing_orders',
      'billing_webhook_events',
    ]);

    for (const table of ALL_TABLES) {
      const cfg = getTableConfig(table);
      expect(cfg.enableRLS, `${cfg.name} should enable RLS`).toBe(true);
      const hasPk = cfg.primaryKeys.length > 0 || cfg.columns.some((col) => col.primary);
      expect(hasPk, `${cfg.name} should define a primary key`).toBe(true);
    }
  });

  it('enforces cascading ownership foreign keys across monitors, checks, incidents and pages', () => {
    const fkSummary = (table: (typeof ALL_TABLES)[number]) =>
      getTableConfig(table).foreignKeys.map((fk) => {
        const ref = fk.reference();
        return {
          columns: ref.columns.map((c) => c.name),
          foreignTable: getTableConfig(ref.foreignTable).name,
          foreignColumns: ref.foreignColumns.map((c) => c.name),
          onDelete: fk.onDelete,
        };
      });

    expect(fkSummary(monitors)).toEqual([
      {
        columns: ['owner_id'],
        foreignTable: 'profiles',
        foreignColumns: ['id'],
        onDelete: 'cascade',
      },
    ]);

    expect(fkSummary(monitorHeaders)).toEqual([
      {
        columns: ['monitor_id'],
        foreignTable: 'monitors',
        foreignColumns: ['id'],
        onDelete: 'cascade',
      },
    ]);

    expect(fkSummary(monitorChecks)).toEqual([
      {
        columns: ['monitor_id'],
        foreignTable: 'monitors',
        foreignColumns: ['id'],
        onDelete: 'cascade',
      },
    ]);

    expect(fkSummary(incidents)).toEqual([
      {
        columns: ['monitor_id'],
        foreignTable: 'monitors',
        foreignColumns: ['id'],
        onDelete: 'cascade',
      },
      {
        columns: ['owner_id'],
        foreignTable: 'profiles',
        foreignColumns: ['id'],
        onDelete: 'cascade',
      },
      {
        columns: ['acknowledged_by'],
        foreignTable: 'profiles',
        foreignColumns: ['id'],
        onDelete: 'set null',
      },
    ]);

    // Deliberate modeling decision: incidents keep triggerCheckId / resolvedByCheckId as plain
    // UUIDs without FKs to monitor_checks so expiring old checks never blocks or cascades.
    const incidentFkColumns = fkSummary(incidents).flatMap((fk) => fk.columns);
    expect(incidentFkColumns).not.toContain('trigger_check_id');
    expect(incidentFkColumns).not.toContain('resolved_by_check_id');

    expect(fkSummary(statusPageMonitors)).toEqual([
      {
        columns: ['status_page_id'],
        foreignTable: 'status_pages',
        foreignColumns: ['id'],
        onDelete: 'cascade',
      },
      {
        columns: ['monitor_id'],
        foreignTable: 'monitors',
        foreignColumns: ['id'],
        onDelete: 'cascade',
      },
    ]);
  });

  it('defines critical uniqueness, partial indexes, and domain check constraints', () => {
    const indexNames = (table: (typeof ALL_TABLES)[number]) =>
      getTableConfig(table).indexes.map((i) => i.config.name);
    const checkNames = (table: (typeof ALL_TABLES)[number]) =>
      getTableConfig(table).checks.map((c) => c.name);

    expect(indexNames(monitors)).toEqual(
      expect.arrayContaining([
        'monitors_owner_id_idx',
        'monitors_due_idx',
        'monitors_manual_queue_idx',
      ]),
    );
    expect(indexNames(monitorHeaders)).toContain('monitor_headers_monitor_name_uq');
    expect(indexNames(monitorChecks)).toContain('monitor_checks_attempt_id_uq');
    expect(indexNames(incidents)).toContain('incidents_one_active_per_monitor_uq');
    expect(indexNames(notificationDeliveries)).toContain(
      'notification_deliveries_event_channel_uq',
    );
    expect(indexNames(statusPages)).toContain('status_pages_slug_uq');

    expect(checkNames(monitors)).toEqual(
      expect.arrayContaining([
        'monitors_lease_complete',
        'monitors_method_valid',
        'monitors_status_valid',
        'monitors_request_body_complete',
        'monitors_body_method',
      ]),
    );
    expect(checkNames(monitorChecks)).toEqual(
      expect.arrayContaining([
        'monitor_checks_reason_matches_outcome',
        'monitor_checks_latency_requires_response',
        'monitor_checks_response_matches_reason',
      ]),
    );
    expect(checkNames(incidents)).toEqual(
      expect.arrayContaining([
        'incidents_acknowledged_consistent',
        'incidents_resolved_consistent',
      ]),
    );
  });

  it('aligns column length bounds with @rain/shared validation contracts', () => {
    const colLength = (table: (typeof ALL_TABLES)[number], colName: string) =>
      (getTableConfig(table).columns.find((c) => c.name === colName) as { length?: number })
        ?.length;

    expect(colLength(monitors, 'name')).toBe(MONITOR_LIMITS.nameMaxLength);
    expect(colLength(monitors, 'url')).toBe(MONITOR_LIMITS.urlMaxLength);
    expect(colLength(incidents, 'title')).toBe(INCIDENT_LIMITS.titleMaxLength);
    expect(colLength(statusPages, 'title')).toBe(STATUS_PAGE_LIMITS.titleMaxLength);
    expect(colLength(statusPages, 'slug')).toBe(STATUS_PAGE_LIMITS.slug.max);
    expect(colLength(statusPageMonitors, 'display_name')).toBe(
      STATUS_PAGE_LIMITS.displayNameMaxLength,
    );
  });

  it('wires Drizzle relation metadata for all relational tables', () => {
    const relationObjects = [
      profilesRelations,
      monitorsRelations,
      monitorHeadersRelations,
      monitorChecksRelations,
      incidentsRelations,
      incidentEventsRelations,
      monitorNotificationSettingsRelations,
      notificationDeliveriesRelations,
      notificationAttemptsRelations,
      statusPagesRelations,
      statusPageMonitorsRelations,
      billingSubscriptionsRelations,
      billingOrdersRelations,
      billingWebhookEventsRelations,
    ];
    for (const rel of relationObjects) {
      expect(rel.table).toBeDefined();
      expect(typeof rel.config).toBe('function');
    }
  });
});
