import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, apiRequest, resolveApiUrl } from '@/lib/api/client';
import type { StructuredLyrics, SubsonicSong } from '@/lib/subsonic/types';
import { getSubsonicAuthHeaders, useAuthStore } from '@/stores/authStore';
import { usePlayerStore } from '@/stores/playerStore';

// ---------------------------------------------------------------------------
// Internal helpers (download + fetch-based SSE with auth headers)
// ---------------------------------------------------------------------------

function extractFilenameFromDisposition(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const utf8Match = header.match(/filename\*=UTF-8''([^;\r\n]+)/i);
  const rawMatch = utf8Match ?? header.match(/filename="?([^";\r\n]+)"?/i);
  if (!rawMatch?.[1]) return fallback;
  let candidate = rawMatch[1].trim();
  if (utf8Match) {
    try {
      candidate = decodeURIComponent(candidate);
    } catch {
      return fallback;
    }
  }
  const base = candidate.replace(/^.*[\\/]/, '').replace(/[\0-\x1f\x7f<>:"/\\|?*]+/g, '_').trim();
  return base || fallback;
}

async function triggerAuthenticatedDownload(
  path: string,
  fallbackFilename: string,
): Promise<{ filename: string; size: number }> {
  const res = await fetch(resolveApiUrl(path), {
    method: 'GET',
    headers: getSubsonicAuthHeaders(),
  });
  if (!res.ok) {
    const errData = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(res.status, errData.error || `Download failed (${res.status})`);
  }
  const blob = await res.blob();
  const filename = extractFilenameFromDisposition(
    res.headers.get('content-disposition'),
    fallbackFilename,
  );
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = filename;
    link.rel = 'noopener noreferrer';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }
  return { filename, size: blob.size };
}

/**
 * Fetch-based SSE subscription that keeps Subsonic auth headers off query URLs
 * and reconnects with bounded exponential backoff until unsubscribed or 401.
 */
function createSseSubscription(
  path: string,
  options: {
    onEvent: (eventType: string, data: unknown) => void;
    onConnectionChange?: (connected: boolean) => void;
  },
): () => void {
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
        const res = await fetch(resolveApiUrl(path), {
          headers: getSubsonicAuthHeaders(),
          signal: activeController.signal,
        });

        if (stopped) break;

        if (res.status === 401 || res.status === 403 || res.status === 404) {
          options.onConnectionChange?.(false);
          shouldBreak = true;
        } else if (!res.ok || !res.body) {
          throw new Error(`SSE HTTP ${res.status}`);
        } else {
          options.onConnectionChange?.(true);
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
                try {
                  const parsed: unknown = JSON.parse(dataLines.join('\n'));
                  options.onEvent(eventType, parsed);
                } catch {
                  // Ignore malformed SSE payloads so one bad frame cannot drop the stream.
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
              // Ignore releaseLock failures after abort.
            }
          }
        }
      } catch {
        // Reconnect below unless explicitly stopped.
      } finally {
        activeController = null;
      }

      if (stopped || shouldBreak) break;
      options.onConnectionChange?.(false);
      await waitBackoff();
    }
  };

  void connect();

  return () => {
    stopped = true;
    activeController?.abort();
    if (backoffTimer) {
      clearTimeout(backoffTimer);
      backoffTimer = null;
    }
    backoffResolve?.();
    backoffResolve = null;
    options.onConnectionChange?.(false);
  };
}

// ---------------------------------------------------------------------------
// 1. Maintenance (Admin Diagnostics, Archive, Cache, DB Backup/Optimize)
// ---------------------------------------------------------------------------

export interface MaintenanceDiagnostics {
  version?: string;
  uptimeSeconds: number;
  dbSizeBytes: number;
  walSizeBytes?: number;
  songCount: number;
  albumCount: number;
  artistCount: number;
  playlistCount?: number;
  coverCacheSizeBytes: number;
  coverCacheCount?: number;
  artistCacheSizeBytes: number;
  artistCacheCount?: number;
  artistMissCount: number;
  stagingSizeBytes: number;
  stagingFileCount?: number;
  archiveEntryCount: number;
  activeJobCount: number;
  scanInProgress?: boolean;
  lastScanAt?: string | null;
  ytdlpAvailable?: boolean;
  ytdlpVersion?: string | null;
  ffmpegAvailable?: boolean;
  ffmpegVersion?: string | null;
  musicLibraryPath?: string;
  musicLibraryWritable?: boolean;
  maxConcurrentDownloads?: number;
  scanIntervalSeconds?: number;
  artistArtEnabled?: boolean;
  autoScanOnImport?: boolean;
  [key: string]: unknown;
}

