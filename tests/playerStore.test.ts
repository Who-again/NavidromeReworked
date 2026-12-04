// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isEditableTarget } from '../src/hooks/useGlobalShortcuts';
import { playerEngine, type PlayerEngineCallbacks } from '../src/lib/audio/playerEngine';
import type { InternetRadioStation, SubsonicSong } from '../src/lib/subsonic/types';
import { usePlayerStore } from '../src/stores/playerStore';

function makeSong(id: string, title = id, duration = 180): SubsonicSong {
  return { id, title, duration };
}

function resetPlayerStore() {
  localStorage.clear();
  usePlayerStore.setState({
    queue: [],
    originalQueue: [],
    currentIndex: -1,
    currentTrack: null,
    radioStation: null,
    isPlaying: false,
    isBuffering: false,
    currentTime: 0,
    duration: 0,
    volume: 0.85,
    muted: false,
    shuffle: false,
    repeat: 'off',
    streamQuality: 'raw',
    replayGainMode: 'track',
    replayGainPreAmp: 0,
    rightPanelTab: 'queue',
    fullscreenOpen: false,
    playerPinned: false,
    playerPeekNonce: 0,
  });
}

describe('playerStore drawer tabs, floating dock state, and shortcut guards', () => {
  it('switches rightPanelTab cleanly without toggling closed on repeated/tab clicks', () => {
    usePlayerStore.setState({ rightPanelTab: 'queue' });

    usePlayerStore.getState().setRightPanelTab('lyrics');
    expect(usePlayerStore.getState().rightPanelTab).toBe('lyrics');

    usePlayerStore.getState().setRightPanelTab('lyrics');
    expect(usePlayerStore.getState().rightPanelTab).toBe('lyrics');

    usePlayerStore.getState().setRightPanelTab('details');
    expect(usePlayerStore.getState().rightPanelTab).toBe('details');

    usePlayerStore.getState().setRightPanelTab(null);
    expect(usePlayerStore.getState().rightPanelTab).toBeNull();
  });

  it('toggles rightPanelTab via toggleRightPanelTab', () => {
    usePlayerStore.setState({ rightPanelTab: 'queue' });

    usePlayerStore.getState().toggleRightPanelTab('lyrics');
    expect(usePlayerStore.getState().rightPanelTab).toBe('lyrics');

    usePlayerStore.getState().toggleRightPanelTab('lyrics');
    expect(usePlayerStore.getState().rightPanelTab).toBeNull();
  });

  it('toggles playerPinned and increments playerPeekNonce', () => {
    usePlayerStore.setState({ playerPinned: false, playerPeekNonce: 0 });

    usePlayerStore.getState().togglePlayerPinned();
    expect(usePlayerStore.getState().playerPinned).toBe(true);

    usePlayerStore.getState().bumpPlayerPeek();
    expect(usePlayerStore.getState().playerPeekNonce).toBe(1);
  });

  it('ignores shortcuts inside editable inputs and dialogs', () => {
    expect(isEditableTarget(null)).toBe(false);

    const div = document.createElement('div');
    expect(isEditableTarget(div)).toBe(false);

    const input = document.createElement('input');
    expect(isEditableTarget(input)).toBe(true);

    const textarea = document.createElement('textarea');
    expect(isEditableTarget(textarea)).toBe(true);

    const select = document.createElement('select');
    expect(isEditableTarget(select)).toBe(true);

    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    expect(isEditableTarget(editable)).toBe(true);

    const slider = document.createElement('div');
    slider.setAttribute('role', 'slider');
    expect(isEditableTarget(slider)).toBe(true);
  });

  it('patches starred and userRating across currentTrack, queue, and originalQueue', () => {
    const trackA = { id: 'song-1', title: 'Track A', userRating: 0 };
    const trackB = { id: 'song-2', title: 'Track B', userRating: 2 };
    usePlayerStore.setState({
      currentTrack: trackA,
      queue: [trackA, trackB],
      originalQueue: [trackA, trackB],
    });

    usePlayerStore.getState().patchTrackMetadata('song-1', { userRating: 5, starred: '2026-11-28T00:00:00Z' });

    const state = usePlayerStore.getState();
    expect(state.currentTrack?.userRating).toBe(5);
    expect(state.currentTrack?.starred).toBe('2026-11-28T00:00:00Z');
    expect(state.queue[0]?.userRating).toBe(5);
    expect(state.originalQueue[0]?.starred).toBe('2026-11-28T00:00:00Z');
    expect(state.queue[1]?.userRating).toBe(2);
  });
});

