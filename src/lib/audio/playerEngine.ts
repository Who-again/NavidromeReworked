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
  private preloader: HTMLAudioElement;
  private audioCtx: AudioContext | null = null;
  private sourceNode: MediaElementAudioSourceNode | null = null;
  private replayGainNode: GainNode | null = null;
  private analyserNode: AnalyserNode | null = null;
  private volumeNode: GainNode | null = null;
  private webAudioDisabled = false;
  private corsFallbackNotified = false;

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
  private playedSeconds = 0;
  private lastTickTime = 0;

  constructor() {
    this.primary = this.createAudioElement(true);
    this.preloader = this.createAudioElement(true);
    this.attachListeners(this.primary);
  }

  private createAudioElement(withCors: boolean): HTMLAudioElement {
    const el = new Audio();
    el.preload = 'auto';
    if (withCors) {
      el.crossOrigin = 'anonymous';
    }
    return el;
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

      this.sourceNode.connect(this.replayGainNode);
      this.replayGainNode.connect(this.analyserNode);
      this.analyserNode.connect(this.volumeNode);
      this.volumeNode.connect(this.audioCtx.destination);
      this.applyGainSettings();
    } catch {
      this.webAudioDisabled = true;
    }
  }

  private attachListeners(el: HTMLAudioElement) {
    el.addEventListener('timeupdate', () => {
      if (el !== this.primary) return;
      const current = Number.isFinite(el.currentTime) ? el.currentTime : 0;
      const dur = Number.isFinite(el.duration) ? el.duration : (this.currentSong?.duration ?? 0);
      this.callbacks?.onTimeUpdate(current, dur);

      if (this.currentSong && !this.currentRadio) {
        const now = performance.now();
        if (this.lastTickTime > 0 && !el.paused) {
          const delta = (now - this.lastTickTime) / 1000;
          if (delta > 0 && delta < 5) {
            this.playedSeconds += delta;
          }
        }
        this.lastTickTime = now;

        const target = Math.min((dur || 180) * 0.5, 240);
        if (this.scrobbledSongId !== this.currentSong.id && this.playedSeconds >= target && target > 5) {
          this.scrobbledSongId = this.currentSong.id;
          useAuthStore.getState().getClient()?.scrobble(this.currentSong.id, true).catch(() => undefined);
        }

        if (dur > 0 && dur - current <= 15) {
          this.preloadNextTrack();
        }
      }
    });

    el.addEventListener('play', () => {
      if (el !== this.primary) return;
      this.lastTickTime = performance.now();
      this.callbacks?.onPlayStateChange(true);
    });

    el.addEventListener('pause', () => {
      if (el !== this.primary) return;
      this.lastTickTime = 0;
      this.callbacks?.onPlayStateChange(false);
    });

    el.addEventListener('waiting', () => {
      if (el !== this.primary) return;
      this.callbacks?.onBufferingChange(true);
    });

    el.addEventListener('playing', () => {
      if (el !== this.primary) return;
      this.callbacks?.onBufferingChange(false);
    });

    el.addEventListener('ended', () => {
      if (el !== this.primary) return;
      this.callbacks?.onEnded();
    });

    el.addEventListener('error', () => {
      if (el !== this.primary) return;
      if (el.crossOrigin && !this.webAudioDisabled && (this.currentSong || this.currentRadio)) {
        const resumeSrc = el.src;
        const resumeTime = el.currentTime || 0;
        this.webAudioDisabled = true;
        this.audioCtx?.close().catch(() => undefined);
        this.audioCtx = null;
        this.sourceNode = null;
        this.replayGainNode = null;
        this.analyserNode = null;
        this.volumeNode = null;

        this.primary = this.createAudioElement(false);
        this.attachListeners(this.primary);
        this.primary.volume = this.muted ? 0 : this.volume;
        this.primary.src = resumeSrc;
        if (resumeTime > 0) this.primary.currentTime = resumeTime;
        this.primary.play().catch(() => undefined);

        if (!this.corsFallbackNotified) {
          this.corsFallbackNotified = true;
          toast.info('Switched to direct audio playback (ReplayGain requires CORS on /rest/stream)');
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
    if (!this.webAudioDisabled && this.replayGainNode && this.volumeNode && this.audioCtx) {
      const rgLinear = this.currentRadio
        ? 1
        : computeReplayGainLinear(this.currentSong?.replayGain, this.replayGainMode, this.replayGainPreAmp);
      const now = this.audioCtx.currentTime;
      this.replayGainNode.gain.setTargetAtTime(rgLinear, now, 0.03);
      this.volumeNode.gain.setTargetAtTime(effectiveVolume, now, 0.02);
      this.primary.volume = 1;
    } else {
      this.primary.volume = effectiveVolume;
    }
  }

  async playSong(song: SubsonicSong, autoPlay = true) {
    const url = this.buildTrackStreamUrl(song);
    if (!url) return;

    this.currentRadio = null;
    this.currentSong = song;
    this.playedSeconds = 0;
    this.lastTickTime = 0;
    this.scrobbledSongId = null;
    this.preloadedSongId = null;

    this.ensureWebAudio();
    if (this.audioCtx?.state === 'suspended') {
      await this.audioCtx.resume().catch(() => undefined);
    }

    this.callbacks?.onBufferingChange(true);
    this.primary.src = url;
    this.applyGainSettings();
    this.updateMediaSession(song);

    if (autoPlay) {
      try {
        await this.primary.play();
        useAuthStore.getState().getClient()?.scrobble(song.id, false).catch(() => undefined);
      } catch {
        this.callbacks?.onBufferingChange(false);
      }
    }
  }

  async playRadio(station: InternetRadioStation) {
    this.currentSong = null;
    this.currentRadio = station;
    this.playedSeconds = 0;
    this.scrobbledSongId = null;

    this.ensureWebAudio();
    if (this.audioCtx?.state === 'suspended') {
      await this.audioCtx.resume().catch(() => undefined);
    }

    this.callbacks?.onBufferingChange(true);
    this.primary.src = station.streamUrl;
    this.applyGainSettings();
    this.updateMediaSession(null, station);

    try {
      await this.primary.play();
    } catch {
      this.callbacks?.onBufferingChange(false);
    }
  }

  async togglePlay() {
    if (!this.primary.src) return;
    if (this.primary.paused) {
      this.ensureWebAudio();
      if (this.audioCtx?.state === 'suspended') {
        await this.audioCtx.resume().catch(() => undefined);
      }
      await this.primary.play().catch(() => undefined);
    } else {
      this.primary.pause();
    }
  }

  pause() {
    this.primary.pause();
  }

  seek(seconds: number) {
    if (this.currentRadio || !Number.isFinite(seconds)) return;
    this.primary.currentTime = Math.max(0, seconds);
    this.callbacks?.onTimeUpdate(this.primary.currentTime, this.primary.duration || this.currentSong?.duration || 0);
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
    if (this.webAudioDisabled || !this.analyserNode || this.primary.paused) {
      return false;
    }
    this.analyserNode.getByteFrequencyData(target);
    return true;
  }

  async setStreamQuality(quality: StreamQualityId) {
    this.currentQuality = quality;
    this.preloadedSongId = null;
    if (!this.currentSong || this.currentRadio) return;

    const wasPlaying = !this.primary.paused;
    const resumeAt = this.primary.currentTime || 0;
    const newUrl = this.buildTrackStreamUrl(this.currentSong);
    if (!newUrl) return;

    this.callbacks?.onBufferingChange(true);
    this.primary.src = newUrl;
    this.primary.currentTime = resumeAt;
    if (wasPlaying) {
      await this.primary.play().catch(() => undefined);
    } else {
      this.callbacks?.onBufferingChange(false);
    }
  }

  private updateMediaSession(song: SubsonicSong | null, radio?: InternetRadioStation) {
    if (!('mediaSession' in navigator)) return;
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
    if (!('mediaSession' in navigator)) return;
    navigator.mediaSession.setActionHandler('play', () => this.togglePlay());
    navigator.mediaSession.setActionHandler('pause', () => this.pause());
    navigator.mediaSession.setActionHandler('previoustrack', () => this.callbacks?.onPrevTrack());
    navigator.mediaSession.setActionHandler('nexttrack', () => this.callbacks?.onNextTrack());
    navigator.mediaSession.setActionHandler('seekto', (details) => {
      if (details.seekTime !== undefined) this.seek(details.seekTime);
    });
  }
}

export const playerEngine = new AudioPlayerEngine();
