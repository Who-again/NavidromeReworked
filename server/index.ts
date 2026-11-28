import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import { subsonicAuthMiddleware } from './authMiddleware.js';
import { checkSystemStatus, inspectUrl, searchYouTube, ytdlpJobManager } from './ytdlpService.js';

const app = new Hono();

const presetsSchema = z.object({
  audioFormat: z.enum(['opus', 'mp3', 'm4a', 'flac', 'best']).default('opus'),
  embedMetadata: z.boolean().default(true),
  embedThumbnail: z.boolean().default(true),
  squareCropThumbnail: z.boolean().default(true),
  writeSyncedLyrics: z.boolean().default(true),
  sponsorBlock: z.boolean().default(false),
  organizeByArtistAlbum: z.boolean().default(true),
  autoScan: z.boolean().default(true),
});

const downloadBodySchema = z.object({
  url: z.string().url(),
  artist: z.string().min(1).max(200),
  album: z.string().min(1).max(200),
  title: z.string().min(1).max(200),
  trackNumber: z.number().int().min(1).max(999).optional(),
  customSubfolder: z.string().max(200).optional(),
  thumbnail: z.string().url().optional(),
  options: presetsSchema,
});

app.get('/api/health', (c) => c.json({ ok: true }));

app.use('/api/ytdlp/*', subsonicAuthMiddleware);

app.get('/api/ytdlp/status', async (c) => {
  const status = await checkSystemStatus();
  return c.json(status);
});

app.post('/api/ytdlp/search', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({ query: z.string().min(1).max(200), limit: z.number().int().min(1).max(20).optional() }).safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid search query' }, 400);
  }
  try {
    const items = await searchYouTube(parsed.data.query, parsed.data.limit ?? 10);
    return c.json({ items });
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : 'Search failed' }, 500);
  }
});

app.post('/api/ytdlp/inspect', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = z
    .object({
      url: z.string().url(),
      mode: z.enum(['auto', 'single', 'playlist']).optional(),
    })
    .safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid URL' }, 400);
  }
  try {
    const result = await inspectUrl(parsed.data.url, parsed.data.mode ?? 'auto');
    return c.json(result);
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : 'Inspect failed' }, 500);
  }
});

app.get('/api/ytdlp/jobs', (c) => {
  return c.json({ jobs: ytdlpJobManager.listJobs() });
});

app.delete('/api/ytdlp/jobs', (c) => {
  const cleared = ytdlpJobManager.clearFinished();
  return c.json({ cleared });
});

app.post('/api/ytdlp/download', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = downloadBodySchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid download payload', details: parsed.error.flatten() }, 400);
  }
  try {
    const job = ytdlpJobManager.enqueue(parsed.data);
    return c.json({ job }, 202);
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : 'Failed to enqueue job' }, 400);
  }
});

app.delete('/api/ytdlp/jobs/:id', (c) => {
  const ok = ytdlpJobManager.cancel(c.req.param('id'));
  if (!ok) return c.json({ error: 'Job not found' }, 404);
  return c.json({ ok: true });
});

app.get('/api/ytdlp/events', (c) => {
  // Prevent Caddy & Cloudflare buffering, compression, or 100s idle disconnects
  c.header('Cache-Control', 'no-cache, no-transform');
  c.header('X-Accel-Buffering', 'no');

  return streamSSE(c, async (stream) => {
    await stream.writeSSE({
      event: 'snapshot',
      data: JSON.stringify({ jobs: ytdlpJobManager.listJobs() }),
    });

    const unsubscribe = ytdlpJobManager.subscribe((evt) => {
      if (evt.type === 'snapshot') {
        stream
          .writeSSE({
            event: 'snapshot',
            data: JSON.stringify({ jobs: evt.jobs }),
          })
          .catch(() => undefined);
      } else {
        stream
          .writeSSE({
            event: 'job',
            data: JSON.stringify(evt.job),
          })
          .catch(() => undefined);
      }
    });

    const heartbeat = setInterval(() => {
      stream.write(': ping\n\n').catch(() => undefined);
    }, 20_000);

    await new Promise<void>((resolve) => {
      stream.onAbort(() => {
        clearInterval(heartbeat);
        unsubscribe();
        resolve();
      });
    });
  });
});

const isDevDirect =
  Boolean(process.argv[1]?.endsWith('.ts')) || process.env.NODE_ENV === 'development';

// Serve built Vite SPA in production only
const clientDist = path.resolve(process.cwd(), 'dist/client');
if (!isDevDirect && fs.existsSync(clientDist)) {
  app.use('/*', serveStatic({ root: './dist/client' }));
  app.get('*', (c) => {
    const html = fs.readFileSync(path.join(clientDist, 'index.html'), 'utf8');
    return c.html(html);
  });
}

const port = isDevDirect
  ? Number(process.env.API_PORT) || 3001
  : Number(process.env.PORT) || 3000;

serve(
  {
    fetch: app.fetch,
    port,
  },
  (info) => {
    console.log(`NavidromeReworked companion server listening on http://0.0.0.0:${info.port}`);
  },
);
