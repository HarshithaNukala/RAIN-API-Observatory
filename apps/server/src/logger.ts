import { pino, type DestinationStream, type Logger } from 'pino';
import type { LogLevel } from './config.js';

export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-api-key"]',
  'req.headers["x-goog-api-key"]',
  'res.headers["set-cookie"]',
  '*.password',
  '*.token',
  '*.accessToken',
  '*.access_token',
  '*.refreshToken',
  '*.refresh_token',
  '*.secret',
  '*.databaseUrl',
  '*.DATABASE_URL',
  '*.SUPABASE_JWT_SECRET',
  '*.apiKey',
  '*.RESEND_API_KEY',
  '*.GEMINI_API_KEY',
  '*.geminiApiKey',
  '*.MONGODB_URI',
  '*.mongodbUri',
  '*.ENCRYPTION_KEY',
  '*.signingSecret',
  '*.REDIS_URL',
  '*.redisUrl',
  '*.PAYMENT_SECRET_KEY',
  '*.PAYMENT_WEBHOOK_SECRET',
  'req.headers["stripe-signature"]',
  'req.headers["x-rain-signature"]',
];

export interface LoggerOptions {
  service: 'api' | 'worker';
  level: LogLevel;
  pretty?: boolean;
  destination?: DestinationStream;
}

export function createLogger({ service, level, pretty, destination }: LoggerOptions): Logger {
  const options = {
    level,
    base: { service },
    redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
    ...(pretty && !destination
      ? { transport: { target: 'pino-pretty', options: { translateTime: 'SYS:HH:MM:ss' } } }
      : {}),
  };
  return destination ? pino(options, destination) : pino(options);
}
