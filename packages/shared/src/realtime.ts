import { z } from 'zod';
import { MonitorStatusSchema } from './monitor.js';
import { MONITOR_CHECK_OUTCOMES } from './monitor-check.js';
import { IncidentSeveritySchema, IncidentStatusSchema } from './incident.js';

export const REALTIME_EVENT_TYPES = [
  'system.status',
  'monitor.check_recorded',
  'monitor.status_changed',
  'monitor.manual_check_queued',
  'incident.opened',
  'incident.resolved',
  'incident.updated',
  'billing.updated',
] as const;

export const RealtimeEventTypeSchema = z.enum(REALTIME_EVENT_TYPES);
export type RealtimeEventType = z.infer<typeof RealtimeEventTypeSchema>;

export const RealtimeAuthMessageSchema = z.object({
  type: z.literal('auth'),
  token: z.string().min(10).max(8192),
});
export type RealtimeAuthMessage = z.infer<typeof RealtimeAuthMessageSchema>;

export const RealtimePingMessageSchema = z.object({
  type: z.literal('ping'),
});

export const RealtimeClientMessageSchema = z.discriminatedUnion('type', [
  RealtimeAuthMessageSchema,
  RealtimePingMessageSchema,
]);
export type RealtimeClientMessage = z.infer<typeof RealtimeClientMessageSchema>;

export const RealtimeEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('system.status'),
    timestamp: z.iso.datetime(),
    payload: z.object({
      connected: z.boolean(),
      workerBridge: z.enum(['redis-pubsub', 'in-process']),
      activeConnections: z.number().int().nonnegative(),
    }),
  }),
  z.object({
    type: z.literal('monitor.check_recorded'),
    timestamp: z.iso.datetime(),
    payload: z.object({
      monitorId: z.uuid(),
      monitorName: z.string().min(1),
      outcome: z.enum(MONITOR_CHECK_OUTCOMES),
      status: MonitorStatusSchema,
      latencyMs: z.number().int().nonnegative().nullable(),
      statusCode: z.number().int().nullable(),
    }),
  }),
  z.object({
    type: z.literal('monitor.status_changed'),
    timestamp: z.iso.datetime(),
    payload: z.object({
      monitorId: z.uuid(),
      monitorName: z.string().min(1),
      status: MonitorStatusSchema,
    }),
  }),
  z.object({
    type: z.literal('monitor.manual_check_queued'),
    timestamp: z.iso.datetime(),
    payload: z.object({
      monitorId: z.uuid(),
    }),
  }),
  z.object({
    type: z.literal('incident.opened'),
    timestamp: z.iso.datetime(),
    payload: z.object({
      incidentId: z.uuid(),
      monitorId: z.uuid(),
      monitorName: z.string().min(1),
      severity: IncidentSeveritySchema,
      title: z.string().min(1),
    }),
  }),
  z.object({
    type: z.literal('incident.resolved'),
    timestamp: z.iso.datetime(),
    payload: z.object({
      incidentId: z.uuid(),
      monitorId: z.uuid(),
      monitorName: z.string().min(1),
    }),
  }),
  z.object({
    type: z.literal('incident.updated'),
    timestamp: z.iso.datetime(),
    payload: z.object({
      incidentId: z.uuid(),
      monitorId: z.uuid(),
      status: IncidentStatusSchema,
      severity: IncidentSeveritySchema,
    }),
  }),
  z.object({
    type: z.literal('billing.updated'),
    timestamp: z.iso.datetime(),
    payload: z.object({
      plan: z.enum(['FREE', 'PRO']),
      monitorLimit: z.number().int().positive(),
    }),
  }),
]);
export type RealtimeEvent = z.infer<typeof RealtimeEventSchema>;