export interface RuntimeSettingsInput {
  maxConcurrentDownloads?: number;
  scanIntervalSeconds?: number;
  artistArtEnabled?: boolean;
  autoScanOnImport?: boolean;
  allowPublicSignup?: boolean;
  [key: string]: unknown;
}

export interface ArchiveEntryItem {
  id: string;
  extractor?: string;
  videoId?: string;
  rawLine?: string;
}

export interface ArchiveEntriesResponse {
  entries: (string | ArchiveEntryItem)[];
  total: number;
  limit?: number;
  offset?: number;
}

export interface MaintenanceActionResult {
  ok: boolean;
  message?: string;
  removedCount?: number;
  freedBytes?: number;
  cancelledCount?: number;
  clearedCount?: number;
}

export interface YtdlpCookiesStatus {
  configured: boolean;
  source: 'uploaded' | 'env' | 'none';
  encrypted: boolean;
  sizeBytes: number;
  cookieLines: number;
  updatedAt?: string;
}

export function useMaintenanceCookiesQuery(enabled = true) {
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useQuery<YtdlpCookiesStatus>({
    queryKey: ['api', sessionId, 'maintenance', 'cookies'],
    enabled: Boolean(sessionId) && enabled,
    staleTime: 10_000,
    queryFn: () => apiRequest<YtdlpCookiesStatus>('/api/admin/maintenance/cookies'),
  });
}

export function useSaveMaintenanceCookiesMutation() {
  const qc = useQueryClient();
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useMutation({
    mutationFn: (content: string) =>
      apiRequest<YtdlpCookiesStatus>('/api/admin/maintenance/cookies', {
        method: 'PUT',
        body: JSON.stringify({ content }),
      }),
    onSuccess: (updated) => {
      qc.setQueryData(['api', sessionId, 'maintenance', 'cookies'], updated);
      void qc.invalidateQueries({ queryKey: ['api', sessionId, 'maintenance', 'cookies'] });
    },
  });
}

export function useClearMaintenanceCookiesMutation() {
  const qc = useQueryClient();
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useMutation({
    mutationFn: () =>
      apiRequest<{ removed: boolean; status: YtdlpCookiesStatus }>('/api/admin/maintenance/cookies', {
        method: 'DELETE',
      }),
    onSuccess: (res) => {
      qc.setQueryData(['api', sessionId, 'maintenance', 'cookies'], res.status);
      void qc.invalidateQueries({ queryKey: ['api', sessionId, 'maintenance', 'cookies'] });
    },
  });
}

export function useMaintenanceDiagnosticsQuery(enabled = true) {
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useQuery<MaintenanceDiagnostics>({
    queryKey: ['api', sessionId, 'maintenance', 'diagnostics'],
    enabled: Boolean(sessionId) && enabled,
    staleTime: 10_000,
    queryFn: () => apiRequest<MaintenanceDiagnostics>('/api/admin/maintenance/diagnostics'),
  });
}

export function useUpdateRuntimeSettingsMutation() {
  const qc = useQueryClient();
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useMutation({
    mutationFn: (payload: RuntimeSettingsInput) =>
      apiRequest<MaintenanceDiagnostics | { ok: boolean }>('/api/admin/maintenance/settings', {
        method: 'PUT',
        body: JSON.stringify(payload),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['api', sessionId, 'maintenance', 'diagnostics'] });
      void qc.invalidateQueries({ queryKey: ['api', sessionId, 'admin', 'settings'] });
    },
  });
}

