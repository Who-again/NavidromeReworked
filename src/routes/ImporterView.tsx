import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  DownloadCloud,
  FolderOpen,
  Link2,
  ListMusic,
  RefreshCw,
  RotateCcw,
  Search,
  SkipForward,
  Tags,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { cn, formatDuration } from '@/lib/utils';
import { useModuleContext } from '@/lib/modules/useModuleContext';
import { useAuthStore } from '@/stores/authStore';
import { useStartScanMutation } from '@/lib/subsonic/queries';
import {
  cancelYtdlpJob,
  clearFinishedYtdlpJobs,
  enqueueYtdlpDownload,
  fetchYtdlpStatus,
  inspectYtdlpUrl,
  searchYtdlp,
  subscribeYtdlpEvents,
  type YtdlpAudioFormat,
  type YtdlpDownloadJob,
  type YtdlpInspectMode,
  type YtdlpPresetOptions,
  type YtdlpSearchCandidate,
  type YtdlpSystemStatus,
} from '@/lib/ytdlp/client';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Input } from '@/components/ui/input';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { Label } from '@/components/ui/label';
import { Progress } from '@/components/ui/progress';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';

const PRESET_STORAGE_KEY = 'navidrome-reworked-ytdlp-presets-v1';
const VISIBLE_CANDIDATES_STEP = 50;

const DEFAULT_PRESETS: YtdlpPresetOptions = {
  audioFormat: 'opus',
  embedMetadata: true,
  preferSourceMetadata: true,
  embedThumbnail: true,
  squareCropThumbnail: true,
  writeSyncedLyrics: true,
  sponsorBlock: false,
  organizeByArtistAlbum: true,
  autoScan: true,
  skipDuplicates: true,
};

interface EditableCandidate extends YtdlpSearchCandidate {
  clientKey: string;
  customSubfolder?: string;
}

interface InspectMetaState {
  url: string;
  mode: 'single' | 'playlist';
  hasPlaylist: boolean;
  isAutoMix: boolean;
  isAlbumPlaylist: boolean;
  hasVideoId: boolean;
}

function urlHasVideoId(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return Boolean(parsed.searchParams.get('v') || parsed.hostname.toLowerCase() === 'youtu.be');
  } catch {
    return false;
  }
}

export function extractCandidateMatchKey(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'youtube.com' ||
      host === 'www.youtube.com' ||
      host === 'music.youtube.com' ||
      host === 'm.youtube.com'
    ) {
      const v = parsed.searchParams.get('v')?.trim();
      if (v) return `youtube:${v}`;
    } else if (host === 'youtu.be') {
      const seg = parsed.pathname.split('/').find((s) => s.trim().length > 0);
      if (seg) return `youtube:${seg.trim()}`;
    }
  } catch {
    // Fall back to trimmed raw URL
  }
  return trimmed;
}

function getJobOptionPills(opts: YtdlpPresetOptions): string[] {
  const pills = [opts.audioFormat.toUpperCase()];
  if (opts.embedThumbnail && opts.squareCropThumbnail) pills.push('1:1 Art');
  else if (opts.embedThumbnail) pills.push('Art');
  if (opts.writeSyncedLyrics) pills.push('LRC');
  if (opts.sponsorBlock) pills.push('SB');
  return pills;
}

const CHECKBOX_OPTIONS: {
  key: keyof Omit<YtdlpPresetOptions, 'audioFormat'>;
  label: string;
  hint: string;
}[] = [
  {
    key: 'embedMetadata',
    label: 'Embed Metadata Tags',
    hint: 'Writes cleaned Artist, Album, and Title tags directly into the audio file',
  },
  {
    key: 'preferSourceMetadata',
    label: 'Keep Original YouTube Music Tags',
    hint: "Preserve YouTube Music's real title, artist & album tags (fixes mixed-up playlist tags & LRCGET)",
  },
  {
    key: 'embedThumbnail',
    label: 'Embed Cover Art Thumbnail',
    hint: 'Downloads and embeds the video thumbnail as album artwork',
  },
  {
    key: 'squareCropThumbnail',
    label: 'Auto-Crop Cover Art to 1:1 Square',
    hint: 'Removes widescreen YouTube black bars for crisp square album covers',
  },
  {
    key: 'writeSyncedLyrics',
    label: 'Download Synced Lyrics (.lrc)',
    hint: 'Fetches English subtitles/captions and converts to .lrc for Navidrome',
  },
  {
    key: 'sponsorBlock',
    label: 'SponsorBlock Non-Music Trim',
    hint: 'Automatically trims intros, outros, sponsors, and non-music segments',
  },
  {
    key: 'organizeByArtistAlbum',
    label: 'Organize into Artist / Album Folders',
    hint: 'Saves as <MusicLibrary>/<AlbumArtist>/<Album>/<TrackTitle>.ext',
  },
  {
    key: 'autoScan',
    label: 'Auto-Scan Navidrome on Finish',
    hint: 'Automatically triggers Subsonic startScan.view when imports complete',
  },
  {
    key: 'skipDuplicates',
    label: 'Skip Already Downloaded (Archive)',
    hint: 'Uses yt-dlp download archive to skip previously imported tracks. Turn off to re-download.',
  },
];

