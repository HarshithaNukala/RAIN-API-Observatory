import { type PipelineStage, Schema, type Connection, type Model, type Types } from 'mongoose';

/**
 * MongoDB aggregation pipeline calculating per-monitor check health metrics over a time window:
 * $match -> $group -> $project -> $sort.
 */
export function buildCheckHealthAggregationPipeline(filter: {
  ownerId: string;
  since: Date;
  minChecks?: number;
}): PipelineStage[] {
  const minChecks = filter.minChecks ?? 1;
  return [
    {
      $match: {
        ownerId: filter.ownerId,
        checkedAt: { $gte: filter.since },
      },
    },
    {
      $group: {
        _id: '$monitorId',
        monitorName: { $last: '$monitorName' },
        totalChecks: { $sum: 1 },
        successfulChecks: {
          $sum: {
            $cond: [{ $in: ['$outcome', ['SUCCESS', 'DEGRADED']] }, 1, 0],
          },
        },
        failedChecks: {
          $sum: {
            $cond: [{ $eq: ['$outcome', 'FAILURE'] }, 1, 0],
          },
        },
        avgResponseTimeMs: { $avg: '$latencyMs' },
      },
    },
    {
      $match: {
        totalChecks: { $gte: minChecks },
      },
    },
    {
      $project: {
        _id: 0,
        monitorId: '$_id',
        monitorName: 1,
        totalChecks: 1,
        successfulChecks: 1,
        failedChecks: 1,
        avgResponseTimeMs: {
          $cond: [
            { $ne: ['$avgResponseTimeMs', null] },
            { $round: ['$avgResponseTimeMs', 2] },
            null,
          ],
        },
        failureRate: {
          $cond: [
            { $gt: ['$totalChecks', 0] },
            { $round: [{ $divide: ['$failedChecks', '$totalChecks'] }, 4] },
            0,
          ],
        },
      },
    },
    {
      $sort: {
        failureRate: -1,
        totalChecks: -1,
        monitorId: 1,
      },
    },
  ];
}

export interface TelemetryCheckDoc {
  ownerId: string;
  monitorId: string;
  monitorName: string;
  outcome: 'SUCCESS' | 'DEGRADED' | 'FAILURE';
  latencyMs: number | null;
  checkedAt: Date;
}

const telemetryCheckSchema = new Schema<TelemetryCheckDoc>(
  {
    ownerId: { type: String, required: true, index: true },
    monitorId: { type: String, required: true, index: true },
    monitorName: { type: String, required: true },
    outcome: { type: String, required: true, enum: ['SUCCESS', 'DEGRADED', 'FAILURE'] },
    latencyMs: { type: Number, default: null },
    checkedAt: { type: Date, required: true, index: true },
  },
  { collection: 'telemetry_check_rollups', strict: 'throw' },
);

export function getTelemetryCheckModel(connection: Connection): Model<TelemetryCheckDoc> {
  return (
    (connection.models.TelemetryCheckRollup as Model<TelemetryCheckDoc> | undefined) ??
    connection.model<TelemetryCheckDoc>('TelemetryCheckRollup', telemetryCheckSchema)
  );
}

/** Referenced entity: shared monitor metadata updated independently of postmortems. */
export interface MonitorCatalogDoc {
  ownerId: string;
  slug: string;
  displayName: string;
  region: string;
}

const monitorCatalogSchema = new Schema<MonitorCatalogDoc>(
  {
    ownerId: { type: String, required: true },
    slug: { type: String, required: true },
    displayName: { type: String, required: true },
    region: { type: String, required: true },
  },
  { collection: 'monitor_catalog_refs', strict: 'throw' },
);

/** Referencing document holding an ObjectId reference (`ref`) to `MonitorCatalog`. */
export interface IncidentPostmortemDoc {
  ownerId: string;
  incidentId: string;
  monitorRef: Types.ObjectId;
  summary: string;
  /** Embedded timeline notes bounded strictly per postmortem document. */
  embeddedTimeline: Array<{ timestamp: string; note: string }>;
}

const incidentPostmortemSchema = new Schema<IncidentPostmortemDoc>(
  {
    ownerId: { type: String, required: true },
    incidentId: { type: String, required: true },
    monitorRef: { type: Schema.Types.ObjectId, ref: 'MonitorCatalog', required: true },
    summary: { type: String, required: true },
    embeddedTimeline: {
      type: [
        new Schema(
          {
            timestamp: { type: String, required: true },
            note: { type: String, required: true },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
  },
  { collection: 'incident_postmortems', strict: 'throw' },
);

export function getMonitorCatalogModel(connection: Connection): Model<MonitorCatalogDoc> {
  return (
    (connection.models.MonitorCatalog as Model<MonitorCatalogDoc> | undefined) ??
    connection.model<MonitorCatalogDoc>('MonitorCatalog', monitorCatalogSchema)
  );
}

export function getIncidentPostmortemModel(connection: Connection): Model<IncidentPostmortemDoc> {
  return (
    (connection.models.IncidentPostmortem as Model<IncidentPostmortemDoc> | undefined) ??
    connection.model<IncidentPostmortemDoc>('IncidentPostmortem', incidentPostmortemSchema)
  );
}
