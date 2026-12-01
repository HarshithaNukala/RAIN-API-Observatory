import { createRemoteJWKSet } from 'jose';
import { createApp } from './app.js';
import { createTokenVerifier } from './auth/verify-token.js';
import { ConfigError, loadServerConfig, type ServerConfig } from './config.js';
import { createSecretBox } from './crypto/secret-box.js';
import { createDatabase } from './db/client.js';
import { createProfileStore } from './db/profiles.js';
import { loadDotEnv } from './env-file.js';
import { createLogger } from './logger.js';
import { createMonitorRepository } from './monitors/monitor-repository.js';
import { createMonitorService } from './monitors/monitor-service.js';
import { createAnalyticsRepository } from './analytics/analytics-repository.js';
import { createAnalyticsService } from './analytics/analytics-service.js';
import { createNotificationRepository } from './notifications/notification-repository.js';
import { createNotificationService } from './notifications/notification-service.js';
import { createStatusPageRepository } from './status-pages/status-page-repository.js';
import { createStatusPageService } from './status-pages/status-page-service.js';
import { createIncidentRepository } from './incidents/incident-repository.js';
import { createIncidentService } from './incidents/incident-service.js';
import { connectAiMongo, createAiAnalysisRepository } from './ai/ai-analysis-repository.js';
import { createAiAnalysisService } from './ai/ai-analysis-service.js';
import { createGeminiClient } from './ai/gemini-client.js';
import { createBillingRepository } from './billing/billing-repository.js';
import { createBillingService } from './billing/billing-service.js';
import { createPaymentGateway } from './billing/payment-gateway.js';
import { NOOP_CACHE, createRedisCache } from './cache/redis-cache.js';
import { createRealtimeHub, type RealtimePublisher } from './realtime/ws-hub.js';
import { loadBuiltWebSsrAssets } from './ssr/status-page-ssr.js';
import { safeError } from './safe-error.js';

loadDotEnv();

let config: ServerConfig;
try {
  config = loadServerConfig(process.env);
} catch (err) {
  if (err instanceof ConfigError) {
    console.error(`[api] ${err.message}\nSee .env.example for the required variables.`);
    process.exit(1);
  }
  throw err;
}

const logger = createLogger({
  service: 'api',
  level: config.logLevel,
  pretty: config.env === 'development',
});
const database = createDatabase(config.databaseUrl);
const jwks = createRemoteJWKSet(new URL(config.auth.jwksUrl), {
  timeoutDuration: 5_000,
  cooldownDuration: 30_000,
  cacheMaxAge: 10 * 60_000,
});

const profiles = createProfileStore(database.db);
const secretBox = createSecretBox(config.encryption);
const incidentRepository = createIncidentRepository(database.db);

const mongo = config.ai.mongodb
  ? await connectAiMongo(config.ai.mongodb.uri, config.ai.mongodb.dbName).catch((err: unknown) => {
      logger.warn(
        { error: safeError(err) },
        'mongodb unavailable; AI incident analysis storage disabled',
      );
      return null;
    })
  : null;

const geminiClient = config.ai.gemini
  ? createGeminiClient({ apiKey: config.ai.gemini.apiKey, model: config.ai.gemini.model })
  : null;

const cache = config.cache.redisUrl
  ? createRedisCache({ redisUrl: config.cache.redisUrl, logger })
  : NOOP_CACHE;

const verifyAccessToken = createTokenVerifier({
  issuer: config.auth.issuer,
  audience: config.auth.audience,
  jwks,
  legacyHs256Secret: config.auth.legacyHs256Secret,
});

const realtimeHub = createRealtimeHub({
  verifyAccessToken,
  logger: logger.child({ component: 'realtime' }),
  redisUrl: config.cache.redisUrl,
});

const realtimePublisher: RealtimePublisher = {
  async publish(ownerId, event) {
    realtimeHub.emitToUser(ownerId, event);
  },
  async close() {},
};

