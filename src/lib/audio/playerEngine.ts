import { toast } from 'sonner';
import type { InternetRadioStation, SubsonicSong } from '@/lib/subsonic/types';
import { useAuthStore } from '@/stores/authStore';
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

class AudioPlayerEngine {
  private primary: HTMLAudioElement;
  private directAudio: HTMLAudioElement;
  private preloader: HTMLAudioElement;
  private activeEl: HTMLAudioElement;
  private audioCtx: AudioContext | null = null;
  private sourceNode: MediaElementAudioSourceNode | null = null;
  private replayGainNode: GainNode | null = null;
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

  constructor() {
    this.primary = this.createAudioElement(true, 'auto');
    this.directAudio = this.createAudioElement(false, 'auto');
    this.preloader = this.createAudioElement(true, 'metadata');
    this.activeEl = this.primary;
    this.attachListeners(this.primary);
    this.attachListeners(this.directAudio);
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
      this.replayGainNode = this.audioCtx.createGain();
      this.analyserNode = this.audioCtx.createAnalyser();
      this.analyserNode.fftSize = 256;
      this.analyserNode.smoothingTimeConstant = 0.82;
      this.volumeNode = this.audioCtx.createGain();
      this.volumeNode.gain.value = this.muted ? 0 : this.volume;

      this.sourceNode.connect(this.replayGainNode);
      this.replayGainNode.connect(this.analyserNode);
      this.analyserNode.connect(this.volumeNode);
      this.volumeNode.connect(this.audioCtx.destination);
      this.applyGainSettings();
    } catch {
      this.webAudioDisabled = true;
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
    if (this.scrobbledSongId !== this.currentSong.id && this.playedSeconds >= target && target > 5) {
      this.scrobbledSongId = this.currentSong.id;
      useAuthStore.getState().getClient()?.scrobble(this.currentSong.id, true).catch(() => undefined);
    }
  }

  private attachListeners(el: HTMLAudioElement) {
    el.addEventListener('timeupdate', () => {
      if (el !== this.activeEl) return;
      const current = Number.isFinite(el.currentTime) ? el.currentTime : 0;
      const dur = Number.isFinite(el.duration) ? el.duration : (this.currentSong?.duration ?? 0);
      this.callbacks?.onTimeUpdate(current, dur);

      if (this.currentSong && !this.currentRadio) {
        this.accumulatePlayedTime(el, false);

        if (dur > 0 && dur - current <= 10) {
          this.preloadNextTrack();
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
        const reqId = this.playRequestId;
        const resumeSrc = el.src;
        const resumeTime = Number.isFinite(el.currentTime) ? el.currentTime : 0;
        const fallbackSong = this.currentSong;
        const isRadio = Boolean(this.currentRadio);

        this.activeEl = this.directAudio;
        this.clearAudioElement(this.primary);
        this.callbacks?.onBufferingChange(true);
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

  private preloadNextTrack() {
    const nextSong = this.callbacks?.getNextTrack();
    if (!nextSong || nextSong.id === this.preloadedSongId) return;
    const url = this.buildTrackStreamUrl(nextSong);
    if (!url) return;
    this.preloadedSongId = nextSong.id;
    this.preloader.src = url;
    this.preloader.load();
  }

  private applyGainSettings() {
    const effectiveVolume = this.muted ? 0 : this.volume;
    if (
      this.activeEl === this.primary &&
      !this.webAudioDisabled &&
      this.replayGainNode &&
      this.volumeNode &&
      this.audioCtx
    ) {
      const rgLinear = this.currentRadio
        ? 1
        : computeReplayGainLinear(this.currentSong?.replayGain, this.replayGainMode, this.replayGainPreAmp);
      const now = this.audioCtx.currentTime;
      this.replayGainNode.gain.setTargetAtTime(rgLinear, now, 0.03);
      this.volumeNode.gain.setTargetAtTime(effectiveVolume, now, 0.02);
      this.primary.volume = 1;
    } else {
      this.activeEl.volume = effectiveVolume;
    }
  }

  async playSong(song: SubsonicSong, autoPlay = true) {
    const reqId = ++this.playRequestId;
    const url = this.buildTrackStreamUrl(song);
    if (!url) return;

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
    const reqId = ++this.playRequestId;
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
    this.clearAudioElement(this.preloader);

    this.switchActiveElement(this.primary);
    this.ensureWebAudio();
    const playEl = this.activeEl;
    this.callbacks?.onBufferingChange(true);
    playEl.src = station.streamUrl;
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
    this.desiredPlaying = true;
    const reqId = this.playRequestId;
    if (el === this.primary) {
      this.ensureWebAudio();
      if (this.audioCtx?.state === 'suspended') {
        await this.audioCtx.resume().catch(() => undefined);
        if (reqId !== this.playRequestId || el !== this.activeEl) return;
      }
    }
    await el.play().catch(() => undefined);
  }

  async togglePlay() {
    const el = this.activeEl;
    if (!el.src) return;
    if (el.paused) {
      await this.play();
    } else {
      this.desiredPlaying = false;
      el.pause();
    }
  }

  pause() {
    this.desiredPlaying = false;
    this.activeEl.pause();
  }

  stop() {
    this.playRequestId++;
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

    this.clearAudioElement(this.primary);
    this.clearAudioElement(this.directAudio);
    this.clearAudioElement(this.preloader);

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

  getFrequencyData(target: Uint8Array<ArrayBuffer>): boolean {
    if (this.activeEl !== this.primary || this.webAudioDisabled || !this.analyserNode || this.activeEl.paused) {
      return false;
    }
    this.analyserNode.getByteFrequencyData(target);
    return true;
  }

  async setStreamQuality(quality: StreamQualityId) {
    if (quality === this.currentQuality) return;
    this.currentQuality = quality;
    this.preloadedSongId = null;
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
