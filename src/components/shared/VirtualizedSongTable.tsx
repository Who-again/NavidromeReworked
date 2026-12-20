import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Link } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import {
  ArrowDown,
  ArrowUp,
  GripVertical,
  Heart,
  ListEnd,
  ListPlus,
  Music2,
  Pause,
  Play,
  SkipForward,
  SlidersHorizontal,
  Tags,
  Trash2,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import type { SubsonicSong } from '@/lib/subsonic/types';
import { cn, formatAudioSpecs, formatDuration } from '@/lib/utils';
import { useAuthStore } from '@/stores/authStore';
import { usePlayerStore } from '@/stores/playerStore';
import {
  useSettingsStore,
  type SongColumnKey,
  type TableDensity,
} from '@/stores/settingsStore';
import { useSetRatingMutation, useToggleStarMutation } from '@/lib/subsonic/queries';
import { useCurrentUserQuery } from '@/lib/api/queries';
import { Artwork } from './Artwork';
import { AddToPlaylistDialog } from './AddToPlaylistDialog';
import { EditMetadataDialog } from './EditMetadataDialog';
import { StarRating } from './StarRating';
import { TrackContextMenu, type TrackPlaylistActions } from './TrackContextMenu';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Separator } from '@/components/ui/separator';

interface SongColumnMeta {
  key: SongColumnKey;
  label: string;
  headerClassName?: string;
  gridTemplate: string;
  minWidth: number;
}

const DENSITY_ROW_HEIGHT: Record<TableDensity, number> = {
  compact: 40,
  comfortable: 52,
  cozy: 64,
};

const DENSITY_ARTWORK_CLASS: Record<TableDensity, string> = {
  compact: 'h-6 w-6',
  comfortable: 'h-8 w-8',
  cozy: 'h-10 w-10',
};

const DENSITY_OPTIONS: readonly { value: TableDensity; label: string }[] = [
  { value: 'compact', label: 'Compact' },
  { value: 'comfortable', label: 'Comfortable' },
  { value: 'cozy', label: 'Cozy' },
];

const SONG_COLUMN_META: readonly SongColumnMeta[] = [
  { key: 'album', label: 'Album', gridTemplate: 'minmax(110px,1.2fr)', minWidth: 110 },
  { key: 'albumArtist', label: 'Album Artist', gridTemplate: 'minmax(110px,1fr)', minWidth: 110 },
  { key: 'format', label: 'Format', gridTemplate: 'minmax(105px,130px)', minWidth: 105 },
  { key: 'rating', label: 'Rating', gridTemplate: '96px', minWidth: 96 },
  { key: 'bpm', label: 'BPM', headerClassName: 'text-right', gridTemplate: '56px', minWidth: 56 },
  { key: 'year', label: 'Year', headerClassName: 'text-right', gridTemplate: '54px', minWidth: 54 },
  { key: 'genre', label: 'Genre', gridTemplate: 'minmax(88px,0.8fr)', minWidth: 88 },
  {
    key: 'playCount',
    label: 'Plays',
    headerClassName: 'text-right',
    gridTemplate: '56px',
    minWidth: 56,
  },
  {
    key: 'dateAdded',
    label: 'Date Added',
    headerClassName: 'text-right',
    gridTemplate: '94px',
    minWidth: 94,
  },
];

type SongWithCreated = SubsonicSong & { created?: string };

function formatShortDate(raw?: string): string {
  if (!raw) return '—';
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function findStoredTrackStarred(songId: string): string | undefined {
  const store = usePlayerStore.getState();
  if (store.currentTrack?.id === songId) return store.currentTrack.starred;
  return (
    store.queue.find((t) => t.id === songId)?.starred ??
    store.originalQueue.find((t) => t.id === songId)?.starred
  );
}

function sameSongIdOrder(a: string[], b: SubsonicSong[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i].id) return false;
  }
  return true;
}