const analyticsService = createAnalyticsService({
  repository: createAnalyticsRepository(database.db),
  cache,
  cacheTtlSeconds: config.cache.analyticsTtlSeconds,
});

const billingService = createBillingService({
  repository: createBillingRepository(database.db),
  profiles,
  gateway: createPaymentGateway({
    provider: config.billing.provider,
    secretKey: config.billing.secretKey,
    webhookSecret: config.billing.webhookSecret,
  }),
  baseMonitorLimit: config.maxMonitorsPerUser,
  realtime: realtimePublisher,
});

const app = createApp({
  logger,
  corsOrigins: config.corsOrigins,
  trustProxy: config.trustProxy,
  verifyAccessToken,
  profiles,
  monitors: createMonitorService({
    repository: createMonitorRepository(database.db),
    profiles,
    secretBox,
    maxMonitorsPerUser: config.maxMonitorsPerUser,
    getQuotaLimit: (ownerId) =>
      billingService.resolveMonitorLimit(ownerId, config.maxMonitorsPerUser),
    onMutated: (ownerId) => analyticsService.invalidateOwner(ownerId),
    onCheckQueued: (ownerId, monitorId) => {
      realtimeHub.emitToUser(ownerId, {
        type: 'monitor.manual_check_queued',
        timestamp: new Date().toISOString(),
        payload: { monitorId },
      });
    },
  }),
  incidents: createIncidentService({
    repository: incidentRepository,
    onMutated: async (ownerId, incident) => {
      await analyticsService.invalidateOwner(ownerId);
      realtimeHub.emitToUser(ownerId, {
        type: 'incident.updated',
        timestamp: new Date().toISOString(),
        payload: {
          incidentId: incident.id,
          monitorId: incident.monitor.id,
          status: incident.status,
          severity: incident.severity,
        },
      });
    },
  }),
  aiAnalyses: createAiAnalysisService({
    incidentRepository,
    aiRepository: mongo ? createAiAnalysisRepository(mongo.connection) : null,
    geminiClient,
  }),
  analytics: analyticsService,
  statusPages: createStatusPageService({
    repository: createStatusPageRepository(database.db),
    profiles,
    cache,
  }),
  billing: billingService,
  enableSsr: true,
  ssrOptions: await loadBuiltWebSsrAssets(),
  notifications: createNotificationService({
    repository: createNotificationRepository(database.db),
    secretBox,
    emailConfigured: config.emailConfigured,
  }),
  readiness: async () => {
    const [db, auth] = await Promise.allSettled([
      database.ping(),
      // Signing keys must be fetchable for asymmetric tokens; reuse the cache when fresh.
      jwks.fresh ? Promise.resolve() : jwks.reload(),
    ]);
    if (db.status === 'rejected')
      logger.warn({ err: db.reason }, 'readiness: database unavailable');
    if (auth.status === 'rejected')
      logger.warn({ err: auth.reason }, 'readiness: JWKS unavailable');
    return {
      database: db.status === 'fulfilled' ? 'ok' : 'error',
      auth: auth.status === 'fulfilled' ? 'ok' : 'error',
    };
  },
});

const server = app.listen(config.port, (err?: Error) => {
  if (err) {
    logger.fatal({ err }, 'api failed to start');
    process.exit(1);
  }
  logger.info(
    { port: config.port, env: config.env, legacyHs256: Boolean(config.auth.legacyHs256Secret) },
    'api listening',
  );
});
realtimeHub.attach(server);

let shuttingDown = false;
function shutdown(signal: NodeJS.Signals): void {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'api shutting down');
  const force = setTimeout(() => {
    logger.error('api shutdown timed out; forcing exit');
    process.exit(1);
  }, 10_000);
  force.unref();
  void realtimeHub.close().finally(() => {
    server.close(() => {
      void Promise.allSettled([
        database.close(),
        cache.close(),
        mongo?.close() ?? Promise.resolve(),
      ]).finally(() => {
        logger.info('api stopped');
        clearTimeout(force);
      });
    });
    server.closeIdleConnections();
  });
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
