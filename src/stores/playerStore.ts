import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { InternetRadioStation, SubsonicSong } from '@/lib/subsonic/types';
import { playerEngine, STREAM_QUALITY_PRESETS, type StreamQualityId } from '@/lib/audio/playerEngine';
import type { ReplayGainMode } from '@/lib/audio/replayGain';
import { registerSessionResetListener } from '@/stores/authStore';

export type RepeatMode = 'off' | 'all' | 'one';
export type RightPanelTab = 'queue' | 'lyrics' | 'details' | 'history' | null;
export type SleepTimerMode = 'off' | 'duration' | 'endOfTrack' | 'endOfAlbum';

export interface SleepTimerState {
  mode: SleepTimerMode;
  endsAt: number | null;
}

export interface LocalHistoryEntry {
  song: SubsonicSong;
  playedAt: string;
}

export interface AbLoopState {
  a: number | null;
  b: number | null;
}

const VALID_REPEAT_MODES = new Set<RepeatMode>(['off', 'all', 'one']);
const VALID_REPLAY_GAIN_MODES = new Set<ReplayGainMode>(['off', 'track', 'album']);
const VALID_RIGHT_PANEL_TABS = new Set<Exclude<RightPanelTab, null>>([
  'queue',
  'lyrics',
  'details',
  'history',
]);
const VALID_SLEEP_TIMER_MODES = new Set<SleepTimerMode>([
  'off',
  'duration',
  'endOfTrack',
  'endOfAlbum',
]);
const MAX_LOCAL_HISTORY = 100;
const MIN_CROSSFADE_SECONDS = 0;
const MAX_CROSSFADE_SECONDS = 12;
const MIN_PLAYBACK_RATE = 0.5;
const MAX_PLAYBACK_RATE = 2.0;
const EMPTY_AB_LOOP: AbLoopState = { a: null, b: null };
const OFF_SLEEP_TIMER: SleepTimerState = { mode: 'off', endsAt: null };

function clampCrossfade(seconds: number): number {
  if (!Number.isFinite(seconds)) return 0;
  return Math.max(MIN_CROSSFADE_SECONDS, Math.min(MAX_CROSSFADE_SECONDS, seconds));
}

function clampPlaybackRate(rate: number): number {
  if (!Number.isFinite(rate)) return 1;
  return Math.max(MIN_PLAYBACK_RATE, Math.min(MAX_PLAYBACK_RATE, rate));
}

function pushLocalHistory(
  history: LocalHistoryEntry[],
  song: SubsonicSong,
): LocalHistoryEntry[] {
  return [{ song, playedAt: new Date().toISOString() }, ...history].slice(0, MAX_LOCAL_HISTORY);
}

function sanitizeLocalHistory(input: unknown): LocalHistoryEntry[] {
  if (!Array.isArray(input)) return [];
  const out: LocalHistoryEntry[] = [];
  for (const item of input) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Partial<LocalHistoryEntry>;
    if (
      entry.song &&
      typeof entry.song === 'object' &&
      typeof entry.song.id === 'string' &&
      typeof entry.song.title === 'string' &&
      typeof entry.playedAt === 'string'
    ) {
      out.push({ song: entry.song, playedAt: entry.playedAt });
      if (out.length >= MAX_LOCAL_HISTORY) break;
    }
  }
  return out;
}

