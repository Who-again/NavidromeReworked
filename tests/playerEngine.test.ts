// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InternetRadioStation, SubsonicSong } from '@/lib/subsonic/types';

const toastMock = vi.hoisted(() => ({
  info: vi.fn(),
  error: vi.fn(),
}));

const clientMock = vi.hoisted(() => ({
  getStreamUrl: vi.fn((id: string, opts?: { format?: string; maxBitRate?: number }) => {
    return `http://localhost:4533/rest/stream?id=${id}&format=${opts?.format ?? 'raw'}`;
  }),
  getCoverArtUrl: vi.fn((id?: string) => (id ? `http://localhost:4533/rest/getCoverArt?id=${id}` : '')),
  scrobble: vi.fn(() => Promise.resolve()),
}));

vi.mock('sonner', () => ({
  toast: toastMock,
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: {
    getState: () => ({
      getClient: () => clientMock,
    }),
  },
}));

vi.mock('@/stores/playerStore', () => ({
  usePlayerStore: {
    getState: () => ({
      crossfadeSeconds: 0,
      smartAlbumCrossfade: true,
      playbackRate: 1,
      abLoop: { a: null, b: null },
      sleepTimer: { mode: 'off', endsAt: null },
      cancelSleepTimer: vi.fn(),
    }),
    subscribe: () => () => {},
  },
}));

vi.mock('@/stores/settingsStore', () => ({
  useSettingsStore: {
    getState: () => ({
      eqEnabled: false,
      eqBands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      eqPreAmp: 0,
    }),
    subscribe: () => () => {},
  },
}));

class FakeAudioElement extends EventTarget {
  crossOrigin: string | null = null;
  preload = 'auto';
  volume = 1;
  paused = true;
  duration = NaN;
  private _src = '';
  private _currentTime = 0;
  playImpl: (() => Promise<void>) | null = null;

  get src() {
    return this._src;
  }

  set src(val: string) {
    this._src = val;
    this._currentTime = 0;
  }

  get currentTime() {
    return this._currentTime;
  }

  set currentTime(val: number) {
    this._currentTime = val;
  }

  play = vi.fn(async () => {
    if (this.playImpl) {
      await this.playImpl();
    }
    this.paused = false;
  });

  pause = vi.fn(() => {
    this.paused = true;
  });

  load = vi.fn();

  removeAttribute(name: string) {
    if (name === 'src') {
      this._src = '';
    }
  }
}

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeSong(id: string, duration = 200): SubsonicSong {
  return {
    id,
    title: `Title ${id}`,
    artist: 'Artist',
    album: 'Album',
    duration,
  };
}

function makeRadio(id = 'radio-1'): InternetRadioStation {
  return {
    id,
    name: 'Test Radio',
    streamUrl: 'http://radio.example.com/stream.mp3',
  };
}

