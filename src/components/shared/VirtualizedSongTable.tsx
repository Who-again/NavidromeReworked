import { useRef } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Link } from '@tanstack/react-router';
import { Heart, Music2, Pause, Play, Trash2 } from 'lucide-react';
import type { SubsonicSong } from '@/lib/subsonic/types';
import { cn, formatAudioSpecs, formatDuration } from '@/lib/utils';
import { usePlayerStore } from '@/stores/playerStore';
import { useSetRatingMutation, useToggleStarMutation } from '@/lib/subsonic/queries';
import { Artwork } from './Artwork';
import { StarRating } from './StarRating';
import { TrackContextMenu } from './TrackContextMenu';
import { Badge } from '@/components/ui/badge';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';

export function VirtualizedSongTable({
  songs,
  showAlbum = true,
  showArtwork = true,
  onRemoveAtIndex,
  maxHeight = 'calc(100vh - 280px)',
}: {
  songs: SubsonicSong[];
  showAlbum?: boolean;
  showArtwork?: boolean;
  onRemoveAtIndex?: (index: number) => void;
  maxHeight?: string;
}) {
  const parentRef = useRef<HTMLDivElement>(null);
  const { currentTrack, isPlaying, playTracks, togglePlay } = usePlayerStore();
  const toggleStar = useToggleStarMutation();
  const setRating = useSetRatingMutation();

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

  return (
    <div className="overflow-hidden rounded-lg border border-border bg-card/40">
      <div className="grid grid-cols-[40px_1fr_auto] md:grid-cols-[44px_minmax(220px,2fr)_minmax(140px,1.2fr)_130px_100px_68px_60px] items-center gap-3 border-b border-border bg-muted/50 px-3 py-2 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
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
            const isCurrent = currentTrack?.id === song.id;

            return (
              <TrackContextMenu
                key={`${song.id}-${index}`}
                song={song}
                onPlayNow={() => playTracks(songs, index)}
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
                  onDoubleClick={() => playTracks(songs, index)}
                  className={cn(
                    'group grid grid-cols-[40px_1fr_auto] md:grid-cols-[44px_minmax(220px,2fr)_minmax(140px,1.2fr)_130px_100px_68px_60px] items-center gap-3 border-b border-border/40 px-3 text-sm transition-colors hover:bg-accent/50',
                    isCurrent && 'bg-accent/70',
                  )}
                >
                  <button
                    type="button"
                    onClick={() => (isCurrent ? togglePlay() : playTracks(songs, index))}
                    className="flex h-7 w-7 items-center justify-center rounded text-xs font-mono tabular-nums text-muted-foreground hover:text-zinc-100 cursor-pointer mx-auto"
                  >
                    {isCurrent && isPlaying ? (
                      <Pause className="h-3.5 w-3.5 text-brand" />
                    ) : (
                      <>
                        <span className={cn('group-hover:hidden', isCurrent && 'text-brand font-semibold')}>
                          {song.track ?? index + 1}
                        </span>
                        <Play className="hidden h-3.5 w-3.5 fill-current text-zinc-100 group-hover:block" />
                      </>
                    )}
                  </button>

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
                      <p className={cn('truncate text-xs font-medium', isCurrent ? 'text-brand' : 'text-zinc-100')}>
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
                          className="block truncate text-xs text-muted-foreground hover:text-zinc-200 hover:underline"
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
                    <Badge variant="outline" className="font-mono text-[10px] text-zinc-400">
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

                  <div className="flex items-center justify-end gap-1">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleStar.mutate({ id: song.id, currentlyStarred: Boolean(song.starred) });
                      }}
                      className="p-1 text-zinc-500 hover:text-zinc-100 cursor-pointer"
                      title={song.starred ? 'Remove from Favorites' : 'Add to Favorites'}
                    >
                      <Heart className={cn('h-3.5 w-3.5', song.starred && 'fill-rose-500 text-rose-500')} />
                    </button>
                    {onRemoveAtIndex && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onRemoveAtIndex(index);
                        }}
                        className="p-1 text-zinc-500 hover:text-danger cursor-pointer"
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