function sameAlbum(a: SubsonicSong, b: SubsonicSong): boolean {
  if (a.albumId && b.albumId) return a.albumId === b.albumId;
  if (a.album && b.album) return a.album === b.album && a.artist === b.artist;
  return false;
}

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
  crossfadeSeconds: number;
  smartAlbumCrossfade: boolean;
  playbackRate: number;
  abLoop: AbLoopState;
  sleepTimer: SleepTimerState;
  localHistory: LocalHistoryEntry[];
  rightPanelTab: RightPanelTab;
  fullscreenOpen: boolean;
  playerPinned: boolean;
  playerPeekNonce: number;

  playTracks: (tracks: SubsonicSong[], startIndex?: number) => void;
  playTrack: (track: SubsonicSong) => void;
  jumpToQueueIndex: (index: number) => void;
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
  setCrossfadeSeconds: (seconds: number) => void;
  setSmartAlbumCrossfade: (enabled: boolean) => void;
  setPlaybackRate: (rate: number) => void;
  setAbLoopA: (seconds: number | null) => void;
  setAbLoopB: (seconds: number | null) => void;
  clearAbLoop: () => void;
  setSleepTimer: (mode: SleepTimerMode, durationMinutes?: number) => void;
  cancelSleepTimer: () => void;
  resetPlaybackSettings: () => void;
  setRightPanelTab: (tab: RightPanelTab) => void;
  toggleRightPanelTab: (tab: Exclude<RightPanelTab, null>) => void;
  setFullscreenOpen: (open: boolean) => void;
  togglePlayerPinned: () => void;
  bumpPlayerPeek: () => void;
  patchTrackMetadata: (songId: string, patch: Partial<Pick<SubsonicSong, 'starred' | 'userRating'>>) => void;
  patchTrackDetails: (songId: string, patch: Partial<SubsonicSong>) => void;
  clearLocalHistory: () => void;
}

