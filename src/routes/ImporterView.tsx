import { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Download,
  FolderOpen,
  Link2,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
  X,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { formatDuration } from '@/lib/utils';
import { useStartScanMutation } from '@/lib/subsonic/queries';
import {
  cancelYtdlpJob,
  enqueueYtdlpDownload,
  fetchYtdlpStatus,
  inspectYtdlpUrl,
  searchYtdlp,
  subscribeYtdlpEvents,
  type YtdlpAudioFormat,
  type YtdlpDownloadJob,
  type YtdlpPresetOptions,
  type YtdlpSearchCandidate,
  type YtdlpSystemStatus,
} from '@/lib/ytdlp/client';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

const PRESET_STORAGE_KEY = 'navidrome-reworked-ytdlp-presets-v1';

const DEFAULT_PRESETS: YtdlpPresetOptions = {
  audioFormat: 'opus',
  embedMetadata: true,
  embedThumbnail: true,
  squareCropThumbnail: true,
  writeSyncedLyrics: true,
  sponsorBlock: false,
  organizeByArtistAlbum: true,
  autoScan: true,
};

interface EditableCandidate extends YtdlpSearchCandidate {
  customSubfolder?: string;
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
    hint: 'Saves as <MusicLibrary>/<Artist>/<Album>/<TrackTitle>.ext',
  },
  {
    key: 'autoScan',
    label: 'Auto-Scan Navidrome on Finish',
    hint: 'Automatically triggers Subsonic startScan.view when imports complete',
  },
];

