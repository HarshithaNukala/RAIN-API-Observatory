import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createTokenVerifier } from '../auth/verify-token.js';
import { TEST_AUDIENCE, TEST_ISSUER, createTestSigner } from '../test-support/tokens.js';
import { createRealtimeHub, type RealtimeHub } from './ws-hub.js';

const signer = await createTestSigner();
const verifyAccessToken = createTokenVerifier({
  issuer: TEST_ISSUER,
  audience: TEST_AUDIENCE,
  jwks: signer.jwks,
});

const openCleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (openCleanup.length > 0) {
    const fn = openCleanup.pop();
    if (fn) await fn();
  }
});

async function startTestHub(maxConnectionsPerUser = 5): Promise<{ url: string; hub: RealtimeHub }> {
  const server = createServer();
  const hub = createRealtimeHub({
    verifyAccessToken,
    logger: pino({ level: 'silent' }),
    maxConnectionsPerUser,
    authTimeoutMs: 500,
    heartbeatMs: 5_000,
  });
  hub.attach(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  openCleanup.push(async () => {
    await hub.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return { url: `ws://127.0.0.1:${port}/ws`, hub };
}

function nextMessage(ws: WebSocket): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for WS message')), 2_000);
    ws.once('message', (data) => {
      clearTimeout(timer);
      resolve(JSON.parse(data.toString('utf8')) as Record<string, unknown>);
    });
  });
}

function closeEvent(ws: WebSocket): Promise<{ code: number; reason: string }> {
  return new Promise((resolve) => {
    ws.once('close', (code, reason) => resolve({ code, reason: reason.toString('utf8') }));
  });
}

describe('WebSocket realtime hub', () => {
  it('authenticates via first message, enforces tenant isolation, and cleans up disconnects', async () => {
    const { url, hub } = await startTestHub();
    const aliceId = '11111111-1111-4111-8111-111111111111';
    const bobId = '22222222-2222-4222-8222-222222222222';
    const [aliceToken, bobToken] = await Promise.all([
      signer.sign({ sub: aliceId, email: 'alice@example.com' }),
      signer.sign({ sub: bobId, email: 'bob@example.com' }),
    ]);

    const aliceWs = new WebSocket(url);
    const bobWs = new WebSocket(url);
    await Promise.all([
      new Promise<void>((r) => aliceWs.once('open', () => r())),
      new Promise<void>((r) => bobWs.once('open', () => r())),
    ]);

    const aliceWelcomePromise = nextMessage(aliceWs);
    const bobWelcomePromise = nextMessage(bobWs);
    aliceWs.send(JSON.stringify({ type: 'auth', token: aliceToken }));
    bobWs.send(JSON.stringify({ type: 'auth', token: bobToken }));

    const [aliceWelcome, bobWelcome] = await Promise.all([aliceWelcomePromise, bobWelcomePromise]);
    expect(aliceWelcome.type).toBe('system.status');
    expect(bobWelcome.type).toBe('system.status');
    expect(hub.activeConnections).toBe(2);

    let bobReceivedAliceEvent = false;
    bobWs.on('message', () => {
      bobReceivedAliceEvent = true;
    });

    const aliceEventPromise = nextMessage(aliceWs);
    hub.emitToUser(aliceId, {
      type: 'monitor.status_changed',
      timestamp: new Date().toISOString(),
      payload: {
        monitorId: '33333333-3333-4333-8333-333333333333',
        monitorName: 'Payments API',
        status: 'DOWN',
      },
    });

    const received = await aliceEventPromise;
    expect(received.type).toBe('monitor.status_changed');
    expect(bobReceivedAliceEvent).toBe(false);

    aliceWs.close();
    bobWs.close();
    await new Promise((r) => setTimeout(r, 50));
    expect(hub.activeConnections).toBe(0);
  });

  it('rejects unauthenticated clients and enforces per-user connection limits', async () => {
    const { url } = await startTestHub(1);
    const aliceId = '11111111-1111-4111-8111-111111111111';
    const aliceToken = await signer.sign({ sub: aliceId, email: 'alice@example.com' });

    const unauthWs = new WebSocket(url);
    unauthWs.once('open', () =>
      unauthWs.send(JSON.stringify({ type: 'auth', token: 'invalid-jwt-token' })),
    );
    const rejected = await closeEvent(unauthWs);
    expect(rejected.code).toBe(4001);

    const first = new WebSocket(url, { headers: { Authorization: `Bearer ${aliceToken}` } });
    await nextMessage(first);

    const second = new WebSocket(url, { headers: { Authorization: `Bearer ${aliceToken}` } });
    const limitClosed = await closeEvent(second);
    expect(limitClosed.code).toBe(4008);
    first.close();
  });
});