function shuffleArray<T>(items: T[]): T[] {
  const arr = items.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function removeOccurrenceFromOriginal(
  originalQueue: SubsonicSong[],
  queue: SubsonicSong[],
  removeIndex: number,
  currentIndex: number,
  currentTrack: SubsonicSong | null,
): SubsonicSong[] {
  const removed = queue[removeIndex];
  if (!removed) return originalQueue;

  const matchingIndices: number[] = [];
  for (let i = 0; i < originalQueue.length; i++) {
    if (originalQueue[i].id === removed.id) {
      matchingIndices.push(i);
    }
  }
  if (matchingIndices.length === 0) return originalQueue;

  let targetOrigIdx = matchingIndices[0];
  if (matchingIndices.length > 1) {
    let occurrence = 0;
    for (let i = 0; i < removeIndex; i++) {
      if (queue[i].id === removed.id) occurrence++;
    }
    if (occurrence < matchingIndices.length) {
      targetOrigIdx = matchingIndices[occurrence];
    }
    if (
      removeIndex !== currentIndex &&
      currentTrack &&
      originalQueue[targetOrigIdx] === currentTrack
    ) {
      const alt = matchingIndices.find((idx) => originalQueue[idx] !== currentTrack);
      if (alt !== undefined) targetOrigIdx = alt;
    }
  }

  return originalQueue.filter((_, i) => i !== targetOrigIdx);
}

let lastNonZeroVolume = 0.85;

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
      crossfadeSeconds: 0,
      smartAlbumCrossfade: true,
      playbackRate: 1,
      abLoop: { ...EMPTY_AB_LOOP },
      sleepTimer: { ...OFF_SLEEP_TIMER },
      localHistory: [],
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
          abLoop: { ...EMPTY_AB_LOOP },
          localHistory: pushLocalHistory(state.localHistory, selected),
          playerPeekNonce: state.playerPeekNonce + 1,
        }));
        playerEngine.playSong(selected, true);
      },

      playTrack: (track) => {
        get().playTracks([track], 0);
      },

      jumpToQueueIndex: (index) => {
        const { queue } = get();
        if (index < 0 || index >= queue.length) return;
        const track = queue[index];
        set((state) => ({
          currentIndex: index,
          currentTrack: track,
          radioStation: null,
          currentTime: 0,
          duration: track.duration ?? 0,
          abLoop: { ...EMPTY_AB_LOOP },
          localHistory: pushLocalHistory(state.localHistory, track),
          playerPeekNonce: state.playerPeekNonce + 1,
        }));
        playerEngine.playSong(track, true);
      },

      playNext: (tracks) => {
        const items = Array.isArray(tracks) ? tracks : [tracks];
        if (items.length === 0) return;
        const { queue, originalQueue, currentIndex, shuffle, radioStation } = get();
        if (radioStation && queue.length > 0 && currentIndex < 0) {
          set({
            queue: [...items, ...queue],
            originalQueue: [...items, ...originalQueue],
          });
          return;
        }
        if (queue.length === 0 || currentIndex < 0) {
          get().playTracks(items, 0);
          return;
        }
        const updated = queue.slice();
        updated.splice(currentIndex + 1, 0, ...items);

        let nextOriginal: SubsonicSong[];
        if (!shuffle) {
          nextOriginal = updated;
        } else {
          const current = queue[currentIndex];
          nextOriginal = originalQueue.slice();
          const origIdx = current ? nextOriginal.findIndex((t) => t.id === current.id) : -1;
          if (origIdx >= 0) {
            nextOriginal.splice(origIdx + 1, 0, ...items);
          } else {
            nextOriginal.push(...items);
          }
        }
        set({ queue: updated, originalQueue: nextOriginal });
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
        const { queue, originalQueue, currentIndex, currentTrack, radioStation, isPlaying, shuffle } = get();
        if (index < 0 || index >= queue.length) return;
        const updated = queue.filter((_, i) => i !== index);
        if (radioStation) {
          const nextOriginal = shuffle
            ? removeOccurrenceFromOriginal(originalQueue, queue, index, -1, null)
            : updated;
          set({
            queue: updated,
            originalQueue: nextOriginal,
            currentIndex: -1,
            currentTrack: null,
          });
          return;
        }
        if (updated.length === 0) {
          get().clearQueue();
          return;
        }

        const nextOriginal = shuffle
          ? removeOccurrenceFromOriginal(originalQueue, queue, index, currentIndex, currentTrack)
          : updated;

        if (currentIndex < 0) {
          set({
            queue: updated,
            originalQueue: nextOriginal,
            currentIndex: -1,
            currentTrack: null,
          });
          return;
        }

        if (index === currentIndex) {
          const nextIndex = Math.min(currentIndex, updated.length - 1);
          const nextTrack = updated[nextIndex];
          set((state) => ({
            queue: updated,
            originalQueue: nextOriginal,
            currentIndex: nextIndex,
            currentTrack: nextTrack,
            radioStation: null,
            currentTime: 0,
            duration: nextTrack.duration ?? 0,
            abLoop: { ...EMPTY_AB_LOOP },
            localHistory: isPlaying
              ? pushLocalHistory(state.localHistory, nextTrack)
              : state.localHistory,
          }));
          playerEngine.playSong(nextTrack, isPlaying);
          return;
        }

        const nextIndex = index < currentIndex ? currentIndex - 1 : currentIndex;
        set({
          queue: updated,
          originalQueue: nextOriginal,
          currentIndex: nextIndex,
          currentTrack: updated[nextIndex] ?? null,
        });
      },

      moveQueueItem: (from, to) => {
        const { queue, originalQueue, currentIndex, shuffle } = get();
        if (from === to || from < 0 || to < 0 || from >= queue.length || to >= queue.length) return;
        const updated = queue.slice();
        const [moved] = updated.splice(from, 1);
        updated.splice(to, 0, moved);

        let nextIndex = currentIndex;
        if (from === currentIndex) nextIndex = to;
        else if (from < currentIndex && to >= currentIndex) nextIndex = currentIndex - 1;
        else if (from > currentIndex && to <= currentIndex) nextIndex = currentIndex + 1;

        set({
          queue: updated,
          originalQueue: shuffle ? originalQueue : updated,
          currentIndex: nextIndex,
        });
      },

      clearQueue: () => {
        playerEngine.stop();
        set({
          queue: [],
          originalQueue: [],
          currentIndex: -1,
          currentTrack: null,
          radioStation: null,
          fullscreenOpen: false,
          isPlaying: false,
          currentTime: 0,
          duration: 0,
          abLoop: { ...EMPTY_AB_LOOP },
          sleepTimer: { ...OFF_SLEEP_TIMER },
        });
      },

      playRadio: (station) => {
        set((state) => ({
          radioStation: station,
          currentIndex: -1,
          currentTrack: null,
          fullscreenOpen: false,
          currentTime: 0,
          duration: 0,
          abLoop: { ...EMPTY_AB_LOOP },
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
          abLoop: { ...EMPTY_AB_LOOP },
          localHistory: pushLocalHistory(state.localHistory, track),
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
          abLoop: { ...EMPTY_AB_LOOP },
          localHistory: pushLocalHistory(state.localHistory, track),
          playerPeekNonce: state.playerPeekNonce + 1,
        }));
        playerEngine.playSong(track, true);
      },

      seek: (seconds) => {
        playerEngine.seek(seconds);
      },

      setVolume: (volume) => {
        const clamped = Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 0.85;
        if (clamped > 0) {
          lastNonZeroVolume = clamped;
        }
        set({ volume: clamped, muted: clamped === 0 });
        playerEngine.setVolume(clamped, clamped === 0);
      },

      toggleMute: () => {
        const { muted, volume } = get();
        const nextMuted = !muted;
        if (!nextMuted && volume === 0) {
          const restored = lastNonZeroVolume > 0 ? lastNonZeroVolume : 0.5;
          set({ volume: restored, muted: false });
          playerEngine.setVolume(restored, false);
          return;
        }
        set({ muted: nextMuted });
        playerEngine.setVolume(volume, nextMuted);
      },

      toggleShuffle: () => {
        const { shuffle, queue, originalQueue, currentIndex, currentTrack } = get();
        const nextShuffle = !shuffle;
        if (queue.length <= 1) {
          set({ shuffle: nextShuffle });
          return;
        }
        if (nextShuffle) {
          if (currentIndex >= 0 && currentTrack && currentIndex < queue.length) {
            const playing = queue[currentIndex];
            const rest = queue.filter((_, idx) => idx !== currentIndex);
            set({ shuffle: true, queue: [playing, ...shuffleArray(rest)], currentIndex: 0 });
          } else {
            set({ shuffle: true, queue: shuffleArray(queue), currentIndex: -1 });
          }
        } else {
          const restored = originalQueue.length > 0 ? originalQueue : queue;
          const idx = currentTrack ? restored.findIndex((t) => t.id === currentTrack.id) : -1;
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
        const clamped = Number.isFinite(db) ? Math.max(-15, Math.min(15, db)) : 0;
        set({ replayGainPreAmp: clamped });
        playerEngine.setReplayGain(get().replayGainMode, clamped);
      },

      setCrossfadeSeconds: (seconds) => {
        set({ crossfadeSeconds: clampCrossfade(seconds) });
      },

      setSmartAlbumCrossfade: (enabled) => {
        set({ smartAlbumCrossfade: Boolean(enabled) });
      },

      setPlaybackRate: (rate) => {
        set({ playbackRate: clampPlaybackRate(rate) });
      },

      setAbLoopA: (seconds) => {
        set((state) => {
          if (seconds === null) {
            return { abLoop: { ...state.abLoop, a: null } };
          }
          if (!Number.isFinite(seconds)) return state;
          const maxDuration = state.duration > 0 ? state.duration : seconds;
          const nextA = Math.max(0, Math.min(seconds, maxDuration));
          const nextB =
            state.abLoop.b !== null && nextA >= state.abLoop.b ? null : state.abLoop.b;
          return { abLoop: { a: nextA, b: nextB } };
        });
      },

      setAbLoopB: (seconds) => {
        set((state) => {
          if (seconds === null) {
            return { abLoop: { ...state.abLoop, b: null } };
          }
          if (!Number.isFinite(seconds)) return state;
          const maxDuration = state.duration > 0 ? state.duration : seconds;
          const nextB = Math.max(0, Math.min(seconds, maxDuration));
          if (state.abLoop.a !== null && nextB <= state.abLoop.a) {
            return state;
          }
          return { abLoop: { a: state.abLoop.a, b: nextB } };
        });
      },

      clearAbLoop: () => {
        set({ abLoop: { ...EMPTY_AB_LOOP } });
      },

      setSleepTimer: (mode, durationMinutes) => {
        if (!VALID_SLEEP_TIMER_MODES.has(mode) || mode === 'off') {
          set({ sleepTimer: { ...OFF_SLEEP_TIMER } });
          return;
        }
        if (mode === 'duration') {
          const mins = durationMinutes === undefined ? 30 : durationMinutes;
          if (!Number.isFinite(mins) || mins <= 0) {
            set({ sleepTimer: { ...OFF_SLEEP_TIMER } });
            return;
          }
          set({
            sleepTimer: {
              mode: 'duration',
              endsAt: Date.now() + Math.round(mins * 60_000),
            },
          });
          return;
        }
        set({ sleepTimer: { mode, endsAt: null } });
      },

      cancelSleepTimer: () => {
        set({ sleepTimer: { ...OFF_SLEEP_TIMER } });
      },

      resetPlaybackSettings: () => {
        set({
          streamQuality: 'raw',
          replayGainMode: 'track',
          replayGainPreAmp: 0,
          crossfadeSeconds: 0,
          smartAlbumCrossfade: true,
          playbackRate: 1,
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

      patchTrackDetails: (songId, patch) => {
        set((state) => ({
          currentTrack:
            state.currentTrack?.id === songId ? { ...state.currentTrack, ...patch } : state.currentTrack,
          queue: state.queue.map((t) => (t.id === songId ? { ...t, ...patch } : t)),
          originalQueue: state.originalQueue.map((t) => (t.id === songId ? { ...t, ...patch } : t)),
          localHistory: state.localHistory.map((entry) =>
            entry.song.id === songId ? { ...entry, song: { ...entry.song, ...patch } } : entry,
          ),
        }));
      },

      clearLocalHistory: () => {
        set({ localHistory: [] });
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
        crossfadeSeconds: state.crossfadeSeconds,
        smartAlbumCrossfade: state.smartAlbumCrossfade,
        playbackRate: state.playbackRate,
        localHistory: state.localHistory,
        rightPanelTab: state.rightPanelTab,
        playerPinned: state.playerPinned,
      }),
      merge: (persistedState, currentState) => {
        const raw = (persistedState && typeof persistedState === 'object'
          ? persistedState
          : {}) as Partial<PlayerState>;

        const volume =
          raw.volume === undefined
            ? currentState.volume
            : typeof raw.volume === 'number' && Number.isFinite(raw.volume)
              ? Math.max(0, Math.min(1, raw.volume))
              : 0.85;

        const replayGainPreAmp =
          raw.replayGainPreAmp === undefined
            ? currentState.replayGainPreAmp
            : typeof raw.replayGainPreAmp === 'number' && Number.isFinite(raw.replayGainPreAmp)
              ? Math.max(-15, Math.min(15, raw.replayGainPreAmp))
              : 0;

        const crossfadeSeconds =
          raw.crossfadeSeconds === undefined
            ? currentState.crossfadeSeconds
            : typeof raw.crossfadeSeconds === 'number'
              ? clampCrossfade(raw.crossfadeSeconds)
              : 0;

        const smartAlbumCrossfade =
          typeof raw.smartAlbumCrossfade === 'boolean'
            ? raw.smartAlbumCrossfade
            : currentState.smartAlbumCrossfade;

        const playbackRate =
          raw.playbackRate === undefined
            ? currentState.playbackRate
            : typeof raw.playbackRate === 'number'
              ? clampPlaybackRate(raw.playbackRate)
              : 1;

        const localHistory =
          raw.localHistory === undefined
            ? currentState.localHistory
            : sanitizeLocalHistory(raw.localHistory);

        const repeat =
          raw.repeat === undefined
            ? currentState.repeat
            : typeof raw.repeat === 'string' && VALID_REPEAT_MODES.has(raw.repeat as RepeatMode)
              ? (raw.repeat as RepeatMode)
              : 'off';

        const streamQuality =
          raw.streamQuality === undefined
            ? currentState.streamQuality
            : typeof raw.streamQuality === 'string' &&
                STREAM_QUALITY_PRESETS.some((q) => q.id === raw.streamQuality)
              ? (raw.streamQuality as StreamQualityId)
              : 'raw';

        const replayGainMode =
          raw.replayGainMode === undefined
            ? currentState.replayGainMode
            : typeof raw.replayGainMode === 'string' &&
                VALID_REPLAY_GAIN_MODES.has(raw.replayGainMode as ReplayGainMode)
              ? (raw.replayGainMode as ReplayGainMode)
              : 'track';

        const muted = typeof raw.muted === 'boolean' ? raw.muted : currentState.muted;
        const playerPinned =
          typeof raw.playerPinned === 'boolean' ? raw.playerPinned : currentState.playerPinned;
        const rightPanelTab =
          raw.rightPanelTab === undefined
            ? currentState.rightPanelTab
            : raw.rightPanelTab === null ||
                (typeof raw.rightPanelTab === 'string' &&
                  VALID_RIGHT_PANEL_TABS.has(raw.rightPanelTab as Exclude<RightPanelTab, null>))
              ? (raw.rightPanelTab as RightPanelTab)
              : 'queue';

        return {
          ...currentState,
          volume,
          muted,
          repeat,
          streamQuality,
          replayGainMode,
          replayGainPreAmp,
          crossfadeSeconds,
          smartAlbumCrossfade,
          playbackRate,
          localHistory,
          rightPanelTab,
          playerPinned,
          abLoop: { ...EMPTY_AB_LOOP },
          sleepTimer: { ...OFF_SLEEP_TIMER },
        };
      },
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
    if (state.radioStation) return;
    if (state.sleepTimer.mode === 'endOfTrack') {
      playerEngine.pause();
      usePlayerStore.setState({ isPlaying: false, sleepTimer: { ...OFF_SLEEP_TIMER } });
      return;
    }
    if (state.sleepTimer.mode === 'endOfAlbum') {
      const nextTrack =
        state.currentIndex + 1 < state.queue.length
          ? state.queue[state.currentIndex + 1]
          : state.repeat === 'all' && state.queue.length > 0
            ? state.queue[0]
            : null;
      if (!state.currentTrack || !nextTrack || !sameAlbum(state.currentTrack, nextTrack)) {
        playerEngine.pause();
        usePlayerStore.setState({ isPlaying: false, sleepTimer: { ...OFF_SLEEP_TIMER } });
        return;
      }
    }
    if (state.repeat === 'one' && state.currentTrack) {
      playerEngine.playSong(state.currentTrack, true);
    } else {
      state.next();
    }
  },
  onNextTrack: () => usePlayerStore.getState().next(),
  onPrevTrack: () => usePlayerStore.getState().previous(),
  getNextTrack: () => {
    const { queue, currentIndex, repeat, radioStation } = usePlayerStore.getState();
    if (radioStation || queue.length === 0 || repeat === 'one') return null;
    if (currentIndex + 1 < queue.length) return queue[currentIndex + 1];
    if (repeat === 'all') return queue[0];
    return null;
  },
});

const initial = usePlayerStore.getState();
playerEngine.setVolume(initial.volume, initial.muted);
playerEngine.setReplayGain(initial.replayGainMode, initial.replayGainPreAmp);
playerEngine.setStreamQuality(initial.streamQuality);

registerSessionResetListener(() => {
  const state = usePlayerStore.getState();
  state.clearQueue();
  state.clearLocalHistory();
});
