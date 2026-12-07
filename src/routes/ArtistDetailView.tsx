import { useState } from 'react';
import { Link, useParams } from '@tanstack/react-router';
import { Heart, Play, Radio, User } from 'lucide-react';
import { toast } from 'sonner';
import { cn, stripHtmlToText } from '@/lib/utils';
import {
  useArtistInfoQuery,
  useArtistQuery,
  useToggleStarMutation,
  useTopSongsQuery,
} from '@/lib/subsonic/queries';
import { useAuthStore } from '@/stores/authStore';
import { usePlayerStore } from '@/stores/playerStore';
import { AlbumCard } from '@/components/shared/AlbumCard';
import { VirtualizedSongTable } from '@/components/shared/VirtualizedSongTable';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Skeleton } from '@/components/ui/skeleton';

export function ArtistDetailView() {
  const { artistId } = useParams({ strict: false }) as { artistId: string };
  const client = useAuthStore((s) => s.getClient());
  const playTracks = usePlayerStore((s) => s.playTracks);
  const toggleStar = useToggleStarMutation();
  const [radioLoading, setRadioLoading] = useState(false);

  const { data: artist, isLoading } = useArtistQuery(artistId);
  const { data: info } = useArtistInfoQuery(artistId);
  const { data: topSongs = [] } = useTopSongsQuery(artist?.name);

  if (isLoading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-40 w-full rounded-xl" />
        <Skeleton className="h-64 w-full rounded-xl" />
      </div>
    );
  }

  if (!artist) {
    return (
      <Empty className="border border-dashed border-border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <User />
          </EmptyMedia>
          <EmptyTitle>Artist not found</EmptyTitle>
          <EmptyDescription>The requested artist could not be loaded.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  const albums = artist.album ?? [];
  const bioText = info?.biography ? stripHtmlToText(info.biography) : '';
  const avatarSrc = info?.largeImageUrl ?? client?.getCoverArtUrl?.(artist.coverArt, 600);

  const handleArtistRadio = async () => {
    if (!client || topSongs.length === 0 || radioLoading) return;
    setRadioLoading(true);
    try {
      const similar = await client.getSimilarSongs2(topSongs[0].id, 30);
      const seen = new Set<string>();
      const combined = [...topSongs, ...similar].filter((song) => {
        if (seen.has(song.id)) return false;
        seen.add(song.id);
        return true;
      });
      playTracks(combined, 0);
      toast.success(`Playing ${artist.name} Radio`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to start Artist Radio');
    } finally {
      setRadioLoading(false);
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-col gap-5 rounded-xl border border-border bg-card/60 p-6 sm:flex-row sm:items-center">
        <Avatar className="size-28 shrink-0 border border-border">
          {avatarSrc && <AvatarImage src={avatarSrc} alt={artist.name} className="object-cover" />}
          <AvatarFallback className="bg-secondary text-muted-foreground">
            <User className="size-10" />
          </AvatarFallback>
        </Avatar>

        <div className="min-w-0 flex-1 space-y-3">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-foreground">{artist.name}</h1>
            <p className="font-mono text-xs text-muted-foreground">
              {albums.length} {albums.length === 1 ? 'album' : 'albums'}
            </p>
          </div>
          {bioText && (
            <p className="line-clamp-3 max-w-3xl text-xs leading-relaxed text-muted-foreground">
              {bioText}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {topSongs.length > 0 && (
              <>
                <Button size="sm" onClick={() => playTracks(topSongs, 0)}>
                  <Play className="h-3.5 w-3.5 fill-current" /> Play Top Tracks
                </Button>
                <Button size="sm" variant="outline" onClick={handleArtistRadio} disabled={radioLoading}>
                  <Radio className="h-3.5 w-3.5" /> Artist Radio
                </Button>
              </>
            )}
            <Button
              size="sm"
              variant="outline"
              onClick={() => toggleStar.mutate({ artistId: artist.id, currentlyStarred: Boolean(artist.starred) })}
            >
              <Heart className={cn('h-3.5 w-3.5', artist.starred && 'fill-rose-500 text-rose-500')} />
              {artist.starred ? 'Favorited' : 'Favorite'}
            </Button>
          </div>
        </div>
      </div>

      {topSongs.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-sm font-semibold tracking-tight">Top Tracks</h2>
          <VirtualizedSongTable songs={topSongs.slice(0, 10)} maxHeight="360px" />
        </section>
      )}

      <section className="space-y-3">
        <h2 className="text-sm font-semibold tracking-tight">Discography</h2>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
          {albums.map((album) => (
            <AlbumCard key={album.id} album={album} />
          ))}
        </div>
      </section>

      {info?.similarArtist && info.similarArtist.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-sm font-semibold tracking-tight">Similar Artists</h2>
          <div className="flex flex-wrap gap-2">
            {info.similarArtist.map((sim) => (
              <Link
                key={sim.id}
                to="/artists/$artistId"
                params={{ artistId: sim.id }}
                className="rounded-full border border-border bg-card px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:border-ring hover:text-foreground"
              >
                {sim.name}
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
