import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

describe('Docker & Compose configuration hardening', () => {
  it('excludes .env, secrets, node_modules, and build artifacts via .dockerignore', () => {
    const dockerignorePath = resolve(repoRoot, '.dockerignore');
    expect(existsSync(dockerignorePath)).toBe(true);
    const lines = readFileSync(dockerignorePath, 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim());
    expect(lines).toEqual(
      expect.arrayContaining(['node_modules', '.env', '.env.*', 'dist', '.git']),
    );
  });

  it('builds apps/server with multi-stage Node alpine, non-root USER, HEALTHCHECK, and no baked secrets', () => {
    const df = readFileSync(resolve(repoRoot, 'apps/server/Dockerfile'), 'utf8');
    expect(df).toContain('AS builder');
    expect(df).toContain('AS runner');
    expect(df).toContain('npm ci --omit=dev');
    expect(df).toContain('USER rain');
    expect(df).toContain('ENV NODE_ENV=production');
    expect(df).toContain('HEALTHCHECK');
    expect(df).not.toMatch(/COPY\s+\.env/i);
  });

  it('builds apps/web with multi-stage unprivileged Nginx and WebSocket proxy rules', () => {
    const df = readFileSync(resolve(repoRoot, 'apps/web/Dockerfile'), 'utf8');
    const nginx = readFileSync(resolve(repoRoot, 'apps/web/nginx.conf'), 'utf8');
    expect(df).toContain('AS builder');
    expect(df).toContain('nginxinc/nginx-unprivileged');
    expect(df).toContain('HEALTHCHECK');
    expect(nginx).toContain('location /ws');
    expect(nginx).toContain('proxy_set_header Upgrade $http_upgrade');
    expect(nginx).toContain('location /api/');
  });

  it('wires postgres, redis, mongo, api, worker, and web cleanly in docker-compose.yml', () => {
    const compose = readFileSync(resolve(repoRoot, 'docker-compose.yml'), 'utf8');
    for (const service of ['postgres:', 'redis:', 'mongo:', 'api:', 'worker:', 'web:']) {
      expect(compose).toContain(service);
    }
    expect(compose).toContain('condition: service_healthy');
    expect(compose).toContain('redis-cli');
    expect(compose).toContain('pg_isready');
  });
});
