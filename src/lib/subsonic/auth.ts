import SparkMD5 from 'spark-md5';

export const SUBSONIC_API_VERSION = '1.16.1';
export const SUBSONIC_CLIENT_NAME = 'NavidromeReworked';

export interface ServerSession {
  id: string;
  name: string;
  serverUrl: string;
  username: string;
  salt: string;
  token: string;
  musicFolderId?: string;
}

export function normalizeServerUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  return trimmed.replace(/\/rest$/i, '');
}

export function createSubsonicToken(password: string): { salt: string; token: string } {
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  const salt = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  const token = SparkMD5.hash(password + salt);
  return { salt, token };
}

export function buildSubsonicUrl(
  session: Pick<ServerSession, 'serverUrl' | 'username' | 'salt' | 'token'>,
  endpoint: string,
  params: Record<string, string | number | boolean | undefined | null> = {},
): string {
  const base = normalizeServerUrl(session.serverUrl);
  const cleanEndpoint = endpoint.replace(/^\/+/, '').replace(/\.view$/i, '');
  const search = new URLSearchParams();

  search.set('u', session.username);
  search.set('t', session.token);
  search.set('s', session.salt);
  search.set('v', SUBSONIC_API_VERSION);
  search.set('c', SUBSONIC_CLIENT_NAME);
  search.set('f', 'json');

  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      search.set(key, String(value));
    }
  }

  return `${base}/rest/${cleanEndpoint}.view?${search.toString()}`;
}
