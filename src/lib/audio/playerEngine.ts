import { toast } from 'sonner';
import type { InternetRadioStation, SubsonicSong } from '@/lib/subsonic/types';
import { useAuthStore } from '@/stores/authStore';
import { EQ_BANDS } from './equalizerPresets';
import { computeReplayGainLinear, type ReplayGainMode } from './replayGain';

export type StreamQualityId = 'raw' | 'opus-320' | 'opus-192' | 'opus-128' | 'mp3-320' | 'mp3-192';

export interface StreamQualityPreset {
  id: StreamQualityId;
  label: string;
  shortLabel: string;
  format: string;
  maxBitRate: number;
}

export const STREAM_QUALITY_PRESETS: StreamQualityPreset[] = [
  { id: 'raw', label: 'Original (Lossless / Raw)', shortLabel: 'RAW', format: 'raw', maxBitRate: 0 },
  { id: 'opus-320', label: 'Opus 320 kbps', shortLabel: 'OPUS 320', format: 'opus', maxBitRate: 320 },
  { id: 'opus-192', label: 'Opus 192 kbps', shortLabel: 'OPUS 192', format: 'opus', maxBitRate: 192 },
  { id: 'opus-128', label: 'Opus 128 kbps', shortLabel: 'OPUS 128', format: 'opus', maxBitRate: 128 },
  { id: 'mp3-320', label: 'MP3 320 kbps', shortLabel: 'MP3 320', format: 'mp3', maxBitRate: 320 },
  { id: 'mp3-192', label: 'MP3 192 kbps', shortLabel: 'MP3 192', format: 'mp3', maxBitRate: 192 },
];

export interface PlayerEngineCallbacks {
  onTimeUpdate: (time: number, duration: number) => void;
  onPlayStateChange: (playing: boolean) => void;
  onBufferingChange: (buffering: boolean) => void;
  onEnded: () => void;
  onNextTrack: () => void;
  onPrevTrack: () => void;
  getNextTrack: () => SubsonicSong | null;
}

type SleepTimerMode = 'off' | 'duration' | 'endOfTrack' | 'endOfAlbum';

interface SleepTimerConfig {
  mode: SleepTimerMode;
  endsAt: number | null;
}

interface AbLoopConfig {
  a: number | null;
  b: number | null;
}

const EQ_MIN_DB = -12;
const EQ_MAX_DB = 12;
const MIN_CROSSFADE_SECONDS = 0;
const MAX_CROSSFADE_SECONDS = 12;
const MIN_PLAYBACK_RATE = 0.5;
const MAX_PLAYBACK_RATE = 2.0;
const SLEEP_FADE_DURATION_MS = 10_000;
const SLEEP_TICK_INTERVAL_MS = 250;

function clampDb(db: number): number {
  if (!Number.isFinite(db)) return 0;
  return Math.max(EQ_MIN_DB, Math.min(EQ_MAX_DB, db));
}

function clampCrossfade(seconds: number): number {
  if (!Number.isFinite(seconds)) return 0;
  return Math.max(MIN_CROSSFADE_SECONDS, Math.min(MAX_CROSSFADE_SECONDS, seconds));
}

function clampPlaybackRate(rate: number): number {
  if (!Number.isFinite(rate)) return 1;
  return Math.max(MIN_PLAYBACK_RATE, Math.min(MAX_PLAYBACK_RATE, rate));
}

function isSameAlbum(a: SubsonicSong, b: SubsonicSong): boolean {
  if (a.albumId && b.albumId) return a.albumId === b.albumId;
  if (a.album && b.album) return a.album === b.album && a.artist === b.artist;
  return false;
}

function setParamSmooth(
  param: AudioParam,
  target: number,
  now: number,
  timeConstant = 0.025,
) {
  if (typeof param.setTargetAtTime === 'function') {
    param.setTargetAtTime(target, now, timeConstant);
  } else {
    param.value = target;
  }
}

function scheduleLinearRamp(
  param: AudioParam,
  from: number,
  to: number,
  now: number,
  durationSeconds: number,
) {
  if (
    typeof param.cancelScheduledValues === 'function' &&
    typeof param.setValueAtTime === 'function' &&
    typeof param.linearRampToValueAtTime === 'function'
  ) {
    param.cancelScheduledValues(now);
    param.setValueAtTime(from, now);
    param.linearRampToValueAtTime(to, now + Math.max(0.05, durationSeconds));
  } else {
    setParamSmooth(param, to, now, Math.max(0.05, durationSeconds / 3));
  }
}

function resetGainImmediate(param: AudioParam, value: number, now: number) {
  if (
    typeof param.cancelScheduledValues === 'function' &&
    typeof param.setValueAtTime === 'function'
  ) {
    param.cancelScheduledValues(now);
    param.setValueAtTime(value, now);
  } else {
    param.value = value;
  }
}

class AudioPlayerEngine {
  private primary: HTMLAudioElement;
  private directAudio: HTMLAudioElement;
  private preloader: HTMLAudioElement;
  private activeEl: HTMLAudioElement;

  private audioCtx: AudioContext | null = null;
  private sourceNode: MediaElementAudioSourceNode | null = null;
  private preloaderSourceNode: MediaElementAudioSourceNode | null = null;
  private replayGainNode: GainNode | null = null;
  private preloaderReplayGainNode: GainNode | null = null;
  private primaryDeckGainNode: GainNode | null = null;
  private secondaryDeckGainNode: GainNode | null = null;
  private eqPreampNode: GainNode | null = null;
  private eqFilterNodes: BiquadFilterNode[] = [];
  private fadeGainNode: GainNode | null = null;
  private analyserNode: AnalyserNode | null = null;
  private volumeNode: GainNode | null = null;

  private webAudioDisabled = false;
  private subsonicCorsBlocked = false;
  private corsFallbackNotified = false;
  private playRequestId = 0;

