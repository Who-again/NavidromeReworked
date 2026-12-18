import { useEffect, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Link } from '@tanstack/react-router';
import { ArrowDown, ArrowUp, GripVertical, Heart, Music2, Pause, Play, Trash2 } from 'lucide-react';
import type { SubsonicSong } from '@/lib/subsonic/types';
import { cn, formatAudioSpecs, formatDuration } from '@/lib/utils';
import { usePlayerStore } from '@/stores/playerStore';
import { useSetRatingMutation, useToggleStarMutation } from '@/lib/subsonic/queries';
import { Artwork } from './Artwork';
import { StarRating } from './StarRating';
import { TrackContextMenu, type TrackPlaylistActions } from './TrackContextMenu';
import { Badge } from '@/components/ui/badge';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';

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
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const queue = usePlayerStore((s) => s.queue);
  const shuffle = usePlayerStore((s) => s.shuffle);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playTracks = usePlayerStore((s) => s.playTracks);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const toggleStar = useToggleStarMutation();
  const setRating = useSetRatingMutation();

  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dropTarget, setDropTarget] = useState<{ index: number; position: 'above' | 'below' } | null>(
    null,
  );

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

  const rowVirtualizer = useVirtualizer({
    count: songs.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 52,
    overscan: 12,
  });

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
  const gridColsClass = reorderable
    ? 'grid-cols-[56px_1fr_auto_auto] md:grid-cols-[60px_minmax(220px,2fr)_minmax(140px,1.2fr)_130px_100px_68px_108px]'
    : 'grid-cols-[40px_1fr_auto_auto] md:grid-cols-[44px_minmax(220px,2fr)_minmax(140px,1.2fr)_130px_100px_68px_60px]';
  const queueMatchesSongs =
    !shuffle &&
    queue.length === songs.length &&
    queue.every((q, i) => q.id === songs[i]?.id);

  return (
    <div className="overflow-hidden rounded-lg border border-border bg-card/40">
      <div
        className={cn(
          'grid items-center gap-3 border-b border-border bg-muted/50 px-3 py-2 text-[11px] font-medium uppercase tracking-wider text-muted-foreground',
          gridColsClass,
        )}
      >
        <span className="text-center">#</span>
        <span>Title</span>
        {showAlbum ? <span className="hidden md:block">Album</span> : <span className="hidden md:block" />}
        <span className="hidden md:block">Format</span>
        <span className="hidden md:block">Rating</span>
        <span className="text-right">Time</span>
        <span className="text-right">Actions</span>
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
                            if (Number.isInteger(parsed) && parsed >= 0 && parsed < songs.length) {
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
                  onDoubleClick={() => playTracks(songs, index)}
                  className={cn(
                    'group grid items-center gap-3 border-b border-border/40 px-3 text-sm transition-colors hover:bg-accent/50',
                    gridColsClass,
                    isCurrent && 'bg-accent/70',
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

                  <div className="flex min-w-0 items-center gap-2.5">
                    {showArtwork && (
                      <Artwork
                        coverArtId={song.coverArt ?? song.albumId}
                        alt={song.title}
                        size={80}
                        className="h-8 w-8 shrink-0 rounded"
                      />
                    )}
                    <div className="min-w-0">
                      <p className={cn('truncate text-xs font-medium', isCurrent ? 'text-brand' : 'text-foreground')}>
                        {song.title}
                      </p>
                      <p className="truncate text-[11px] text-muted-foreground">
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
                          song.displayArtist ?? song.artist ?? 'Unknown Artist'
                        )}
                      </p>
                    </div>
                  </div>

                  <div className="hidden min-w-0 md:block">
                    {showAlbum && song.album ? (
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

                  <div className="hidden md:block">
                    <Badge variant="outline" className="font-mono text-[10px] text-muted-foreground">
                      {formatAudioSpecs(song)}
                    </Badge>
                  </div>

                  <div className="hidden md:block">
                    <StarRating
                      value={song.userRating ?? 0}
                      onChange={(rating) => setRating.mutate({ id: song.id, rating })}
                    />
                  </div>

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
                          className="p-1 text-zinc-500 transition-colors hover:text-zinc-100 disabled:pointer-events-none disabled:opacity-30 cursor-pointer"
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
                          className="p-1 text-zinc-500 transition-colors hover:text-zinc-100 disabled:pointer-events-none disabled:opacity-30 cursor-pointer"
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
                        toggleStar.mutate({ id: song.id, currentlyStarred: Boolean(song.starred) });
                      }}
                      onDoubleClick={(e) => e.stopPropagation()}
                      className="p-1 text-zinc-500 transition-colors hover:text-zinc-100 cursor-pointer"
                      title={song.starred ? 'Remove from Favorites' : 'Add to Favorites'}
                    >
                      <Heart className={cn('h-3.5 w-3.5', song.starred && 'fill-rose-500 text-rose-500')} />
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
                        className="p-1 text-zinc-500 transition-colors hover:text-danger disabled:pointer-events-none disabled:opacity-30 cursor-pointer"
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
  );
}
