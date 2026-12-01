import { describe, expect, it } from 'vitest';
import { buildCheckHealthAggregationPipeline } from './ai-analytics-pipeline.js';

describe('MongoDB aggregation pipeline builder', () => {
  it('constructs ordered $match, $group, $project, and $sort stages for API check telemetry', () => {
    const since = new Date('2026-06-01T00:00:00.000Z');
    const pipeline = buildCheckHealthAggregationPipeline({
      ownerId: '11111111-1111-4111-8111-111111111111',
      since,
      minChecks: 2,
    });

    const stageNames = pipeline.map((stage) => Object.keys(stage)[0]);
    expect(stageNames).toEqual(['$match', '$group', '$match', '$project', '$sort']);

    const initialMatch = (pipeline[0] as { $match: Record<string, unknown> }).$match;
    expect(initialMatch.ownerId).toBe('11111111-1111-4111-8111-111111111111');
    expect(initialMatch.checkedAt).toEqual({ $gte: since });

    const project = (pipeline[3] as { $project: Record<string, unknown> }).$project;
    expect(project).toHaveProperty('totalChecks', 1);
    expect(project).toHaveProperty('successfulChecks', 1);
    expect(project).toHaveProperty('failedChecks', 1);
    expect(project).toHaveProperty('avgResponseTimeMs');
    expect(project).toHaveProperty('failureRate');

    const sort = (pipeline[4] as { $sort: Record<string, unknown> }).$sort;
    expect(sort).toEqual({ failureRate: -1, totalChecks: -1, monitorId: 1 });
  });
});
