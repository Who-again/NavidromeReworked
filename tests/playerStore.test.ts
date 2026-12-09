// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isEditableTarget, useGlobalShortcuts } from '../src/hooks/useGlobalShortcuts';
import { ShortcutsDialog } from '../src/components/layout/ShortcutsDialog';
import { playerEngine, type PlayerEngineCallbacks } from '../src/lib/audio/playerEngine';
import { SubsonicClient } from '../src/lib/subsonic/client';
import {
  useDeletePlaylistMutation,
  useSetRatingMutation,
  useToggleStarMutation,
} from '../src/lib/subsonic/queries';
import type { InternetRadioStation, SubsonicSong } from '../src/lib/subsonic/types';
import { useAuthStore } from '../src/stores/authStore';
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

    const alertDialog = document.createElement('div');
    alertDialog.setAttribute('role', 'alertdialog');
    const alertBtn = document.createElement('button');
    alertDialog.appendChild(alertBtn);
    expect(isEditableTarget(alertBtn)).toBe(true);
  });

  it('guards Space on interactive controls, ArrowLeft in tablist, repeat on toggles, and allows ? inside ShortcutsDialog', async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const track = makeSong('song-1', 'Track 1', 200);
    usePlayerStore.setState({
      currentTrack: track,
      queue: [track],
      originalQueue: [track],
      currentIndex: 0,
      isPlaying: false,
      muted: false,
      currentTime: 50,
      duration: 200,
    });
    const togglePlaySpy = vi.spyOn(usePlayerStore.getState(), 'togglePlay');
    const seekSpy = vi.spyOn(usePlayerStore.getState(), 'seek');
    const toggleMuteSpy = vi.spyOn(usePlayerStore.getState(), 'toggleMute');
    const onToggleShortcuts = vi.fn();

    function ShortcutHost() {
      useGlobalShortcuts({ onToggleShortcuts });
      return null;
    }

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(createElement(ShortcutHost));
    });

    // Space on focused <button> or [role="switch"] does not togglePlay
    const btn = document.createElement('button');
    document.body.appendChild(btn);
    btn.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', key: ' ', bubbles: true }));

    const sw = document.createElement('div');
    sw.setAttribute('role', 'switch');
    document.body.appendChild(sw);
    sw.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', key: ' ', bubbles: true }));

    expect(togglePlaySpy).not.toHaveBeenCalled();

    // ArrowLeft inside [role="tablist"] does not seek
    const tablist = document.createElement('div');
    tablist.setAttribute('role', 'tablist');
    const tab = document.createElement('button');
    tab.setAttribute('role', 'tab');
    tablist.appendChild(tab);
    document.body.appendChild(tablist);
    tab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(seekSpy).not.toHaveBeenCalled();

    // Repeated toggle key (KeyM with repeat: true) does not toggleMute
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'KeyM', key: 'm', repeat: true, bubbles: true }),
    );
    expect(toggleMuteSpy).not.toHaveBeenCalled();

    // '?' inside [data-shortcuts-dialog="true"] toggles shortcuts dialog closed,
    // while Space inside it still does not togglePlay, and '?' in alertdialog is ignored
    const shortcutsDialog = document.createElement('div');
    shortcutsDialog.setAttribute('role', 'dialog');
    shortcutsDialog.setAttribute('data-shortcuts-dialog', 'true');
    const innerSpan = document.createElement('span');
    shortcutsDialog.appendChild(innerSpan);
    document.body.appendChild(shortcutsDialog);

    innerSpan.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }));
    expect(onToggleShortcuts).toHaveBeenCalledTimes(1);

    innerSpan.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', key: ' ', bubbles: true }));
    expect(togglePlaySpy).not.toHaveBeenCalled();

    const alertDialog = document.createElement('div');
    alertDialog.setAttribute('role', 'alertdialog');
    document.body.appendChild(alertDialog);
    alertDialog.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }));
    expect(onToggleShortcuts).toHaveBeenCalledTimes(1);

    await act(async () => {
      root.unmount();
    });
    container.remove();
    btn.remove();
    sw.remove();
    tablist.remove();
    shortcutsDialog.remove();
    alertDialog.remove();
    vi.restoreAllMocks();
  });

  it('ShortcutsDialog renders DialogContent with data-shortcuts-dialog="true"', async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(createElement(ShortcutsDialog, { open: true, onOpenChange: () => undefined }));
    });

    expect(document.querySelector('[data-shortcuts-dialog="true"]')).not.toBeNull();

    await act(async () => {
      root.unmount();
    });
    container.remove();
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

