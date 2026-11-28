import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  buildYtdlpArgs,
  cleanPlaylistAlbumTitle,
  cleanYouTubeMetadata,
  classifyYouTubeUrl,
  resolveOutputDirectory,
  sanitizePathSegment,
  type YtdlpPresetOptions,
} from './metadataCleaner.js';

export type InspectMode = 'auto' | 'single' | 'playlist';

export interface SearchCandidate {
  id: string;
  url: string;
  rawTitle: string;
  uploader?: string;
  duration?: number;
  thumbnail?: string;
  artist: string;
  album: string;
  title: string;
  trackNumber?: number;
}

export interface InspectResult {
  isPlaylist: boolean;
  playlistTitle?: string;
  mode: 'single' | 'playlist';
  hasPlaylist: boolean;
  isAutoMix: boolean;
  isAlbumPlaylist: boolean;
  items: SearchCandidate[];
}

export type JobStatus = 'queued' | 'downloading' | 'processing' | 'completed' | 'failed' | 'cancelled';

export interface DownloadJob {
  id: string;
  url: string;
  artist: string;
  album: string;
  title: string;
  trackNumber?: number;
  customSubfolder?: string;
  thumbnail?: string;
  options: YtdlpPresetOptions;
  status: JobStatus;
  stage: string;
  percent: number;
  speed?: string;
  eta?: string;
  outputPath?: string;
  error?: string;
  createdAt: number;
  updatedAt: number;
}

export interface YtdlpSystemStatus {
  ytdlpAvailable: boolean;
  ytdlpVersion: string | null;
  ffmpegAvailable: boolean;
  ffmpegVersion: string | null;
  musicLibraryPath: string;
  musicLibraryWritable: boolean;
  internalNavidromeUrl: string | null;
}

function getYtdlpBin(): string {
  return process.env.YTDLP_PATH?.trim() || 'yt-dlp';
}

function getFfmpegBin(): string {
  return process.env.FFMPEG_PATH?.trim() || 'ffmpeg';
}

export function getMusicLibraryPath(): string {
  return path.resolve(process.env.MUSIC_LIBRARY_PATH?.trim() || './music');
}

function assertSafeRemoteUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl.trim());
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// URLs are allowed');
  }
  return parsed.toString();
}

function runCommandCollect(
  bin: string,
  args: string[],
  timeoutMs = 30_000,
): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { shell: false, windowsHide: true });
    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill();
        reject(new Error(`${bin} timed out after ${timeoutMs / 1000}s`));
      }
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    });
    child.on('close', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ stdout, stderr, code: code ?? 1 });
      }
    });
  });
}

export async function checkSystemStatus(): Promise<YtdlpSystemStatus> {
  const ytdlpBin = getYtdlpBin();
  const ffmpegBin = getFfmpegBin();
  const libraryPath = getMusicLibraryPath();

  let ytdlpVersion: string | null = null;
  let ffmpegVersion: string | null = null;
  let musicLibraryWritable = false;

  try {
    const res = await runCommandCollect(ytdlpBin, ['--version'], 5000);
    if (res.code === 0) ytdlpVersion = res.stdout.trim();
  } catch {
    ytdlpVersion = null;
  }

  try {
    const res = await runCommandCollect(ffmpegBin, ['-version'], 5000);
    if (res.code === 0) {
      ffmpegVersion = res.stdout.split(/\r?\n/)[0]?.trim() ?? 'installed';
    }
  } catch {
    ffmpegVersion = null;
  }

  try {
    await fs.mkdir(libraryPath, { recursive: true });
    const probe = path.join(libraryPath, `.nd-probe-${Date.now()}`);
    await fs.writeFile(probe, '');
    await fs.unlink(probe);
    musicLibraryWritable = true;
  } catch {
    musicLibraryWritable = false;
  }

  return {
    ytdlpAvailable: Boolean(ytdlpVersion),
    ytdlpVersion,
    ffmpegAvailable: Boolean(ffmpegVersion),
    ffmpegVersion,
    musicLibraryPath: libraryPath,
    musicLibraryWritable,
    internalNavidromeUrl: process.env.NAVIDROME_INTERNAL_URL?.trim() || null,
  };
}

interface RawYtdlpItem {
  id?: string;
  url?: string;
  webpage_url?: string;
  title?: string;
  uploader?: string;
  channel?: string;
  artist?: string;
  album?: string;
  track?: string;
  duration?: number;
  thumbnail?: string;
  thumbnails?: { url?: string }[];
  playlist_title?: string;
  playlist_index?: number;
}

