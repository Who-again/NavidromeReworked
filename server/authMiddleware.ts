import type { MiddlewareHandler } from 'hono';

interface CacheEntry {
  ok: boolean;
  expiresAt: number;
}

const verificationCache = new Map<string, CacheEntry>();
const CACHE_TTL_MS = 1000 * 60 * 5;

function normalizeBase(url: string): string {
  return url.trim().replace(/\/+$/, '').replace(/\/rest$/i, '');
}

export const subsonicAuthMiddleware: MiddlewareHandler = async (c, next) => {
  const serverHeader = c.req.header('x-subsonic-server');
  const user = c.req.header('x-subsonic-user');
  const token = c.req.header('x-subsonic-token');
  const salt = c.req.header('x-subsonic-salt');

  if (!serverHeader || !user || !token || !salt) {
    return c.json({ error: 'Missing Subsonic authentication headers' }, 401);
  }

  let parsedPublic: URL;
  try {
    parsedPublic = new URL(serverHeader);
    if (parsedPublic.protocol !== 'http:' && parsedPublic.protocol !== 'https:') {
      return c.json({ error: 'Invalid Subsonic server URL protocol' }, 401);
    }
  } catch {
    return c.json({ error: 'Invalid Subsonic server URL' }, 401);
  }

  const verifyBase = normalizeBase(process.env.NAVIDROME_INTERNAL_URL?.trim() || parsedPublic.toString());
  const cacheKey = `${verifyBase}::${user}::${token}::${salt}`;
  const cached = verificationCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    if (!cached.ok) {
      return c.json({ error: 'Unauthorized Subsonic session' }, 401);
    }
    await next();
    return;
  }

  const qs = new URLSearchParams({
    u: user,
    t: token,
    s: salt,
    v: '1.16.1',
    c: 'NavidromeReworkedBackend',
    f: 'json',
  });

  try {
    const res = await fetch(`${verifyBase}/rest/ping.view?${qs.toString()}`, {
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      return c.json({ error: `Navidrome verification HTTP ${res.status}` }, 401);
    }
    const data = (await res.json()) as {
      'subsonic-response'?: { status?: string; error?: { message?: string } };
    };
    const ok = data['subsonic-response']?.status === 'ok';
    verificationCache.set(cacheKey, { ok, expiresAt: Date.now() + CACHE_TTL_MS });

    if (!ok) {
      return c.json(
        { error: data['subsonic-response']?.error?.message ?? 'Invalid Subsonic credentials' },
        401,
      );
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to reach Navidrome server';
    return c.json({ error: `Auth check failed: ${message}` }, 502);
  }

  await next();
};
