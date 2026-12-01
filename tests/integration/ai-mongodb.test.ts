import { randomUUID } from 'node:crypto';
import { AI_ANALYSIS_PROMPT_VERSION } from '@rain/shared';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  buildCheckHealthAggregationPipeline,
  getIncidentPostmortemModel,
  getMonitorCatalogModel,
  getTelemetryCheckModel,
} from '../../apps/server/src/ai/ai-analytics-pipeline.js';
import { getIncidentAiAnalysisModel } from '../../apps/server/src/ai/ai-analysis-model.js';
import {
  connectAiMongo,
  createAiAnalysisRepository,
  type AiAnalysisRepository,
} from '../../apps/server/src/ai/ai-analysis-repository.js';
import type { Connection } from 'mongoose';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function assertSafeTestMongoUri(raw: string, allowedHosts: string[] = []): string {
  const parsed = URL.parse(raw);
  if (!parsed || !/^mongodb(\+srv)?:$/.test(parsed.protocol)) {
    throw new Error('TEST_MONGODB_URI must be a mongodb:// or mongodb+srv:// URL');
  }
  const dbName = decodeURIComponent(parsed.pathname.replace(/^\//, '')) || 'rain_ai_test';
  if (!dbName.endsWith('_test')) {
    throw new Error(`TEST_MONGODB_URI database "${dbName}" must end with "_test"`);
  }
  const allowed = new Set([...LOCAL_HOSTS, ...allowedHosts]);
  if (!allowed.has(parsed.hostname)) {
    throw new Error(`TEST_MONGODB_URI host "${parsed.hostname}" is not a local or disposable host`);
  }
  return dbName;
}

describe('MongoDB AI analysis integration', () => {
  let container: StartedTestContainer | undefined;
  let connection: Connection;
  let repo: AiAnalysisRepository;
  let closeMongo: () => Promise<void>;
  let cleanCollection: () => Promise<void>;

  beforeAll(async () => {
    let uri = process.env.TEST_MONGODB_URI;
    let dbName: string;

    if (uri) {
      dbName = assertSafeTestMongoUri(uri);
    } else {
      try {
        container = await new GenericContainer('mongo:7.0')
          .withExposedPorts(27017)
          .withWaitStrategy(Wait.forLogMessage('Waiting for connections'))
          .start();
      } catch (err) {
        throw new Error(
          'MongoDB integration tests need Docker (for Testcontainers) or TEST_MONGODB_URI pointing at a local MongoDB database whose name ends in "_test".',
          { cause: err },
        );
      }
      const host = container.getHost();
      const port = container.getMappedPort(27017);
      uri = `mongodb://${host}:${port}/rain_ai_test`;
      dbName = assertSafeTestMongoUri(uri, [host]);
    }

    const handle = await connectAiMongo(uri, dbName);
    connection = handle.connection;
    repo = createAiAnalysisRepository(handle.connection);
    const analysisModel = getIncidentAiAnalysisModel(handle.connection);
    const telemetryModel = getTelemetryCheckModel(handle.connection);
    const catalogModel = getMonitorCatalogModel(handle.connection);
    const postmortemModel = getIncidentPostmortemModel(handle.connection);
    cleanCollection = async () => {
      await Promise.all([
        analysisModel.deleteMany({}),
        telemetryModel.deleteMany({}),
        catalogModel.deleteMany({}),
        postmortemModel.deleteMany({}),
      ]);
    };
    closeMongo = handle.close;
  }, 180_000);

  afterAll(async () => {
    await closeMongo?.();
    await container?.stop();
  });

  beforeEach(async () => {
    await cleanCollection?.();
  });

  it('performs owner-scoped CRUD against real MongoDB', async () => {
    const alice = randomUUID();
    const bob = randomUUID();
    const incidentId = randomUUID();
    const monitorId = randomUUID();

    const created = await repo.create({
      ownerId: alice,
      incidentId,
      monitorId,
      promptVersion: AI_ANALYSIS_PROMPT_VERSION,
      model: 'gemini-2.5-flash',
      focusQuestion: 'Why did it time out?',
      analysis: {
        incidentSummary: 'Monitor timed out twice consecutively.',
        potentialCauses: ['Upstream slow response or network latency.'],
        supportingEvidence: ['Two checks failed with TIMEOUT.'],
        suggestedInvestigationSteps: ['Verify upstream latency.'],
        recommendedActions: ['Increase alert watch.'],
        confidenceLevel: 'MEDIUM',
        limitations: ['No server logs available.'],
      },
      contextSnapshot: {
        monitorName: 'Payments',
        incidentStatus: 'OPEN',
        incidentSeverity: 'HIGH',
        checksAnalyzed: 2,
        failedChecksInWindow: 2,
        avgLatencyMs: null,
      },
    });

    expect(await repo.listByIncident(alice, incidentId, 10)).toHaveLength(1);
    expect(await repo.listByIncident(bob, incidentId, 10)).toHaveLength(0);
    expect(await repo.findById(alice, incidentId, created.id)).not.toBeNull();
    expect(await repo.findById(bob, incidentId, created.id)).toBeNull();

    const updated = await repo.update(alice, incidentId, created.id, {
      operatorNotes: 'Verified with provider',
      helpful: true,
    });
    expect(updated?.operatorNotes).toBe('Verified with provider');
    expect(updated?.helpful).toBe(true);
    expect(await repo.update(bob, incidentId, created.id, { helpful: false })).toBeNull();

    expect(await repo.remove(bob, incidentId, created.id)).toBe(false);
    expect(await repo.remove(alice, incidentId, created.id)).toBe(true);
    expect(await repo.findById(alice, incidentId, created.id)).toBeNull();
  });

  /**
   * Embedding vs Referencing demonstration:
   * - Embedded subdocuments (`contextSnapshot`, `embeddedTimeline`) live inside one parent document:
   *   single-query reads and atomic single-doc writes, ideal for bounded snapshots that must preserve
   *   point-in-time state, at the cost of data duplication if source entities later change.
   * - Referenced documents (`monitorRef: ObjectId` -> `MonitorCatalog`) store a normalized identifier:
   *   updating shared monitor metadata reflects immediately on populated/$lookup reads and avoids
   *   hitting MongoDB's 16 MB document limit on growing child lists, at the cost of extra read work.
   */
  it('demonstrates embedded snapshots vs normalized document referencing ($lookup / populate)', async () => {
    const Catalog = getMonitorCatalogModel(connection);
    const Postmortem = getIncidentPostmortemModel(connection);

    const ownerId = randomUUID();
    const incidentId = randomUUID();
    const monitorId = randomUUID();

    // Create normalized parent monitor metadata document (referenced side).
    const catalog = await Catalog.create({
      ownerId,
      slug: 'checkout-v1',
      displayName: 'Checkout API v1',
      region: 'us-east-1',
    });

    // Postmortem embeds its small timeline array while referencing the shared MonitorCatalog via ObjectId.
    const postmortem = await Postmortem.create({
      ownerId,
      incidentId,
      monitorRef: catalog._id,
      summary: 'TLS handshake stall in eu-west fallback',
      embeddedTimeline: [
        { timestamp: '2026-06-01T10:00:00Z', note: 'Outage confirmed' },
        { timestamp: '2026-06-01T10:06:00Z', note: 'Traffic drained and recovered' },
      ],
    });

    // Meanwhile an AI analysis document embeds `contextSnapshot.monitorName` directly inside itself.
    const analysis = await repo.create({
      ownerId,
      incidentId,
      monitorId,
      promptVersion: AI_ANALYSIS_PROMPT_VERSION,
      model: 'gemini-2.5-flash',
      focusQuestion: null,
      analysis: {
        incidentSummary: 'Checkout API stalled during TLS handshake.',
        potentialCauses: ['Intermediate CA stall.'],
        supportingEvidence: ['3 checks failed with TLS_ERROR.'],
        suggestedInvestigationSteps: ['Inspect ingress TLS logs.'],
        recommendedActions: ['Verify edge certificate chain.'],
        confidenceLevel: 'HIGH',
        limitations: ['Backend app trace unavailable.'],
      },
      contextSnapshot: {
        monitorName: 'Checkout API v1',
        incidentStatus: 'RESOLVED',
        incidentSeverity: 'HIGH',
        checksAnalyzed: 3,
        failedChecksInWindow: 3,
        avgLatencyMs: null,
      },
    });

    // Update the canonical monitor name in MonitorCatalog:
    await Catalog.updateOne({ _id: catalog._id }, { $set: { displayName: 'Checkout API v2' } });

    // Referenced lookup reflects the updated shared document without rewriting Postmortem rows.
    const populated = await Postmortem.findById(postmortem._id).populate<{
      monitorRef: { displayName: string; region: string };
    }>('monitorRef');
    expect(populated?.monitorRef.displayName).toBe('Checkout API v2');
    expect(populated?.embeddedTimeline).toHaveLength(2);

    // Embedded snapshot intentionally preserves the point-in-time name captured when analyzed.
    const storedAnalysis = await repo.findById(ownerId, incidentId, analysis.id);
    expect(storedAnalysis?.contextSnapshot.monitorName).toBe('Checkout API v1');
  });

  it('executes MongoDB aggregation pipeline ($match, $group, $project, $sort) for API check rollups', async () => {
    const Telemetry = getTelemetryCheckModel(connection);
    const alice = randomUUID();
    const bob = randomUUID();
    const paymentsId = randomUUID();
    const authId = randomUUID();
    const now = new Date('2026-06-01T12:00:00.000Z');
    const inWindow = (minsAgo: number) => new Date(now.getTime() - minsAgo * 60_000);

    await Telemetry.insertMany([
      // Payments API: 4 checks in window -> 2 passing (100ms, 200ms), 2 failing -> failureRate 0.5, avg 150ms
      {
        ownerId: alice,
        monitorId: paymentsId,
        monitorName: 'Payments',
        outcome: 'SUCCESS',
        latencyMs: 100,
        checkedAt: inWindow(10),
      },
      {
        ownerId: alice,
        monitorId: paymentsId,
        monitorName: 'Payments',
        outcome: 'DEGRADED',
        latencyMs: 200,
        checkedAt: inWindow(8),
      },
      {
        ownerId: alice,
        monitorId: paymentsId,
        monitorName: 'Payments',
        outcome: 'FAILURE',
        latencyMs: null,
        checkedAt: inWindow(6),
      },
      {
        ownerId: alice,
        monitorId: paymentsId,
        monitorName: 'Payments',
        outcome: 'FAILURE',
        latencyMs: null,
        checkedAt: inWindow(4),
      },
      // Auth API: 4 checks in window -> 4 passing (50, 70, 80, 100ms), 0 failing -> failureRate 0, avg 75ms
      {
        ownerId: alice,
        monitorId: authId,
        monitorName: 'Auth',
        outcome: 'SUCCESS',
        latencyMs: 50,
        checkedAt: inWindow(12),
      },
      {
        ownerId: alice,
        monitorId: authId,
        monitorName: 'Auth',
        outcome: 'SUCCESS',
        latencyMs: 70,
        checkedAt: inWindow(9),
      },
      {
        ownerId: alice,
        monitorId: authId,
        monitorName: 'Auth',
        outcome: 'SUCCESS',
        latencyMs: 80,
        checkedAt: inWindow(5),
      },
      {
        ownerId: alice,
        monitorId: authId,
        monitorName: 'Auth',
        outcome: 'SUCCESS',
        latencyMs: 100,
        checkedAt: inWindow(2),
      },
      // Old record outside 1-hour window & another tenant's record (must be excluded by $match)
      {
        ownerId: alice,
        monitorId: authId,
        monitorName: 'Auth',
        outcome: 'FAILURE',
        latencyMs: null,
        checkedAt: inWindow(180),
      },
      {
        ownerId: bob,
        monitorId: randomUUID(),
        monitorName: 'Bob API',
        outcome: 'FAILURE',
        latencyMs: null,
        checkedAt: inWindow(3),
      },
    ]);

    const pipeline = buildCheckHealthAggregationPipeline({
      ownerId: alice,
      since: new Date(now.getTime() - 60 * 60_000),
    });
    const aggregated = await Telemetry.aggregate<{
      monitorId: string;
      monitorName: string;
      totalChecks: number;
      successfulChecks: number;
      failedChecks: number;
      avgResponseTimeMs: number | null;
      failureRate: number;
    }>(pipeline);

    expect(aggregated).toEqual([
      {
        monitorId: paymentsId,
        monitorName: 'Payments',
        totalChecks: 4,
        successfulChecks: 2,
        failedChecks: 2,
        avgResponseTimeMs: 150,
        failureRate: 0.5,
      },
      {
        monitorId: authId,
        monitorName: 'Auth',
        totalChecks: 4,
        successfulChecks: 4,
        failedChecks: 0,
        avgResponseTimeMs: 75,
        failureRate: 0,
      },
    ]);
  });
});