function mapRawItem(item: RawYtdlpItem, fallbackUrl?: string, fallbackAlbum?: string): SearchCandidate {
  const rawTitle = item.track || item.title || 'Untitled';
  const uploader = item.artist || item.uploader || item.channel;
  const cleaned = cleanYouTubeMetadata(rawTitle, uploader, item.album || fallbackAlbum);
  const resolvedUrl =
    item.webpage_url ||
    (item.url && item.url.startsWith('http') ? item.url : undefined) ||
    (item.id ? `https://www.youtube.com/watch?v=${item.id}` : fallbackUrl) ||
    '';

  const thumb =
    item.thumbnail ||
    (item.thumbnails && item.thumbnails.length > 0 ? item.thumbnails[item.thumbnails.length - 1]?.url : undefined);

  return {
    id: item.id || crypto.randomUUID(),
    url: resolvedUrl,
    rawTitle,
    uploader,
    duration: typeof item.duration === 'number' ? item.duration : undefined,
    thumbnail: thumb,
    artist: cleaned.artist,
    album: cleaned.album,
    title: cleaned.title,
    trackNumber:
      typeof item.playlist_index === 'number' && item.playlist_index > 0
        ? item.playlist_index
        : undefined,
  };
}

export async function searchYouTube(query: string, limit = 10): Promise<SearchCandidate[]> {
  const sanitized = query.trim();
  if (!sanitized) return [];

  const args = [
    `ytsearch${Math.min(Math.max(limit, 1), 20)}:${sanitized}`,
    '--dump-json',
    '--flat-playlist',
    '--no-warnings',
    '--skip-download',
  ];

  const res = await runCommandCollect(getYtdlpBin(), args, 30_000);
  if (res.code !== 0 && !res.stdout.trim()) {
    throw new Error(res.stderr.trim() || 'yt-dlp search failed');
  }

  return res.stdout
    .split(/\r?\n/)
    .filter((line) => line.trim().startsWith('{'))
    .map((line) => mapRawItem(JSON.parse(line) as RawYtdlpItem));
}

export async function inspectUrl(
  rawUrl: string,
  mode: InspectMode = 'auto',
): Promise<InspectResult> {
  const safeUrl = assertSafeRemoteUrl(rawUrl);
  const info = classifyYouTubeUrl(safeUrl);
  const effectiveMode: 'single' | 'playlist' =
    mode === 'single'
      ? 'single'
      : mode === 'playlist'
        ? 'playlist'
        : info.hasVideoId && info.isAutoMix
          ? 'single'
          : info.hasPlaylist
            ? 'playlist'
            : 'single';

  const args =
    effectiveMode === 'single'
      ? ['--dump-json', '--no-playlist', '--no-warnings', '--skip-download', safeUrl]
      : [
          '--dump-json',
          '--flat-playlist',
          '--playlist-end',
          '100',
          '--no-warnings',
          '--skip-download',
          safeUrl,
        ];

  const res = await runCommandCollect(getYtdlpBin(), args, 30_000);
  if (res.code !== 0 && !res.stdout.trim()) {
    throw new Error(res.stderr.trim() || 'Unable to inspect URL');
  }

  const parsedItems = res.stdout
    .split(/\r?\n/)
    .filter((line) => line.trim().startsWith('{'))
    .map((line) => JSON.parse(line) as RawYtdlpItem);

  const playlistTitle = effectiveMode === 'playlist' ? parsedItems[0]?.playlist_title : undefined;
  const fallbackAlbum =
    effectiveMode === 'playlist' ? cleanPlaylistAlbumTitle(playlistTitle) : undefined;
  const items = parsedItems.map((raw) => mapRawItem(raw, safeUrl, fallbackAlbum));

  return {
    isPlaylist: effectiveMode === 'playlist' && (items.length > 1 || Boolean(playlistTitle)),
    playlistTitle,
    mode: effectiveMode,
    hasPlaylist: info.hasPlaylist,
    isAutoMix: info.isAutoMix,
    isAlbumPlaylist: info.isAlbumPlaylist,
    items,
  };
}

/**
 * Normalizes yt-dlp's language-tagged `.lrc` sidecars (e.g. `Track.en-orig.lrc`, `Track.en.lrc`)
 * into a single `Track.lrc` file matching Navidrome's sidecar convention.
 */
