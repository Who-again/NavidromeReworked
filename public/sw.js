const OFFLINE_CACHE_NAME = 'nr-offline-audio-v1';
const CACHEABLE_PATH_RE = /\/rest\/(?:stream|getCoverArt)(?:\.view)?$/i;

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((name) => name.startsWith('nr-offline-audio-') && name !== OFFLINE_CACHE_NAME)
          .map((name) => caches.delete(name)),
      );
      if (self.clients && typeof self.clients.claim === 'function') {
        await self.clients.claim();
      }
    })(),
  );
});

async function buildRangeResponse(cachedResponse, rangeHeader) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) return cachedResponse;

  const buffer = await cachedResponse.arrayBuffer();
  const total = buffer.byteLength;
  const rawStart = match[1];
  const rawEnd = match[2];

  if (!rawStart && !rawEnd) return cachedResponse;

  let start;
  let end;
  if (!rawStart) {
    const suffixLength = Number.parseInt(rawEnd, 10);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) {
      return new Response(null, {
        status: 416,
        headers: { 'Content-Range': `bytes */${total}` },
      });
    }
    start = Math.max(0, total - suffixLength);
    end = total - 1;
  } else {
    start = Number.parseInt(rawStart, 10);
    end = rawEnd ? Number.parseInt(rawEnd, 10) : total - 1;
  }

  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    start >= total ||
    end < start
  ) {
    return new Response(null, {
      status: 416,
      headers: { 'Content-Range': `bytes */${total}` },
    });
  }

  const clampedEnd = Math.min(end, total - 1);
  const sliced = buffer.slice(start, clampedEnd + 1);
  const headers = new Headers(cachedResponse.headers);
  headers.set('Content-Range', `bytes ${start}-${clampedEnd}/${total}`);
  headers.set('Content-Length', String(sliced.byteLength));
  headers.set('Accept-Ranges', 'bytes');

  return new Response(sliced, {
    status: 206,
    statusText: 'Partial Content',
    headers,
  });
}

async function handleCacheFirst(request) {
  try {
    const cache = await caches.open(OFFLINE_CACHE_NAME);
    const cached = await cache.match(request, { ignoreVary: true });
    if (cached) {
      const rangeHeader = request.headers.get('range');
      if (rangeHeader && cached.status === 200) {
        return await buildRangeResponse(cached, rangeHeader);
      }
      return cached;
    }
  } catch {
    // Fall through to network when Cache Storage is unavailable or errors.
  }

  return fetch(request);
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  if (!CACHEABLE_PATH_RE.test(url.pathname)) return;
  event.respondWith(handleCacheFirst(request));
});
