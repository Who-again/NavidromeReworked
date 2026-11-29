import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { InternetRadioStation, SubsonicSong } from '@/lib/subsonic/types';
import { playerEngine, type StreamQualityId } from '@/lib/audio/playerEngine';
import type { ReplayGainMode } from '@/lib/audio/replayGain';

export type RepeatMode = 'off' | 'all' | 'one';
export type RightPanelTab = 'queue' | 'lyrics' | 'details' | null;

interface PlayerState {
  queue: SubsonicSong[];
  originalQueue: SubsonicSong[];
  currentIndex: number;
  currentTrack: SubsonicSong | null;
  radioStation: InternetRadioStation | null;
  isPlaying: boolean;
  isBuffering: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  muted: boolean;
  shuffle: boolean;
  repeat: RepeatMode;
  streamQuality: StreamQualityId;
  replayGainMode: ReplayGainMode;
  replayGainPreAmp: number;
  rightPanelTab: RightPanelTab;
  fullscreenOpen: boolean;
  playerPinned: boolean;
  playerPeekNonce: number;

  playTracks: (tracks: SubsonicSong[], startIndex?: number) => void;
  playTrack: (track: SubsonicSong) => void;
  playNext: (tracks: SubsonicSong | SubsonicSong[]) => void;
  addToQueue: (tracks: SubsonicSong | SubsonicSong[]) => void;
  removeFromQueue: (index: number) => void;
  moveQueueItem: (from: number, to: number) => void;
  clearQueue: () => void;
  playRadio: (station: InternetRadioStation) => void;

  togglePlay: () => void;
  next: () => void;
  previous: () => void;
  seek: (seconds: number) => void;
  setVolume: (volume: number) => void;
  toggleMute: () => void;
  toggleShuffle: () => void;
  cycleRepeat: () => void;
  setStreamQuality: (quality: StreamQualityId) => void;
  setReplayGainMode: (mode: ReplayGainMode) => void;
  setReplayGainPreAmp: (db: number) => void;
  resetPlaybackSettings: () => void;
  setRightPanelTab: (tab: RightPanelTab) => void;
  toggleRightPanelTab: (tab: Exclude<RightPanelTab, null>) => void;
  setFullscreenOpen: (open: boolean) => void;
  togglePlayerPinned: () => void;
  bumpPlayerPeek: () => void;
  patchTrackMetadata: (songId: string, patch: Partial<Pick<SubsonicSong, 'starred' | 'userRating'>>) => void;
}