export async function normalizeSyncedLyricsFile(audioFilePath: string): Promise<string | null> {
  try {
    const dir = path.dirname(audioFilePath);
    const stem = path.basename(audioFilePath, path.extname(audioFilePath));
    const exactName = `${stem}.lrc`;
    const prefix = `${stem}.`.toLowerCase();

    const entries = await fs.readdir(dir);
    const candidates = entries.filter((name) => {
      const lower = name.toLowerCase();
      return lower.startsWith(prefix) && lower.endsWith('.lrc') && lower !== exactName.toLowerCase();
    });

    if (candidates.length === 0) {
      return entries.some((n) => n.toLowerCase() === exactName.toLowerCase())
        ? path.join(dir, exactName)
        : null;
    }

    const preferenceOrder = [
      `${stem}.en.lrc`,
      `${stem}.en-orig.lrc`,
      `${stem}.en-US.lrc`,
      `${stem}.en-GB.lrc`,
    ];

    let chosen = candidates[0];
    for (const pref of preferenceOrder) {
      const match = candidates.find((c) => c.toLowerCase() === pref.toLowerCase());
      if (match) {
        chosen = match;
        break;
      }
    }
    if (!preferenceOrder.some((p) => p.toLowerCase() === chosen.toLowerCase())) {
      chosen = [...candidates].sort()[0];
    }

    const targetPath = path.join(dir, exactName);
    await fs.rename(path.join(dir, chosen), targetPath);

    for (const extra of candidates) {
      if (extra !== chosen) {
        await fs.unlink(path.join(dir, extra)).catch(() => undefined);
      }
    }

    return targetPath;
  } catch {
    return null;
  }
}

export type JobEvent =
  | { type: 'job'; job: DownloadJob }
  | { type: 'snapshot'; jobs: DownloadJob[] };

export type JobListener = (event: JobEvent) => void;

class YtdlpJobManager {
  private jobs = new Map<string, DownloadJob>();
  private processes = new Map<string, ChildProcess>();
  private listeners = new Set<JobListener>();
  private activeCount = 0;
  private readonly maxConcurrency = 2;

