// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SparkMD5 from 'spark-md5';
import { queryClient } from '../src/lib/queryClient';
import { playerEngine } from '../src/lib/audio/playerEngine';
import { buildSubsonicUrl, createSubsonicToken, normalizeServerUrl } from '../src/lib/subsonic/auth';
import { parseLrcText, SubsonicClient } from '../src/lib/subsonic/client';
import { useAuthStore } from '../src/stores/authStore';
import { usePlayerStore } from '../src/stores/playerStore';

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

describe('authStore session cleanup, trimming, and validation', () => {
  const sessionA = {
    id: 'https://a.example.com::alice',
    name: 'Server A',
    serverUrl: 'https://a.example.com',
    username: 'alice',
    salt: '1111',
    token: 'aaaa',
  };
  const sessionB = {
    id: 'https://b.example.com::bob',
    name: 'Server B',
    serverUrl: 'https://b.example.com',
    username: 'bob',
    salt: '2222',
    token: 'bbbb',
  };

  beforeEach(() => {
    localStorage.clear();
    queryClient.clear();
    vi.spyOn(playerEngine, 'stop').mockImplementation(() => undefined);
    useAuthStore.setState({ sessions: [], activeSessionId: null });
    usePlayerStore.setState({
      queue: [],
      originalQueue: [],
      currentIndex: -1,
      currentTrack: null,
      radioStation: null,
      isPlaying: false,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('login trims username in session id and handles relative serverUrl without Invalid URL error', async () => {
    vi.spyOn(SubsonicClient.prototype, 'ping').mockResolvedValue(
      { status: 'ok', version: '1.16.1' } as Awaited<ReturnType<SubsonicClient['ping']>>,
    );

    const created = await useAuthStore.getState().login({
      serverUrl: '/',
      username: '  alice  ',
      password: 'secret',
    });

    expect(created.id).toBe('::alice');
    expect(created.username).toBe('alice');
    expect(created.name).toBe('Local Server');
    expect(useAuthStore.getState().activeSessionId).toBe('::alice');
  });

  it('returns null from getActiveSession when activeSessionId is orphaned', () => {
    useAuthStore.setState({
      sessions: [sessionA],
      activeSessionId: 'https://missing.example.com::ghost',
    });

    expect(useAuthStore.getState().getActiveSession()).toBeNull();
  });

  it('logout clears playerStore and queryClient', () => {
    useAuthStore.setState({ sessions: [sessionA], activeSessionId: sessionA.id });
    usePlayerStore.setState({
      queue: [{ id: 's1', title: 'Song 1' }],
      originalQueue: [{ id: 's1', title: 'Song 1' }],
      currentIndex: 0,
      currentTrack: { id: 's1', title: 'Song 1' },
    });
    queryClient.setQueryData(['albums'], ['album-1']);

    useAuthStore.getState().logout();

    expect(useAuthStore.getState().activeSessionId).toBeNull();
    expect(usePlayerStore.getState().currentTrack).toBeNull();
    expect(usePlayerStore.getState().queue).toEqual([]);
    expect(queryClient.getQueryData(['albums'])).toBeUndefined();
  });

  it('switchSession validates target id and clears playerStore and queryClient on valid switch', () => {
    useAuthStore.setState({
      sessions: [sessionA, sessionB],
      activeSessionId: sessionA.id,
    });
    usePlayerStore.setState({
      queue: [{ id: 's1', title: 'Song 1' }],
      originalQueue: [{ id: 's1', title: 'Song 1' }],
      currentIndex: 0,
      currentTrack: { id: 's1', title: 'Song 1' },
    });
    queryClient.setQueryData(['albums'], ['album-1']);

    // Unknown session ID must be rejected without clearing playback/cache
    useAuthStore.getState().switchSession('non-existent');
    expect(useAuthStore.getState().activeSessionId).toBe(sessionA.id);
    expect(usePlayerStore.getState().queue).toHaveLength(1);
    expect(queryClient.getQueryData(['albums'])).toEqual(['album-1']);

    // Valid switch to different session clears playback and cache
    useAuthStore.getState().switchSession(sessionB.id);
    expect(useAuthStore.getState().activeSessionId).toBe(sessionB.id);
    expect(usePlayerStore.getState().currentTrack).toBeNull();
    expect(usePlayerStore.getState().queue).toEqual([]);
    expect(queryClient.getQueryData(['albums'])).toBeUndefined();
  });

  it('removeSession clears playerStore and queryClient only when removing active session', () => {
    useAuthStore.setState({
      sessions: [sessionA, sessionB],
      activeSessionId: sessionA.id,
    });
    usePlayerStore.setState({
      queue: [{ id: 's1', title: 'Song 1' }],
      originalQueue: [{ id: 's1', title: 'Song 1' }],
      currentIndex: 0,
      currentTrack: { id: 's1', title: 'Song 1' },
    });
    queryClient.setQueryData(['albums'], ['album-1']);

    // Removing inactive session preserves active playback and cache
    useAuthStore.getState().removeSession(sessionB.id);
    expect(useAuthStore.getState().activeSessionId).toBe(sessionA.id);
    expect(usePlayerStore.getState().queue).toHaveLength(1);
    expect(queryClient.getQueryData(['albums'])).toEqual(['album-1']);

    // Removing active session clears playback and cache
    useAuthStore.getState().removeSession(sessionA.id);
    expect(useAuthStore.getState().activeSessionId).toBeNull();
    expect(usePlayerStore.getState().currentTrack).toBeNull();
    expect(usePlayerStore.getState().queue).toEqual([]);
    expect(queryClient.getQueryData(['albums'])).toBeUndefined();
  });
});