function shuffleArray<T>(items: T[]): T[] {
  const arr = items.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export const usePlayerStore = create<PlayerState>()(
  persist(
    (set, get) => ({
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

      playTracks: (tracks, startIndex = 0) => {
        if (tracks.length === 0) return;
        const clamped = Math.max(0, Math.min(startIndex, tracks.length - 1));
        const selected = tracks[clamped];
        let nextQueue = tracks.slice();
        let nextIndex = clamped;

        if (get().shuffle && tracks.length > 1) {
          const rest = tracks.filter((_, idx) => idx !== clamped);
          nextQueue = [selected, ...shuffleArray(rest)];
          nextIndex = 0;
        }

        set((state) => ({
          originalQueue: tracks.slice(),
          queue: nextQueue,
          currentIndex: nextIndex,
          currentTrack: selected,
          radioStation: null,
          currentTime: 0,
          duration: selected.duration ?? 0,
          playerPeekNonce: state.playerPeekNonce + 1,
        }));
        playerEngine.playSong(selected, true);
      },

      playTrack: (track) => {
        get().playTracks([track], 0);
      },

      playNext: (tracks) => {
        const items = Array.isArray(tracks) ? tracks : [tracks];
        if (items.length === 0) return;
        const { queue, currentIndex } = get();
        if (queue.length === 0 || currentIndex < 0) {
          get().playTracks(items, 0);
          return;
        }
        const updated = queue.slice();
        updated.splice(currentIndex + 1, 0, ...items);
        set({ queue: updated, originalQueue: updated });
      },

      addToQueue: (tracks) => {
        const items = Array.isArray(tracks) ? tracks : [tracks];
        if (items.length === 0) return;
        const { queue } = get();
        if (queue.length === 0) {
          get().playTracks(items, 0);
          return;
        }
        set({ queue: [...queue, ...items], originalQueue: [...get().originalQueue, ...items] });
      },

      removeFromQueue: (index) => {
        const { queue, currentIndex } = get();
        if (index < 0 || index >= queue.length) return;
        const updated = queue.filter((_, i) => i !== index);
        if (updated.length === 0) {
          playerEngine.pause();
          set({ queue: [], originalQueue: [], currentIndex: -1, currentTrack: null, isPlaying: false });
          return;
        }
        let nextIndex = currentIndex;
        if (index < currentIndex) nextIndex = currentIndex - 1;
        else if (index === currentIndex) {
          nextIndex = Math.min(currentIndex, updated.length - 1);
          playerEngine.playSong(updated[nextIndex], true);
        }
        set({ queue: updated, currentIndex: nextIndex, currentTrack: updated[nextIndex] });
      },

      moveQueueItem: (from, to) => {
        const { queue, currentIndex } = get();
        if (from === to || from < 0 || to < 0 || from >= queue.length || to >= queue.length) return;
        const updated = queue.slice();
        const [moved] = updated.splice(from, 1);
        updated.splice(to, 0, moved);

        let nextIndex = currentIndex;
        if (from === currentIndex) nextIndex = to;
        else if (from < currentIndex && to >= currentIndex) nextIndex = currentIndex - 1;
        else if (from > currentIndex && to <= currentIndex) nextIndex = currentIndex + 1;

        set({ queue: updated, currentIndex: nextIndex });
      },

      clearQueue: () => {
        playerEngine.pause();
        set({
          queue: [],
          originalQueue: [],
          currentIndex: -1,
          currentTrack: null,
          radioStation: null,
          isPlaying: false,
          currentTime: 0,
          duration: 0,
        });
      },

      playRadio: (station) => {
        set((state) => ({
          radioStation: station,
          currentTrack: null,
          currentTime: 0,
          duration: 0,
          playerPeekNonce: state.playerPeekNonce + 1,
        }));
        playerEngine.playRadio(station);
      },

      togglePlay: () => {
        playerEngine.togglePlay();
      },

      next: () => {
        const { queue, currentIndex, repeat } = get();
        if (queue.length === 0) return;
        let nextIdx = currentIndex + 1;
        if (nextIdx >= queue.length) {
          if (repeat === 'all') nextIdx = 0;
          else {
            playerEngine.pause();
            set({ isPlaying: false });
            return;
          }
        }
        const track = queue[nextIdx];
        set((state) => ({
          currentIndex: nextIdx,
          currentTrack: track,
          radioStation: null,
          currentTime: 0,
          duration: track.duration ?? 0,
          playerPeekNonce: state.playerPeekNonce + 1,
        }));
        playerEngine.playSong(track, true);
      },

      previous: () => {
        const { queue, currentIndex, currentTime, repeat } = get();
        if (queue.length === 0) return;
        if (currentTime > 3) {
          playerEngine.seek(0);
          return;
        }
        let prevIdx = currentIndex - 1;
        if (prevIdx < 0) {
          prevIdx = repeat === 'all' ? queue.length - 1 : 0;
        }
        const track = queue[prevIdx];
        set((state) => ({
          currentIndex: prevIdx,
          currentTrack: track,
          radioStation: null,
          currentTime: 0,
          duration: track.duration ?? 0,
          playerPeekNonce: state.playerPeekNonce + 1,
        }));
        playerEngine.playSong(track, true);
      },

      seek: (seconds) => {
        playerEngine.seek(seconds);
      },

      setVolume: (volume) => {
        const clamped = Math.max(0, Math.min(1, volume));
        set({ volume: clamped, muted: clamped === 0 });
        playerEngine.setVolume(clamped, clamped === 0);
      },

      toggleMute: () => {
        const nextMuted = !get().muted;
        set({ muted: nextMuted });
        playerEngine.setVolume(get().volume, nextMuted);
      },

      toggleShuffle: () => {
        const { shuffle, queue, originalQueue, currentTrack } = get();
        const nextShuffle = !shuffle;
        if (queue.length <= 1) {
          set({ shuffle: nextShuffle });
          return;
        }
        if (nextShuffle) {
          const rest = currentTrack ? queue.filter((t) => t.id !== currentTrack.id) : queue;
          const shuffled = currentTrack ? [currentTrack, ...shuffleArray(rest)] : shuffleArray(rest);
          set({ shuffle: true, queue: shuffled, currentIndex: 0 });
        } else {
          const restored = originalQueue.length > 0 ? originalQueue : queue;
          const idx = currentTrack ? Math.max(0, restored.findIndex((t) => t.id === currentTrack.id)) : 0;
          set({ shuffle: false, queue: restored, currentIndex: idx });
        }
      },

      cycleRepeat: () => {
        const order: RepeatMode[] = ['off', 'all', 'one'];
        const next = order[(order.indexOf(get().repeat) + 1) % order.length];
        set({ repeat: next });
      },

      setStreamQuality: (quality) => {
        set({ streamQuality: quality });
        playerEngine.setStreamQuality(quality);
      },

      setReplayGainMode: (mode) => {
        set({ replayGainMode: mode });
        playerEngine.setReplayGain(mode, get().replayGainPreAmp);
      },

      setReplayGainPreAmp: (db) => {
        set({ replayGainPreAmp: db });
        playerEngine.setReplayGain(get().replayGainMode, db);
      },

      resetPlaybackSettings: () => {
        set({
          streamQuality: 'raw',
          replayGainMode: 'track',
          replayGainPreAmp: 0,
        });
        playerEngine.setStreamQuality('raw');
        playerEngine.setReplayGain('track', 0);
      },

      setRightPanelTab: (tab) => {
        set({ rightPanelTab: tab });
      },

      toggleRightPanelTab: (tab) => {
        set((state) => ({ rightPanelTab: state.rightPanelTab === tab ? null : tab }));
      },

      setFullscreenOpen: (open) => set({ fullscreenOpen: open }),

      togglePlayerPinned: () => {
        set((state) => ({ playerPinned: !state.playerPinned }));
      },

      bumpPlayerPeek: () => {
        set((state) => ({ playerPeekNonce: state.playerPeekNonce + 1 }));
      },

      patchTrackMetadata: (songId, patch) => {
        set((state) => ({
          currentTrack:
            state.currentTrack?.id === songId ? { ...state.currentTrack, ...patch } : state.currentTrack,
          queue: state.queue.map((t) => (t.id === songId ? { ...t, ...patch } : t)),
          originalQueue: state.originalQueue.map((t) => (t.id === songId ? { ...t, ...patch } : t)),
        }));
      },
    }),
    {
      name: 'navidrome-reworked-player-v1',
      partialize: (state) => ({
        volume: state.volume,
        muted: state.muted,
        repeat: state.repeat,
        streamQuality: state.streamQuality,
        replayGainMode: state.replayGainMode,
        replayGainPreAmp: state.replayGainPreAmp,
        rightPanelTab: state.rightPanelTab,
        playerPinned: state.playerPinned,
      }),
    },
  ),
);

playerEngine.bindCallbacks({
  onTimeUpdate: (time, duration) => {
    usePlayerStore.setState({ currentTime: time, duration });
  },
  onPlayStateChange: (playing) => {
    usePlayerStore.setState({ isPlaying: playing });
  },
  onBufferingChange: (buffering) => {
    usePlayerStore.setState({ isBuffering: buffering });
  },
  onEnded: () => {
    const state = usePlayerStore.getState();
    if (state.repeat === 'one' && state.currentTrack) {
      playerEngine.playSong(state.currentTrack, true);
    } else {
      state.next();
    }
  },
  onNextTrack: () => usePlayerStore.getState().next(),
  onPrevTrack: () => usePlayerStore.getState().previous(),
  getNextTrack: () => {
    const { queue, currentIndex, repeat } = usePlayerStore.getState();
    if (queue.length === 0) return null;
    if (currentIndex + 1 < queue.length) return queue[currentIndex + 1];
    if (repeat === 'all') return queue[0];
    return null;
  },
});

const initial = usePlayerStore.getState();
playerEngine.setVolume(initial.volume, initial.muted);
playerEngine.setReplayGain(initial.replayGainMode, initial.replayGainPreAmp);
playerEngine.setStreamQuality(initial.streamQuality);
