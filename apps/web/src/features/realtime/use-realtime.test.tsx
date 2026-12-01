// @vitest-environment jsdom
import type { Session, SupabaseClient } from '@supabase/supabase-js';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthContext, type AuthContextValue } from '@/auth/auth-context';
import { createApiClient } from '@/lib/api-client';
import { useRealtimeUpdates } from './use-realtime';

class MockWebSocket {
  static instances: MockWebSocket[] = [];
  static readonly OPEN = 1;
  readyState = 0;
  sent: string[] = [];
  private listeners = new Map<string, Array<(ev: unknown) => void>>();

  constructor(readonly url: string) {
    MockWebSocket.instances.push(this);
  }

  addEventListener(type: string, cb: (ev: unknown) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(cb);
    this.listeners.set(type, list);
  }

  send(data: string) {
    this.sent.push(data);
  }

  close(code = 1000, reason = '') {
    this.readyState = 3;
    this.emit('close', { code, reason });
  }

  emit(type: string, ev: unknown) {
    if (type === 'open') this.readyState = 1;
    for (const cb of this.listeners.get(type) ?? []) cb(ev);
  }
}

function StatusProbe() {
  const { status } = useRealtimeUpdates();
  return <div data-testid="ws-status">{status}</div>;
}

describe('useRealtimeUpdates WebSocket client', () => {
  const originalWs = globalThis.WebSocket;

  afterEach(() => {
    MockWebSocket.instances = [];
    globalThis.WebSocket = originalWs;
    vi.useRealTimers();
  });

  it('authenticates on connect, invalidates query caches on server events, and reconnects after disconnect', async () => {
    vi.useFakeTimers();
    globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;

    const queryClient = new QueryClient();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    const auth: AuthContextValue = {
      auth: {
        status: 'signed-in',
        session: { access_token: 'jwt-test-token-12345', user: { email: 'a@b.com' } } as Session,
      },
      supabase: {} as SupabaseClient,
      api: createApiClient({
        getAccessToken: async () => 'jwt-test-token-12345',
        refreshAccessToken: async () => null,
      }),
      signOut: async () => {},
    };

    render(
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider value={auth}>
          <StatusProbe />
        </AuthContext.Provider>
      </QueryClientProvider>,
    );

    expect(MockWebSocket.instances).toHaveLength(1);
    const first = MockWebSocket.instances[0]!;

    act(() => {
      first.emit('open', {});
    });
    expect(first.sent).toEqual([JSON.stringify({ type: 'auth', token: 'jwt-test-token-12345' })]);

    act(() => {
      first.emit('message', {
        data: JSON.stringify({
          type: 'system.status',
          timestamp: '2026-06-01T00:00:00.000Z',
          payload: { connected: true, workerBridge: 'in-process', activeConnections: 1 },
        }),
      });
    });
    expect(screen.getByTestId('ws-status')).toHaveTextContent('connected');

    act(() => {
      first.emit('message', {
        data: JSON.stringify({
          type: 'monitor.check_recorded',
          timestamp: '2026-06-01T00:00:01.000Z',
          payload: {
            monitorId: '11111111-1111-4111-8111-111111111111',
            monitorName: 'Payments',
            outcome: 'SUCCESS',
            status: 'HEALTHY',
            latencyMs: 42,
            statusCode: 200,
          },
        }),
      });
    });
    expect(invalidateSpy).toHaveBeenCalled();

    // Unexpected close triggers backoff reconnect.
    act(() => {
      first.emit('close', { code: 1006, reason: '' });
    });
    expect(screen.getByTestId('ws-status')).toHaveTextContent('reconnecting');

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(MockWebSocket.instances).toHaveLength(2);
  });
});