describe('playerEngine', () => {
  let createdAudios: FakeAudioElement[];
  let mediaHandlers: Map<string, (details?: unknown) => void>;
  let mediaSessionMock: {
    metadata: unknown;
    playbackState: string;
    setActionHandler: ReturnType<typeof vi.fn>;
  };
  let createdGainNodes: Array<{ gain: { value: number; setTargetAtTime: ReturnType<typeof vi.fn> }; connect: ReturnType<typeof vi.fn> }>;
  let audioCtxMock: {
    state: AudioContextState;
    currentTime: number;
    destination: object;
    resume: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
    createMediaElementSource: ReturnType<typeof vi.fn>;
    createGain: ReturnType<typeof vi.fn>;
    createAnalyser: ReturnType<typeof vi.fn>;
  };

  let callbacks: {
    onTimeUpdate: ReturnType<typeof vi.fn>;
    onPlayStateChange: ReturnType<typeof vi.fn>;
    onBufferingChange: ReturnType<typeof vi.fn>;
    onEnded: ReturnType<typeof vi.fn>;
    onNextTrack: ReturnType<typeof vi.fn>;
    onPrevTrack: ReturnType<typeof vi.fn>;
    getNextTrack: ReturnType<typeof vi.fn>;
  };

  let playerEngine: typeof import('../src/lib/audio/playerEngine').playerEngine;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();

    createdAudios = [];
    vi.stubGlobal(
      'Audio',
      vi.fn(() => {
        const el = new FakeAudioElement();
        createdAudios.push(el);
        return el;
      }),
    );

    mediaHandlers = new Map();
    mediaSessionMock = {
      metadata: null,
      playbackState: 'none',
      setActionHandler: vi.fn((action: string, handler: (details?: unknown) => void) => {
        mediaHandlers.set(action, handler);
      }),
    };
    Object.defineProperty(navigator, 'mediaSession', {
      configurable: true,
      writable: true,
      value: mediaSessionMock,
    });
    vi.stubGlobal(
      'MediaMetadata',
      vi.fn((init: unknown) => init),
    );

    createdGainNodes = [];
    audioCtxMock = {
      state: 'running',
      currentTime: 0,
      destination: {},
      resume: vi.fn(() => Promise.resolve()),
      close: vi.fn(() => Promise.resolve()),
      createMediaElementSource: vi.fn(() => ({ connect: vi.fn() })),
      createGain: vi.fn(() => {
        const node = {
          gain: { value: 1, setTargetAtTime: vi.fn() },
          connect: vi.fn(),
        };
        createdGainNodes.push(node);
        return node;
      }),
      createAnalyser: vi.fn(() => ({
        fftSize: 256,
        smoothingTimeConstant: 0.82,
        connect: vi.fn(),
        getByteFrequencyData: vi.fn(),
      })),
    };
    vi.stubGlobal(
      'AudioContext',
      vi.fn(() => audioCtxMock),
    );

    callbacks = {
      onTimeUpdate: vi.fn(),
      onPlayStateChange: vi.fn(),
      onBufferingChange: vi.fn(),
      onEnded: vi.fn(),
      onNextTrack: vi.fn(),
      onPrevTrack: vi.fn(),
      getNextTrack: vi.fn(() => null),
    };

    const mod = await import('../src/lib/audio/playerEngine');
    playerEngine = mod.playerEngine;
    playerEngine.bindCallbacks(callbacks);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('ignores stale AbortError from rapid playSong(A) then playSong(B)', async () => {
    const primary = createdAudios[0];
    const deferredA = createDeferred<void>();
    const deferredB = createDeferred<void>();
    let playCall = 0;
    primary.playImpl = () => {
      playCall++;
      return playCall === 1 ? deferredA.promise : deferredB.promise;
    };

    const pA = playerEngine.playSong(makeSong('song-a'), true);
    const pB = playerEngine.playSong(makeSong('song-b'), true);

    callbacks.onBufferingChange.mockClear();

    deferredA.reject(new DOMException('The play() request was interrupted', 'AbortError'));
    await pA;

    expect(callbacks.onBufferingChange).not.toHaveBeenCalledWith(false);
    expect(clientMock.scrobble).not.toHaveBeenCalledWith('song-a', false);

    deferredB.resolve();
    await pB;

    expect(clientMock.scrobble).toHaveBeenCalledWith('song-b', false);
    expect(clientMock.scrobble).toHaveBeenCalledTimes(1);
  });

  it('aborts stale playSong(A) after suspended audioCtx.resume() resolves when playSong(B) superseded it', async () => {
    const primary = createdAudios[0];
    const resumeDeferred = createDeferred<void>();
    audioCtxMock.state = 'suspended';
    audioCtxMock.resume = vi.fn(() => resumeDeferred.promise);

    const pA = playerEngine.playSong(makeSong('song-suspended-a'), true);
    audioCtxMock.state = 'running';
    audioCtxMock.resume = vi.fn(() => Promise.resolve());
    const pB = playerEngine.playSong(makeSong('song-suspended-b'), true);

    await pB;
    expect(primary.src).toContain('id=song-suspended-b');

    resumeDeferred.resolve();
    await pA;

    expect(primary.src).toContain('id=song-suspended-b');
    expect(clientMock.scrobble).not.toHaveBeenCalledWith('song-suspended-a', false);
  });

  it('seek(10) reports finite song.duration when element duration is Infinity', async () => {
    const primary = createdAudios[0];
    await playerEngine.playSong(makeSong('song-inf', 215), true);
    primary.duration = Infinity;

    playerEngine.seek(10);

    expect(callbacks.onTimeUpdate).toHaveBeenCalledWith(10, 215);
  });

  it('MediaSession play handler does not pause when already playing and updates playbackState', async () => {
    const primary = createdAudios[0];
    await playerEngine.playSong(makeSong('song-ms'), true);
    primary.paused = false;
    primary.dispatchEvent(new Event('play'));
    expect(mediaSessionMock.playbackState).toBe('playing');

    primary.pause.mockClear();
    primary.play.mockClear();

    const playHandler = mediaHandlers.get('play');
    expect(playHandler).toBeDefined();
    playHandler?.({ action: 'play' });

    expect(primary.pause).not.toHaveBeenCalled();

    primary.paused = true;
    primary.dispatchEvent(new Event('pause'));
    expect(mediaSessionMock.playbackState).toBe('paused');

    playHandler?.({ action: 'play' });
    await Promise.resolve();
    expect(primary.play).toHaveBeenCalledTimes(1);
  });

  it('scrobbles on background-tab throttled timeupdate (>5s) and flushes final delta on ended', async () => {
    vi.useFakeTimers();
    const primary = createdAudios[0];
    const song = makeSong('song-bg', 120); // target = min(120*0.5, 240) = 60s
    primary.duration = 120;

    await playerEngine.playSong(song, true);
    primary.paused = false;
    primary.dispatchEvent(new Event('play'));

    vi.advanceTimersByTime(20_000);
    primary.currentTime = 20;
    primary.dispatchEvent(new Event('timeupdate'));

    vi.advanceTimersByTime(20_000);
    primary.currentTime = 40;
    primary.dispatchEvent(new Event('timeupdate'));

    expect(clientMock.scrobble).not.toHaveBeenCalledWith('song-bg', true);

    vi.advanceTimersByTime(25_000);
    primary.currentTime = 120;
    primary.dispatchEvent(new Event('ended'));

    expect(clientMock.scrobble).toHaveBeenCalledWith('song-bg', true);
    expect(callbacks.onEnded).toHaveBeenCalledTimes(1);
  });

  it('does not falsely credit skipped seconds when seeking forward', async () => {
    vi.useFakeTimers();
    const primary = createdAudios[0];
    const song = makeSong('song-seek', 120); // target = 60s
    primary.duration = 120;

    await playerEngine.playSong(song, true);
    primary.paused = false;
    primary.dispatchEvent(new Event('play'));

    playerEngine.seek(100);
    vi.advanceTimersByTime(20_000);
    primary.currentTime = 120;
    primary.dispatchEvent(new Event('ended'));

    expect(clientMock.scrobble).not.toHaveBeenCalledWith('song-seek', true);
  });

  it('setStreamQuality restores resumeAt on loadedmetadata and clears buffering on play failure', async () => {
    const primary = createdAudios[0];
    await playerEngine.playSong(makeSong('song-qual', 200), true);
    primary.paused = false;
    primary.currentTime = 42;

    const qualityPromise = playerEngine.setStreamQuality('opus-192');
    // Simulate browser resetting currentTime to 0 before metadata loads
    primary.currentTime = 0;
    primary.dispatchEvent(new Event('loadedmetadata'));
    await qualityPromise;

    expect(primary.currentTime).toBe(42);
    expect(primary.src).toContain('format=opus');

    // Now verify catch branch clears buffering when play() rejects
    primary.playImpl = () => Promise.reject(new Error('network error'));
    callbacks.onBufferingChange.mockClear();
    await playerEngine.setStreamQuality('mp3-320');
    expect(callbacks.onBufferingChange).toHaveBeenCalledWith(false);
  });

  it('radio error fallback does not disable Web Audio for subsequent playSong', async () => {
    const primary = createdAudios[0];
    const directAudio = createdAudios.find((el, idx) => idx > 0 && !el.crossOrigin);

    await playerEngine.playRadio(makeRadio());
    expect(primary.src).toBe('http://radio.example.com/stream.mp3');

    primary.dispatchEvent(new Event('error'));
    await Promise.resolve();

    expect(audioCtxMock.close).not.toHaveBeenCalled();
    expect(toastMock.info).not.toHaveBeenCalled();

    const fallbackEl = directAudio ?? createdAudios[createdAudios.length - 1];
    expect(fallbackEl.crossOrigin).toBeFalsy();
    expect(fallbackEl.src).toBe('http://radio.example.com/stream.mp3');
    expect(fallbackEl.play).toHaveBeenCalled();

    // Subsequent Subsonic song still uses primary CORS Web Audio element
    await playerEngine.playSong(makeSong('song-after-radio'), true);
    expect(primary.crossOrigin).toBe('anonymous');
    expect(primary.src).toContain('id=song-after-radio');
    expect(playerEngine.getFrequencyData(new Uint8Array(32))).toBe(true);
  });

  it('Subsonic CORS fallback shows toast and scrobbles only when directAudio succeeds, and errors if both fail', async () => {
    const primary = createdAudios[0];
    const directAudio = createdAudios.find((el, idx) => idx > 0 && !el.crossOrigin);
    expect(directAudio).toBeDefined();

    primary.playImpl = () => Promise.reject(new Error('CORS blocked'));
    await playerEngine.playSong(makeSong('song-cors'), true);
    clientMock.scrobble.mockClear();

    primary.dispatchEvent(new Event('error'));
    await Promise.resolve();

    expect(toastMock.info).toHaveBeenCalledTimes(1);
    expect(clientMock.scrobble).toHaveBeenCalledWith('song-cors', false);

    // Next song uses directAudio directly when subsonicCorsBlocked is confirmed, and if directAudio errors -> toast.error
    directAudio!.playImpl = () => Promise.reject(new Error('404'));
    await playerEngine.playSong(makeSong('song-404'), true);
    callbacks.onBufferingChange.mockClear();
    directAudio!.dispatchEvent(new Event('error'));

    expect(callbacks.onBufferingChange).toHaveBeenCalledWith(false);
    expect(toastMock.error).toHaveBeenCalledWith('Failed to play audio stream');
  });

  it('initializes volumeNode.gain.value to 0 synchronously when starting muted', async () => {
    playerEngine.setVolume(0.75, true);
    await playerEngine.playSong(makeSong('song-muted'), true);

    // volumeNode is the 2nd GainNode created (replayGainNode first, volumeNode second)
    expect(createdGainNodes.length).toBeGreaterThanOrEqual(2);
    const volumeNode = createdGainNodes[1];
    expect(volumeNode.gain.value).toBe(0);
  });

  it('stop() clears src on all elements, resets mediaSession, and cancels pending playSong', async () => {
    const primary = createdAudios[0];
    const deferred = createDeferred<void>();
    primary.playImpl = () => deferred.promise;

    const p = playerEngine.playSong(makeSong('song-stop'), true);
    expect(mediaSessionMock.metadata).not.toBeNull();

    playerEngine.stop();

    for (const el of createdAudios) {
      expect(el.pause).toHaveBeenCalled();
      expect(el.src).toBe('');
      expect(el.load).toHaveBeenCalled();
    }
    expect(mediaSessionMock.metadata).toBeNull();
    expect(mediaSessionMock.playbackState).toBe('none');

    deferred.resolve();
    await p;
    expect(clientMock.scrobble).not.toHaveBeenCalledWith('song-stop', false);
  });
});