export function ImporterView() {
  const startScan = useStartScanMutation();
  const [status, setStatus] = useState<YtdlpSystemStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [sseConnected, setSseConnected] = useState(false);

  const [presets, setPresets] = useState<YtdlpPresetOptions>(() => {
    try {
      const saved = localStorage.getItem(PRESET_STORAGE_KEY);
      return saved ? { ...DEFAULT_PRESETS, ...JSON.parse(saved) } : DEFAULT_PRESETS;
    } catch {
      return DEFAULT_PRESETS;
    }
  });

  const [queryInput, setQueryInput] = useState('');
  const [searching, setSearching] = useState(false);
  const [candidates, setCandidates] = useState<EditableCandidate[]>([]);
  const [playlistTitle, setPlaylistTitle] = useState<string | null>(null);
  const [jobs, setJobs] = useState<YtdlpDownloadJob[]>([]);
  const scannedJobIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    localStorage.setItem(PRESET_STORAGE_KEY, JSON.stringify(presets));
  }, [presets]);

  useEffect(() => {
    fetchYtdlpStatus()
      .then((s) => {
        setStatus(s);
        setStatusError(null);
      })
      .catch((err: Error) => {
        setStatusError(err.message);
      });

    const unsubscribe = subscribeYtdlpEvents({
      onConnectionChange: setSseConnected,
      onSnapshot: (initialJobs) => {
        setJobs(initialJobs);
      },
      onJobUpdate: (updated) => {
        setJobs((prev) => {
          const exists = prev.some((j) => j.id === updated.id);
          return exists ? prev.map((j) => (j.id === updated.id ? updated : j)) : [updated, ...prev];
        });

        if (
          updated.status === 'completed' &&
          updated.options.autoScan &&
          !scannedJobIdsRef.current.has(updated.id)
        ) {
          scannedJobIdsRef.current.add(updated.id);
          toast.success(`Imported "${updated.title}" — triggering Navidrome scan`);
          startScan.mutate();
        } else if (updated.status === 'failed') {
          toast.error(`Failed "${updated.title}": ${updated.error ?? 'Unknown error'}`);
        }
      },
    });

    return () => unsubscribe();
  }, []);

  const handleLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    const raw = queryInput.trim();
    if (!raw) return;
    setSearching(true);
    setPlaylistTitle(null);
    try {
      const isUrl = /^https?:\/\//i.test(raw);
      if (isUrl) {
        const res = await inspectYtdlpUrl(raw);
        setCandidates(res.items);
        setPlaylistTitle(res.playlistTitle ?? null);
        if (res.items.length === 0) toast.info('No media items found at URL');
      } else {
        const res = await searchYtdlp(raw, 10);
        setCandidates(res.items);
        if (res.items.length === 0) toast.info('No results found');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Lookup failed');
    } finally {
      setSearching(false);
    }
  };

  const updateCandidate = (id: string, patch: Partial<EditableCandidate>) => {
    setCandidates((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  };

  const handleImportOne = async (item: EditableCandidate) => {
    try {
      await enqueueYtdlpDownload({
        url: item.url,
        artist: item.artist,
        album: item.album,
        title: item.title,
        customSubfolder: item.customSubfolder,
        thumbnail: item.thumbnail,
        options: presets,
      });
      toast.success(`Queued "${item.title}"`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to queue download');
    }
  };

  const handleImportAll = async () => {
    for (const item of candidates) {
      await handleImportOne(item);
    }
  };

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
        <div className="rounded-lg border border-red-900/60 bg-red-950/30 p-3 text-xs text-red-300">
          Companion backend unavailable: {statusError}
        </div>
      )}

      {status && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card/40 px-3.5 py-2 text-xs">
          <span className="flex items-center gap-2 text-muted-foreground">
            <FolderOpen className="h-3.5 w-3.5 text-zinc-400" />
            Destination: <code className="font-mono text-zinc-200">{status.musicLibraryPath}</code>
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
                Supports YouTube search queries, YouTube / YT Music tracks & playlists, SoundCloud, and Bandcamp
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleLookup} className="flex gap-2">
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
                  <Input
                    id="ytdlp-search"
                    name="ytdlpSearch"
                    aria-label="Search or Paste Media URL"
                    placeholder="Search 'Daft Punk Instant Crush' or paste https://..."
                    value={queryInput}
                    onChange={(e) => setQueryInput(e.target.value)}
                    className="pl-9"
                  />
                </div>
                <Button type="submit" disabled={searching || !queryInput.trim()}>
                  {searching ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link2 className="h-4 w-4" />}
                  {searching ? 'Fetching...' : 'Lookup'}
                </Button>
              </form>
            </CardContent>
          </Card>

          {candidates.length > 0 && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-semibold">
                    {playlistTitle ? `Playlist: ${playlistTitle}` : `Results (${candidates.length})`}
                  </h2>
                  <Badge variant="secondary" className="text-[10px]">
                    <Sparkles className="mr-1 h-3 w-3" /> Auto-Cleaned Tags
                  </Badge>
                </div>
                {candidates.length > 1 && (
                  <Button size="sm" variant="outline" onClick={handleImportAll}>
                    <Download className="h-3.5 w-3.5" /> Import All ({candidates.length})
                  </Button>
                )}
              </div>

              <div className="space-y-3">
                {candidates.map((item) => (
                  <Card key={item.id} className="bg-card/60">
                    <CardContent className="p-4">
                      <div className="flex flex-col gap-4 sm:flex-row">
                        <div className="relative h-24 w-24 shrink-0 overflow-hidden rounded-md border border-border bg-zinc-900">
                          {item.thumbnail ? (
                            <img src={item.thumbnail} alt={item.title} className="h-full w-full object-cover" />
                          ) : null}
                          {item.duration && (
                            <span className="absolute bottom-1 right-1 rounded bg-black/80 px-1 py-0.5 font-mono text-[10px] text-zinc-200">
                              {formatDuration(item.duration)}
                            </span>
                          )}
                        </div>

                        <div className="min-w-0 flex-1 space-y-2.5">
                          <div className="flex items-start justify-between gap-2">
                            <p className="truncate text-[11px] text-muted-foreground" title={item.rawTitle}>
                              Source: {item.rawTitle}
                            </p>
                            <Button size="sm" className="h-7 shrink-0" onClick={() => handleImportOne(item)}>
                              <Download className="h-3 w-3" /> Import
                            </Button>
                          </div>

                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                            <div className="space-y-1">
                              <Label htmlFor={`artist-${item.id}`} className="text-[10px] text-muted-foreground">
                                Artist
                              </Label>
                              <Input
                                id={`artist-${item.id}`}
                                name="artist"
                                value={item.artist}
                                onChange={(e) => updateCandidate(item.id, { artist: e.target.value })}
                                className="h-7 text-xs"
                              />
                            </div>
                            <div className="space-y-1">
                              <Label htmlFor={`album-${item.id}`} className="text-[10px] text-muted-foreground">
                                Album
                              </Label>
                              <Input
                                id={`album-${item.id}`}
                                name="album"
                                value={item.album}
                                onChange={(e) => updateCandidate(item.id, { album: e.target.value })}
                                className="h-7 text-xs"
                              />
                            </div>
                            <div className="space-y-1">
                              <Label htmlFor={`title-${item.id}`} className="text-[10px] text-muted-foreground">
                                Title
                              </Label>
                              <Input
                                id={`title-${item.id}`}
                                name="title"
                                value={item.title}
                                onChange={(e) => updateCandidate(item.id, { title: e.target.value })}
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
            </div>
          )}

          <Card>
            <CardHeader className="flex flex-row items-center justify-between pb-3">
              <div>
                <CardTitle className="text-sm">Import Queue ({jobs.length})</CardTitle>
                <CardDescription className="text-xs">Live progress via SSE</CardDescription>
              </div>
              <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => startScan.mutate()}>
                <RefreshCw className="h-3 w-3" /> Scan Now
              </Button>
            </CardHeader>
            <CardContent className="space-y-2.5">
              {jobs.length === 0 ? (
                <div className="rounded-md border border-dashed border-border py-8 text-center text-xs text-muted-foreground">
                  No import jobs yet
                </div>
              ) : (
                jobs.map((job) => (
                  <div key={job.id} className="space-y-2 rounded-md border border-border bg-zinc-950/60 p-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-xs font-medium text-zinc-100">{job.title}</p>
                        <p className="truncate text-[11px] text-muted-foreground">
                          {job.artist} · {job.album}
                        </p>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {job.status === 'completed' ? (
                          <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                        ) : job.status === 'failed' || job.status === 'cancelled' ? (
                          <XCircle className="h-4 w-4 text-red-400" />
                        ) : (
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-zinc-300" />
                        )}
                        <button
                          type="button"
                          onClick={() => cancelYtdlpJob(job.id)}
                          className="p-0.5 text-zinc-500 hover:text-zinc-100 cursor-pointer"
                          title={job.status === 'downloading' ? 'Cancel job' : 'Dismiss'}
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="space-y-1">
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
                        <div
                          className="h-full bg-zinc-100 transition-all duration-200"
                          style={{ width: `${job.percent}%` }}
                        />
                      </div>
                      <div className="flex items-center justify-between font-mono text-[10px] text-muted-foreground">
                        <span>{job.stage}</span>
                        <span>
                          {job.percent.toFixed(0)}%
                          {job.speed ? ` · ${job.speed}` : ''}
                          {job.eta ? ` · ETA ${job.eta}` : ''}
                        </span>
                      </div>
                      {job.error && <p className="text-[11px] text-red-400">{job.error}</p>}
                    </div>
                  </div>
                ))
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
                  const checked = presets[opt.key];
                  return (
                    <label
                      key={opt.key}
                      className="flex items-start gap-3 rounded-md border border-transparent p-1.5 transition-colors hover:border-border hover:bg-zinc-950/60 cursor-pointer"
                    >
                      <Checkbox
                        checked={checked}
                        onCheckedChange={(val) =>
                          setPresets((p) => ({ ...p, [opt.key]: Boolean(val) }))
                        }
                        className="mt-0.5"
                      />
                      <div className="space-y-0.5">
                        <p className="text-xs font-medium leading-none text-zinc-100">{opt.label}</p>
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
