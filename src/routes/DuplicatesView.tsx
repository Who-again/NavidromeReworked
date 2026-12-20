import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  HardDrive,
  Layers,
  Pencil,
  Play,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { useDuplicatesQuery, type DuplicateGroup } from '@/lib/api/features';
import { useCurrentUserQuery } from '@/lib/api/queries';
import type { SubsonicSong } from '@/lib/subsonic/types';
import { cn, copyTextToClipboard, formatDuration, formatFileSize } from '@/lib/utils';
import { usePlayerStore } from '@/stores/playerStore';
import { Artwork } from '@/components/shared/Artwork';
import { EditMetadataDialog } from '@/components/shared/EditMetadataDialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';

const LOSSLESS_SUFFIXES = new Set(['flac', 'wav', 'aiff', 'aif', 'alac', 'wv', 'ape', 'dsf', 'dff']);

interface ResolvedDuplicateGroup {
  key: string;
  artist: string;
  title: string;
  reason?: string;
  songs: SubsonicSong[];
  bestSongId?: string;
}

function isLosslessSuffix(suffix?: string): boolean {
  if (!suffix) return false;
  return LOSSLESS_SUFFIXES.has(suffix.trim().replace(/^\./, '').toLowerCase());
}

function formatSampleRate(song: SubsonicSong): string {
  const parts: string[] = [];
  if (song.bitDepth && song.bitDepth > 0) {
    parts.push(`${song.bitDepth}-bit`);
  }
  if (song.samplingRate && song.samplingRate > 0) {
    const khz = Number((song.samplingRate / 1000).toFixed(1));
    parts.push(`${khz} kHz`);
  }
  return parts.length > 0 ? parts.join(' / ') : '—';
}

function pickBestSongId(songs: SubsonicSong[]): string | undefined {
  if (songs.length === 0) return undefined;
  let best = songs[0];
  for (let i = 1; i < songs.length; i++) {
    const candidate = songs[i];
    const bestLossless = isLosslessSuffix(best.suffix) ? 1 : 0;
    const candLossless = isLosslessSuffix(candidate.suffix) ? 1 : 0;
    if (candLossless !== bestLossless) {
      if (candLossless > bestLossless) best = candidate;
      continue;
    }
    const bestRate = best.bitRate ?? 0;
    const candRate = candidate.bitRate ?? 0;
    if (candRate !== bestRate) {
      if (candRate > bestRate) best = candidate;
      continue;
    }
    const bestSize = best.size ?? 0;
    const candSize = candidate.size ?? 0;
    if (candSize > bestSize) best = candidate;
  }
  return best.id;
}

function resolveGroup(group: DuplicateGroup): ResolvedDuplicateGroup {
  const record = group as DuplicateGroup & { artist?: string; title?: string; reason?: string };
  const artist =
    (typeof record.artist === 'string' && record.artist.trim()) ||
    group.songs[0]?.artist?.trim() ||
    'Unknown Artist';
  const title =
    (typeof record.title === 'string' && record.title.trim()) ||
    group.songs[0]?.title?.trim() ||
    'Untitled Track';
  const reason =
    typeof record.reason === 'string' && record.reason.trim().length > 0 ? record.reason.trim() : undefined;

  return {
    key: group.key,
    artist,
    title,
    reason,
    songs: group.songs,
    bestSongId: pickBestSongId(group.songs),
  };
}