  subscribe(listener: JobListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  listJobs(): DownloadJob[] {
    return Array.from(this.jobs.values()).sort((a, b) => b.createdAt - a.createdAt);
  }

  private emit(job: DownloadJob) {
    for (const listener of this.listeners) {
      listener({ type: 'job', job: { ...job } });
    }
  }

  private emitSnapshot() {
    const jobs = this.listJobs();
    for (const listener of this.listeners) {
      listener({ type: 'snapshot', jobs });
    }
  }

  enqueue(input: {
    url: string;
    artist: string;
    album: string;
    title: string;
    trackNumber?: number;
    customSubfolder?: string;
    thumbnail?: string;
    options: YtdlpPresetOptions;
  }): DownloadJob {
    const safeUrl = assertSafeRemoteUrl(input.url);
    const now = Date.now();
    const job: DownloadJob = {
      id: crypto.randomUUID(),
      url: safeUrl,
      artist: input.artist.trim() || 'Unknown Artist',
      album: input.album.trim() || 'Singles',
      title: input.title.trim() || 'Untitled Track',
      trackNumber: input.trackNumber,
      customSubfolder: input.customSubfolder?.trim() || undefined,
      thumbnail: input.thumbnail,
      options: input.options,
      status: 'queued',
      stage: 'Queued',
      percent: 0,
      createdAt: now,
      updatedAt: now,
    };

    this.jobs.set(job.id, job);
    this.emit(job);
    this.pumpQueue();
    return job;
  }

  cancel(jobId: string): boolean {
    const job = this.jobs.get(jobId);
    if (!job) return false;

    const proc = this.processes.get(jobId);
    if (proc) {
      proc.kill();
      this.processes.delete(jobId);
    }

    if (job.status === 'queued' || job.status === 'downloading' || job.status === 'processing') {
      job.status = 'cancelled';
      job.stage = 'Cancelled';
      job.updatedAt = Date.now();
      this.emit(job);
    } else {
      this.jobs.delete(jobId);
      this.emitSnapshot();
    }
    return true;
  }

  clearFinished(): number {
    let cleared = 0;
    for (const [id, job] of this.jobs.entries()) {
      if (job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled') {
        this.jobs.delete(id);
        cleared++;
      }
    }
    if (cleared > 0) {
      this.emitSnapshot();
    }
    return cleared;
  }

  private pumpQueue() {
    if (this.activeCount >= this.maxConcurrency) return;
    const next = Array.from(this.jobs.values())
      .sort((a, b) => a.createdAt - b.createdAt)
      .find((j) => j.status === 'queued');
    if (!next) return;

    this.activeCount++;
    this.runJob(next)
      .catch(() => undefined)
      .finally(() => {
        this.activeCount--;
        this.pumpQueue();
      });
  }

  private isCancelled(job: DownloadJob): boolean {
    return job.status === 'cancelled';
  }

  private async runJob(job: DownloadJob) {
    try {
      const targetDir = resolveOutputDirectory(getMusicLibraryPath(), {
        organizeByArtistAlbum: job.options.organizeByArtistAlbum,
        artist: job.artist,
        album: job.album,
        customSubfolder: job.customSubfolder,
      });
      await fs.mkdir(targetDir, { recursive: true });

      const safeTitle = sanitizePathSegment(job.title, 'Track');
      const outputTemplate = path.join(targetDir, `${safeTitle}.%(ext)s`);
      const args = buildYtdlpArgs({
        url: job.url,
        outputTemplate,
        ffmpegPath: getFfmpegBin(),
        options: job.options,
        metadata: {
          title: job.title,
          artist: job.artist,
          album: job.album,
          albumArtist: job.artist,
          trackNumber: job.trackNumber,
        },
      });

      job.status = 'downloading';
      job.stage = 'Starting download';
      job.updatedAt = Date.now();
      this.emit(job);

      const finalPath = await new Promise<string | undefined>((resolve, reject) => {
        const proc = spawn(getYtdlpBin(), args, { shell: false, windowsHide: true });
        this.processes.set(job.id, proc);

        let stderrBuf = '';
        let detectedPath: string | undefined;

        const handleLine = (line: string) => {
          const trimmed = line.trim();
          if (!trimmed) return;

          if (trimmed.startsWith('PROGRESS|')) {
            const [, pctRaw, speedRaw, etaRaw] = trimmed.split('|');
            const pct = Number.parseFloat((pctRaw ?? '0').replace('%', '').trim());
            if (Number.isFinite(pct)) {
              job.percent = Math.min(99, Math.max(0, pct));
            }
            job.speed = speedRaw && speedRaw !== 'NA' ? speedRaw.trim() : undefined;
            job.eta = etaRaw && etaRaw !== 'NA' ? etaRaw.trim() : undefined;
            job.stage = 'Downloading audio';
            job.updatedAt = Date.now();
            this.emit(job);
            return;
          }

          if (trimmed.startsWith('FINAL_PATH|')) {
            detectedPath = trimmed.slice('FINAL_PATH|'.length).trim();
            return;
          }

          if (trimmed.includes('[ExtractAudio]') || trimmed.includes('[ffmpeg]')) {
            job.status = 'processing';
            job.stage = 'Converting audio';
            job.percent = 95;
            job.updatedAt = Date.now();
            this.emit(job);
          } else if (trimmed.includes('[EmbedThumbnail]')) {
            job.status = 'processing';
            job.stage = 'Embedding cover art';
            job.percent = 97;
            job.updatedAt = Date.now();
            this.emit(job);
          } else if (trimmed.includes('[Metadata]')) {
            job.status = 'processing';
            job.stage = 'Writing metadata';
            job.percent = 98;
            job.updatedAt = Date.now();
            this.emit(job);
          }
        };

        let stdoutRem = '';
        proc.stdout.on('data', (chunk: Buffer) => {
          stdoutRem += chunk.toString('utf8');
          const lines = stdoutRem.split(/\r?\n/);
          stdoutRem = lines.pop() ?? '';
          for (const line of lines) handleLine(line);
        });

        proc.stderr.on('data', (chunk: Buffer) => {
          stderrBuf += chunk.toString('utf8');
        });

        proc.on('error', (err) => {
          this.processes.delete(job.id);
          reject(err);
        });

        proc.on('close', (code) => {
          this.processes.delete(job.id);
          if (stdoutRem) handleLine(stdoutRem);
          if (this.isCancelled(job)) {
            resolve(undefined);
            return;
          }
          if (code === 0) {
            resolve(detectedPath);
          } else {
            const errorLines = Array.from(
              new Set(
                stderrBuf
                  .trim()
                  .split(/\r?\n/)
                  .map((l) => l.trim())
                  .filter(Boolean),
              ),
            );
            reject(new Error(errorLines.slice(-3).join(' ') || `yt-dlp exited with ${code}`));
          }
        });
      });

      if (this.isCancelled(job)) return;

      if (finalPath && job.options.writeSyncedLyrics) {
        await normalizeSyncedLyricsFile(finalPath);
      }

      job.status = 'completed';
      job.stage = 'Imported to library';
      job.percent = 100;
      job.speed = undefined;
      job.eta = undefined;
      job.outputPath = finalPath;
      job.updatedAt = Date.now();
      this.emit(job);
    } catch (err) {
      if (this.isCancelled(job)) return;
      job.status = 'failed';
      job.stage = 'Failed';
      job.error = err instanceof Error ? err.message : 'Download failed';
      job.updatedAt = Date.now();
      this.emit(job);
    }
  }
}

export const ytdlpJobManager = new YtdlpJobManager();
