import { RealtimeEventSchema } from '@rain/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useAuth } from '@/auth/auth-context';
import { analyticsKeys } from '@/features/analytics/api';
import { billingKeys } from '@/features/billing/api';
import { incidentKeys } from '@/features/incidents/api';
import { monitorKeys } from '@/features/monitors/api';

export type RealtimeStatus = 'connected' | 'connecting' | 'reconnecting' | 'offline';

/**
 * Maintains an authenticated WebSocket stream (`/ws`) for live monitoring telemetry, incident
 * transitions, and billing updates. Automatically reconnects with exponential backoff and
 * refreshes affected React Query caches on every server-pushed event.
 */
export function useRealtimeUpdates(): { status: RealtimeStatus } {
  const { auth } = useAuth();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<RealtimeStatus>('offline');

  const accessToken = auth.status === 'signed-in' ? auth.session.access_token : null;

  useEffect(() => {
    if (!accessToken || typeof WebSocket !== 'function' || typeof window === 'undefined') {
      return;
    }

    let disposed = false;
    let socket: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;

    function connect() {
      if (disposed) return;
      setStatus(attempt === 0 ? 'connecting' : 'reconnecting');

      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
      socket = ws;

      ws.addEventListener('open', () => {
        ws.send(JSON.stringify({ type: 'auth', token: accessToken }));
      });

      ws.addEventListener('message', (msg) => {
        let decoded: unknown;
        try {
          decoded = JSON.parse(String(msg.data));
        } catch {
          return;
        }
        const parsed = RealtimeEventSchema.safeParse(decoded);
        if (!parsed.success) return;

        const event = parsed.data;
        if (event.type === 'system.status') {
          attempt = 0;
          setStatus('connected');
          return;
        }
        if (event.type === 'monitor.check_recorded' || event.type === 'monitor.status_changed') {
          void queryClient.invalidateQueries({ queryKey: monitorKeys.all });
          void queryClient.invalidateQueries({ queryKey: analyticsKeys.all });
          return;
        }
        if (event.type === 'monitor.manual_check_queued') {
          void queryClient.invalidateQueries({
            queryKey: monitorKeys.detail(event.payload.monitorId),
          });
          return;
        }
        if (event.type === 'incident.opened' || event.type === 'incident.resolved') {
          void queryClient.invalidateQueries({ queryKey: incidentKeys.all });
          void queryClient.invalidateQueries({ queryKey: monitorKeys.all });
          void queryClient.invalidateQueries({ queryKey: analyticsKeys.all });
          if (event.type === 'incident.opened') {
            toast.error(`Incident opened: ${event.payload.monitorName}`);
          } else {
            toast.success(`Incident resolved: ${event.payload.monitorName}`);
          }
          return;
        }
        if (event.type === 'incident.updated') {
          void queryClient.invalidateQueries({ queryKey: incidentKeys.all });
          return;
        }
        if (event.type === 'billing.updated') {
          void queryClient.invalidateQueries({ queryKey: billingKeys.all });
          void queryClient.invalidateQueries({ queryKey: monitorKeys.lists() });
        }
      });

      ws.addEventListener('close', (ev) => {
        if (disposed || ev.code === 4001) {
          setStatus('offline');
          return;
        }
        attempt += 1;
        setStatus('reconnecting');
        const delayMs = Math.min(30_000, 1000 * 2 ** Math.min(attempt - 1, 5));
        reconnectTimer = setTimeout(connect, delayMs);
      });
    }

    connect();

    return () => {
      disposed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      socket?.close(1000, 'Signed out or unmounted');
      setStatus('offline');
    };
  }, [accessToken, queryClient]);

  return { status: accessToken ? status : 'offline' };
}