export function useMaintenanceArchiveQuery(
  params: { q?: string; limit?: number; offset?: number } = {},
  enabled = true,
) {
  const sessionId = useAuthStore((s) => s.activeSessionId);
  const { q = '', limit = 100, offset = 0 } = params;
  return useQuery<ArchiveEntriesResponse>({
    queryKey: ['api', sessionId, 'maintenance', 'archive', q, limit, offset],
    enabled: Boolean(sessionId) && enabled,
    queryFn: () => {
      const qs = new URLSearchParams();
      if (q.trim()) qs.set('q', q.trim());
      qs.set('limit', String(limit));
      qs.set('offset', String(offset));
      return apiRequest<ArchiveEntriesResponse>(`/api/admin/maintenance/archive?${qs.toString()}`);
    },
  });
}

export function useDeleteArchiveEntryMutation() {
  const qc = useQueryClient();
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useMutation({
    mutationFn: (entry: string) =>
      apiRequest<MaintenanceActionResult>(
        `/api/admin/maintenance/archive?entry=${encodeURIComponent(entry)}`,
        { method: 'DELETE' },
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['api', sessionId, 'maintenance', 'archive'] });
      void qc.invalidateQueries({ queryKey: ['api', sessionId, 'maintenance', 'diagnostics'] });
    },
  });
}

export function useClearArchiveMutation() {
  const qc = useQueryClient();
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useMutation({
    mutationFn: () =>
      apiRequest<MaintenanceActionResult>('/api/admin/maintenance/archive/clear', {
        method: 'POST',
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['api', sessionId, 'maintenance', 'archive'] });
      void qc.invalidateQueries({ queryKey: ['api', sessionId, 'maintenance', 'diagnostics'] });
    },
  });
}

export function useCleanStagingMutation() {
  const qc = useQueryClient();
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useMutation({
    mutationFn: () =>
      apiRequest<MaintenanceActionResult>('/api/admin/maintenance/staging/clean', {
        method: 'POST',
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['api', sessionId, 'maintenance', 'diagnostics'] });
    },
  });
}

export function useCancelAllJobsMutation() {
  const qc = useQueryClient();
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useMutation({
    mutationFn: () =>
      apiRequest<MaintenanceActionResult>('/api/admin/maintenance/jobs/cancel-all', {
        method: 'POST',
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['api', sessionId, 'maintenance', 'diagnostics'] });
    },
  });
}

export function useForceRescanMutation() {
  const qc = useQueryClient();
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useMutation({
    mutationFn: () =>
      apiRequest<MaintenanceActionResult>('/api/admin/maintenance/scan', {
        method: 'POST',
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['api', sessionId, 'maintenance', 'diagnostics'] });
      void qc.invalidateQueries({ queryKey: ['scanStatus'] });
    },
  });
}

export function usePurgeCoverCacheMutation() {
  const qc = useQueryClient();
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useMutation({
    mutationFn: () =>
      apiRequest<MaintenanceActionResult>('/api/admin/maintenance/covers/purge', {
        method: 'POST',
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['api', sessionId, 'maintenance', 'diagnostics'] });
    },
  });
}

export function useClearArtistMissesMutation() {
  const qc = useQueryClient();
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useMutation({
    mutationFn: () =>
      apiRequest<MaintenanceActionResult>('/api/admin/maintenance/artist-art/clear-misses', {
        method: 'POST',
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['api', sessionId, 'maintenance', 'diagnostics'] });
    },
  });
}

export function usePurgeArtistCacheMutation() {
  const qc = useQueryClient();
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useMutation({
    mutationFn: () =>
      apiRequest<MaintenanceActionResult>('/api/admin/maintenance/artist-art/purge', {
        method: 'POST',
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['api', sessionId, 'maintenance', 'diagnostics'] });
    },
  });
}

export function useOptimizeDbMutation() {
  const qc = useQueryClient();
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useMutation({
    mutationFn: () =>
      apiRequest<MaintenanceActionResult>('/api/admin/maintenance/db/optimize', {
        method: 'POST',
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['api', sessionId, 'maintenance', 'diagnostics'] });
    },
  });
}

export function downloadDbBackup(): Promise<{ filename: string; size: number }> {
  return triggerAuthenticatedDownload('/api/admin/maintenance/db/backup', 'library-backup.db');
}

export function downloadArchiveExport(): Promise<{ filename: string; size: number }> {
  return triggerAuthenticatedDownload('/api/admin/maintenance/archive/export', 'ytdlp-archive.txt');
}

// ---------------------------------------------------------------------------
// 2. Waveform
// ---------------------------------------------------------------------------