describe('Subsonic mutation optimistic rollback and query invalidations', () => {
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    resetPlayerStore();
    useAuthStore.setState({
      sessions: [
        {
          id: 'https://music.example.com::alice',
          name: 'Example',
          serverUrl: 'https://music.example.com',
          username: 'alice',
          salt: 'abcd',
          token: 'ef01',
        },
      ],
      activeSessionId: 'https://music.example.com::alice',
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('useToggleStarMutation rolls back prevStarred for target track in originalQueue/queue, patches caches in-place, and scopes invalidation by entity', async () => {
    const current = { ...makeSong('song-1', 'Current'), starred: '2026-01-01T00:00:00Z' };
    const otherUnstarred = { ...makeSong('song-2', 'Other Unstarred'), starred: undefined };
    usePlayerStore.setState({
      currentTrack: current,
      queue: [current],
      originalQueue: [current, otherUnstarred],
      currentIndex: 0,
    });

    const qc = new QueryClient();
    qc.setQueryData(['songs', 's1', 'all'], [otherUnstarred]);
    qc.setQueryData(['album', 's1', 'al-1'], {
      id: 'al-1',
      name: 'Album 1',
      songCount: 1,
      duration: 180,
      song: [otherUnstarred],
    });
    qc.setQueryData(['albums', 's1', { type: 'newest' }], [
      { id: 'al-1', name: 'Album 1', songCount: 1, duration: 180 },
    ]);
    qc.setQueryData(['artists', 's1', undefined], [{ id: 'ar-1', name: 'Artist 1' }]);

    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries');
    let starMut!: ReturnType<typeof useToggleStarMutation>;

    function Probe() {
      starMut = useToggleStarMutation();
      return null;
    }

    const container = document.createElement('div');
    const root = createRoot(container);
    await act(async () => {
      root.render(createElement(QueryClientProvider, { client: qc }, createElement(Probe)));
    });

    // Reject star() for song-2 -> rollback must restore song-2.starred to undefined (NOT currentTrack.starred!)
    vi.spyOn(SubsonicClient.prototype, 'star').mockRejectedValueOnce(new Error('network fail'));
    await act(async () => {
      await expect(
        starMut.mutateAsync({ id: 'song-2', currentlyStarred: false }),
      ).rejects.toThrow('network fail');
      await new Promise((r) => setTimeout(r, 0));
    });

    const afterRollback = usePlayerStore.getState();
    expect(afterRollback.currentTrack?.starred).toBe('2026-01-01T00:00:00Z');
    expect(afterRollback.originalQueue.find((t) => t.id === 'song-2')?.starred).toBeUndefined();

    // Success on song star patches song caches in-place and only marks song-related keys stale with refetchType: 'none'
    vi.spyOn(SubsonicClient.prototype, 'star').mockResolvedValueOnce(undefined);
    await act(async () => {
      await starMut.mutateAsync({ id: 'song-2', currentlyStarred: false });
      await new Promise((r) => setTimeout(r, 0));
    });

    const cachedSongs = qc.getQueryData<SubsonicSong[]>(['songs', 's1', 'all']);
    expect(cachedSongs?.[0].starred).toBeTruthy();

    const songCalls = invalidateSpy.mock.calls.map((c) => c[0]);
    expect(songCalls.map((c) => c?.queryKey?.[0])).toEqual(
      expect.arrayContaining(['starred', 'album', 'songs', 'playlist', 'topSongs', 'search3']),
    );
    expect(songCalls.map((c) => c?.queryKey?.[0])).not.toContain('albums');
    expect(songCalls.map((c) => c?.queryKey?.[0])).not.toContain('allAlbums');
    expect(songCalls.map((c) => c?.queryKey?.[0])).not.toContain('artists');
    for (const call of songCalls) {
      if (call?.queryKey?.[0] !== 'starred') {
        expect(call?.refetchType).toBe('none');
      }
    }

    // Album star patches album cache and invalidates album families (not songs/artists)
    invalidateSpy.mockClear();
    vi.spyOn(SubsonicClient.prototype, 'star').mockResolvedValueOnce(undefined);
    await act(async () => {
      await starMut.mutateAsync({ albumId: 'al-1', currentlyStarred: false });
      await new Promise((r) => setTimeout(r, 0));
    });
    const cachedAlbums = qc.getQueryData<Array<{ id: string; starred?: string }>>([
      'albums',
      's1',
      { type: 'newest' },
    ]);
    expect(cachedAlbums?.[0].starred).toBeTruthy();
    expect(invalidateSpy.mock.calls.map((c) => c[0]?.queryKey?.[0])).toEqual(
      expect.arrayContaining(['album', 'albums', 'allAlbums', 'artist', 'search3', 'starred']),
    );

    // Artist star patches artist cache and invalidates artist families
    invalidateSpy.mockClear();
    vi.spyOn(SubsonicClient.prototype, 'star').mockResolvedValueOnce(undefined);
    await act(async () => {
      await starMut.mutateAsync({ artistId: 'ar-1', currentlyStarred: false });
      await new Promise((r) => setTimeout(r, 0));
    });
    const cachedArtists = qc.getQueryData<Array<{ id: string; starred?: string }>>([
      'artists',
      's1',
      undefined,
    ]);
    expect(cachedArtists?.[0].starred).toBeTruthy();
    expect(invalidateSpy.mock.calls.map((c) => c[0]?.queryKey?.[0])).toEqual(
      expect.arrayContaining(['artist', 'artists', 'search3', 'starred']),
    );

    await act(async () => {
      root.unmount();
    });
  });

  it('useSetRatingMutation checks originalQueue for prevRating, patches caches in-place, and marks stale without active refetch', async () => {
    const current = { ...makeSong('song-1', 'Current'), userRating: 1 };
    const offQueue = { ...makeSong('song-3', 'Original Only'), userRating: 4 };
    usePlayerStore.setState({
      currentTrack: current,
      queue: [current],
      originalQueue: [current, offQueue],
      currentIndex: 0,
    });

    const qc = new QueryClient();
    qc.setQueryData(['songs', 's1', 'all'], [offQueue]);
    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries');
    let rateMut!: ReturnType<typeof useSetRatingMutation>;

    function Probe() {
      rateMut = useSetRatingMutation();
      return null;
    }

    const container = document.createElement('div');
    const root = createRoot(container);
    await act(async () => {
      root.render(createElement(QueryClientProvider, { client: qc }, createElement(Probe)));
    });

    vi.spyOn(SubsonicClient.prototype, 'setRating').mockRejectedValueOnce(new Error('fail'));
    await act(async () => {
      await expect(rateMut.mutateAsync({ id: 'song-3', rating: 2 })).rejects.toThrow('fail');
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(usePlayerStore.getState().originalQueue.find((t) => t.id === 'song-3')?.userRating).toBe(4);

    vi.spyOn(SubsonicClient.prototype, 'setRating').mockResolvedValueOnce(undefined);
    await act(async () => {
      await rateMut.mutateAsync({ id: 'song-3', rating: 5 });
      await new Promise((r) => setTimeout(r, 0));
    });
    const cachedSongs = qc.getQueryData<SubsonicSong[]>(['songs', 's1', 'all']);
    expect(cachedSongs?.[0].userRating).toBe(5);
    const rateCalls = invalidateSpy.mock.calls.map((c) => c[0]);
    expect(rateCalls.map((c) => c?.queryKey?.[0])).toEqual(
      expect.arrayContaining(['album', 'songs', 'playlist', 'starred', 'topSongs']),
    );
    for (const call of rateCalls) {
      expect(call?.refetchType).toBe('none');
    }

    await act(async () => {
      root.unmount();
    });
  });

  it('useDeletePlaylistMutation removes/invalidates the deleted playlist query key', async () => {
    const qc = new QueryClient();
    const sessionId = 'https://music.example.com::alice';
    qc.setQueryData(['playlist', sessionId, 'pl-42'], { id: 'pl-42', name: 'To Delete' });
    const removeSpy = vi.spyOn(qc, 'removeQueries');
    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries');
    let delMut!: ReturnType<typeof useDeletePlaylistMutation>;

    function Probe() {
      delMut = useDeletePlaylistMutation();
      return null;
    }

    const container = document.createElement('div');
    const root = createRoot(container);
    await act(async () => {
      root.render(createElement(QueryClientProvider, { client: qc }, createElement(Probe)));
    });

    vi.spyOn(SubsonicClient.prototype, 'deletePlaylist').mockResolvedValueOnce(undefined);
    await act(async () => {
      await delMut.mutateAsync('pl-42');
      await new Promise((r) => setTimeout(r, 0));
    });

    const removedOrInvalidated = [
      ...removeSpy.mock.calls.map((c) => c[0]?.queryKey),
      ...invalidateSpy.mock.calls.map((c) => c[0]?.queryKey),
    ];
    expect(removedOrInvalidated).toContainEqual(['playlist', sessionId, 'pl-42']);
    expect(qc.getQueryData(['playlist', sessionId, 'pl-42'])).toBeUndefined();

    await act(async () => {
      root.unmount();
    });
  });
});
