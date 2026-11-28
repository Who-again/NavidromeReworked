import { describe, expect, it } from 'vitest';
import SparkMD5 from 'spark-md5';
import { buildSubsonicUrl, createSubsonicToken, normalizeServerUrl } from '../src/lib/subsonic/auth';
import { parseLrcText } from '../src/lib/subsonic/client';
import { useAuthStore } from '../src/stores/authStore';

describe('Subsonic auth & URL helpers', () => {
  it('normalizes trailing slashes and /rest suffix', () => {
    expect(normalizeServerUrl('https://music.example.com/')).toBe('https://music.example.com');
    expect(normalizeServerUrl('https://music.example.com/rest/')).toBe('https://music.example.com');
  });

  it('creates valid MD5 salt+token pair', () => {
    const { salt, token } = createSubsonicToken('secret123');
    expect(salt).toMatch(/^[0-9a-f]{16}$/);
    expect(token).toBe(SparkMD5.hash('secret123' + salt));
  });

  it('constructs Subsonic v1.16.1 JSON endpoint URLs', () => {
    const url = buildSubsonicUrl(
      {
        serverUrl: 'https://music.example.com/',
        username: 'alice',
        salt: 'abcd',
        token: 'ef01',
      },
      'getAlbumList2',
      { type: 'newest', size: 20 },
    );

    const parsed = new URL(url);
    expect(parsed.pathname).toBe('/rest/getAlbumList2.view');
    expect(parsed.searchParams.get('u')).toBe('alice');
    expect(parsed.searchParams.get('t')).toBe('ef01');
    expect(parsed.searchParams.get('s')).toBe('abcd');
    expect(parsed.searchParams.get('v')).toBe('1.16.1');
    expect(parsed.searchParams.get('f')).toBe('json');
    expect(parsed.searchParams.get('type')).toBe('newest');
    expect(parsed.searchParams.get('size')).toBe('20');
  });

  it('parses synced LRC lyrics into sorted millisecond timestamps', () => {
    const lrc = `[ti:Test]
[00:12.50]Second line
[00:03.10]First line`;

    const result = parseLrcText(lrc);
    expect(result.synced).toBe(true);
    expect(result.line).toEqual([
      { start: 3100, value: 'First line' },
      { start: 12500, value: 'Second line' },
    ]);
  });

  it('returns referentially stable SubsonicClient instances per active session', () => {
    const session = {
      id: 'https://music.example.com::alice',
      name: 'Example',
      serverUrl: 'https://music.example.com',
      username: 'alice',
      salt: 'abcd',
      token: 'ef01',
    };

    useAuthStore.setState({
      sessions: [session],
      activeSessionId: session.id,
    });

    const first = useAuthStore.getState().getClient();
    const second = useAuthStore.getState().getClient();
    expect(first).not.toBeNull();
    expect(first).toBe(second);

    useAuthStore.getState().setMusicFolderId('2');
    const updated = useAuthStore.getState().getClient();
    expect(updated).not.toBe(first);
  });
});
