import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { StatusPageSlugSchema, escapeJsonForHtmlScript, type PublicStatusPage } from '@rain/shared';
import { Router, type RequestHandler } from 'express';
import type { StatusPageService } from '../status-pages/status-page-service.js';

export type PublicStatusRenderer = (page: PublicStatusPage) => string;

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function defaultRenderBody(page: PublicStatusPage): string {
  const statusLabels: Record<PublicStatusPage['overallStatus'], string> = {
    HEALTHY: 'All systems operational',
    DEGRADED: 'Degraded performance',
    DOWN: 'Service outage',
    UNKNOWN: 'No checks recorded yet',
  };
  const services = page.services
    .map(
      (s) =>
        `<li><span>${escapeHtml(s.name)}</span> — <strong>${escapeHtml(s.status)}</strong>` +
        `${s.availabilityPercent !== null ? ` (${s.availabilityPercent.toFixed(2)}% uptime)` : ''}</li>`,
    )
    .join('');
  return `<main class="rain-ssr-status" data-ssr="true">
  <header>
    <h1>${escapeHtml(page.title)}</h1>
    ${page.description ? `<p>${escapeHtml(page.description)}</p>` : ''}
    <p data-overall-status="${escapeHtml(page.overallStatus)}">${escapeHtml(statusLabels[page.overallStatus])}</p>
  </header>
  <section aria-label="Services"><ul>${services || '<li>No monitored services published yet.</li>'}</ul></section>
</main>`;
}

export interface StatusPageSsrOptions {
  /** Optional React 19 `renderToString` adapter loaded from Vite SSR bundle (`entry-server.js`). */
  renderBody?: PublicStatusRenderer;
  /** Optional HTML shell (such as built `apps/web/dist/index.html`) to inject SSR markup into. */
  indexHtmlTemplate?: string;
}

/**
 * Loads Vite's built React SSR renderer and client HTML template if `apps/web` has been built,
 * returning undefined options in API-only environments where static assets live in Nginx.
 */
export async function loadBuiltWebSsrAssets(): Promise<StatusPageSsrOptions> {
  const here = dirname(fileURLToPath(import.meta.url));
  const webRoot = resolve(here, '../../../web');
  const ssrEntry = resolve(webRoot, 'dist-server/entry-server.js');
  const indexHtmlPath = resolve(webRoot, 'dist/index.html');

  const options: StatusPageSsrOptions = {};
  if (existsSync(indexHtmlPath)) {
    options.indexHtmlTemplate = readFileSync(indexHtmlPath, 'utf8');
  }
  if (existsSync(ssrEntry)) {
    const mod = (await import(pathToFileURL(ssrEntry).href)) as {
      renderPublicStatusPage?: PublicStatusRenderer;
    };
    if (typeof mod.renderPublicStatusPage === 'function') {
      options.renderBody = mod.renderPublicStatusPage;
    }
  }
  return options;
}

export function renderPublicStatusDocument(
  slug: string,
  page: PublicStatusPage,
  options: StatusPageSsrOptions = {},
): string {
  const bodyHtml = (options.renderBody ?? defaultRenderBody)(page);
  const title = `${escapeHtml(page.title)} · Status`;
  const description = escapeHtml(
    page.description ?? `${page.title} live service uptime and incident status page.`,
  );
  const hydrationScript = `<script id="rain-ssr-state">window.__RAIN_SSR_DATA__=${escapeJsonForHtmlScript({ slug, page })};</script>`;

  if (options.indexHtmlTemplate) {
    return options.indexHtmlTemplate
      .replace(/<title>.*?<\/title>/i, `<title>${title}</title>`)
      .replace(
        /<meta\s+name="description"\s+content="[^"]*"\s*\/?>/i,
        `<meta name="description" content="${description}" />`,
      )
      .replace('<div id="root"></div>', `<div id="root">${bodyHtml}</div>${hydrationScript}`);
  }

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="description" content="${description}" />
    <title>${title}</title>
  </head>
  <body>
    <div id="root">${bodyHtml}</div>
    ${hydrationScript}
  </body>
</html>`;
}

/**
 * Server-Side Rendering router for public status pages (`/status/:slug`). Authenticated `/app/*`
 * routes stay client-rendered because they rely on browser Supabase session storage.
 */
export function publicStatusSsrRouter(
  service: StatusPageService,
  options: StatusPageSsrOptions = {},
): Router {
  const router = Router();

  const handler: RequestHandler = async (req, res, next) => {
    const parsed = StatusPageSlugSchema.safeParse(req.params.slug);
    if (!parsed.success) {
      res
        .status(404)
        .type('html')
        .send('<!doctype html><title>Status page not found</title><h1>Status page not found</h1>');
      return;
    }
    try {
      const page = await service.publicView(parsed.data);
      const html = renderPublicStatusDocument(parsed.data, page, options);
      res.setHeader('Cache-Control', 'public, max-age=15, stale-while-revalidate=30');
      res.status(200).type('html').send(html);
    } catch (err) {
      if ((err as { status?: number }).status === 404) {
        res
          .status(404)
          .type('html')
          .send(
            '<!doctype html><title>Status page not found</title><h1>Status page not found</h1>',
          );
        return;
      }
      next(err);
    }
  };

  router.get('/status/:slug', handler);
  return router;
}