  private callbacks: PlayerEngineCallbacks | null = null;
  private currentSong: SubsonicSong | null = null;
  private currentRadio: InternetRadioStation | null = null;
  private currentQuality: StreamQualityId = 'raw';
  private replayGainMode: ReplayGainMode = 'track';
  private replayGainPreAmp = 0;
  private volume = 0.85;
  private muted = false;
  private preloadedSongId: string | null = null;
  private scrobbledSongId: string | null = null;
  private nowPlayingScrobbledSongId: string | null = null;
  private playedSeconds = 0;
  private lastTickTime = 0;
  private lastAudioTime = 0;
  private isBuffering = false;
  private desiredPlaying = false;
  private pendingResumeAt: number | null = null;

  // 10-band EQ state
  private eqEnabled = false;
  private eqBands: number[] = EQ_BANDS.map(() => 0);
  private eqPreAmp = 0;

  // Dual-deck crossfade state
  private crossfadeSeconds = 0;
  private smartAlbumCrossfade = true;
  private crossfadeActive = false;
  private crossfadePending = false;
  private crossfadeHandoffSongId: string | null = null;
  private crossfadeTimer: ReturnType<typeof setTimeout> | null = null;
  private fadingOutEl: HTMLAudioElement | null = null;

  // Playback speed & A-B loop state
  private playbackRate = 1;
  private abLoop: AbLoopConfig = { a: null, b: null };

  // Sleep timer state
  private sleepTimer: SleepTimerConfig = { mode: 'off', endsAt: null };
  private sleepTimerInterval: ReturnType<typeof setInterval> | null = null;
  private sleepTimerFadeMultiplier = 1;
  private sleepTimerCancelFn: (() => void) | null = null;

  // Store subscription lifecycle
  private storeSyncStarted = false;
  private storeSyncUnsubscribers: Array<() => void> = [];

  constructor() {
    this.primary = this.createAudioElement(true, 'auto');
    this.directAudio = this.createAudioElement(false, 'auto');
    this.preloader = this.createAudioElement(true, 'metadata');
    this.activeEl = this.primary;
    this.attachListeners(this.primary);
    this.attachListeners(this.directAudio);
    this.attachListeners(this.preloader);

    if (typeof window !== 'undefined' && typeof queueMicrotask === 'function') {
      queueMicrotask(() => {
        this.initStoreSync();
      });
    }
  }

  private initStoreSync() {
    if (this.storeSyncStarted || typeof window === 'undefined') return;
    this.storeSyncStarted = true;

    void Promise.all([import('@/stores/playerStore'), import('@/stores/settingsStore')])
      .then(([{ usePlayerStore }, { useSettingsStore }]) => {
        if (this.storeSyncUnsubscribers.length > 0) return;
        this.sleepTimerCancelFn = () => usePlayerStore.getState().cancelSleepTimer();

        const initialPlayer = usePlayerStore.getState();
        this.setCrossfade(initialPlayer.crossfadeSeconds, initialPlayer.smartAlbumCrossfade);
        this.setPlaybackRate(initialPlayer.playbackRate);
        this.setAbLoop(initialPlayer.abLoop);
        this.setSleepTimer(initialPlayer.sleepTimer);

        const initialSettings = useSettingsStore.getState();
        this.setEq(
          initialSettings.eqEnabled,
          initialSettings.eqBands,
          initialSettings.eqPreAmp,
        );

        this.storeSyncUnsubscribers.push(
          usePlayerStore.subscribe((state, prev) => {
            if (
              state.crossfadeSeconds !== prev.crossfadeSeconds ||
              state.smartAlbumCrossfade !== prev.smartAlbumCrossfade
            ) {
              this.setCrossfade(state.crossfadeSeconds, state.smartAlbumCrossfade);
            }
            if (state.playbackRate !== prev.playbackRate) {
              this.setPlaybackRate(state.playbackRate);
            }
            if (state.abLoop.a !== prev.abLoop.a || state.abLoop.b !== prev.abLoop.b) {
              this.setAbLoop(state.abLoop);
            }
            if (
              state.sleepTimer.mode !== prev.sleepTimer.mode ||
              state.sleepTimer.endsAt !== prev.sleepTimer.endsAt
            ) {
              this.setSleepTimer(state.sleepTimer);
            }
          }),
          useSettingsStore.subscribe((state, prev) => {
            if (
              state.eqEnabled !== prev.eqEnabled ||
              state.eqPreAmp !== prev.eqPreAmp ||
              state.eqBands !== prev.eqBands
            ) {
              this.setEq(state.eqEnabled, state.eqBands, state.eqPreAmp);
            }
          }),
        );
      })
      .catch(() => {
        // Standalone unit tests may mock authStore without full store exports.
      });
  }

  private createAudioElement(
    withCors: boolean,
    preload: 'auto' | 'metadata' = 'auto',
  ): HTMLAudioElement {
    const el = new Audio();
    el.preload = preload;
    if (withCors) {
      el.crossOrigin = 'anonymous';
    }
    return el;
  }

  private clearAudioElement(el: HTMLAudioElement) {
    el.pause();
    el.removeAttribute('src');
    el.load();
  }

  private applyPlaybackRateToElement(el: HTMLAudioElement, rate: number) {
    try {
      el.playbackRate = rate;
      if ('preservesPitch' in el) {
        (el as HTMLAudioElement & { preservesPitch: boolean }).preservesPitch = true;
      }
    } catch {
      // Ignore playbackRate assignment issues on minimal test stubs.
    }
  }

  private switchActiveElement(target: HTMLAudioElement) {
    if (this.activeEl !== target) {
      this.clearAudioElement(this.activeEl);
      this.activeEl = target;
    }
  }