export interface WaveformResponse {
  songId: string;
  peaks: number[];
  duration?: number;
  source?: string;
}

export function useWaveformQuery(songId?: string) {
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useQuery<WaveformResponse>({
    queryKey: ['api', sessionId, 'waveform', songId],
    enabled: Boolean(sessionId && songId),
    staleTime: 1000 * 60 * 60,
    retry: (count, err) =>
      !(err instanceof ApiError && (err.status === 404 || err.status === 501)) && count < 1,
    queryFn: () =>
      apiRequest<WaveformResponse>(`/api/songs/${encodeURIComponent(songId!)}/waveform`),
  });
}

// ---------------------------------------------------------------------------
// 3. Smart Playlists
// ---------------------------------------------------------------------------

export type SmartRuleField =
  | 'title'
  | 'artist'
  | 'albumArtist'
  | 'album'
  | 'genre'
  | 'year'
  | 'bpm'
  | 'rating'
  | 'userRating'
  | 'playCount'
  | 'duration'
  | 'bitRate'
  | 'suffix'
  | 'starred'
  | 'dateAdded'
  | 'lastPlayed';

export type SmartRuleOp =
  | 'is'
  | 'isNot'
  | 'contains'
  | 'notContains'
  | 'startsWith'
  | 'endsWith'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'between'
  | 'inTheLast'
  | 'notInTheLast'
  | 'isTrue'
  | 'isFalse';

export interface SmartRule {
  field: SmartRuleField;
  op: SmartRuleOp;
  value?: string | number | boolean | [number, number] | null;
}