function BulkActionBar({
  selectedCount,
  totalCount,
  allSelected,
  isFavoriting,
  onSelectAll,
  onPlayNext,
  onAddToQueue,
  onAddToPlaylist,
  onFavoriteAll,
  onEditTags,
  onClear,
}: {
  selectedCount: number;
  totalCount: number;
  allSelected: boolean;
  isFavoriting: boolean;
  onSelectAll: () => void;
  onPlayNext: () => void;
  onAddToQueue: () => void;
  onAddToPlaylist: () => void;
  onFavoriteAll: () => void;
  onEditTags: (isAdminAllowed: boolean) => void;
  onClear: () => void;
}) {
  const { data: currentUserData } = useCurrentUserQuery();
  const isAdmin = Boolean(currentUserData?.isNativeApi && currentUserData?.user?.isAdmin);

  return (
    <div
      role="region"
      aria-label="Bulk track actions"
      className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-2 rounded-t-lg border-b border-border bg-card/95 px-3 py-2 backdrop-blur-sm"
    >
      <div className="flex items-center gap-2">
        <span className="inline-flex items-center rounded-md bg-brand px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-brand-foreground">
          {selectedCount} selected
        </span>
        {!allSelected && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={onSelectAll}
            className="text-muted-foreground hover:text-foreground"
          >
            Select all ({totalCount})
          </Button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <Button type="button" variant="outline" size="xs" onClick={onPlayNext}>
          <SkipForward className="h-3.5 w-3.5" />
          Play Next
        </Button>
        <Button type="button" variant="outline" size="xs" onClick={onAddToQueue}>
          <ListEnd className="h-3.5 w-3.5" />
          Add to Queue
        </Button>
        <Button type="button" variant="outline" size="xs" onClick={onAddToPlaylist}>
          <ListPlus className="h-3.5 w-3.5" />
          Add to Playlist
        </Button>
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={isFavoriting}
          onClick={onFavoriteAll}
        >
          <Heart className="h-3.5 w-3.5" />
          {isFavoriting ? 'Favoriting...' : 'Favorite All'}
        </Button>
        {isAdmin && (
          <Button type="button" variant="outline" size="xs" onClick={() => onEditTags(true)}>
            <Tags className="h-3.5 w-3.5" />
            Edit Tags
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={onClear}
          className="text-muted-foreground hover:text-foreground"
        >
          <X className="h-3.5 w-3.5" />
          Clear
        </Button>
      </div>
    </div>
  );
}

export function VirtualizedSongTable({
  songs,
  showAlbum = true,
  showArtwork = true,
  useRowIndex = false,
  onReorder,
  onRemoveAtIndex,
  actionsDisabled = false,
  maxHeight = 'calc(100vh - 280px)',
}: {
  songs: SubsonicSong[];
  showAlbum?: boolean;
  showArtwork?: boolean;
  useRowIndex?: boolean;
  onReorder?: (fromIndex: number, toIndex: number) => void;
  onRemoveAtIndex?: (index: number) => void;
  actionsDisabled?: boolean;
  maxHeight?: string;
}) {
  const parentRef = useRef<HTMLDivElement>(null);
  const tableId = useId();
  const anchorIndexRef = useRef<number | null>(null);
  const shiftPressedRef = useRef(false);
  const prevSongIdsRef = useRef<string[]>(songs.map((s) => s.id));
  const qc = useQueryClient();

  const client = useAuthStore((s) => s.getClient());
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const queue = usePlayerStore((s) => s.queue);
  const shuffle = usePlayerStore((s) => s.shuffle);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playTracks = usePlayerStore((s) => s.playTracks);
  const playNext = usePlayerStore((s) => s.playNext);
  const addToQueue = usePlayerStore((s) => s.addToQueue);
  const togglePlay = usePlayerStore((s) => s.togglePlay);

  const tableDensity = useSettingsStore((s) => s.tableDensity);
  const setTableDensity = useSettingsStore((s) => s.setTableDensity);
  const visibleSongColumns = useSettingsStore((s) => s.visibleSongColumns);
  const toggleSongColumn = useSettingsStore((s) => s.toggleSongColumn);

  const toggleStar = useToggleStarMutation();
  const setRating = useSetRatingMutation();

  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dropTarget, setDropTarget] = useState<{ index: number; position: 'above' | 'below' } | null>(
    null,
  );
  const [selectedIndices, setSelectedIndices] = useState<Set<number>>(() => new Set());
  const [columnsPopoverOpen, setColumnsPopoverOpen] = useState(false);
  const [playlistDialogOpen, setPlaylistDialogOpen] = useState(false);
  const [editTagsOpen, setEditTagsOpen] = useState(false);
  const [isBulkFavoriting, setIsBulkFavoriting] = useState(false);

  const rowHeight = DENSITY_ROW_HEIGHT[tableDensity];
  const prevRowHeightRef = useRef(rowHeight);

  useEffect(() => {
    if (!sameSongIdOrder(prevSongIdsRef.current, songs)) {
      prevSongIdsRef.current = songs.map((s) => s.id);
      anchorIndexRef.current = null;
      setSelectedIndices((prev) => (prev.size === 0 ? prev : new Set()));
      setPlaylistDialogOpen(false);
      setEditTagsOpen(false);
    }
  }, [songs]);

  useEffect(() => {
    if (actionsDisabled) {
      setDragIndex(null);
      setDropTarget(null);
      return;
    }
    if (dragIndex === null) return;
    const clearDrag = () => {
      setDragIndex(null);
      setDropTarget(null);
    };
    window.addEventListener('dragend', clearDrag);
    return () => window.removeEventListener('dragend', clearDrag);
  }, [dragIndex, actionsDisabled]);

  useEffect(() => {
    if (selectedIndices.size === 0) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (playlistDialogOpen || editTagsOpen || columnsPopoverOpen) return;
      if (
        e.target instanceof Element &&
        e.target.closest('[role="dialog"], [role="alertdialog"], [data-slot="popover-content"], [role="menu"]')
      ) {
        return;
      }
      setSelectedIndices(new Set());
      anchorIndexRef.current = null;
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedIndices.size, playlistDialogOpen, editTagsOpen, columnsPopoverOpen]);

  const rowVirtualizer = useVirtualizer({
    count: songs.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => rowHeight,
    overscan: 12,
  });

  useEffect(() => {
    if (prevRowHeightRef.current !== rowHeight) {
      prevRowHeightRef.current = rowHeight;
      rowVirtualizer.measure();
    }
  }, [rowHeight, rowVirtualizer]);

  const activeColumns = useMemo(
    () =>
      SONG_COLUMN_META.filter(
        (col) => visibleSongColumns.includes(col.key) && (col.key !== 'album' || showAlbum),
      ),
    [visibleSongColumns, showAlbum],
  );

  const selectedSongs = useMemo(() => {
    if (selectedIndices.size === 0) return [];
    const sorted = Array.from(selectedIndices).sort((a, b) => a - b);
    const out: SubsonicSong[] = [];
    for (const idx of sorted) {
      const song = songs[idx];
      if (song) out.push(song);
    }
    return out;
  }, [selectedIndices, songs]);

  const uniqueSelectedSongs = useMemo(() => {
    const seen = new Set<string>();
    const out: SubsonicSong[] = [];
    for (const song of selectedSongs) {
      if (!seen.has(song.id)) {
        seen.add(song.id);
        out.push(song);
      }
    }
    return out;
  }, [selectedSongs]);

  const uniqueSelectedSongIds = useMemo(
    () => uniqueSelectedSongs.map((song) => song.id),
    [uniqueSelectedSongs],
  );

  if (songs.length === 0) {
    return (
      <Empty className="border border-dashed border-border py-10">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Music2 />
          </EmptyMedia>
          <EmptyTitle className="text-xs">No tracks found</EmptyTitle>
          <EmptyDescription className="text-[11px]">
            Try adjusting your filter or importing tracks into this library.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  const reorderable = Boolean(onReorder);
  const canDrag = reorderable && !actionsDisabled;
  const leadMdWidth = reorderable ? 60 : 44;
  const timeMdWidth = 64;
  const actionsMdWidth = reorderable ? 112 : 80;
  const titleMdMin = 180;
  const optionalTemplates = activeColumns.map((col) => col.gridTemplate);
  const mdGridTemplate = [
    `${leadMdWidth}px`,
    `minmax(${titleMdMin}px,2fr)`,
    ...optionalTemplates,
    `${timeMdWidth}px`,
    `${actionsMdWidth}px`,
  ].join(' ');
  const mdColumnCount = 4 + activeColumns.length;
  const mdMinWidth =
    leadMdWidth +
    titleMdMin +
    activeColumns.reduce((acc, col) => acc + col.minWidth, 0) +
    timeMdWidth +
    actionsMdWidth +
    (mdColumnCount - 1) * 12 +
    24;

  const gridColsClass = cn(
    reorderable ? 'grid-cols-[56px_1fr_auto_auto]' : 'grid-cols-[40px_1fr_auto_auto]',
    'md:[grid-template-columns:var(--nr-song-cols)]',
  );

  const queueMatchesSongs =
    !shuffle &&
    queue.length === songs.length &&
    queue.every((q, i) => q.id === songs[i]?.id);

  const hasSelection = selectedSongs.length > 0;
  const allSelected = songs.length > 0 && selectedSongs.length === songs.length;
  const someSelected = hasSelection && !allSelected;

  const clearSelection = () => {
    setSelectedIndices(new Set());
    anchorIndexRef.current = null;
  };

  const handleSelectAll = () => {
    const next = new Set<number>();
    for (let i = 0; i < songs.length; i++) next.add(i);
    setSelectedIndices(next);
    anchorIndexRef.current = songs.length > 0 ? 0 : null;
  };

  const handleToggleSelectAll = (checked: boolean) => {
    if (checked) {
      handleSelectAll();
    } else {
      clearSelection();
    }
  };

  const handleSelectRow = (index: number, opts: { shiftKey: boolean }) => {
    setSelectedIndices((prev) => {
      if (opts.shiftKey) {
        const anchor = anchorIndexRef.current ?? index;
        const start = Math.min(anchor, index);
        const end = Math.max(anchor, index);
        const next = new Set(prev);
        for (let i = start; i <= end; i++) {
          if (i >= 0 && i < songs.length) next.add(i);
        }
        anchorIndexRef.current = anchor;
        return next;
      }
      const next = new Set(prev);
      if (next.has(index)) {
        next.delete(index);
      } else {
        next.add(index);
      }
      anchorIndexRef.current = index;
      return next;
    });
  };

  const handleBulkPlayNext = () => {
    if (selectedSongs.length === 0) return;
    playNext(selectedSongs);
    toast.success(
      `Playing ${selectedSongs.length} track${selectedSongs.length === 1 ? '' : 's'} next`,
    );
  };

  const handleBulkAddToQueue = () => {
    if (selectedSongs.length === 0) return;
    addToQueue(selectedSongs);
    toast.success(
      `Added ${selectedSongs.length} track${selectedSongs.length === 1 ? '' : 's'} to queue`,
    );
  };

  const handleBulkFavoriteAll = async () => {
    if (selectedSongs.length === 0 || isBulkFavoriting) return;
    if (!client) {
      toast.error('Not connected to a server');
      return;
    }

    const seen = new Set<string>();
    const unstarredIds: string[] = [];
    for (const song of selectedSongs) {
      if (!song.starred && !seen.has(song.id)) {
        seen.add(song.id);
        unstarredIds.push(song.id);
      }
    }

    if (unstarredIds.length === 0) {
      toast.success('All selected tracks are already in Favorites');
      return;
    }

    const previousById = new Map<string, string | undefined>();
    const nowIso = new Date().toISOString();
    const patchMetadata = usePlayerStore.getState().patchTrackMetadata;
    for (const id of unstarredIds) {
      previousById.set(id, findStoredTrackStarred(id));
      patchMetadata(id, { starred: nowIso });
    }

    setIsBulkFavoriting(true);
    try {
      await client.star({ id: unstarredIds });
      toast.success(
        `Added ${unstarredIds.length} track${unstarredIds.length === 1 ? '' : 's'} to Favorites`,
      );
      for (const key of [['starred'], ['songs'], ['album'], ['playlist'], ['topSongs'], ['search3']] as const) {
        void qc.invalidateQueries({ queryKey: key });
      }
    } catch (err) {
      for (const [id, prevStarred] of previousById.entries()) {
        usePlayerStore.getState().patchTrackMetadata(id, { starred: prevStarred });
      }
      toast.error(err instanceof Error ? err.message : 'Failed to favorite tracks');
    } finally {
      setIsBulkFavoriting(false);
    }
  };

  const renderOptionalCell = (col: SongColumnMeta, song: SubsonicSong) => {
    switch (col.key) {
      case 'album':
        return (
          <div key={col.key} className="hidden min-w-0 md:block">
            {song.album ? (
              song.albumId ? (
                <Link
                  to="/albums/$albumId"
                  params={{ albumId: song.albumId }}
                  className="block truncate text-xs text-muted-foreground hover:text-foreground hover:underline"
                  onClick={(e) => e.stopPropagation()}
                >
                  {song.album}
                </Link>
              ) : (
                <span className="block truncate text-xs text-muted-foreground">{song.album}</span>
              )
            ) : null}
          </div>
        );
      case 'albumArtist': {
        const value = song.displayAlbumArtist ?? song.albumArtists?.[0]?.name ?? '—';
        return (
          <div key={col.key} className="hidden min-w-0 md:block">
            <span className="block truncate text-xs text-muted-foreground">{value}</span>
          </div>
        );
      }
      case 'format':
        return (
          <div key={col.key} className="hidden min-w-0 md:block">
            <Badge
              variant="outline"
              className="max-w-full truncate font-mono text-[10px] text-muted-foreground"
            >
              {formatAudioSpecs(song)}
            </Badge>
          </div>
        );
      case 'rating':
        return (
          <div key={col.key} className="hidden md:block">
            <StarRating
              value={song.userRating ?? 0}
              onChange={(rating) => setRating.mutate({ id: song.id, rating })}
            />
          </div>
        );
      case 'bpm':
        return (
          <div
            key={col.key}
            className="hidden text-right font-mono text-xs tabular-nums text-muted-foreground md:block"
          >
            {song.bpm ? song.bpm : '—'}
          </div>
        );
      case 'year':
        return (
          <div
            key={col.key}
            className="hidden text-right font-mono text-xs tabular-nums text-muted-foreground md:block"
          >
            {song.year ? song.year : '—'}
          </div>
        );
      case 'genre': {
        const value = song.genre ?? song.genres?.[0]?.name ?? '—';
        return (
          <div key={col.key} className="hidden min-w-0 md:block">
            <span className="block truncate text-xs text-muted-foreground">{value}</span>
          </div>
        );
      }
      case 'playCount':
        return (
          <div
            key={col.key}
            className="hidden text-right font-mono text-xs tabular-nums text-muted-foreground md:block"
          >
            {song.playCount !== undefined ? song.playCount : 0}
          </div>
        );
      case 'dateAdded':
        return (
          <div
            key={col.key}
            className="hidden truncate text-right font-mono text-[11px] tabular-nums text-muted-foreground md:block"
          >
            {formatShortDate((song as SongWithCreated).created)}
          </div>
        );
    }
  };

  return (
    <div className="rounded-lg border border-border bg-card/40">
      {hasSelection && (
        <BulkActionBar
          selectedCount={selectedSongs.length}
          totalCount={songs.length}
          allSelected={allSelected}
          isFavoriting={isBulkFavoriting}
          onSelectAll={handleSelectAll}
          onPlayNext={handleBulkPlayNext}
          onAddToQueue={handleBulkAddToQueue}
          onAddToPlaylist={() => setPlaylistDialogOpen(true)}
          onFavoriteAll={handleBulkFavoriteAll}
          onEditTags={(allowed) => {
            if (allowed) setEditTagsOpen(true);
          }}
          onClear={clearSelection}
        />
      )}

      <div className={cn('overflow-x-auto rounded-b-lg', !hasSelection && 'rounded-t-lg')}>
        <div
          className="w-full md:[min-width:var(--nr-song-min-w)]"
          style={
            {
              '--nr-song-cols': mdGridTemplate,
              '--nr-song-min-w': `${mdMinWidth}px`,
            } as React.CSSProperties
          }
        >
          <div
            className={cn(
              'grid items-center gap-3 border-b border-border bg-muted/50 px-3 py-2 text-[11px] font-medium uppercase tracking-wider text-muted-foreground',
              gridColsClass,
            )}
          >
            <span className="text-center">#</span>
            <span className="flex min-w-0 items-center gap-2">
              <span className={cn('hidden shrink-0 items-center md:flex', hasSelection && 'flex')}>
                <Checkbox
                  checked={allSelected ? true : someSelected ? 'indeterminate' : false}
                  onCheckedChange={(checked) => handleToggleSelectAll(Boolean(checked))}
                  aria-label="Select all tracks"
                  className={cn(
                    'size-3.5 transition-opacity',
                    hasSelection
                      ? 'opacity-100'
                      : 'opacity-40 hover:opacity-100 focus-visible:opacity-100',
                  )}
                />
              </span>
              <span>Title</span>
            </span>
            {activeColumns.map((col) => (
              <span key={col.key} className={cn('hidden truncate md:block', col.headerClassName)}>
                {col.label}
              </span>
            ))}
            <span className="text-right">Time</span>
            <span className="flex items-center justify-end gap-1">
              <span>Actions</span>
              <Popover open={columnsPopoverOpen} onOpenChange={setColumnsPopoverOpen}>
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="h-5 w-5 text-muted-foreground hover:text-foreground"
                    title="Columns & density"
                    aria-label="Columns and density"
                    onClick={(e) => e.stopPropagation()}
                    onDoubleClick={(e) => e.stopPropagation()}
                  >
                    <SlidersHorizontal className="h-3 w-3" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent
                  align="end"
                  className="w-60 gap-3 p-3 normal-case tracking-normal"
                  onClick={(e) => e.stopPropagation()}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  <div className="space-y-1.5">
                    <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                      Density
                    </p>
                    <div
                      role="group"
                      aria-label="Row density"
                      className="grid grid-cols-3 gap-0.5 rounded-md bg-muted p-0.5"
                    >
                      {DENSITY_OPTIONS.map((opt) => {
                        const active = tableDensity === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            aria-pressed={active}
                            title={`${opt.label} (${DENSITY_ROW_HEIGHT[opt.value]}px)`}
                            onClick={() => setTableDensity(opt.value)}
                            className={cn(
                              'rounded-[5px] px-1.5 py-1 text-[11px] font-medium transition-colors cursor-pointer',
                              active
                                ? 'bg-background text-foreground shadow-xs ring-1 ring-border/70'
                                : 'text-muted-foreground hover:text-foreground',
                            )}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <Separator />

                  <div className="space-y-1.5">
                    <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                      Columns
                    </p>
                    <div className="space-y-1">
                      {SONG_COLUMN_META.map((col) => {
                        const isChecked = visibleSongColumns.includes(col.key);
                        const hiddenInView = col.key === 'album' && !showAlbum;
                        const checkboxId = `${tableId}-col-${col.key}`;
                        return (
                          <label
                            key={col.key}
                            htmlFor={checkboxId}
                            className={cn(
                              'flex items-center justify-between gap-2 rounded-md px-1.5 py-1 text-xs transition-colors hover:bg-accent/60 cursor-pointer',
                              hiddenInView && 'opacity-55',
                            )}
                          >
                            <span className="flex items-center gap-2 text-foreground">
                              <Checkbox
                                id={checkboxId}
                                checked={isChecked}
                                onCheckedChange={() => toggleSongColumn(col.key)}
                                className="size-3.5"
                              />
                              <span>{col.label}</span>
                            </span>
                            {hiddenInView && (
                              <span className="text-[10px] text-muted-foreground">Album view</span>
                            )}
                          </label>
                        );
                      })}
                    </div>
                  </div>
                </PopoverContent>
              </Popover>
            </span>
          </div>

          <div ref={parentRef} style={{ maxHeight }} className="overflow-y-auto">
            <div
              style={{
                height: `${rowVirtualizer.getTotalSize()}px`,
                width: '100%',
                position: 'relative',
              }}
            >
              {rowVirtualizer.getVirtualItems().map((virtualRow) => {
                const index = virtualRow.index;
                const song = songs[index];
                const isCurrent = queueMatchesSongs
                  ? currentIndex === index
                  : currentTrack?.id === song.id;
                const isSelected = selectedIndices.has(index);
                const isDragging = dragIndex === index;
                const isDropAbove = dropTarget?.index === index && dropTarget.position === 'above';
                const isDropBelow = dropTarget?.index === index && dropTarget.position === 'below';

                const playlistActions: TrackPlaylistActions | undefined = onReorder
                  ? {
                      canMoveUp: !actionsDisabled && index > 0,
                      canMoveDown: !actionsDisabled && index < songs.length - 1,
                      canRemove: !actionsDisabled,
                      disabled: actionsDisabled,
                      onMoveUp: () => onReorder(index, index - 1),
                      onMoveDown: () => onReorder(index, index + 1),
                      onMoveToTop: () => onReorder(index, 0),
                      onMoveToBottom: () => onReorder(index, songs.length - 1),
                      onRemove: onRemoveAtIndex ? () => onRemoveAtIndex(index) : undefined,
                    }
                  : undefined;

                return (
                  <TrackContextMenu
                    key={`${song.id}-${index}`}
                    song={song}
                    onPlayNow={() => playTracks(songs, index)}
                    playlistActions={playlistActions}
                  >
                    <div
                      data-selected={isSelected ? 'true' : undefined}
                      style={{
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        width: '100%',
                        height: `${virtualRow.size}px`,
                        transform: `translateY(${virtualRow.start}px)`,
                      }}
                      draggable={canDrag}
                      onDragStart={
                        canDrag
                          ? (e) => {
                              setDragIndex(index);
                              e.dataTransfer.effectAllowed = 'move';
                              e.dataTransfer.setData('text/plain', String(index));
                            }
                          : undefined
                      }
                      onDragOver={
                        canDrag
                          ? (e) => {
                              if (dragIndex === null) return;
                              e.preventDefault();
                              e.dataTransfer.dropEffect = 'move';
                              const rect = e.currentTarget.getBoundingClientRect();
                              const position =
                                e.clientY - rect.top > rect.height / 2 ? 'below' : 'above';
                              if (
                                dropTarget?.index !== index ||
                                dropTarget.position !== position
                              ) {
                                setDropTarget({ index, position });
                              }
                            }
                          : undefined
                      }
                      onDragLeave={
                        canDrag
                          ? (e) => {
                              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                                setDropTarget((prev) => (prev?.index === index ? null : prev));
                              }
                            }
                          : undefined
                      }
                      onDrop={
                        canDrag
                          ? (e) => {
                              e.preventDefault();
                              const raw = e.dataTransfer.getData('text/plain').trim();
                              let parsedFrom: number | null = null;
                              if (raw !== '') {
                                const parsed = Number(raw);
                                if (
                                  Number.isInteger(parsed) &&
                                  parsed >= 0 &&
                                  parsed < songs.length
                                ) {
                                  parsedFrom = parsed;
                                }
                              }
                              const from = dragIndex ?? parsedFrom;
                              if (from !== null && from >= 0 && from < songs.length && onReorder) {
                                const rect = e.currentTarget.getBoundingClientRect();
                                const position =
                                  e.clientY - rect.top > rect.height / 2 ? 'below' : 'above';
                                let target = position === 'below' ? index + 1 : index;
                                if (from < target) target -= 1;
                                if (target !== from) {
                                  onReorder(from, target);
                                }
                              }
                              setDragIndex(null);
                              setDropTarget(null);
                            }
                          : undefined
                      }
                      onDragEnd={
                        canDrag
                          ? () => {
                              setDragIndex(null);
                              setDropTarget(null);
                            }
                          : undefined
                      }
                      onMouseDown={(e) => {
                        if (
                          (e.shiftKey || e.ctrlKey || e.metaKey) &&
                          !(e.target instanceof Element && e.target.closest('button, a, input'))
                        ) {
                          e.preventDefault();
                        }
                      }}
                      onClick={(e) => {
                        if (e.target instanceof Element && e.target.closest('button, a, input')) {
                          return;
                        }
                        if (e.shiftKey) {
                          e.preventDefault();
                          handleSelectRow(index, { shiftKey: true });
                        } else if (e.ctrlKey || e.metaKey) {
                          e.preventDefault();
                          handleSelectRow(index, { shiftKey: false });
                        }
                      }}
                      onDoubleClick={(e) => {
                        if (e.shiftKey || e.ctrlKey || e.metaKey) return;
                        playTracks(songs, index);
                      }}
                      className={cn(
                        'group grid items-center gap-3 border-b border-border/40 px-3 text-sm transition-colors hover:bg-accent/50',
                        gridColsClass,
                        isCurrent && 'bg-accent/70',
                        isSelected && !isCurrent && 'bg-brand/10 hover:bg-brand/15',
                        isSelected && isCurrent && 'ring-1 ring-inset ring-brand/50',
                        isDragging && 'opacity-50',
                        isDropAbove && 'border-t-2 border-t-brand',
                        isDropBelow && 'border-b-2 border-b-brand',
                      )}
                    >
                      <div className="flex items-center justify-center gap-1">
                        {reorderable && (
                          <GripVertical
                            className={cn(
                              'h-3.5 w-3.5 shrink-0 text-muted-foreground/60 transition-colors',
                              actionsDisabled
                                ? 'opacity-30 cursor-not-allowed'
                                : 'group-hover:text-muted-foreground cursor-grab active:cursor-grabbing',
                            )}
                            aria-hidden="true"
                          />
                        )}
                        <button
                          type="button"
                          onClick={() => (isCurrent ? togglePlay() : playTracks(songs, index))}
                          onDoubleClick={(e) => e.stopPropagation()}
                          className="flex h-7 w-7 items-center justify-center rounded text-xs font-mono tabular-nums text-muted-foreground hover:text-foreground cursor-pointer"
                        >
                          {isCurrent && isPlaying ? (
                            <Pause className="h-3.5 w-3.5 text-brand" />
                          ) : (
                            <>
                              <span
                                className={cn(
                                  'group-hover:hidden',
                                  isCurrent && 'text-brand font-semibold',
                                )}
                              >
                                {useRowIndex ? index + 1 : (song.track ?? index + 1)}
                              </span>
                              <Play className="hidden h-3.5 w-3.5 fill-current text-foreground group-hover:block" />
                            </>
                          )}
                        </button>
                      </div>

                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className={cn(
                            'hidden shrink-0 items-center md:flex',
                            hasSelection && 'flex',
                          )}
                        >
                          <Checkbox
                            checked={isSelected}
                            onClick={(e) => {
                              e.stopPropagation();
                              shiftPressedRef.current = e.shiftKey;
                            }}
                            onDoubleClick={(e) => e.stopPropagation()}
                            onCheckedChange={() => {
                              const shiftKey = shiftPressedRef.current;
                              shiftPressedRef.current = false;
                              handleSelectRow(index, { shiftKey });
                            }}
                            aria-label={`Select ${song.title}`}
                            className={cn(
                              'size-3.5 transition-opacity',
                              hasSelection || isSelected
                                ? 'opacity-100'
                                : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
                            )}
                          />
                        </span>
                        {showArtwork && (
                          <Artwork
                            coverArtId={song.coverArt ?? song.albumId}
                            alt={song.title}
                            size={80}
                            className={cn(DENSITY_ARTWORK_CLASS[tableDensity], 'shrink-0 rounded')}
                          />
                        )}
                        <div className="min-w-0">
                          <p
                            className={cn(
                              'truncate text-xs font-medium leading-tight',
                              isCurrent ? 'text-brand' : 'text-foreground',
                            )}
                          >
                            {song.title}
                          </p>
                          <p className="truncate text-[11px] leading-tight text-muted-foreground">
                            {song.artistId ? (
                              <Link
                                to="/artists/$artistId"
                                params={{ artistId: song.artistId }}
                                className="hover:underline"
                                onClick={(e) => e.stopPropagation()}
                              >
                                {song.displayArtist ?? song.artist ?? 'Unknown Artist'}
                              </Link>
                            ) : (
                              (song.displayArtist ?? song.artist ?? 'Unknown Artist')
                            )}
                          </p>
                        </div>
                      </div>

                      {activeColumns.map((col) => renderOptionalCell(col, song))}

                      <div className="text-right font-mono text-xs tabular-nums text-muted-foreground">
                        {formatDuration(song.duration)}
                      </div>

                      <div className="flex items-center justify-end gap-0.5">
                        {onReorder && (
                          <>
                            <button
                              type="button"
                              disabled={actionsDisabled || index === 0}
                              onClick={(e) => {
                                e.stopPropagation();
                                onReorder(index, index - 1);
                              }}
                              onDoubleClick={(e) => e.stopPropagation()}
                              className="p-1 text-muted-foreground transition-colors hover:text-foreground disabled:pointer-events-none disabled:opacity-30 cursor-pointer"
                              title="Move up"
                              aria-label={`Move ${song.title} up`}
                            >
                              <ArrowUp className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={actionsDisabled || index === songs.length - 1}
                              onClick={(e) => {
                                e.stopPropagation();
                                onReorder(index, index + 1);
                              }}
                              onDoubleClick={(e) => e.stopPropagation()}
                              className="p-1 text-muted-foreground transition-colors hover:text-foreground disabled:pointer-events-none disabled:opacity-30 cursor-pointer"
                              title="Move down"
                              aria-label={`Move ${song.title} down`}
                            >
                              <ArrowDown className="h-3.5 w-3.5" />
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleStar.mutate({
                              id: song.id,
                              currentlyStarred: Boolean(song.starred),
                            });
                          }}
                          onDoubleClick={(e) => e.stopPropagation()}
                          className="p-1 text-muted-foreground transition-colors hover:text-foreground cursor-pointer"
                          title={song.starred ? 'Remove from Favorites' : 'Add to Favorites'}
                        >
                          <Heart
                            className={cn(
                              'h-3.5 w-3.5',
                              song.starred && 'fill-rose-500 text-rose-500',
                            )}
                          />
                        </button>
                        {onRemoveAtIndex && (
                          <button
                            type="button"
                            disabled={actionsDisabled}
                            onClick={(e) => {
                              e.stopPropagation();
                              onRemoveAtIndex(index);
                            }}
                            onDoubleClick={(e) => e.stopPropagation()}
                            className="p-1 text-muted-foreground transition-colors hover:text-danger disabled:pointer-events-none disabled:opacity-30 cursor-pointer"
                            title="Remove from playlist"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  </TrackContextMenu>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {playlistDialogOpen && uniqueSelectedSongIds.length > 0 && (
        <AddToPlaylistDialog
          open={playlistDialogOpen}
          onOpenChange={setPlaylistDialogOpen}
          songIds={uniqueSelectedSongIds}
          titleLabel={`${uniqueSelectedSongIds.length} selected track${uniqueSelectedSongIds.length === 1 ? '' : 's'}`}
        />
      )}

      {editTagsOpen && uniqueSelectedSongs.length > 0 && (
        <EditMetadataDialog
          open={editTagsOpen}
          onOpenChange={setEditTagsOpen}
          songs={uniqueSelectedSongs}
        />
      )}
    </div>
  );
}