const VALID_AUDIO_FORMATS: readonly YtdlpAudioFormat[] = ['opus', 'mp3', 'm4a', 'flac', 'best'];

export function parseSavedPresets(raw: string | null): YtdlpPresetOptions {
  if (!raw) return DEFAULT_PRESETS;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return DEFAULT_PRESETS;
    }
    const record = parsed as Record<string, unknown>;
    const next: YtdlpPresetOptions = { ...DEFAULT_PRESETS };
    if (
      typeof record.audioFormat === 'string' &&
      (VALID_AUDIO_FORMATS as readonly string[]).includes(record.audioFormat)
    ) {
      next.audioFormat = record.audioFormat as YtdlpAudioFormat;
    }
    for (const { key } of CHECKBOX_OPTIONS) {
      if (typeof record[key] === 'boolean') {
        next[key] = record[key];
      }
    }
    return next;
  } catch {
    return DEFAULT_PRESETS;
  }
}

export function ImporterView() {
  const qc = useQueryClient();
  const activeSessionId = useAuthStore((s) => s.activeSessionId);
  const { ctx: moduleCtx } = useModuleContext();
  const canScan = !moduleCtx.isNativeApi || moduleCtx.isAdmin;
  const canScanRef = useRef(canScan);
  canScanRef.current = canScan;
  const startScan = useStartScanMutation();
  const startScanRef = useRef(startScan);
  startScanRef.current = startScan;
  const [status, setStatus] = useState<YtdlpSystemStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [sseConnected, setSseConnected] = useState(false);

  const [presets, setPresets] = useState<YtdlpPresetOptions>(() => {
    try {
      return parseSavedPresets(localStorage.getItem(PRESET_STORAGE_KEY));
    } catch {
      return DEFAULT_PRESETS;
    }
  });

  const [queryInput, setQueryInput] = useState('');
  const [searching, setSearching] = useState(false);
  const [candidates, setCandidates] = useState<EditableCandidate[]>([]);
  const [visibleCount, setVisibleCount] = useState(VISIBLE_CANDIDATES_STEP);
  const [playlistTitle, setPlaylistTitle] = useState<string | null>(null);
  const [inspectMeta, setInspectMeta] = useState<InspectMetaState | null>(null);
  const [batchArtist, setBatchArtist] = useState('');
  const [batchAlbumArtist, setBatchAlbumArtist] = useState('');
  const [batchAlbum, setBatchAlbum] = useState('');
  const [jobs, setJobs] = useState<YtdlpDownloadJob[]>([]);
  const [importingKeys, setImportingKeys] = useState<Set<string>>(() => new Set());
  const [importingAll, setImportingAll] = useState(false);
  const [retryingIds, setRetryingIds] = useState<Set<string>>(() => new Set());
  const importingKeysRef = useRef<Set<string>>(new Set());
  const importingAllRef = useRef(false);
  const retryingIdsRef = useRef<Set<string>>(new Set());
  const importAllGenRef = useRef(0);
  const lookupGenRef = useRef(0);
  const scannedJobIdsRef = useRef<Set<string>>(new Set());
  const scanDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(PRESET_STORAGE_KEY, JSON.stringify(presets));
    } catch {
      // Ignore storage quota or private-mode security errors
    }
  }, [presets]);

  useEffect(() => {
    return () => {
      importAllGenRef.current += 1;
      lookupGenRef.current += 1;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    importAllGenRef.current += 1;
    lookupGenRef.current += 1;
    scannedJobIdsRef.current.clear();
    setStatus(null);
    setStatusError(null);
    setJobs([]);
    setCandidates([]);
    setVisibleCount(VISIBLE_CANDIDATES_STEP);
    setPlaylistTitle(null);
    setInspectMeta(null);
    setSearching(false);

    fetchYtdlpStatus()
      .then((s) => {
        if (cancelled) return;
        setStatus(s);
        setStatusError(null);
      })
      .catch((err: Error) => {
        if (cancelled) return;
        setStatusError(err.message);
      });

    const unsubscribe = subscribeYtdlpEvents({
      onConnectionChange: (connected) => {
        if (!cancelled) setSseConnected(connected);
      },
      onSnapshot: (initialJobs) => {
        if (!cancelled) setJobs(initialJobs);
      },
      onJobUpdate: (updated) => {
        if (cancelled) return;
        setJobs((prev) => {
          const exists = prev.some((j) => j.id === updated.id);
          return exists ? prev.map((j) => (j.id === updated.id ? updated : j)) : [updated, ...prev];
        });

        if (updated.status === 'completed' && updated.options.skipDuplicates) {
          const completedKey = extractCandidateMatchKey(updated.url);
          setCandidates((prev) =>
            prev.map((c) =>
              extractCandidateMatchKey(c.url) === completedKey ? { ...c, alreadyImported: true } : c,
            ),
          );
        }

        if (
          updated.status === 'completed' &&
          updated.options.autoScan &&
          !scannedJobIdsRef.current.has(updated.id)
        ) {
          scannedJobIdsRef.current.add(updated.id);
          if (scanDebounceRef.current) clearTimeout(scanDebounceRef.current);
          scanDebounceRef.current = setTimeout(() => {
            scanDebounceRef.current = null;
            if (canScanRef.current) {
              toast.success('Imports finished — triggering Navidrome scan');
              startScanRef.current.mutate();
            } else {
              for (const key of [['albums'], ['allAlbums'], ['artists'], ['songs'], ['genres']] as const) {
                void qc.invalidateQueries({ queryKey: key });
              }
              toast.success('Imports finished — library updated');
            }
          }, 2500);
        } else if (updated.status === 'failed') {
          toast.error(`Failed "${updated.title}": ${updated.error ?? 'Unknown error'}`);
        }
      },
    });

    return () => {
      cancelled = true;
      unsubscribe();
      if (scanDebounceRef.current) {
        clearTimeout(scanDebounceRef.current);
        scanDebounceRef.current = null;
      }
    };
  }, [activeSessionId, qc]);

  const cancelPendingImportAll = () => {
    importAllGenRef.current += 1;
    importingAllRef.current = false;
    setImportingAll(false);
  };

  const runInspect = async (url: string, mode: YtdlpInspectMode = 'auto') => {
    cancelPendingImportAll();
    const gen = ++lookupGenRef.current;
    setSearching(true);
    setPlaylistTitle(null);
    try {
      const res = await inspectYtdlpUrl(url, mode);
      if (lookupGenRef.current !== gen) return;
      setCandidates(res.items.map((item, index) => ({ ...item, clientKey: `${item.id}-${index}` })));
      setVisibleCount(VISIBLE_CANDIDATES_STEP);
      setPlaylistTitle(res.playlistTitle ?? null);
      setInspectMeta({
        url,
        mode: res.mode,
        hasPlaylist: res.hasPlaylist,
        isAutoMix: res.isAutoMix,
        isAlbumPlaylist: res.isAlbumPlaylist,
        hasVideoId: urlHasVideoId(url),
      });
      if (res.items.length > 1) {
        const first = res.items[0];
        setBatchAlbumArtist(res.albumArtist ?? '');
        setBatchAlbum(first?.album ?? '');
        setBatchArtist('');
      } else {
        setBatchArtist('');
        setBatchAlbumArtist('');
        setBatchAlbum('');
      }
      if (res.items.length === 0) toast.info('No media items found at URL');
    } catch (err) {
      if (lookupGenRef.current !== gen) return;
      toast.error(err instanceof Error ? err.message : 'Lookup failed');
    } finally {
      if (lookupGenRef.current === gen) {
        setSearching(false);
      }
    }
  };

  const handleLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    const raw = queryInput.trim();
    if (!raw) return;
    if (/^https?:\/\//i.test(raw)) {
      await runInspect(raw, 'auto');
      return;
    }

    cancelPendingImportAll();
    const gen = ++lookupGenRef.current;
    setSearching(true);
    setPlaylistTitle(null);
    setInspectMeta(null);
    try {
      const res = await searchYtdlp(raw, 10);
      if (lookupGenRef.current !== gen) return;
      setCandidates(res.items.map((item, index) => ({ ...item, clientKey: `${item.id}-${index}` })));
      setVisibleCount(VISIBLE_CANDIDATES_STEP);
      setBatchArtist('');
      setBatchAlbumArtist('');
      setBatchAlbum('');
      if (res.items.length === 0) toast.info('No results found');
    } catch (err) {
      if (lookupGenRef.current !== gen) return;
      toast.error(err instanceof Error ? err.message : 'Lookup failed');
    } finally {
      if (lookupGenRef.current === gen) {
        setSearching(false);
      }
    }
  };

  const updateCandidate = (clientKey: string, patch: Partial<EditableCandidate>) => {
    setCandidates((prev) => prev.map((c) => (c.clientKey === clientKey ? { ...c, ...patch } : c)));
  };

  const handleApplyBatchTags = () => {
    const nextArtist = batchArtist.trim();
    const nextAlbumArtist = batchAlbumArtist.trim();
    const nextAlbum = batchAlbum.trim();
    if (!nextArtist && !nextAlbumArtist && !nextAlbum) return;

    let resolvedAlbumArtist = nextAlbumArtist;
    if (!resolvedAlbumArtist && nextArtist) {
      resolvedAlbumArtist = nextArtist;
    } else if (!resolvedAlbumArtist && nextAlbum) {
      const distinctAlbumArtists = new Set(
        candidates
          .map((c) => (c.albumArtist?.trim() || c.artist.trim()).toLowerCase())
          .filter(Boolean),
      );
      if (distinctAlbumArtists.size > 1) {
        resolvedAlbumArtist = 'Various Artists';
        setBatchAlbumArtist('Various Artists');
      }
    }

    setCandidates((prev) =>
      prev.map((c) => ({
        ...c,
        ...(nextArtist ? { artist: nextArtist } : {}),
        ...(resolvedAlbumArtist ? { albumArtist: resolvedAlbumArtist } : {}),
        ...(nextAlbum ? { album: nextAlbum } : {}),
      })),
    );
    toast.success(`Updated tags for ${candidates.length} tracks`);
  };

  const handleImportOne = async (item: EditableCandidate, quiet = false) => {
    if (importingKeysRef.current.has(item.clientKey)) return false;
    importingKeysRef.current.add(item.clientKey);
    setImportingKeys(new Set(importingKeysRef.current));
    try {
      await enqueueYtdlpDownload({
        url: item.url,
        artist: item.artist,
        albumArtist: item.albumArtist?.trim() || item.artist,
        album: item.album,
        title: item.title,
        trackNumber: item.trackNumber,
        customSubfolder: item.customSubfolder,
        thumbnail: item.thumbnail,
        options: presets,
      });
      if (!quiet) toast.success(`Queued "${item.title}"`);
      return true;
    } catch (err) {
      if (!quiet) toast.error(err instanceof Error ? err.message : 'Failed to queue download');
      return false;
    } finally {
      importingKeysRef.current.delete(item.clientKey);
      setImportingKeys(new Set(importingKeysRef.current));
    }
  };

  const alreadyImportedCount = candidates.filter((c) => c.alreadyImported).length;
  const importableCandidates = presets.skipDuplicates
    ? candidates.filter((c) => !c.alreadyImported)
    : candidates;
  const isFilteringDuplicates = presets.skipDuplicates && alreadyImportedCount > 0;

  const handleImportAll = async () => {
    if (importingAllRef.current) return;
    const gen = importAllGenRef.current;
    const items = importableCandidates.slice();
    if (items.length === 0) return;
    importingAllRef.current = true;
    setImportingAll(true);
    let queued = 0;
    try {
      for (const item of items) {
        if (importAllGenRef.current !== gen) return;
        if (await handleImportOne(item, true)) queued++;
        if (importAllGenRef.current !== gen) return;
      }
      if (importAllGenRef.current !== gen) return;
      if (queued > 0) {
        toast.success(`Queued ${queued} ${queued === 1 ? 'track' : 'tracks'} for import`);
      } else {
        toast.error('Failed to queue tracks');
      }
    } finally {
      if (importAllGenRef.current === gen) {
        importingAllRef.current = false;
        setImportingAll(false);
      }
    }
  };

  const handleRetryJob = async (job: YtdlpDownloadJob) => {
    if (retryingIdsRef.current.has(job.id)) return;
    retryingIdsRef.current.add(job.id);
    setRetryingIds(new Set(retryingIdsRef.current));
    try {
      await enqueueYtdlpDownload({
        url: job.url,
        artist: job.artist,
        albumArtist: job.albumArtist,
        album: job.album,
        title: job.title,
        trackNumber: job.trackNumber,
        customSubfolder: job.customSubfolder,
        thumbnail: job.thumbnail,
        options: presets,
      });
      toast.success(`Re-queued "${job.title}"`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Retry failed');
    } finally {
      retryingIdsRef.current.delete(job.id);
      setRetryingIds(new Set(retryingIdsRef.current));
    }
  };

  const handleCancelOrDismissJob = async (job: YtdlpDownloadJob) => {
    try {
      await cancelYtdlpJob(job.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update job');
    }
  };

  const handleClearFinished = async () => {
    try {
      await clearFinishedYtdlpJobs();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to clear finished jobs');
    }
  };

  const hasFinishedJobs = jobs.some(
    (j) =>
      j.status === 'completed' ||
      j.status === 'skipped' ||
      j.status === 'failed' ||
      j.status === 'cancelled',
  );

  return (
    <div className="space-y-6">
      {/* Header + Companion Backend Health */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">yt-dlp Library Importer</h1>
          <p className="text-xs text-muted-foreground">
            Search YouTube / YT Music or paste a URL, review cleaned tags, and import directly into Navidrome
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={sseConnected ? 'success' : 'secondary'} className="font-mono text-[10px]">
            {sseConnected ? 'LIVE STREAM READY' : 'RECONNECTING...'}
          </Badge>
          {status && (
            <>
              <Badge variant={status.ytdlpAvailable ? 'outline' : 'destructive'} className="font-mono text-[10px]">
                yt-dlp {status.ytdlpVersion ?? 'missing'}
              </Badge>
              <Badge variant={status.ffmpegAvailable ? 'outline' : 'destructive'} className="font-mono text-[10px]">
                ffmpeg {status.ffmpegAvailable ? 'ready' : 'missing'}
              </Badge>
            </>
          )}
        </div>
      </div>

      {statusError && (
        <Alert variant="destructive">
          <AlertCircle className="size-4" />
          <AlertTitle className="text-xs">Companion Backend Unavailable</AlertTitle>
          <AlertDescription className="text-xs">{statusError}</AlertDescription>
        </Alert>
      )}

      {status && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card/40 px-3.5 py-2 text-xs">
          <span className="flex items-center gap-2 text-muted-foreground">
            <FolderOpen className="size-3.5" />
            Destination:{' '}
            {status.musicLibraryPath ? (
              <code className="font-mono text-foreground">{status.musicLibraryPath}</code>
            ) : (
              <span className="text-foreground">Managed by server</span>
            )}
          </span>
          <Badge variant={status.musicLibraryWritable ? 'success' : 'destructive'} className="text-[10px]">
            {status.musicLibraryWritable ? 'Writable' : 'Read-Only / Missing'}
          </Badge>
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left Column: Search + Preview Results */}
        <div className="space-y-4 lg:col-span-7">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-sm">Search or Paste Media URL</CardTitle>
              <CardDescription className="text-xs">
                Supports YouTube search queries, YouTube / YT Music tracks &amp; playlists, SoundCloud, and Bandcamp
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleLookup} className="flex gap-2">
                <InputGroup className="h-9 flex-1">
                  <InputGroupAddon align="inline-start">
                    <Search className="size-4" />
                  </InputGroupAddon>
                  <InputGroupInput
                    id="ytdlp-search"
                    name="ytdlpSearch"
                    aria-label="Search or Paste Media URL"
                    placeholder="Search 'Daft Punk Instant Crush' or paste https://..."
                    value={queryInput}
                    onChange={(e) => setQueryInput(e.target.value)}
                  />
                </InputGroup>
                <Button type="submit" disabled={searching || !queryInput.trim()}>
                  {searching ? <Spinner /> : <Link2 className="size-4" />}
                  {searching ? 'Fetching...' : 'Lookup'}
                </Button>
              </form>
            </CardContent>
          </Card>

          {inspectMeta?.hasPlaylist && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-background/60 px-3.5 py-2 text-xs">
              <div className="flex items-center gap-2 text-muted-foreground">
                <ListMusic className="h-3.5 w-3.5 text-brand shrink-0" />
                {inspectMeta.mode === 'single' ? (
                  <span>
                    {inspectMeta.isAutoMix
                      ? 'YouTube Mix detected — showing single track'
                      : 'Playlist link detected — showing single track'}
                  </span>
                ) : (
                  <span>
                    {inspectMeta.isAutoMix
                      ? 'Showing full YouTube Mix (up to 100 tracks)'
                      : 'Showing full playlist'}
                  </span>
                )}
              </div>
              {inspectMeta.mode === 'single' ? (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 text-xs"
                  disabled={searching}
                  onClick={() => runInspect(inspectMeta.url, 'playlist')}
                >
                  {inspectMeta.isAutoMix ? 'Load Full Mix' : 'Load Full Playlist'}
                </Button>
              ) : inspectMeta.hasVideoId ? (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 text-xs"
                  disabled={searching}
                  onClick={() => runInspect(inspectMeta.url, 'single')}
                >
                  Single Track Only
                </Button>
              ) : null}
            </div>
          )}

          {candidates.length > 0 && (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <h2 className="truncate text-sm font-semibold">
                    {playlistTitle ? `Playlist: ${playlistTitle}` : `Results (${candidates.length})`}
                  </h2>
                  <Badge variant="secondary" className="shrink-0 text-[10px]">
                    <Tags className="mr-1 h-3 w-3" /> Auto-Cleaned Tags
                  </Badge>
                  {alreadyImportedCount > 0 && (
                    <Badge variant="outline" className="shrink-0 text-[10px] text-muted-foreground">
                      {alreadyImportedCount} already imported
                    </Badge>
                  )}
                </div>
                {candidates.length > 1 && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="shrink-0"
                    disabled={importingAll || (isFilteringDuplicates && importableCandidates.length === 0)}
                    onClick={handleImportAll}
                  >
                    <Download className="h-3.5 w-3.5" />{' '}
                    {isFilteringDuplicates
                      ? `Import New (${importableCandidates.length})`
                      : `Import All (${candidates.length})`}
                  </Button>
                )}
              </div>

              {candidates.length > 1 && (
                <div className="grid grid-cols-1 gap-2 rounded-lg border border-border bg-background/60 p-3 sm:grid-cols-12 sm:items-end">
                  <div className="space-y-1 sm:col-span-3">
                    <Label htmlFor="batch-album-artist" className="text-[10px] text-muted-foreground">
                      Batch Album Artist
                    </Label>
                    <Input
                      id="batch-album-artist"
                      value={batchAlbumArtist}
                      onChange={(e) => setBatchAlbumArtist(e.target.value)}
                      placeholder="Set album artist"
                      className="h-7 text-xs"
                    />
                  </div>
                  <div className="space-y-1 sm:col-span-4">
                    <Label htmlFor="batch-album" className="text-[10px] text-muted-foreground">
                      Batch Album
                    </Label>
                    <Input
                      id="batch-album"
                      value={batchAlbum}
                      onChange={(e) => setBatchAlbum(e.target.value)}
                      placeholder="Set album for all"
                      className="h-7 text-xs"
                    />
                  </div>
                  <div className="space-y-1 sm:col-span-3">
                    <Label htmlFor="batch-artist" className="text-[10px] text-muted-foreground">
                      Batch Track Artist
                    </Label>
                    <Input
                      id="batch-artist"
                      value={batchArtist}
                      onChange={(e) => setBatchArtist(e.target.value)}
                      placeholder="Override track artist"
                      className="h-7 text-xs"
                    />
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    className="h-7 text-xs sm:col-span-2"
                    onClick={handleApplyBatchTags}
                  >
                    Apply to All
                  </Button>
                </div>
              )}

              <div className="space-y-3">
                {candidates.slice(0, visibleCount).map((item) => (
                  <Card key={item.clientKey} className="bg-card/60">
                    <CardContent className="p-4">
                      <div className="flex flex-col gap-4 sm:flex-row">
                        <div className="relative h-24 w-24 shrink-0 overflow-hidden rounded-md border border-border bg-zinc-900">
                          {item.thumbnail ? (
                            <img src={item.thumbnail} alt={item.title} className="h-full w-full object-cover" />
                          ) : null}
                          {item.trackNumber !== undefined && (
                            <span className="absolute left-1 top-1 rounded bg-black/80 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-brand">
                              #{String(item.trackNumber).padStart(2, '0')}
                            </span>
                          )}
                          {item.duration && (
                            <span className="absolute bottom-1 right-1 rounded bg-black/80 px-1 py-0.5 font-mono text-[10px] tabular-nums text-zinc-200">
                              {formatDuration(item.duration)}
                            </span>
                          )}
                        </div>

                        <div className="min-w-0 flex-1 space-y-2.5">
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-2">
                              <p className="truncate text-[11px] text-muted-foreground" title={item.rawTitle}>
                                Source: {item.rawTitle}
                              </p>
                              {item.alreadyImported && (
                                <Badge variant="secondary" className="shrink-0 text-[10px]">
                                  Already Imported
                                </Badge>
                              )}
                            </div>
                            {item.alreadyImported && presets.skipDuplicates ? (
                              <span
                                className="shrink-0"
                                title="Already in download archive — turn off 'Skip Already Downloaded' to re-download"
                              >
                                <Button size="sm" variant="secondary" className="h-7" disabled>
                                  <CheckCircle2 className="h-3 w-3" /> Imported
                                </Button>
                              </span>
                            ) : (
                              <Button
                                size="sm"
                                className="h-7 shrink-0"
                                disabled={importingAll || importingKeys.has(item.clientKey)}
                                onClick={() => handleImportOne(item)}
                              >
                                <Download className="h-3 w-3" /> Import
                              </Button>
                            )}
                          </div>

                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <div className="space-y-1">
                              <Label htmlFor={`artist-${item.clientKey}`} className="text-[10px] text-muted-foreground">
                                Artist
                              </Label>
                              <Input
                                id={`artist-${item.clientKey}`}
                                name="artist"
                                value={item.artist}
                                onChange={(e) => {
                                  const nextArtist = e.target.value;
                                  const prevAlbumArtist = item.albumArtist?.trim() ?? '';
                                  const prevArtist = item.artist.trim();
                                  const hasSharedMultiTrackAlbumArtist =
                                    candidates.length > 1 &&
                                    Boolean(
                                      inspectMeta?.mode === 'playlist' ||
                                        batchAlbumArtist.trim() ||
                                        (prevAlbumArtist &&
                                          candidates.every(
                                            (c) =>
                                              (c.albumArtist?.trim() || c.artist.trim()).toLowerCase() ===
                                              prevAlbumArtist.toLowerCase(),
                                          )),
                                    );
                                  const shouldSyncAlbumArtist =
                                    !hasSharedMultiTrackAlbumArtist &&
                                    (!prevAlbumArtist || prevAlbumArtist === prevArtist);
                                  updateCandidate(item.clientKey, {
                                    artist: nextArtist,
                                    ...(shouldSyncAlbumArtist ? { albumArtist: nextArtist } : {}),
                                  });
                                }}
                                className="h-7 text-xs"
                              />
                            </div>
                            <div className="space-y-1">
                              <Label
                                htmlFor={`album-artist-${item.clientKey}`}
                                className="text-[10px] text-muted-foreground"
                              >
                                Album Artist
                              </Label>
                              <Input
                                id={`album-artist-${item.clientKey}`}
                                name="albumArtist"
                                value={item.albumArtist ?? item.artist}
                                onChange={(e) => updateCandidate(item.clientKey, { albumArtist: e.target.value })}
                                className="h-7 text-xs"
                              />
                            </div>
                            <div className="space-y-1">
                              <Label htmlFor={`album-${item.clientKey}`} className="text-[10px] text-muted-foreground">
                                Album
                              </Label>
                              <Input
                                id={`album-${item.clientKey}`}
                                name="album"
                                value={item.album}
                                onChange={(e) => updateCandidate(item.clientKey, { album: e.target.value })}
                                className="h-7 text-xs"
                              />
                            </div>
                            <div className="space-y-1">
                              <Label htmlFor={`title-${item.clientKey}`} className="text-[10px] text-muted-foreground">
                                Title
                              </Label>
                              <Input
                                id={`title-${item.clientKey}`}
                                name="title"
                                value={item.title}
                                onChange={(e) => updateCandidate(item.clientKey, { title: e.target.value })}
                                className="h-7 text-xs"
                              />
                            </div>
                          </div>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>

              {candidates.length > visibleCount && (
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-8 text-xs"
                    onClick={() => setVisibleCount((c) => c + VISIBLE_CANDIDATES_STEP)}
                  >
                    Show More ({Math.min(VISIBLE_CANDIDATES_STEP, candidates.length - visibleCount)} more ·{' '}
                    {candidates.length - visibleCount} remaining)
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-8 text-xs text-muted-foreground"
                    onClick={() => setVisibleCount(candidates.length)}
                  >
                    Show All ({candidates.length})
                  </Button>
                </div>
              )}
            </div>
          )}

          <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-2 pb-3">
              <div>
                <CardTitle className="text-sm">Import Queue ({jobs.length})</CardTitle>
                <CardDescription className="text-xs">Live progress via SSE</CardDescription>
              </div>
              <div className="flex items-center gap-1.5">
                {hasFinishedJobs && (
                  <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={handleClearFinished}>
                    <Trash2 className="h-3 w-3" /> Clear Finished
                  </Button>
                )}
                {canScan && (
                  <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => startScan.mutate()}>
                    <RefreshCw className="h-3 w-3" /> Scan Now
                  </Button>
                )}
              </div>
            </CardHeader>
            <CardContent className="space-y-2.5">
              {jobs.length === 0 ? (
                <Empty className="border border-dashed border-border py-8">
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <DownloadCloud />
                    </EmptyMedia>
                    <EmptyTitle className="text-xs">No import jobs yet</EmptyTitle>
                    <EmptyDescription className="text-[11px]">
                      Look up a track or playlist to queue downloads.
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : (
                jobs.map((job) => {
                  const isActive =
                    job.status === 'queued' ||
                    job.status === 'downloading' ||
                    job.status === 'processing';
                  return (
                  <div key={job.id} className="space-y-2 rounded-md border border-border bg-background/60 p-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        <p className="truncate text-xs font-medium text-foreground">{job.title}</p>
                        <p className="truncate text-[11px] text-muted-foreground">
                          {job.artist} · {job.album}
                        </p>
                        <div className="flex flex-wrap gap-1">
                          {getJobOptionPills(job.options).map((pill) => (
                            <Badge
                              key={pill}
                              variant="outline"
                              className="px-1.5 py-0 font-mono text-[9px] text-muted-foreground"
                            >
                              {pill}
                            </Badge>
                          ))}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {(job.status === 'failed' ||
                          job.status === 'cancelled' ||
                          job.status === 'skipped') && (
                          <button
                            type="button"
                            disabled={retryingIds.has(job.id)}
                            onClick={() => handleRetryJob(job)}
                            className="p-0.5 text-muted-foreground hover:text-brand cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                            title="Retry with current options"
                            aria-label={`Retry ${job.title}`}
                          >
                            <RotateCcw className="size-3.5" />
                          </button>
                        )}
                        {job.status === 'completed' ? (
                          <CheckCircle2 className="size-4 text-success" />
                        ) : job.status === 'skipped' ? (
                          <SkipForward className="size-4 text-muted-foreground" />
                        ) : job.status === 'failed' || job.status === 'cancelled' ? (
                          <XCircle className="size-4 text-danger" />
                        ) : (
                          <Spinner className="size-3.5 text-foreground" />
                        )}
                        <button
                          type="button"
                          onClick={() => handleCancelOrDismissJob(job)}
                          className="p-0.5 text-muted-foreground hover:text-foreground cursor-pointer"
                          title={isActive ? 'Cancel job' : 'Dismiss'}
                          aria-label={isActive ? `Cancel ${job.title}` : `Dismiss ${job.title}`}
                        >
                          <X className="size-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="space-y-1">
                      <Progress
                        value={job.percent}
                        className={cn(
                          'h-1.5',
                          job.status === 'completed'
                            ? '[&_[data-slot=progress-indicator]]:bg-brand'
                            : job.status === 'skipped'
                              ? '[&_[data-slot=progress-indicator]]:bg-muted-foreground'
                              : job.status === 'failed'
                                ? '[&_[data-slot=progress-indicator]]:bg-destructive'
                                : '[&_[data-slot=progress-indicator]]:bg-foreground',
                        )}
                      />
                      <div className="flex items-center justify-between font-mono text-[10px] tabular-nums text-muted-foreground">
                        <span>{job.stage}</span>
                        <span>
                          {job.percent.toFixed(0)}%
                          {job.speed ? ` · ${job.speed}` : ''}
                          {job.eta ? ` · ETA ${job.eta}` : ''}
                        </span>
                      </div>
                      {job.error && <p className="text-[11px] font-medium text-danger">{job.error}</p>}
                    </div>
                  </div>
                  );
                })
              )}
            </CardContent>
          </Card>
        </div>

        {/* Right Column: Checkbox Options */}
        <div className="space-y-4 lg:col-span-5">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-sm">Import Options & Processing</CardTitle>
              <CardDescription className="text-xs">
                Preferences save automatically for one-click imports
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="ytdlp-audio-format">Audio Format</Label>
                <Select
                  value={presets.audioFormat}
                  onValueChange={(v) => setPresets((p) => ({ ...p, audioFormat: v as YtdlpAudioFormat }))}
                >
                  <SelectTrigger id="ytdlp-audio-format" className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="opus">Opus (Best Quality/Size Ratio)</SelectItem>
                    <SelectItem value="mp3">MP3 (320kbps V0 Compatibility)</SelectItem>
                    <SelectItem value="m4a">M4A / AAC</SelectItem>
                    <SelectItem value="flac">FLAC (Lossless Container)</SelectItem>
                    <SelectItem value="best">Best Original Audio</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-3 border-t border-border pt-3">
                {CHECKBOX_OPTIONS.map((opt) => {
                  const isSquareCrop = opt.key === 'squareCropThumbnail';
                  const isPreferSource = opt.key === 'preferSourceMetadata';
                  const isIndented = isSquareCrop || isPreferSource;
                  const isDisabled =
                    (isSquareCrop && !presets.embedThumbnail) ||
                    (isPreferSource && !presets.embedMetadata);
                  const checked = Boolean(presets[opt.key]);
                  return (
                    <label
                      key={opt.key}
                      className={cn(
                        'flex items-start gap-3 rounded-md border border-transparent p-1.5 transition-colors',
                        isIndented && 'border-l border-border pl-3',
                        isDisabled
                          ? 'opacity-45 cursor-not-allowed'
                          : 'hover:border-border hover:bg-accent/50 cursor-pointer',
                      )}
                    >
                      <Checkbox
                        checked={checked}
                        disabled={isDisabled}
                        onCheckedChange={(val) =>
                          setPresets((p) => ({ ...p, [opt.key]: Boolean(val) }))
                        }
                        className="mt-0.5"
                      />
                      <div className="space-y-0.5">
                        <p className="text-xs font-medium leading-none text-foreground">{opt.label}</p>
                        <p className="text-[11px] leading-snug text-muted-foreground">{opt.hint}</p>
                      </div>
                    </label>
                  );
                })}
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
