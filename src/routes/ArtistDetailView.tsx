import { Link, useParams } from '@tanstack/react-router';
import { Heart, Play, Radio, User } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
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
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

export function ArtistDetailView() {
  const { artistId } = useParams({ strict: false }) as { artistId: string };
  const client = useAuthStore((s) => s.getClient());
  const playTracks = usePlayerStore((s) => s.playTracks);
  const toggleStar = useToggleStarMutation();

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
    return <div className="text-sm text-muted-foreground">Artist not found.</div>;
  }

  const albums = artist.album ?? [];

  const handleArtistRadio = async () => {
    if (!client || topSongs.length === 0) return;
    const similar = await client.getSimilarSongs2(topSongs[0].id, 30);
    playTracks([...topSongs, ...similar], 0);
    toast.success(`Playing ${artist.name} Radio`);
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-col gap-5 rounded-xl border border-border bg-card/60 p-6 sm:flex-row sm:items-center">
        {info?.largeImageUrl ? (
          <img
            src={info.largeImageUrl}
            alt={artist.name}
            className="h-28 w-28 shrink-0 rounded-full border border-border object-cover"
          />
        ) : (
          <div className="flex h-28 w-28 shrink-0 items-center justify-center rounded-full border border-border bg-zinc-900">
            <User className="h-10 w-10 text-zinc-500" />
          </div>
        )}

        <div className="min-w-0 flex-1 space-y-3">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-zinc-50">{artist.name}</h1>
            <p className="font-mono text-xs text-muted-foreground">
              {albums.length} {albums.length === 1 ? 'album' : 'albums'}
            </p>
          </div>
          {info?.biography && (
            <p
              className="line-clamp-3 max-w-3xl text-xs leading-relaxed text-zinc-400"
              dangerouslySetInnerHTML={{ __html: info.biography.replace(/<a\b[^>]*>.*?<\/a>/gi, '') }}
            />
          )}
          <div className="flex flex-wrap gap-2">
            {topSongs.length > 0 && (
              <>
                <Button size="sm" onClick={() => playTracks(topSongs, 0)}>
                  <Play className="h-3.5 w-3.5 fill-current" /> Play Top Tracks
                </Button>
                <Button size="sm" variant="outline" onClick={handleArtistRadio}>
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
                className="rounded-full border border-border bg-card px-3 py-1.5 text-xs text-zinc-300 hover:border-zinc-600 hover:text-white"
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