  private sendNowPlayingScrobble(songId: string) {
    if (this.nowPlayingScrobbledSongId === songId) return;
    this.nowPlayingScrobbledSongId = songId;
    useAuthStore.getState().getClient()?.scrobble(songId, false).catch(() => undefined);
  }

  bindCallbacks(callbacks: PlayerEngineCallbacks) {
    this.callbacks = callbacks;
    this.setupMediaSessionHandlers();
  }

  private ensureWebAudio() {
    if (this.webAudioDisabled || this.audioCtx) return;
    try {
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) {
        this.webAudioDisabled = true;
        return;
      }
      this.audioCtx = new Ctx();
      this.sourceNode = this.audioCtx.createMediaElementSource(this.primary);
      // Preserve GainNode creation order: replayGainNode (0), volumeNode (1).
      this.replayGainNode = this.audioCtx.createGain();
      this.volumeNode = this.audioCtx.createGain();
      this.volumeNode.gain.value = this.muted ? 0 : this.volume;

      this.eqPreampNode = this.audioCtx.createGain();
      this.eqPreampNode.gain.value = 1;
      this.fadeGainNode = this.audioCtx.createGain();
      this.fadeGainNode.gain.value = this.sleepTimerFadeMultiplier;
      this.primaryDeckGainNode = this.audioCtx.createGain();
      this.primaryDeckGainNode.gain.value = 1;
      this.secondaryDeckGainNode = this.audioCtx.createGain();
      this.secondaryDeckGainNode.gain.value = 0;

      this.analyserNode = this.audioCtx.createAnalyser();
      this.analyserNode.fftSize = 256;
      this.analyserNode.smoothingTimeConstant = 0.82;

      this.sourceNode.connect(this.replayGainNode);
      this.replayGainNode.connect(this.primaryDeckGainNode);
      this.primaryDeckGainNode.connect(this.eqPreampNode);

      let tail: AudioNode = this.eqPreampNode;
      if (typeof this.audioCtx.createBiquadFilter === 'function') {
        this.eqFilterNodes = EQ_BANDS.map((freq, idx) => {
          const filter = this.audioCtx!.createBiquadFilter();
          if (idx === 0) {
            filter.type = 'lowshelf';
          } else if (idx === EQ_BANDS.length - 1) {
            filter.type = 'highshelf';
          } else {
            filter.type = 'peaking';
            filter.Q.value = 1.4;
          }
          filter.frequency.value = freq;
          filter.gain.value = 0;
          tail.connect(filter);
          tail = filter;
          return filter;
        });
      } else {
        this.eqFilterNodes = [];
      }

      tail.connect(this.fadeGainNode);
      this.fadeGainNode.connect(this.analyserNode);
      this.analyserNode.connect(this.volumeNode);
      this.volumeNode.connect(this.audioCtx.destination);

      this.applyEqSettings();
      this.applyGainSettings();
    } catch {
      this.webAudioDisabled = true;
    }
  }

  private ensurePreloaderDeckConnected(): boolean {
    if (
      this.webAudioDisabled ||
      !this.audioCtx ||
      !this.secondaryDeckGainNode ||
      !this.eqPreampNode
    ) {
      return false;
    }
    if (this.preloaderSourceNode && this.preloaderReplayGainNode) {
      return true;
    }
    try {
      this.preloaderSourceNode = this.audioCtx.createMediaElementSource(this.preloader);
      this.preloaderReplayGainNode = this.audioCtx.createGain();
      this.preloaderReplayGainNode.gain.value = 1;
      this.preloaderSourceNode.connect(this.preloaderReplayGainNode);
      this.preloaderReplayGainNode.connect(this.secondaryDeckGainNode);
      this.secondaryDeckGainNode.connect(this.eqPreampNode);
      return true;
    } catch {
      return false;
    }
  }

  private applyEqSettings() {
    if (this.webAudioDisabled || !this.audioCtx || !this.eqPreampNode) return;
    const now = this.audioCtx.currentTime;
    const preampLinear = this.eqEnabled ? Math.pow(10, clampDb(this.eqPreAmp) / 20) : 1;
    setParamSmooth(this.eqPreampNode.gain, preampLinear, now, 0.02);

    for (let i = 0; i < this.eqFilterNodes.length; i++) {
      const db = this.eqEnabled ? clampDb(this.eqBands[i] ?? 0) : 0;
      setParamSmooth(this.eqFilterNodes[i].gain, db, now, 0.02);
    }
  }

  private accumulatePlayedTime(el: HTMLAudioElement, forceFlush: boolean) {
    if (!this.currentSong || this.currentRadio) return;
    const now = performance.now();
    const current = Number.isFinite(el.currentTime) ? el.currentTime : 0;
    const dur = Number.isFinite(el.duration) ? el.duration : (this.currentSong.duration ?? 0);

    if (!el.paused || forceFlush) {
      const audioDelta = current > this.lastAudioTime ? current - this.lastAudioTime : 0;
      const wallDelta = this.lastTickTime > 0 ? Math.max(0, (now - this.lastTickTime) / 1000) : 0;

      if (audioDelta > 0 && audioDelta <= (dur > 0 ? dur + 5 : 600)) {
        this.playedSeconds += audioDelta;
      } else if (
        !this.isBuffering &&
        wallDelta > 0 &&
        (forceFlush ? wallDelta <= (dur > 0 ? dur + 5 : 240) : wallDelta <= 60)
      ) {
        this.playedSeconds += wallDelta;
      }
      this.lastTickTime = forceFlush ? 0 : now;
    } else {
      this.lastTickTime = 0;
    }
    this.lastAudioTime = current;

    const target = Math.min((dur || 180) * 0.5, 240);
    if (
      this.scrobbledSongId !== this.currentSong.id &&
      this.playedSeconds >= target &&
      target > 5
    ) {
      this.scrobbledSongId = this.currentSong.id;
      useAuthStore.getState().getClient()?.scrobble(this.currentSong.id, true).catch(() => undefined);
    }
  }

  private isCrossfadeEligible(currentSong: SubsonicSong, nextSong: SubsonicSong): boolean {
    if (this.crossfadeSeconds <= 0) return false;
    if (this.currentRadio || this.webAudioDisabled || this.subsonicCorsBlocked) return false;
    if (nextSong.id === currentSong.id) return false;
    if (this.abLoop.a !== null && this.abLoop.b !== null && this.abLoop.b > this.abLoop.a) {
      return false;
    }
    if (this.sleepTimer.mode === 'endOfTrack') return false;
    if (this.sleepTimer.mode === 'endOfAlbum' && !isSameAlbum(currentSong, nextSong)) {
      return false;
    }
    if (
      this.sleepTimer.mode === 'duration' &&
      this.sleepTimer.endsAt !== null &&
      this.sleepTimer.endsAt - Date.now() <= SLEEP_FADE_DURATION_MS
    ) {
      return false;
    }
    if (this.smartAlbumCrossfade && isSameAlbum(currentSong, nextSong)) {
      return false;
    }
    return true;
  }

  private finishCrossfade() {
    if (this.crossfadeTimer !== null) {
      clearTimeout(this.crossfadeTimer);
      this.crossfadeTimer = null;
    }
    if (this.fadingOutEl) {
      this.clearAudioElement(this.fadingOutEl);
      this.fadingOutEl.preload = 'metadata';
      this.fadingOutEl = null;
    }
    if (this.audioCtx && this.primaryDeckGainNode && this.secondaryDeckGainNode) {
      const now = this.audioCtx.currentTime;
      resetGainImmediate(this.primaryDeckGainNode.gain, 1, now);
      resetGainImmediate(this.secondaryDeckGainNode.gain, 0, now);
    }
    this.crossfadeActive = false;
    this.crossfadePending = false;
  }

  private abortCrossfade() {
    this.crossfadePending = false;
    this.finishCrossfade();
  }

  private async startCrossfade(outgoingSong: SubsonicSong, nextSong: SubsonicSong, remaining: number) {
    if (this.crossfadeActive || this.crossfadePending) return;
    if (!this.isCrossfadeEligible(outgoingSong, nextSong)) return;

    this.ensureWebAudio();
    if (!this.ensurePreloaderDeckConnected()) return;
    if (
      !this.audioCtx ||
      !this.primaryDeckGainNode ||
      !this.secondaryDeckGainNode ||
      !this.preloaderReplayGainNode
    ) {
      return;
    }

    this.preloadNextTrack(true);
    const incoming = this.preloader;
    const outgoing = this.activeEl;
    if (!incoming.src) return;

    this.crossfadePending = true;
    const reqId = this.playRequestId;
    const fadeDuration = Math.max(0.25, Math.min(this.crossfadeSeconds, remaining));
    const incomingRg = computeReplayGainLinear(
      nextSong.replayGain,
      this.replayGainMode,
      this.replayGainPreAmp,
    );

    const nowPrepare = this.audioCtx.currentTime;
    resetGainImmediate(this.preloaderReplayGainNode.gain, incomingRg, nowPrepare);
    resetGainImmediate(this.secondaryDeckGainNode.gain, 0, nowPrepare);
    this.applyPlaybackRateToElement(incoming, this.playbackRate);
    incoming.volume = 1;

    if (this.audioCtx.state === 'suspended') {
      await this.audioCtx.resume().catch(() => undefined);
    }

    try {
      await incoming.play();
    } catch {
      if (this.preloader === incoming) {
        this.clearAudioElement(incoming);
        incoming.preload = 'metadata';
        this.preloadedSongId = null;
      }
      this.crossfadePending = false;
      return;
    }

    if (
      reqId !== this.playRequestId ||
      this.activeEl !== outgoing ||
      outgoing.paused ||
      this.currentSong?.id !== outgoingSong.id
    ) {
      this.clearAudioElement(incoming);
      incoming.preload = 'metadata';
      this.preloadedSongId = null;
      this.crossfadePending = false;
      return;
    }

    // Flush outgoing scrobble progress before promoting incoming deck.
    this.accumulatePlayedTime(outgoing, true);

    const now = this.audioCtx.currentTime;
    const outgoingGain = this.primaryDeckGainNode;
    const incomingGain = this.secondaryDeckGainNode;
    scheduleLinearRamp(outgoingGain.gain, 1, 0, now, fadeDuration);
    scheduleLinearRamp(incomingGain.gain, 0, 1, now, fadeDuration);

    // Swap deck references so this.activeEl remains this.primary after transition.
    const prevPrimaryEl = this.primary;
    const prevPrimarySource = this.sourceNode;
    const prevPrimaryRg = this.replayGainNode;
    const prevPrimaryDeckGain = this.primaryDeckGainNode;

    this.primary = incoming;
    this.sourceNode = this.preloaderSourceNode;
    this.replayGainNode = this.preloaderReplayGainNode;
    this.primaryDeckGainNode = incomingGain;

    this.preloader = prevPrimaryEl;
    this.preloaderSourceNode = prevPrimarySource;
    this.preloaderReplayGainNode = prevPrimaryRg;
    this.secondaryDeckGainNode = prevPrimaryDeckGain;

    this.activeEl = this.primary;
    this.fadingOutEl = prevPrimaryEl;
    this.crossfadePending = false;
    this.crossfadeActive = true;

    this.currentSong = nextSong;
    this.preloadedSongId = null;
    this.playedSeconds = 0;
    this.scrobbledSongId = null;
    this.nowPlayingScrobbledSongId = null;
    this.lastAudioTime = Number.isFinite(incoming.currentTime) ? incoming.currentTime : 0;
    this.lastTickTime = performance.now();
    this.isBuffering = false;
    this.desiredPlaying = true;
    this.pendingResumeAt = null;

    this.updateMediaSession(nextSong);
    this.sendNowPlayingScrobble(nextSong.id);

    this.crossfadeHandoffSongId = nextSong.id;
    try {
      this.callbacks?.onNextTrack();
    } finally {
      this.crossfadeHandoffSongId = null;
    }

    if (this.crossfadeTimer !== null) {
      clearTimeout(this.crossfadeTimer);
    }
    this.crossfadeTimer = setTimeout(
      () => this.finishCrossfade(),
      Math.ceil(fadeDuration * 1000) + 120,
    );
  }

  private clearSleepTimerInterval() {
    if (this.sleepTimerInterval !== null) {
      clearInterval(this.sleepTimerInterval);
      this.sleepTimerInterval = null;
    }
  }

  private tickSleepTimer() {
    if (this.sleepTimer.mode !== 'duration' || this.sleepTimer.endsAt === null) {
      if (this.sleepTimerFadeMultiplier !== 1) {
        this.sleepTimerFadeMultiplier = 1;
        this.applyGainSettings();
      }
      this.clearSleepTimerInterval();
      return;
    }

    const remainingMs = this.sleepTimer.endsAt - Date.now();
    if (remainingMs <= 0) {
      this.clearSleepTimerInterval();
      this.sleepTimer = { mode: 'off', endsAt: null };
      this.abortCrossfade();
      if (!this.activeEl.paused) {
        this.pause();
      }
      this.sleepTimerFadeMultiplier = 1;
      this.applyGainSettings();
      this.sleepTimerCancelFn?.();
      return;
    }

    const nextMultiplier =
      remainingMs <= SLEEP_FADE_DURATION_MS
        ? Math.max(0, Math.min(1, remainingMs / SLEEP_FADE_DURATION_MS))
        : 1;

    if (Math.abs(nextMultiplier - this.sleepTimerFadeMultiplier) > 0.002) {
      this.sleepTimerFadeMultiplier = nextMultiplier;
      this.applyGainSettings();
    }
  }

  private attachListeners(el: HTMLAudioElement) {
    el.addEventListener('timeupdate', () => {
      if (el !== this.activeEl) return;
      const current = Number.isFinite(el.currentTime) ? el.currentTime : 0;
      const dur = Number.isFinite(el.duration) ? el.duration : (this.currentSong?.duration ?? 0);

      if (this.sleepTimer.mode === 'duration') {
        this.tickSleepTimer();
      }

      if (
        !this.currentRadio &&
        this.abLoop.a !== null &&
        this.abLoop.b !== null &&
        this.abLoop.b > this.abLoop.a &&
        current >= this.abLoop.b
      ) {
        this.seek(this.abLoop.a);
        return;
      }

      this.callbacks?.onTimeUpdate(current, dur);

      if (this.currentSong && !this.currentRadio) {
        this.accumulatePlayedTime(el, false);

        if (dur > 0) {
          const remaining = dur - current;
          const nextSong = this.callbacks?.getNextTrack() ?? null;
          const canCrossfade = nextSong ? this.isCrossfadeEligible(this.currentSong, nextSong) : false;

          if (canCrossfade && nextSong) {
            const preloadWindow = Math.max(10, this.crossfadeSeconds + 5);
            if (remaining <= preloadWindow) {
              this.preloadNextTrack(true);
            }
            if (
              !this.crossfadeActive &&
              !this.crossfadePending &&
              !el.paused &&
              dur > this.crossfadeSeconds + 1 &&
              remaining > 0.15 &&
              remaining <= this.crossfadeSeconds
            ) {
              void this.startCrossfade(this.currentSong, nextSong, remaining);
            }
          } else if (remaining <= 10) {
            this.preloadNextTrack(false);
          }
        }
      }
    });

    el.addEventListener('play', () => {
      if (el !== this.activeEl) return;
      this.lastTickTime = performance.now();
      this.lastAudioTime = Number.isFinite(el.currentTime) ? el.currentTime : 0;
      if ('mediaSession' in navigator && navigator.mediaSession) {
        navigator.mediaSession.playbackState = 'playing';
      }
      this.callbacks?.onPlayStateChange(true);
    });

    el.addEventListener('pause', () => {
      if (el !== this.activeEl) return;
      if (this.lastTickTime > 0) {
        this.accumulatePlayedTime(el, true);
      }
      this.lastTickTime = 0;
      if ('mediaSession' in navigator && navigator.mediaSession) {
        navigator.mediaSession.playbackState = 'paused';
      }
      this.callbacks?.onPlayStateChange(false);
    });

    el.addEventListener('waiting', () => {
      if (el !== this.activeEl) return;
      this.isBuffering = true;
      this.lastTickTime = 0;
      this.callbacks?.onBufferingChange(true);
    });

    el.addEventListener('playing', () => {
      if (el !== this.activeEl) return;
      this.isBuffering = false;
      this.lastTickTime = performance.now();
      this.callbacks?.onBufferingChange(false);
    });

    el.addEventListener('ended', () => {
      if (el !== this.activeEl) return;
      this.accumulatePlayedTime(el, true);
      this.lastTickTime = 0;
      this.callbacks?.onEnded();
    });

    el.addEventListener('error', () => {
      if (el !== this.activeEl) return;
      if (el === this.primary && (this.currentSong || this.currentRadio)) {
        this.abortCrossfade();
        const reqId = this.playRequestId;
        const resumeSrc = el.src;
        const resumeTime = Number.isFinite(el.currentTime) ? el.currentTime : 0;
        const fallbackSong = this.currentSong;
        const isRadio = Boolean(this.currentRadio);

        this.activeEl = this.directAudio;
        this.clearAudioElement(this.primary);
        this.callbacks?.onBufferingChange(true);
        this.applyPlaybackRateToElement(this.directAudio, isRadio ? 1 : this.playbackRate);
        this.applyGainSettings();

        if (resumeTime > 0) {
          this.directAudio.addEventListener(
            'loadedmetadata',
            () => {
              if (reqId !== this.playRequestId || this.activeEl !== this.directAudio) return;
              this.directAudio.currentTime = resumeTime;
              this.lastAudioTime = this.directAudio.currentTime;
            },
            { once: true },
          );
        }
        this.directAudio.src = resumeSrc;

        if (this.desiredPlaying) {
          this.directAudio
            .play()
            .then(() => {
              if (reqId !== this.playRequestId || this.activeEl !== this.directAudio) return;
              if (fallbackSong && !isRadio) {
                this.subsonicCorsBlocked = true;
                if (!this.corsFallbackNotified) {
                  this.corsFallbackNotified = true;
                  toast.info('Switched to direct audio playback (ReplayGain requires CORS on /rest/stream)');
                }
                this.sendNowPlayingScrobble(fallbackSong.id);
              }
            })
            .catch(() => {
              if (reqId !== this.playRequestId || this.activeEl !== this.directAudio) return;
              this.callbacks?.onBufferingChange(false);
            });
        } else {
          if (fallbackSong && !isRadio) {
            this.subsonicCorsBlocked = true;
          }
          this.callbacks?.onBufferingChange(false);
        }
        return;
      }

      this.callbacks?.onBufferingChange(false);
      toast.error('Failed to play audio stream');
    });
  }

  private getPreset(quality: StreamQualityId): StreamQualityPreset {
    return STREAM_QUALITY_PRESETS.find((q) => q.id === quality) ?? STREAM_QUALITY_PRESETS[0];
  }

  private buildTrackStreamUrl(song: SubsonicSong): string | null {
    const client = useAuthStore.getState().getClient();
    if (!client) return null;
    const preset = this.getPreset(this.currentQuality);
    return client.getStreamUrl(song.id, {
      format: preset.format,
      maxBitRate: preset.maxBitRate,
    });
  }

  private preloadNextTrack(eager = false) {
    const nextSong = this.callbacks?.getNextTrack();
    if (!nextSong) return;

    const targetPreload: 'auto' | 'metadata' = eager ? 'auto' : 'metadata';
    if (nextSong.id === this.preloadedSongId) {
      if (eager && this.preloader.preload !== 'auto') {
        this.preloader.preload = 'auto';
        if (this.preloader.src) {
          this.preloader.load();
        }
      }
      return;
    }

    const url = this.buildTrackStreamUrl(nextSong);
    if (!url) return;
    this.preloadedSongId = nextSong.id;
    this.preloader.preload = targetPreload;
    this.preloader.src = url;
    this.preloader.load();
  }

  private applyGainSettings() {
    const baseVolume = this.muted ? 0 : this.volume;
    const effectiveVolume = baseVolume * this.sleepTimerFadeMultiplier;
    if (
      this.activeEl === this.primary &&
      !this.webAudioDisabled &&
      this.replayGainNode &&
      this.volumeNode &&
      this.audioCtx
    ) {
      const rgLinear = this.currentRadio
        ? 1
        : computeReplayGainLinear(
            this.currentSong?.replayGain,
            this.replayGainMode,
            this.replayGainPreAmp,
          );
      const now = this.audioCtx.currentTime;
      setParamSmooth(this.replayGainNode.gain, rgLinear, now, 0.03);
      if (this.fadeGainNode) {
        setParamSmooth(this.fadeGainNode.gain, this.sleepTimerFadeMultiplier, now, 0.08);
        setParamSmooth(this.volumeNode.gain, baseVolume, now, 0.02);
      } else {
        setParamSmooth(this.volumeNode.gain, effectiveVolume, now, 0.02);
      }
      this.primary.volume = 1;
    } else {
      this.activeEl.volume = effectiveVolume;
    }
  }

  async playSong(song: SubsonicSong, autoPlay = true) {
    // Consume seamless dual-deck handoff without restarting the already-playing incoming deck.
    if (
      autoPlay &&
      this.crossfadeActive &&
      this.crossfadeHandoffSongId === song.id &&
      this.currentSong?.id === song.id
    ) {
      this.crossfadeHandoffSongId = null;
      this.desiredPlaying = true;
      this.applyPlaybackRateToElement(this.activeEl, this.playbackRate);
      return;
    }

    this.abortCrossfade();

    const reqId = ++this.playRequestId;
    const url = this.buildTrackStreamUrl(song);
    if (!url) return;

    if (this.sleepTimer.mode !== 'duration') {
      this.sleepTimerFadeMultiplier = 1;
    }

    this.currentRadio = null;
    this.currentSong = song;
    this.playedSeconds = 0;
    this.lastTickTime = 0;
    this.lastAudioTime = 0;
    this.isBuffering = false;
    this.desiredPlaying = autoPlay;
    this.pendingResumeAt = null;
    this.scrobbledSongId = null;
    this.nowPlayingScrobbledSongId = null;
    this.preloadedSongId = null;
    this.preloader.preload = 'metadata';
    this.clearAudioElement(this.preloader);

    const targetEl = this.subsonicCorsBlocked ? this.directAudio : this.primary;
    this.switchActiveElement(targetEl);

    if (this.activeEl === this.primary) {
      this.ensureWebAudio();
    }

    const playEl = this.activeEl;
    if (playEl.src && playEl.src !== url) {
      this.clearAudioElement(playEl);
    }
    this.callbacks?.onBufferingChange(autoPlay);
    playEl.src = url;
    this.applyPlaybackRateToElement(playEl, this.playbackRate);
    this.applyGainSettings();
    this.updateMediaSession(song);

    if (autoPlay) {
      if (playEl === this.primary && this.audioCtx?.state === 'suspended') {
        await this.audioCtx.resume().catch(() => undefined);
        if (reqId !== this.playRequestId || this.activeEl !== playEl) return;
      }
      try {
        await playEl.play();
        if (reqId !== this.playRequestId || this.activeEl !== playEl) return;
        this.sendNowPlayingScrobble(song.id);
      } catch {
        if (reqId !== this.playRequestId || this.activeEl !== playEl) return;
        this.callbacks?.onBufferingChange(false);
      }
    }
  }

  async playRadio(station: InternetRadioStation) {
    this.abortCrossfade();

    const reqId = ++this.playRequestId;
    if (this.sleepTimer.mode !== 'duration') {
      this.sleepTimerFadeMultiplier = 1;
    }

    this.currentSong = null;
    this.currentRadio = station;
    this.playedSeconds = 0;
    this.lastTickTime = 0;
    this.lastAudioTime = 0;
    this.isBuffering = false;
    this.desiredPlaying = true;
    this.pendingResumeAt = null;
    this.scrobbledSongId = null;
    this.nowPlayingScrobbledSongId = null;
    this.preloadedSongId = null;
    this.preloader.preload = 'metadata';
    this.clearAudioElement(this.preloader);

    this.switchActiveElement(this.primary);
    this.ensureWebAudio();
    const playEl = this.activeEl;
    this.callbacks?.onBufferingChange(true);
    playEl.src = station.streamUrl;
    this.applyPlaybackRateToElement(playEl, 1);
    this.applyGainSettings();
    this.updateMediaSession(null, station);

    if (this.audioCtx?.state === 'suspended') {
      await this.audioCtx.resume().catch(() => undefined);
      if (reqId !== this.playRequestId || this.activeEl !== playEl) return;
    }

    try {
      await playEl.play();
    } catch {
      if (reqId !== this.playRequestId || this.activeEl !== playEl) return;
      this.callbacks?.onBufferingChange(false);
    }
  }

  async play() {
    const el = this.activeEl;
    if (!el.src || !el.paused) return;
    if (this.sleepTimer.mode !== 'duration') {
      this.sleepTimerFadeMultiplier = 1;
    }
    this.desiredPlaying = true;
    const reqId = this.playRequestId;
    if (el === this.primary) {
      this.ensureWebAudio();
      if (this.audioCtx?.state === 'suspended') {
        await this.audioCtx.resume().catch(() => undefined);
        if (reqId !== this.playRequestId || el !== this.activeEl) return;
      }
    }
    this.applyGainSettings();
    await el.play().catch(() => undefined);
  }

  async togglePlay() {
    const el = this.activeEl;
    if (!el.src) return;
    if (el.paused) {
      await this.play();
    } else {
      this.abortCrossfade();
      this.desiredPlaying = false;
      el.pause();
    }
  }

  pause() {
    this.abortCrossfade();
    this.desiredPlaying = false;
    this.activeEl.pause();
  }

  stop() {
    this.playRequestId++;
    this.abortCrossfade();
    this.clearSleepTimerInterval();
    this.sleepTimer = { mode: 'off', endsAt: null };
    this.sleepTimerFadeMultiplier = 1;

    this.currentSong = null;
    this.currentRadio = null;
    this.preloadedSongId = null;
    this.scrobbledSongId = null;
    this.nowPlayingScrobbledSongId = null;
    this.playedSeconds = 0;
    this.lastTickTime = 0;
    this.lastAudioTime = 0;
    this.isBuffering = false;
    this.desiredPlaying = false;
    this.pendingResumeAt = null;
    this.subsonicCorsBlocked = false;
    this.activeEl = this.primary;
    this.preloader.preload = 'metadata';

    this.clearAudioElement(this.primary);
    this.clearAudioElement(this.directAudio);
    this.clearAudioElement(this.preloader);
    this.applyGainSettings();

    this.callbacks?.onBufferingChange(false);
    this.callbacks?.onPlayStateChange(false);
    this.callbacks?.onTimeUpdate(0, 0);

    if ('mediaSession' in navigator && navigator.mediaSession) {
      navigator.mediaSession.metadata = null;
      navigator.mediaSession.playbackState = 'none';
    }
  }

  seek(seconds: number) {
    if (this.currentRadio || !Number.isFinite(seconds)) return;
    this.abortCrossfade();
    const el = this.activeEl;
    const target = Math.max(0, seconds);
    this.pendingResumeAt = null;
    el.currentTime = target;
    this.lastAudioTime = el.currentTime;
    this.lastTickTime = el.paused ? 0 : performance.now();
    const dur = Number.isFinite(el.duration) ? el.duration : (this.currentSong?.duration ?? 0);
    this.callbacks?.onTimeUpdate(el.currentTime, dur);
  }

  setVolume(volume: number, muted: boolean) {
    this.volume = Math.max(0, Math.min(1, volume));
    this.muted = muted;
    this.applyGainSettings();
  }

  setReplayGain(mode: ReplayGainMode, preAmpDb: number) {
    this.replayGainMode = mode;
    this.replayGainPreAmp = preAmpDb;
    this.applyGainSettings();
  }

  setEq(enabled: boolean, bands: readonly number[], preAmp: number) {
    this.eqEnabled = Boolean(enabled);
    this.eqBands = EQ_BANDS.map((_, idx) => clampDb(bands[idx] ?? 0));
    this.eqPreAmp = clampDb(preAmp);
    this.applyEqSettings();
  }

  setCrossfade(seconds: number, smartAlbumCrossfade: boolean) {
    this.crossfadeSeconds = clampCrossfade(seconds);
    this.smartAlbumCrossfade = Boolean(smartAlbumCrossfade);
    if (this.crossfadeSeconds <= 0) {
      this.abortCrossfade();
      if (this.preloader.preload !== 'metadata') {
        this.preloader.preload = 'metadata';
      }
    }
  }

  setPlaybackRate(rate: number) {
    this.playbackRate = clampPlaybackRate(rate);
    if (this.currentRadio) return;
    this.applyPlaybackRateToElement(this.primary, this.playbackRate);
    this.applyPlaybackRateToElement(this.directAudio, this.playbackRate);
    this.applyPlaybackRateToElement(this.preloader, this.playbackRate);
  }

  setAbLoop(loop: AbLoopConfig) {
    const a = loop.a !== null && Number.isFinite(loop.a) ? Math.max(0, loop.a) : null;
    const b = loop.b !== null && Number.isFinite(loop.b) ? Math.max(0, loop.b) : null;
    this.abLoop = { a, b: a !== null && b !== null && b > a ? b : null };
  }

  setSleepTimer(timer: SleepTimerConfig) {
    this.sleepTimer = {
      mode: timer.mode,
      endsAt: timer.mode === 'duration' ? timer.endsAt : null,
    };
    this.clearSleepTimerInterval();

    if (this.sleepTimer.mode !== 'duration' || this.sleepTimer.endsAt === null) {
      this.sleepTimerFadeMultiplier = 1;
      this.applyGainSettings();
      return;
    }

    this.tickSleepTimer();
    if (this.sleepTimer.mode === 'duration' && this.sleepTimer.endsAt !== null) {
      this.sleepTimerInterval = setInterval(() => this.tickSleepTimer(), SLEEP_TICK_INTERVAL_MS);
    }
  }

  getAnalyserData(out: Uint8Array): boolean {
    if (
      out.length === 0 ||
      this.activeEl !== this.primary ||
      this.webAudioDisabled ||
      !this.analyserNode ||
      !this.audioCtx ||
      this.audioCtx.state === 'closed' ||
      this.activeEl.paused
    ) {
      return false;
    }
    if (typeof this.analyserNode.getByteFrequencyData !== 'function') {
      return false;
    }
    this.analyserNode.getByteFrequencyData(out as Uint8Array<ArrayBuffer>);
    return true;
  }

  getTimeDomainData(out: Uint8Array): boolean {
    if (
      out.length === 0 ||
      this.activeEl !== this.primary ||
      this.webAudioDisabled ||
      !this.analyserNode ||
      !this.audioCtx ||
      this.audioCtx.state === 'closed' ||
      this.activeEl.paused
    ) {
      return false;
    }
    if (typeof this.analyserNode.getByteTimeDomainData !== 'function') {
      return false;
    }
    this.analyserNode.getByteTimeDomainData(out as Uint8Array<ArrayBuffer>);
    return true;
  }

  getFrequencyData(target: Uint8Array<ArrayBuffer>): boolean {
    return this.getAnalyserData(target);
  }

  async setStreamQuality(quality: StreamQualityId) {
    if (quality === this.currentQuality) return;
    this.abortCrossfade();
    this.currentQuality = quality;
    this.preloadedSongId = null;
    this.preloader.preload = 'metadata';
    this.clearAudioElement(this.preloader);
    if (!this.currentSong || this.currentRadio) return;

    const reqId = ++this.playRequestId;
    const el = this.activeEl;
    const wasPlaying = this.desiredPlaying || !el.paused;
    const currentPos = Number.isFinite(el.currentTime) ? el.currentTime : 0;
    const resumeAt =
      this.pendingResumeAt !== null && this.pendingResumeAt > 0
        ? this.pendingResumeAt
        : currentPos;
    this.pendingResumeAt = resumeAt > 0 ? resumeAt : null;

    const newUrl = this.buildTrackStreamUrl(this.currentSong);
    if (!newUrl) return;

    this.callbacks?.onBufferingChange(true);
    if (resumeAt > 0) {
      el.addEventListener(
        'loadedmetadata',
        () => {
          if (reqId !== this.playRequestId || el !== this.activeEl) return;
          el.currentTime = resumeAt;
          this.pendingResumeAt = null;
          this.lastAudioTime = el.currentTime;
          this.lastTickTime = el.paused ? 0 : performance.now();
        },
        { once: true },
      );
    }
    el.src = newUrl;
    this.applyPlaybackRateToElement(el, this.playbackRate);

    if (wasPlaying) {
      try {
        await el.play();
      } catch {
        if (reqId !== this.playRequestId || el !== this.activeEl) return;
        this.callbacks?.onBufferingChange(false);
      }
    } else {
      this.callbacks?.onBufferingChange(false);
    }
  }

  private updateMediaSession(song: SubsonicSong | null, radio?: InternetRadioStation) {
    if (!('mediaSession' in navigator) || !navigator.mediaSession) return;
    const client = useAuthStore.getState().getClient();

    if (song) {
      const cover = client?.getCoverArtUrl(song.coverArt ?? song.albumId, 512);
      navigator.mediaSession.metadata = new MediaMetadata({
        title: song.title,
        artist: song.displayArtist ?? song.artist ?? 'Unknown Artist',
        album: song.album ?? 'Unknown Album',
        artwork: cover ? [{ src: cover, sizes: '512x512', type: 'image/jpeg' }] : [],
      });
    } else if (radio) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: radio.name,
        artist: 'Internet Radio',
        album: radio.homePageUrl ?? 'Live Stream',
      });
    }
  }

  private setupMediaSessionHandlers() {
    if (!('mediaSession' in navigator) || !navigator.mediaSession) return;
    navigator.mediaSession.setActionHandler('play', () => void this.play());
    navigator.mediaSession.setActionHandler('pause', () => this.pause());
    navigator.mediaSession.setActionHandler('previoustrack', () => this.callbacks?.onPrevTrack());
    navigator.mediaSession.setActionHandler('nexttrack', () => this.callbacks?.onNextTrack());
    navigator.mediaSession.setActionHandler('seekto', (details) => {
      if (details.seekTime !== undefined) this.seek(details.seekTime);
    });
  }
}

export const playerEngine = new AudioPlayerEngine();