export interface SmartPlaylist {
  id: string;
  name: string;
  comment?: string;
  matchMode: 'all' | 'any';
  rules: SmartRule[];
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  limit?: number;
  songCount?: number;
  owner?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface SmartPlaylistInput {
  name: string;
  comment?: string;
  matchMode: 'all' | 'any';
  rules: SmartRule[];
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  limit?: number;
}

export function useSmartPlaylistsQuery(enabled = true) {
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useQuery<SmartPlaylist[]>({
    queryKey: ['api', sessionId, 'smart-playlists'],
    enabled: Boolean(sessionId) && enabled,
    staleTime: 30_000,
    queryFn: async () => {
      const res = await apiRequest<{ playlists: SmartPlaylist[] }>('/api/smart-playlists');
      return res.playlists;
    },
  });
}

export function useSmartPlaylistQuery(id?: string) {
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useQuery<SmartPlaylist>({
    queryKey: ['api', sessionId, 'smart-playlist', id],
    enabled: Boolean(sessionId && id),
    queryFn: async () => {
      const res = await apiRequest<{ playlist: SmartPlaylist }>(
        `/api/smart-playlists/${encodeURIComponent(id!)}`,
      );
      return res.playlist;
    },
  });
}

export function useSmartPlaylistSongsQuery(id?: string) {
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useQuery<SubsonicSong[]>({
    queryKey: ['api', sessionId, 'smart-playlist-songs', id],
    enabled: Boolean(sessionId && id),
    queryFn: async () => {
      const res = await apiRequest<{ songs: SubsonicSong[] }>(
        `/api/smart-playlists/${encodeURIComponent(id!)}/songs`,
      );
      return res.songs;
    },
  });
}

export function usePreviewSmartPlaylistMutation() {
  return useMutation({
    mutationFn: (payload: Omit<SmartPlaylistInput, 'name'> & { name?: string }) =>
      apiRequest<{ songs: SubsonicSong[]; total: number }>('/api/smart-playlists/preview', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
  });
}

export function useCreateSmartPlaylistMutation() {
  const qc = useQueryClient();
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useMutation({
    mutationFn: async (payload: SmartPlaylistInput) => {
      const res = await apiRequest<{ playlist: SmartPlaylist }>('/api/smart-playlists', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      return res.playlist;
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['api', sessionId, 'smart-playlists'] });
    },
  });
}

export function useUpdateSmartPlaylistMutation() {
  const qc = useQueryClient();
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useMutation({
    mutationFn: async ({ id, ...payload }: SmartPlaylistInput & { id: string }) => {
      const res = await apiRequest<{ playlist: SmartPlaylist }>(
        `/api/smart-playlists/${encodeURIComponent(id)}`,
        {
          method: 'PUT',
          body: JSON.stringify(payload),
        },
      );
      return res.playlist;
    },
    onSuccess: (playlist) => {
      qc.setQueryData(['api', sessionId, 'smart-playlist', playlist.id], playlist);
      void qc.invalidateQueries({ queryKey: ['api', sessionId, 'smart-playlists'] });
      void qc.invalidateQueries({ queryKey: ['api', sessionId, 'smart-playlist-songs', playlist.id] });
    },
  });
}

export function useDeleteSmartPlaylistMutation() {
  const qc = useQueryClient();
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useMutation({
    mutationFn: (id: string) =>
      apiRequest<{ ok: boolean }>(`/api/smart-playlists/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }),
    onSuccess: (_res, id) => {
      qc.removeQueries({ queryKey: ['api', sessionId, 'smart-playlist', id] });
      qc.removeQueries({ queryKey: ['api', sessionId, 'smart-playlist-songs', id] });
      void qc.invalidateQueries({ queryKey: ['api', sessionId, 'smart-playlists'] });
    },
  });
}

// ---------------------------------------------------------------------------
// 4. Tag Editor
// ---------------------------------------------------------------------------

export interface TrackTagUpdateInput {
  songId: string;
  title?: string;
  artist?: string;
  albumArtist?: string;
  album?: string;
  genre?: string;
  year?: number | null;
  track?: number | null;
  discNumber?: number | null;
  bpm?: number | null;
  comment?: string;
  lyrics?: string;
  writeToFile?: boolean;
}

export interface BatchTagUpdateInput {
  songIds: string[];
  artist?: string;
  albumArtist?: string;
  album?: string;
  genre?: string;
  year?: number | null;
  discNumber?: number | null;
  bpm?: number | null;
  comment?: string;
  writeToFile?: boolean;
}

export function useUpdateTrackTagsMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ songId, ...payload }: TrackTagUpdateInput) =>
      apiRequest<{ song: SubsonicSong }>(`/api/songs/${encodeURIComponent(songId)}/tags`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      }),
    onSuccess: (res) => {
      if (res?.song?.id) {
        usePlayerStore.getState().patchTrackDetails(res.song.id, res.song);
      }
      void qc.invalidateQueries({ queryKey: ['songs'] });
      void qc.invalidateQueries({ queryKey: ['album'] });
      void qc.invalidateQueries({ queryKey: ['albums'] });
      void qc.invalidateQueries({ queryKey: ['allAlbums'] });
      void qc.invalidateQueries({ queryKey: ['artists'] });
      void qc.invalidateQueries({ queryKey: ['artist'] });
      void qc.invalidateQueries({ queryKey: ['playlist'] });
      void qc.invalidateQueries({ queryKey: ['search3'] });
      void qc.invalidateQueries({ queryKey: ['topSongs'] });
    },
  });
}

export function useBatchUpdateTrackTagsMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: BatchTagUpdateInput) =>
      apiRequest<{ updated: number; failed: string[]; songs?: SubsonicSong[] }>(
        '/api/songs/tags/batch',
        {
          method: 'PUT',
          body: JSON.stringify(payload),
        },
      ),
    onSuccess: (res) => {
      if (Array.isArray(res?.songs)) {
        const patch = usePlayerStore.getState().patchTrackDetails;
        for (const song of res.songs) {
          if (song?.id) patch(song.id, song);
        }
      }
      void qc.invalidateQueries({ queryKey: ['songs'] });
      void qc.invalidateQueries({ queryKey: ['album'] });
      void qc.invalidateQueries({ queryKey: ['albums'] });
      void qc.invalidateQueries({ queryKey: ['allAlbums'] });
      void qc.invalidateQueries({ queryKey: ['artists'] });
      void qc.invalidateQueries({ queryKey: ['artist'] });
      void qc.invalidateQueries({ queryKey: ['playlist'] });
      void qc.invalidateQueries({ queryKey: ['search3'] });
      void qc.invalidateQueries({ queryKey: ['topSongs'] });
    },
  });
}

// ---------------------------------------------------------------------------
// 5. LRCLIB & Lyrics Offset
// ---------------------------------------------------------------------------

export interface LrclibFetchResult {
  found: boolean;
  source?: string;
  synced?: boolean;
  plainLyrics?: string | null;
  syncedLyrics?: string | null;
  structuredLyrics?: StructuredLyrics | null;
  saved?: boolean;
  trackName?: string;
  artistName?: string;
  albumName?: string;
  duration?: number;
}

export function useFetchLrclibLyricsMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: {
      songId?: string;
      artist: string;
      title: string;
      album?: string;
      duration?: number;
      save?: boolean;
    }) =>
      apiRequest<LrclibFetchResult>('/api/lyrics/lrclib/fetch', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    onSuccess: (_res, vars) => {
      if (vars.save && vars.songId) {
        void qc.invalidateQueries({ queryKey: ['lyrics'] });
      }
    },
  });
}

export function useLyricsOffsetQuery(songId?: string) {
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useQuery<{ songId: string; offsetMs: number }>({
    queryKey: ['api', sessionId, 'lyrics-offset', songId],
    enabled: Boolean(sessionId && songId),
    staleTime: 60_000,
    queryFn: () =>
      apiRequest<{ songId: string; offsetMs: number }>(
        `/api/lyrics/${encodeURIComponent(songId!)}/offset`,
      ),
  });
}

export function useSetLyricsOffsetMutation() {
  const qc = useQueryClient();
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useMutation({
    mutationFn: ({ songId, offsetMs }: { songId: string; offsetMs: number }) =>
      apiRequest<{ songId: string; offsetMs: number }>(
        `/api/lyrics/${encodeURIComponent(songId)}/offset`,
        {
          method: 'PUT',
          body: JSON.stringify({ offsetMs }),
        },
      ),
    onSuccess: (res, vars) => {
      qc.setQueryData(['api', sessionId, 'lyrics-offset', vars.songId], res);
    },
  });
}

// ---------------------------------------------------------------------------
// 6. Stats, Play History & Duplicates
// ---------------------------------------------------------------------------

export type StatsRange = '7d' | '30d' | '90d' | '1y' | 'all';

export interface ListeningStatsSummary {
  range: StatsRange;
  totalPlays: number;
  totalDurationSeconds: number;
  uniqueArtists: number;
  uniqueAlbums: number;
  uniqueSongs: number;
  topArtists: Array<{ id?: string; name: string; playCount: number; durationSeconds?: number; coverArt?: string }>;
  topAlbums: Array<{ id?: string; name: string; artist?: string; playCount: number; durationSeconds?: number; coverArt?: string }>;
  topSongs: Array<{ song: SubsonicSong; playCount: number }>;
  topGenres: Array<{ genre: string; playCount: number }>;
  activityByDay: Array<{ date: string; playCount: number; durationSeconds?: number }>;
  activityByHour?: Array<{ hour: number; playCount: number }>;
}

export interface PlayHistoryItem {
  id: string;
  song: SubsonicSong;
  playedAt: string;
  source?: string;
}

export interface DuplicateGroup {
  key: string;
  reason: string;
  songs: SubsonicSong[];
}

export function useListeningStatsQuery(range: StatsRange = '30d', enabled = true) {
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useQuery<ListeningStatsSummary>({
    queryKey: ['api', sessionId, 'stats', 'summary', range],
    enabled: Boolean(sessionId) && enabled,
    staleTime: 60_000,
    queryFn: () =>
      apiRequest<ListeningStatsSummary>(
        `/api/stats/summary?range=${encodeURIComponent(range)}`,
      ),
  });
}

export function usePlayHistoryQuery(
  params: { limit?: number; offset?: number } = {},
  enabled = true,
) {
  const sessionId = useAuthStore((s) => s.activeSessionId);
  const { limit = 50, offset = 0 } = params;
  return useQuery<{ items: PlayHistoryItem[]; total: number }>({
    queryKey: ['api', sessionId, 'stats', 'history', limit, offset],
    enabled: Boolean(sessionId) && enabled,
    staleTime: 30_000,
    queryFn: () =>
      apiRequest<{ items: PlayHistoryItem[]; total: number }>(
        `/api/stats/history?limit=${encodeURIComponent(String(limit))}&offset=${encodeURIComponent(String(offset))}`,
      ),
  });
}

export function useDuplicatesQuery(enabled = true) {
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useQuery<{ groups: DuplicateGroup[] }>({
    queryKey: ['api', sessionId, 'stats', 'duplicates'],
    enabled: Boolean(sessionId) && enabled,
    staleTime: 60_000,
    queryFn: () => apiRequest<{ groups: DuplicateGroup[] }>('/api/stats/duplicates'),
  });
}

// ---------------------------------------------------------------------------
// 7. LAN Connect
// ---------------------------------------------------------------------------

export interface ConnectDevice {
  id: string;
  name: string;
  kind?: string;
  userId?: string;
  username?: string;
  isPlaying: boolean;
  currentSong?: SubsonicSong | null;
  currentTime: number;
  duration: number;
  volume: number;
  muted?: boolean;
  lastSeenAt: string;
}

export type ConnectCommandType =
  | 'play'
  | 'pause'
  | 'togglePlay'
  | 'next'
  | 'previous'
  | 'seek'
  | 'setVolume'
  | 'playTrack'
  | 'queueTrack';

export interface ConnectCommand {
  targetDeviceId: string;
  fromDeviceId?: string;
  type: ConnectCommandType;
  position?: number;
  volume?: number;
  songId?: string;
  song?: SubsonicSong;
  issuedAt?: string;
}

export interface ConnectDeviceStatePayload {
  deviceId: string;
  isPlaying: boolean;
  currentSong?: SubsonicSong | null;
  currentTime: number;
  duration: number;
  volume: number;
  muted?: boolean;
}

export const connectApi = {
  listDevices: (): Promise<{ devices: ConnectDevice[] }> =>
    apiRequest<{ devices: ConnectDevice[] }>('/api/connect/devices'),

  register: (payload: {
    id: string;
    name: string;
    kind?: string;
  }): Promise<{ device: ConnectDevice }> =>
    apiRequest<{ device: ConnectDevice }>('/api/connect/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  reportState: (payload: ConnectDeviceStatePayload): Promise<{ ok: boolean }> =>
    apiRequest<{ ok: boolean }>('/api/connect/state', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  sendCommand: (command: ConnectCommand): Promise<{ ok: boolean }> =>
    apiRequest<{ ok: boolean }>('/api/connect/command', {
      method: 'POST',
      body: JSON.stringify(command),
    }),

  subscribeEvents: (handlers: {
    onDevices?: (devices: ConnectDevice[]) => void;
    onCommand?: (command: ConnectCommand) => void;
    onConnectionChange?: (connected: boolean) => void;
  }): (() => void) =>
    createSseSubscription('/api/connect/events', {
      onConnectionChange: handlers.onConnectionChange,
      onEvent: (eventType, data) => {
        if (eventType === 'devices' && data && typeof data === 'object') {
          const payload = data as { devices?: ConnectDevice[] };
          if (Array.isArray(payload.devices)) {
            handlers.onDevices?.(payload.devices);
          }
        } else if (eventType === 'command' && data && typeof data === 'object') {
          handlers.onCommand?.(data as ConnectCommand);
        }
      },
    }),
};

// ---------------------------------------------------------------------------
// 8. Jam Rooms (Shared Listening Rooms)
// ---------------------------------------------------------------------------

export interface JamMember {
  id: string;
  username: string;
  isHost: boolean;
  joinedAt: string;
}

export interface JamRoom {
  id: string;
  name: string;
  hostUserId: string;
  hostUsername: string;
  code?: string;
  members: JamMember[];
  queue: SubsonicSong[];
  currentIndex: number;
  currentTrack?: SubsonicSong | null;
  isPlaying: boolean;
  positionSeconds: number;
  updatedAt: string;
}

export type JamControlAction =
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'seek'; positionSeconds: number }
  | { type: 'next' }
  | { type: 'previous' }
  | { type: 'jump'; index: number }
  | { type: 'addToQueue'; song: SubsonicSong }
  | { type: 'removeFromQueue'; index: number }
  | { type: 'setQueue'; songs: SubsonicSong[]; startIndex?: number };

export const jamApi = {
  listRooms: (): Promise<{ rooms: JamRoom[] }> =>
    apiRequest<{ rooms: JamRoom[] }>('/api/jam/rooms'),

  createRoom: (payload: { name: string; initialQueue?: SubsonicSong[] }): Promise<{ room: JamRoom }> =>
    apiRequest<{ room: JamRoom }>('/api/jam/rooms', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getRoom: (roomId: string): Promise<{ room: JamRoom }> =>
    apiRequest<{ room: JamRoom }>(`/api/jam/rooms/${encodeURIComponent(roomId)}`),

  joinRoom: (roomId: string, payload?: { code?: string }): Promise<{ room: JamRoom }> =>
    apiRequest<{ room: JamRoom }>(`/api/jam/rooms/${encodeURIComponent(roomId)}/join`, {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    }),

  leaveRoom: (roomId: string): Promise<{ ok: boolean }> =>
    apiRequest<{ ok: boolean }>(`/api/jam/rooms/${encodeURIComponent(roomId)}/leave`, {
      method: 'POST',
    }),

  control: (roomId: string, action: JamControlAction): Promise<{ room?: JamRoom; ok: boolean }> =>
    apiRequest<{ room?: JamRoom; ok: boolean }>(
      `/api/jam/rooms/${encodeURIComponent(roomId)}/control`,
      {
        method: 'POST',
        body: JSON.stringify(action),
      },
    ),

  subscribeRoomEvents: (
    roomId: string,
    handlers: {
      onRoomUpdate?: (room: JamRoom) => void;
      onRoomClosed?: (roomId: string) => void;
      onConnectionChange?: (connected: boolean) => void;
    },
  ): (() => void) =>
    createSseSubscription(`/api/jam/rooms/${encodeURIComponent(roomId)}/events`, {
      onConnectionChange: handlers.onConnectionChange,
      onEvent: (eventType, data) => {
        if ((eventType === 'room' || eventType === 'snapshot') && data && typeof data === 'object') {
          const payload = data as { room?: JamRoom } & Partial<JamRoom>;
          if (payload.room) {
            handlers.onRoomUpdate?.(payload.room);
          } else if (typeof payload.id === 'string') {
            handlers.onRoomUpdate?.(payload as JamRoom);
          }
        } else if (eventType === 'closed') {
          handlers.onRoomClosed?.(roomId);
        }
      },
    }),
};

// ---------------------------------------------------------------------------
// 9. Scrobbler (Last.fm / ListenBrainz)
// ---------------------------------------------------------------------------

export interface ScrobblerConfig {
  lastfmEnabled: boolean;
  lastfmApiKeyConfigured: boolean;
  lastfmUsername?: string | null;
  listenbrainzEnabled: boolean;
  listenbrainzUrl?: string;
  listenbrainzTokenConfigured: boolean;
  lastScrobbleAt?: string | null;
  lastError?: string | null;
}

export interface ScrobblerUpdateInput {
  lastfmEnabled?: boolean;
  lastfmApiKey?: string;
  lastfmApiSecret?: string;
  lastfmSessionKey?: string;
  lastfmUsername?: string;
  listenbrainzEnabled?: boolean;
  listenbrainzUrl?: string;
  listenbrainzToken?: string;
}

export function useScrobblerConfigQuery(enabled = true) {
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useQuery<ScrobblerConfig>({
    queryKey: ['api', sessionId, 'scrobbler'],
    enabled: Boolean(sessionId) && enabled,
    staleTime: 30_000,
    queryFn: () => apiRequest<ScrobblerConfig>('/api/scrobbler'),
  });
}

export function useUpdateScrobblerConfigMutation() {
  const qc = useQueryClient();
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useMutation({
    mutationFn: (payload: ScrobblerUpdateInput) =>
      apiRequest<ScrobblerConfig>('/api/scrobbler', {
        method: 'PUT',
        body: JSON.stringify(payload),
      }),
    onSuccess: (config) => {
      qc.setQueryData(['api', sessionId, 'scrobbler'], config);
    },
  });
}

export function useTestScrobblerMutation() {
  return useMutation({
    mutationFn: (target?: 'lastfm' | 'listenbrainz' | 'all') =>
      apiRequest<{
        ok: boolean;
        message?: string;
        lastfmOk?: boolean;
        listenbrainzOk?: boolean;
      }>('/api/scrobbler/test', {
        method: 'POST',
        body: JSON.stringify(target ? { target } : {}),
      }),
  });
}
