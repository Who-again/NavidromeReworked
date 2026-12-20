import { useEffect, useState } from 'react';
import { Link, useParams } from '@tanstack/react-router';
import { Disc3, Heart, ListPlus, Loader2, Pin, Play, Share2, Shuffle } from 'lucide-react';
import { toast } from 'sonner';
import { cn, formatDuration } from '@/lib/utils';
import {
  getPinnedCollections,
  isOfflineCacheSupported,
  pinCollectionOffline,
  unpinCollectionOffline,
} from '@/lib/audio/offlineCache';
import { useAlbumQuery, useToggleStarMutation } from '@/lib/subsonic/queries';
import { useAuthStore } from '@/stores/authStore';
import { usePlayerStore } from '@/stores/playerStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { Artwork } from '@/components/shared/Artwork';
import { VirtualizedSongTable } from '@/components/shared/VirtualizedSongTable';
import { AddToPlaylistDialog } from '@/components/shared/AddToPlaylistDialog';
import { CreateShareDialog } from '@/components/shared/CreateShareDialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Skeleton } from '@/components/ui/skeleton';

export function AlbumDetailView() {
  const { albumId } = useParams({ strict: false }) as { albumId: string };
  const { data: album, isLoading } = useAlbumQuery(albumId);
  const playTracks = usePlayerStore((s) => s.playTracks);
  const offlineCacheBudgetMb = useSettingsStore((s) => s.offlineCacheBudgetMb);
  const toggleStar = useToggleStarMutation();

  const [playlistOpen, setPlaylistOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const collectionId = `album:${albumId}`;
  const offlineSupported = isOfflineCacheSupported();
  const [isPinned, setIsPinned] = useState(() =>
    getPinnedCollections().some((c) => c.id === collectionId),
  );
  const [pinPending, setPinPending] = useState(false);

  useEffect(() => {
    setIsPinned(getPinnedCollections().some((c) => c.id === collectionId));
  }, [collectionId]);

  if (isLoading) {
    return (
      <div className="space-y-6">
        <div className="flex gap-6">
          <Skeleton className="h-48 w-48 rounded-lg" />
          <div className="space-y-3 pt-4">
            <Skeleton className="h-7 w-64" />
            <Skeleton className="h-4 w-40" />
          </div>
        </div>
        <Skeleton className="h-72 w-full" />
      </div>
    );
  }

  if (!album) {
    return (
      <Empty className="border border-dashed border-border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Disc3 />
          </EmptyMedia>
          <EmptyTitle>Album not found</EmptyTitle>
          <EmptyDescription>The requested album could not be loaded.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  const songs = album.song ?? [];
  const handleShuffle = () => {
    if (songs.length === 0) return;
    const copy = songs.slice().sort(() => Math.random() - 0.5);
    playTracks(copy, 0);
  };

  const handleTogglePinOffline = async () => {
    if (pinPending || !offlineSupported) return;
    setPinPending(true);
    try {
      if (isPinned) {
        await unpinCollectionOffline(collectionId);
        setIsPinned(false);
        toast.success('Removed album from offline cache');
        return;
      }
      const client = useAuthStore.getState().getClient();
      if (!client || songs.length === 0) return;
      const result = await pinCollectionOffline(
        collectionId,
        album.name,
        songs,
        client,
        offlineCacheBudgetMb,
      );
      if (result.cachedCount > 0) {
        setIsPinned(true);
        if (result.overBudget) {
          toast.warning(
            `Pinned ${result.cachedCount} of ${songs.length} tracks (offline budget reached)`,
          );
        } else if (result.skippedCount > 0) {
          toast.warning(
            `Pinned ${result.cachedCount} of ${songs.length} tracks (${result.skippedCount} skipped)`,
          );
        } else {
          toast.success(`Pinned ${result.cachedCount} tracks for offline playback`);
        }
      } else {
        setIsPinned(false);
        toast.error(
          result.overBudget
            ? 'Offline cache budget reached — increase budget in Server settings'
            : 'Could not cache tracks for offline playback',
        );
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update offline cache');
    } finally {
      setPinPending(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-6 rounded-xl border border-border bg-card/60 p-6 sm:flex-row sm:items-end">
        <Artwork
          coverArtId={album.coverArt ?? album.id}
          alt={album.name}
          size={500}
          className="h-44 w-44 shrink-0 rounded-lg shadow-xl"
        />

        <div className="min-w-0 flex-1 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline" className="text-[10px] uppercase">
              {album.releaseTypes?.[0] ?? 'Album'}
            </Badge>
            {album.year && <Badge variant="secondary">{album.year}</Badge>}
            {album.genre && <Badge variant="secondary">{album.genre}</Badge>}
          </div>

          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-foreground">{album.name}</h1>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              {album.artistId ? (
                <Link
                  to="/artists/$artistId"
                  params={{ artistId: album.artistId }}
                  className="font-medium text-foreground/90 hover:underline"
                >
                  {album.displayArtist ?? album.artist}
                </Link>
              ) : (
                <span>{album.displayArtist ?? album.artist}</span>
              )}
              <span>·</span>
              <span className="font-mono text-xs">{album.songCount} tracks</span>
              <span>·</span>
              <span className="font-mono text-xs">{formatDuration(album.duration)}</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button size="sm" onClick={() => playTracks(songs, 0)} disabled={songs.length === 0}>
              <Play className="h-3.5 w-3.5 fill-current" /> Play
            </Button>
            <Button size="sm" variant="outline" onClick={handleShuffle} disabled={songs.length === 0}>
              <Shuffle className="h-3.5 w-3.5" /> Shuffle
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => toggleStar.mutate({ albumId: album.id, currentlyStarred: Boolean(album.starred) })}
            >
              <Heart className={cn('h-3.5 w-3.5', album.starred && 'fill-rose-500 text-rose-500')} />
              {album.starred ? 'Favorited' : 'Favorite'}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void handleTogglePinOffline()}
              disabled={!offlineSupported || pinPending || (!isPinned && songs.length === 0)}
              title={
                offlineSupported
                  ? isPinned
                    ? 'Remove album from offline cache'
                    : 'Cache album tracks for offline playback'
                  : 'Offline caching requires HTTPS or localhost'
              }
              className={cn(
                isPinned && 'border-brand/40 text-brand',
                !offlineSupported && 'opacity-55',
              )}
            >
              {pinPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Pin className={cn('h-3.5 w-3.5', isPinned && 'fill-current')} />
              )}
              {isPinned ? 'Pinned Offline' : 'Pin Offline'}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setPlaylistOpen(true)} disabled={songs.length === 0}>
              <ListPlus className="h-3.5 w-3.5" /> Add to Playlist
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setShareOpen(true)}>
              <Share2 className="h-3.5 w-3.5" /> Share
            </Button>
          </div>
        </div>
      </div>

      <VirtualizedSongTable songs={songs} showAlbum={false} showArtwork={false} maxHeight="none" />

      <AddToPlaylistDialog
        open={playlistOpen}
        onOpenChange={setPlaylistOpen}
        songIds={songs.map((s) => s.id)}
        titleLabel={album.name}
      />
      <CreateShareDialog
        open={shareOpen}
        onOpenChange={setShareOpen}
        itemIds={[album.id]}
        defaultDescription={album.name}
      />
    </div>
  );
}
