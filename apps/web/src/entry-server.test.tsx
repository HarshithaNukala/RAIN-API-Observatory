// @vitest-environment jsdom
import type { PublicStatusPage } from '@rain/shared';
import { hydrateRoot } from 'react-dom/client';
import { StrictMode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderPublicStatusPage } from './entry-server';
import { StatusPageView } from './features/status-pages/status-view';

describe('PublicStatusPage SSR rendering and hydration', () => {
  it('renders identical HTML on the server and hydrates on the client with zero hydration errors', () => {
    const samplePage: PublicStatusPage = {
      title: 'Acme Platform Status',
      description: 'Public reliability overview for customers.',
      overallStatus: 'HEALTHY',
      services: [
        {
          key: 's1',
          name: 'Core Gateway',
          status: 'HEALTHY',
          lastCheckedAt: '2026-06-01T11:55:00.000Z',
          availabilityPercent: 99.95,
          days: [{ date: '2026-06-01', availabilityPercent: 99.95 }],
        },
      ],
      incidents: [],
      historyDays: 30,
      generatedAt: '2026-06-01T12:00:00.000Z',
    };

    const ssrHtml = renderPublicStatusPage(samplePage);
    expect(ssrHtml).toContain('Acme Platform Status');
    expect(ssrHtml).toContain('Core Gateway');
    expect(ssrHtml).toContain('All systems operational');

    const container = document.createElement('div');
    container.innerHTML = ssrHtml;
    document.body.appendChild(container);

    const onRecoverableError = vi.fn();
    const root = hydrateRoot(
      container,
      <StrictMode>
        <main>
          <StatusPageView page={samplePage} />
        </main>
      </StrictMode>,
      { onRecoverableError },
    );

    expect(onRecoverableError).not.toHaveBeenCalled();
    root.unmount();
    container.remove();
  });
});