function DuplicatesSkeleton() {
  return (
    <div className="space-y-4">
      {Array.from({ length: 3 }).map((_, idx) => (
        <Card key={idx} className="border border-border bg-card/60 ring-0">
          <CardHeader className="flex flex-row items-center gap-3">
            <Skeleton className="size-11 rounded-md" />
            <div className="space-y-2">
              <Skeleton className="h-4 w-48" />
              <Skeleton className="h-3 w-32" />
            </div>
          </CardHeader>
          <CardContent className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <Skeleton className="h-36 rounded-lg" />
            <Skeleton className="h-36 rounded-lg" />
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

export function DuplicatesView() {
  const { data, isLoading, isError, error, refetch, isFetching } = useDuplicatesQuery();
  const { data: currentUserData } = useCurrentUserQuery();
  const playTracks = usePlayerStore((s) => s.playTracks);
  const currentTrackId = usePlayerStore((s) => s.currentTrack?.id);
  const isPlaying = usePlayerStore((s) => s.isPlaying);

  const [search, setSearch] = useState('');
  const [editingSong, setEditingSong] = useState<SubsonicSong | null>(null);

  const editingSongs = useMemo(() => (editingSong ? [editingSong] : []), [editingSong]);

  const canEditMetadata =
    !currentUserData?.isNativeApi || !currentUserData.user || currentUserData.user.isAdmin;

  const groups = useMemo<ResolvedDuplicateGroup[]>(() => {
    const raw = data?.groups ?? [];
    return raw.map(resolveGroup);
  }, [data?.groups]);

  const filteredGroups = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return groups;
    return groups.filter((group) => {
      if (
        group.artist.toLowerCase().includes(q) ||
        group.title.toLowerCase().includes(q) ||
        group.key.toLowerCase().includes(q) ||
        (group.reason && group.reason.toLowerCase().includes(q))
      ) {
        return true;
      }
      return group.songs.some(
        (song) =>
          (song.album && song.album.toLowerCase().includes(q)) ||
          (song.suffix && song.suffix.toLowerCase().includes(q)) ||
          (song.path && song.path.toLowerCase().includes(q)) ||
          (song.artist && song.artist.toLowerCase().includes(q)) ||
          song.title.toLowerCase().includes(q),
      );
    });
  }, [groups, search]);

  const extraFilesCount = useMemo(
    () => filteredGroups.reduce((acc, g) => acc + Math.max(0, g.songs.length - 1), 0),
    [filteredGroups],
  );

  const handleCopyPath = async (path: string) => {
    const ok = await copyTextToClipboard(path);
    if (ok) {
      toast.success('File path copied');
    } else {
      toast.error('Could not copy file path');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 rounded-xl border border-border bg-card/60 p-6 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1">
          <p className="font-mono text-[11px] font-medium uppercase tracking-wider text-brand">
            Library Hygiene
          </p>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">Duplicate Finder</h1>
          <p className="text-xs text-muted-foreground">
            Compare duplicate artist and title entries side-by-side by codec, bitrate, sample rate, size, and path.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!isLoading && !isError && (
            <>
              <Badge variant="outline" className="gap-1.5 font-mono tabular-nums">
                <Layers className="size-3" />
                {search.trim()
                  ? `${filteredGroups.length} of ${groups.length} duplicate groups found`
                  : `${groups.length} duplicate ${groups.length === 1 ? 'group' : 'groups'} found`}
              </Badge>
              {extraFilesCount > 0 && (
                <Badge variant="secondary" className="gap-1.5 font-mono tabular-nums">
                  <HardDrive className="size-3" />
                  {extraFilesCount} extra {extraFilesCount === 1 ? 'file' : 'files'}
                </Badge>
              )}
            </>
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={isFetching}
            onClick={() => void refetch()}
          >
            <RefreshCw className={cn('size-3.5', isFetching && 'animate-spin')} />
            Rescan
          </Button>
        </div>
      </div>

      <div className="relative max-w-md">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Filter by artist, title, album, codec, or path..."
          className="pr-8 pl-8"
          aria-label="Filter duplicate tracks"
        />
        {search && (
          <button
            type="button"
            onClick={() => setSearch('')}
            aria-label="Clear search filter"
            className="absolute top-1/2 right-2 -translate-y-1/2 rounded-sm p-0.5 text-muted-foreground transition-colors hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        )}
      </div>

      {isLoading ? (
        <DuplicatesSkeleton />
      ) : isError ? (
        <Empty className="border border-dashed border-border py-12">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <AlertCircle />
            </EmptyMedia>
            <EmptyTitle>Could not scan for duplicates</EmptyTitle>
            <EmptyDescription>
              {error instanceof Error ? error.message : 'The server failed to return duplicate track groups.'}
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button size="sm" variant="outline" onClick={() => void refetch()}>
              <RefreshCw className="size-3.5" />
              Retry
            </Button>
          </EmptyContent>
        </Empty>
      ) : groups.length === 0 ? (
        <Empty className="border border-dashed border-border py-14">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <CheckCircle2 />
            </EmptyMedia>
            <EmptyTitle>0 duplicate groups found</EmptyTitle>
            <EmptyDescription>
              Every artist and title combination in your library currently points to a single file.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : filteredGroups.length === 0 ? (
        <Empty className="border border-dashed border-border py-12">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Search />
            </EmptyMedia>
            <EmptyTitle>No matching duplicate groups</EmptyTitle>
            <EmptyDescription>
              Nothing matched &ldquo;{search.trim()}&rdquo;. Try clearing your filter.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button size="sm" variant="outline" onClick={() => setSearch('')}>
              Clear filter
            </Button>
          </EmptyContent>
        </Empty>
      ) : (
        <div className="space-y-4">
          {filteredGroups.map((group) => (
            <Card key={group.key} className="border border-border bg-card/60 ring-0">
              <CardHeader className="flex flex-col gap-3 border-b border-border/70 pb-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex min-w-0 items-center gap-3">
                  <Artwork
                    coverArtId={group.songs[0]?.coverArt}
                    alt={`${group.artist} - ${group.title}`}
                    size={160}
                    className="size-11 shrink-0 rounded-md"
                  />
                  <div className="min-w-0">
                    <CardTitle className="truncate text-sm font-semibold text-foreground">
                      {group.title}
                    </CardTitle>
                    <CardDescription className="truncate text-xs text-muted-foreground">
                      {group.artist}
                    </CardDescription>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {group.reason && (
                    <Badge variant="outline" className="text-[11px] text-muted-foreground">
                      {group.reason}
                    </Badge>
                  )}
                  <Badge variant="secondary" className="font-mono tabular-nums">
                    {group.songs.length} copies
                  </Badge>
                </div>
              </CardHeader>

              <CardContent
                className={cn(
                  'grid grid-cols-1 gap-3 md:grid-cols-2',
                  group.songs.length >= 3 && 'xl:grid-cols-3',
                )}
              >
                {group.songs.map((song) => {
                  const lossless = isLosslessSuffix(song.suffix);
                  const isBest = group.bestSongId === song.id;
                  const isActive = currentTrackId === song.id && isPlaying;
                  const codecLabel = song.suffix ? song.suffix.toUpperCase() : 'AUDIO';
                  const filePath = song.path ?? '';

                  return (
                    <div
                      key={song.id}
                      className={cn(
                        'flex min-w-0 flex-col justify-between gap-3 rounded-lg border bg-background/60 p-3.5 transition-colors',
                        isActive
                          ? 'border-brand/70'
                          : isBest
                            ? 'border-success-border'
                            : 'border-border',
                      )}
                    >
                      <div className="space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge variant={lossless ? 'success' : 'secondary'} className="font-mono uppercase">
                              {codecLabel}
                            </Badge>
                            {isBest && (
                              <Badge variant="outline" className="border-success-border text-[10px] text-success-text">
                                Highest quality
                              </Badge>
                            )}
                          </div>
                          {song.album && (
                            song.albumId ? (
                              <Link
                                to="/albums/$albumId"
                                params={{ albumId: song.albumId }}
                                className="max-w-[180px] truncate text-[11px] text-muted-foreground transition-colors hover:text-foreground"
                                title={song.album}
                              >
                                {song.album}
                              </Link>
                            ) : (
                              <span
                                className="max-w-[180px] truncate text-[11px] text-muted-foreground"
                                title={song.album}
                              >
                                {song.album}
                              </span>
                            )
                          )}
                        </div>

                        <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
                          <div>
                            <dt className="text-[10px] uppercase tracking-wider text-muted-foreground">Bitrate</dt>
                            <dd className="font-mono font-medium tabular-nums text-foreground">
                              {song.bitRate && song.bitRate > 0 ? `${song.bitRate} kbps` : '—'}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-[10px] uppercase tracking-wider text-muted-foreground">Sample Rate</dt>
                            <dd className="font-mono font-medium tabular-nums text-foreground">
                              {formatSampleRate(song)}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-[10px] uppercase tracking-wider text-muted-foreground">File Size</dt>
                            <dd className="font-mono font-medium tabular-nums text-foreground">
                              {formatFileSize(song.size)}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-[10px] uppercase tracking-wider text-muted-foreground">Duration</dt>
                            <dd className="font-mono font-medium tabular-nums text-foreground">
                              {formatDuration(song.duration)}
                            </dd>
                          </div>
                        </dl>

                        {filePath && (
                          <div className="flex items-start gap-1.5 rounded-md border border-border/70 bg-muted/40 px-2.5 py-1.5">
                            <p className="min-w-0 flex-1 break-all font-mono text-[11px] leading-snug text-muted-foreground">
                              {filePath}
                            </p>
                            <button
                              type="button"
                              onClick={() => void handleCopyPath(filePath)}
                              title="Copy file path"
                              aria-label="Copy file path"
                              className="shrink-0 rounded p-0.5 text-muted-foreground transition-colors hover:text-foreground"
                            >
                              <Copy className="size-3" />
                            </button>
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <Button
                          size="sm"
                          variant={isActive ? 'default' : 'outline'}
                          className={cn(
                            isActive && 'bg-brand text-brand-foreground hover:bg-brand/90',
                          )}
                          onClick={() => playTracks([song], 0)}
                        >
                          <Play className="size-3.5 fill-current" />
                          {isActive ? 'Playing' : 'Play'}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={!canEditMetadata}
                          title={
                            canEditMetadata
                              ? 'Edit track metadata'
                              : 'Admin privileges required to edit metadata'
                          }
                          onClick={() => setEditingSong(song)}
                        >
                          <Pencil className="size-3.5" />
                          Edit Metadata
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {editingSong && (
        <EditMetadataDialog
          open={Boolean(editingSong)}
          onOpenChange={(open) => {
            if (!open) setEditingSong(null);
          }}
          songs={editingSongs}
          onSaved={() => void refetch()}
        />
      )}
    </div>
  );
}
