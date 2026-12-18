import { resolveApiUrl } from '@/lib/api/client';
import { getSubsonicAuthHeaders } from '@/stores/authStore';

export type YtdlpAudioFormat = 'opus' | 'mp3' | 'm4a' | 'flac' | 'best';

export interface YtdlpPresetOptions {
  audioFormat: YtdlpAudioFormat;
  embedMetadata: boolean;
  preferSourceMetadata?: boolean;
  embedThumbnail: boolean;
  squareCropThumbnail: boolean;
  writeSyncedLyrics: boolean;
  sponsorBlock: boolean;
  organizeByArtistAlbum: boolean;
  autoScan: boolean;
  skipDuplicates: boolean;
}

export type YtdlpInspectMode = 'auto' | 'single' | 'playlist';

export interface YtdlpSearchCandidate {
  id: string;
  url: string;
  rawTitle: string;
  uploader?: string;
  duration?: number;
  thumbnail?: string;
  artist: string;
  albumArtist?: string;
  album: string;
  title: string;
  trackNumber?: number;
  alreadyImported?: boolean;
}

export interface YtdlpInspectResult {
  isPlaylist: boolean;
  playlistTitle?: string;
  albumArtist?: string;
  mode: 'single' | 'playlist';
  hasPlaylist: boolean;
  isAutoMix: boolean;
  isAlbumPlaylist: boolean;
  items: YtdlpSearchCandidate[];
}

export type YtdlpJobStatus =
  | 'queued'
  | 'downloading'
  | 'processing'
  | 'completed'
  | 'skipped'
  | 'failed'
  | 'cancelled';

export interface YtdlpDownloadJob {
  id: string;
  url: string;
  artist: string;
  albumArtist?: string;
  album: string;
  title: string;
  trackNumber?: number;
  customSubfolder?: string;
  thumbnail?: string;
  options: YtdlpPresetOptions;
  status: YtdlpJobStatus;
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

async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(resolveApiUrl(path), {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...getSubsonicAuthHeaders(),
      ...(init.headers ?? {}),
    },
  });
  if (!res.ok) {
    const errData = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(errData.error || `Request failed (${res.status})`);
  }
  if (res.status === 204) {
    return undefined as T;
  }
  try {
    return (await res.json()) as T;
  } catch {
    throw new Error('Invalid JSON response from server');
  }
}

export function fetchYtdlpStatus(): Promise<YtdlpSystemStatus> {
  return apiFetch('/api/ytdlp/status');
}

export function searchYtdlp(query: string, limit = 10): Promise<{ items: YtdlpSearchCandidate[] }> {
  return apiFetch('/api/ytdlp/search', {
    method: 'POST',
    body: JSON.stringify({ query, limit }),
  });
}

export function inspectYtdlpUrl(
  url: string,
  mode: YtdlpInspectMode = 'auto',
): Promise<YtdlpInspectResult> {
  return apiFetch('/api/ytdlp/inspect', {
    method: 'POST',
    body: JSON.stringify({ url, mode }),
  });
}

export function clearFinishedYtdlpJobs(): Promise<{ cleared: number }> {
  return apiFetch('/api/ytdlp/jobs', {
    method: 'DELETE',
  });
}

export function enqueueYtdlpDownload(payload: {
  url: string;
  artist: string;
  albumArtist?: string;
  album: string;
  title: string;
  trackNumber?: number;
  customSubfolder?: string;
  thumbnail?: string;
  options: YtdlpPresetOptions;
}): Promise<{ job: YtdlpDownloadJob }> {
  return apiFetch('/api/ytdlp/download', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function cancelYtdlpJob(id: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/ytdlp/jobs/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

/**
 * Uses fetch() streaming instead of EventSource so Subsonic auth headers
 * stay in HTTP headers rather than Caddy/Cloudflare URL query logs.
 */
export function subscribeYtdlpEvents(handlers: {
  onSnapshot: (jobs: YtdlpDownloadJob[]) => void;
  onJobUpdate: (job: YtdlpDownloadJob) => void;
  onConnectionChange?: (connected: boolean) => void;
}): () => void {
  let stopped = false;
  let activeController: AbortController | null = null;
  let backoffTimer: ReturnType<typeof setTimeout> | null = null;
  let backoffResolve: (() => void) | null = null;
  let backoffMs = 2000;

  const waitBackoff = () => {
    if (stopped) return Promise.resolve();
    const delay = backoffMs;
    backoffMs = Math.min(backoffMs * 2, 30_000);
    return new Promise<void>((resolve) => {
      backoffResolve = resolve;
      backoffTimer = setTimeout(() => {
        backoffTimer = null;
        backoffResolve = null;
        resolve();
      }, delay);
    });
  };

  const connect = async () => {
    while (!stopped) {
      activeController = new AbortController();
      let shouldBreak = false;
      try {
        const res = await fetch(resolveApiUrl('/api/ytdlp/events'), {
          headers: getSubsonicAuthHeaders(),
          signal: activeController.signal,
        });

        if (stopped) break;

        if (res.status === 401) {
          handlers.onConnectionChange?.(false);
          shouldBreak = true;
        } else if (!res.ok || !res.body) {
          throw new Error(`SSE HTTP ${res.status}`);
        } else {
          handlers.onConnectionChange?.(true);

          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          let receivedData = false;

          try {
            while (!stopped) {
              const { value, done } = await reader.read();
              if (done) break;
              if (value && value.length > 0 && !receivedData) {
                receivedData = true;
                backoffMs = 2000;
              }
              buffer += decoder.decode(value, { stream: true });

              const blocks = buffer.split(/\r?\n\r?\n/);
              buffer = blocks.pop() ?? '';

              for (const block of blocks) {
                if (!block.trim()) continue;
                let eventType = 'message';
                const dataLines: string[] = [];
                for (const line of block.split(/\r?\n/)) {
                  if (!line || line.startsWith(':')) continue;
                  if (line.startsWith('event:')) {
                    eventType = line.slice(6).trim();
                  } else if (line.startsWith('data:')) {
                    dataLines.push(line.slice(5).trim());
                  }
                }
                if (dataLines.length === 0) continue;
                const jsonText = dataLines.join('\n');
                try {
                  if (eventType === 'snapshot') {
                    const parsed = JSON.parse(jsonText) as { jobs: YtdlpDownloadJob[] };
                    handlers.onSnapshot(parsed.jobs);
                  } else if (eventType === 'job') {
                    const parsed = JSON.parse(jsonText) as YtdlpDownloadJob;
                    handlers.onJobUpdate(parsed);
                  }
                } catch {
                  // Ignore malformed SSE payload so one bad event does not break the stream
                }
              }
            }
          } finally {
            if (stopped) {
              await reader.cancel?.().catch(() => undefined);
            }
            try {
              reader.releaseLock?.();
            } catch {
              // Ignore if lock was already released
            }
          }
        }
      } catch {
        // Disconnect and backoff handled below
      }

      if (shouldBreak || stopped) break;
      handlers.onConnectionChange?.(false);
      await waitBackoff();
    }
  };

  void connect();

  return () => {
    stopped = true;
    activeController?.abort();
    if (backoffTimer !== null) {
      clearTimeout(backoffTimer);
      backoffTimer = null;
    }
    if (backoffResolve) {
      const resolve = backoffResolve;
      backoffResolve = null;
      resolve();
    }
  };
}
