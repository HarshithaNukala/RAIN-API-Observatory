import type { PublicStatusPage } from '@rain/shared';
import { StrictMode } from 'react';
import { renderToString } from 'react-dom/server';
import { StatusPageView } from '@/features/status-pages/status-view';

/**
 * Server-side renders a public status page into HTML markup without requiring a browser Supabase
 * session. Authenticated `/app/*` routes stay CSR-only and are never rendered through this entry.
 */
export function renderPublicStatusPage(page: PublicStatusPage): string {
  return renderToString(
    <StrictMode>
      <main>
        <StatusPageView page={page} />
      </main>
    </StrictMode>,
  );
}