describe('playerStore queue, shuffle, radio, and persistence integrity', () => {
  beforeEach(() => {
    resetPlayerStore();
    vi.spyOn(playerEngine, 'playSong').mockResolvedValue(undefined);
    vi.spyOn(playerEngine, 'stop').mockImplementation(() => undefined);
    vi.spyOn(playerEngine, 'pause').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('toggleShuffle preserves duplicate tracks and restores currentIndex cleanly', () => {
    const a1 = makeSong('song-a', 'Track A (1)');
    const b = makeSong('song-b', 'Track B');
    const a2 = makeSong('song-a', 'Track A (2)');

    usePlayerStore.setState({
      queue: [a1, b, a2],
      originalQueue: [a1, b, a2],
      currentIndex: 0,
      currentTrack: a1,
      shuffle: false,
    });

    usePlayerStore.getState().toggleShuffle();
    let state = usePlayerStore.getState();
    expect(state.shuffle).toBe(true);
    expect(state.currentIndex).toBe(0);
    expect(state.currentTrack).toBe(a1);
    expect(state.queue).toHaveLength(3);
    expect(state.queue.filter((t) => t.id === 'song-a')).toHaveLength(2);

    usePlayerStore.getState().toggleShuffle();
    state = usePlayerStore.getState();
    expect(state.shuffle).toBe(false);
    expect(state.queue).toEqual([a1, b, a2]);
    expect(state.currentIndex).toBe(0);

    // When currentTrack is null (e.g. radio active), disabling shuffle sets currentIndex to -1
    usePlayerStore.setState({
      shuffle: true,
      queue: [b, a1],
      originalQueue: [a1, b],
      currentTrack: null,
      currentIndex: -1,
    });
    usePlayerStore.getState().toggleShuffle();
    state = usePlayerStore.getState();
    expect(state.shuffle).toBe(false);
    expect(state.queue).toEqual([a1, b]);
    expect(state.currentIndex).toBe(-1);
  });

  it('jumpToQueueIndex switches active track without reshuffling queue or overwriting originalQueue', () => {
    const a = makeSong('song-a', 'Track A', 200);
    const b = makeSong('song-b', 'Track B', 240);
    const c = makeSong('song-c', 'Track C', 150);

    usePlayerStore.setState({
      queue: [b, c, a],
      originalQueue: [a, b, c],
      currentIndex: 0,
      currentTrack: b,
      shuffle: true,
      currentTime: 42,
      playerPeekNonce: 2,
    });

    usePlayerStore.getState().jumpToQueueIndex(2);

    const state = usePlayerStore.getState();
    expect(state.currentIndex).toBe(2);
    expect(state.currentTrack).toEqual(a);
    expect(state.queue).toEqual([b, c, a]);
    expect(state.originalQueue).toEqual([a, b, c]);
    expect(state.currentTime).toBe(0);
    expect(state.duration).toBe(200);
    expect(state.radioStation).toBeNull();
    expect(state.playerPeekNonce).toBe(3);
    expect(playerEngine.playSong).toHaveBeenCalledWith(a, true);

    // Invalid indices are ignored
    usePlayerStore.getState().jumpToQueueIndex(-1);
    usePlayerStore.getState().jumpToQueueIndex(99);
    expect(usePlayerStore.getState().currentIndex).toBe(2);
  });

  it('playNext inserts after currentIndex without overwriting originalQueue when shuffled', () => {
    const a = makeSong('song-a');
    const b = makeSong('song-b');
    const c = makeSong('song-c');
    const inserted = makeSong('song-d');

    usePlayerStore.setState({
      queue: [b, c, a],
      originalQueue: [a, b, c],
      currentIndex: 0,
      currentTrack: b,
      shuffle: true,
    });

    usePlayerStore.getState().playNext(inserted);
    const state = usePlayerStore.getState();
    expect(state.queue).toEqual([b, inserted, c, a]);
    expect(state.originalQueue).toEqual([a, b, inserted, c]);
  });

  it('removeFromQueue syncs originalQueue, avoids undefined when currentIndex is -1, and respects paused state', () => {
    const a1 = makeSong('song-a', 'Track A (1)', 120);
    const b = makeSong('song-b', 'Track B', 180);
    const a2 = makeSong('song-a', 'Track A (2)', 210);

    // Removes duplicate occurrence from originalQueue too
    usePlayerStore.setState({
      queue: [a1, a2, b],
      originalQueue: [a1, b, a2],
      currentIndex: 0,
      currentTrack: a1,
      shuffle: true,
      isPlaying: true,
    });
    usePlayerStore.getState().removeFromQueue(1);
    let state = usePlayerStore.getState();
    expect(state.queue).toEqual([a1, b]);
    expect(state.originalQueue).toEqual([a1, b]);

    // Does not set currentTrack to undefined when currentIndex === -1 (e.g. radio active)
    const radio: InternetRadioStation = { id: 'r1', name: 'Jazz FM', streamUrl: 'https://radio.example/stream' };
    usePlayerStore.setState({
      queue: [a1, b],
      originalQueue: [a1, b],
      currentIndex: -1,
      currentTrack: null,
      radioStation: radio,
      shuffle: false,
    });
    usePlayerStore.getState().removeFromQueue(0);
    state = usePlayerStore.getState();
    expect(state.queue).toEqual([b]);
    expect(state.currentIndex).toBe(-1);
    expect(state.currentTrack).toBeNull();
    expect(state.radioStation).toEqual(radio);

    // Removing current track while paused passes autoPlay = false and resets timing
    usePlayerStore.setState({
      queue: [a1, b],
      originalQueue: [a1, b],
      currentIndex: 0,
      currentTrack: a1,
      radioStation: null,
      isPlaying: false,
      currentTime: 55,
      duration: 120,
    });
    usePlayerStore.getState().removeFromQueue(0);
    state = usePlayerStore.getState();
    expect(state.queue).toEqual([b]);
    expect(state.currentIndex).toBe(0);
    expect(state.currentTrack).toEqual(b);
    expect(state.currentTime).toBe(0);
    expect(state.duration).toBe(180);
    expect(playerEngine.playSong).toHaveBeenCalledWith(b, false);

    // Removing last remaining track stops playerEngine and resets state
    usePlayerStore.getState().removeFromQueue(0);
    state = usePlayerStore.getState();
    expect(playerEngine.stop).toHaveBeenCalled();
    expect(state.queue).toEqual([]);
    expect(state.originalQueue).toEqual([]);
    expect(state.currentIndex).toBe(-1);
    expect(state.currentTrack).toBeNull();
    expect(state.isPlaying).toBe(false);
    expect(state.currentTime).toBe(0);
    expect(state.duration).toBe(0);
  });

  it('moveQueueItem updates originalQueue when unshuffled', () => {
    const a = makeSong('song-a');
    const b = makeSong('song-b');
    const c = makeSong('song-c');

    usePlayerStore.setState({
      queue: [a, b, c],
      originalQueue: [a, b, c],
      currentIndex: 0,
      currentTrack: a,
      shuffle: false,
    });

    usePlayerStore.getState().moveQueueItem(2, 0);
    const state = usePlayerStore.getState();
    expect(state.queue).toEqual([c, a, b]);
    expect(state.originalQueue).toEqual([c, a, b]);
    expect(state.currentIndex).toBe(1);
  });

  it('onEnded does nothing when radioStation is active, getNextTrack returns null on repeat one, and clearQueue calls stop', () => {
    const a = makeSong('song-a');
    const b = makeSong('song-b');
    const radio: InternetRadioStation = { id: 'r1', name: 'Jazz FM', streamUrl: 'https://radio.example/stream' };
    const callbacks = (playerEngine as unknown as { callbacks: PlayerEngineCallbacks }).callbacks;

    usePlayerStore.setState({
      queue: [a, b],
      originalQueue: [a, b],
      currentIndex: 0,
      currentTrack: null,
      radioStation: radio,
      repeat: 'off',
    });

    callbacks.onEnded();
    expect(usePlayerStore.getState().currentTrack).toBeNull();
    expect(usePlayerStore.getState().radioStation).toEqual(radio);
    expect(playerEngine.playSong).not.toHaveBeenCalled();

    usePlayerStore.setState({
      queue: [a, b],
      originalQueue: [a, b],
      currentIndex: 0,
      currentTrack: a,
      radioStation: null,
      repeat: 'one',
    });
    expect(callbacks.getNextTrack()).toBeNull();

    usePlayerStore.getState().clearQueue();
    expect(playerEngine.stop).toHaveBeenCalled();
  });

  it('persist merge sanitizes corrupted volume, replayGainPreAmp, repeat, streamQuality, and replayGainMode', () => {
    const merge = usePlayerStore.persist.getOptions().merge;
    expect(merge).toBeTypeOf('function');

    const base = usePlayerStore.getState();
    const merged = merge!(
      {
        volume: Number.NaN,
        replayGainPreAmp: Number.NaN,
        repeat: 'bogus',
        streamQuality: 'flac-9999',
        replayGainMode: 'invalid',
      },
      base,
    );

    expect(merged.volume).toBe(0.85);
    expect(merged.replayGainPreAmp).toBe(0);
    expect(merged.repeat).toBe('off');
    expect(merged.streamQuality).toBe('raw');
    expect(merged.replayGainMode).toBe('track');

    const clamped = merge!(
      {
        volume: 5,
        replayGainPreAmp: -40,
      },
      base,
    );
    expect(clamped.volume).toBe(1);
    expect(clamped.replayGainPreAmp).toBe(-15);
  });
});
