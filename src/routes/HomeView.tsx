import { Link } from '@tanstack/react-router';
import { ArrowRight, Disc3, DownloadCloud, Shuffle } from 'lucide-react';
import { toast } from 'sonner';
import { useAlbumsQuery, useStartScanMutation } from '@/lib/subsonic/queries';
import { useAuthStore } from '@/stores/authStore';
import { usePlayerStore } from '@/stores/playerStore';
import { AlbumCard } from '@/components/shared/AlbumCard';
import { Button } from '@/components/ui/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { GradientBackground } from '@/components/ui/gradient-background';
import { Skeleton } from '@/components/ui/skeleton';
import type { AlbumListType, SubsonicAlbum } from '@/lib/subsonic/types';

function AlbumShelf({
  title,
  albums,
  loading,
  viewAllSort,
}: {
  title: string;
  albums: SubsonicAlbum[];
  loading: boolean;
  viewAllSort?: AlbumListType;
}) {
  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold tracking-tight text-zinc-100">{title}</h3>
        {viewAllSort && (
          <Link
            to="/albums"
            search={{ sort: viewAllSort }}
            className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-zinc-100"
          >
            View all <ArrowRight className="h-3 w-3" />
          </Link>
        )}
      </div>

      {loading ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="space-y-2 p-2">
              <Skeleton className="aspect-square w-full rounded-md" />
              <Skeleton className="h-3.5 w-3/4" />
              <Skeleton className="h-3 w-1/2" />
            </div>
          ))}
        </div>
      ) : albums.length === 0 ? (
        <Empty className="border border-dashed border-border py-6">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Disc3 />
            </EmptyMedia>
            <EmptyTitle className="text-xs">No albums in this section yet</EmptyTitle>
            <EmptyDescription className="text-[11px]">
              Scan your library or import tracks to populate this shelf.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
          {albums.slice(0, 6).map((album) => (
            <AlbumCard key={album.id} album={album} />
          ))}
        </div>
      )}
    </section>
  );
}

export function HomeView() {
  const client = useAuthStore((s) => s.getClient());
  const playTracks = usePlayerStore((s) => s.playTracks);
  const startScan = useStartScanMutation();

  const newest = useAlbumsQuery({ type: 'newest', size: 12 });
  const recent = useAlbumsQuery({ type: 'recent', size: 12 });
  const frequent = useAlbumsQuery({ type: 'frequent', size: 12 });
  const random = useAlbumsQuery({ type: 'random', size: 12 });

  const handleShuffleAll = async () => {
    if (!client) return;
    try {
      const songs = await client.getRandomSongs({ size: 50 });
      if (songs.length > 0) playTracks(songs, 0);
    } catch {
      toast.error('Failed to load shuffle mix');
    }
  };

  return (
    <div className="space-y-8">
      <GradientBackground className="rounded-xl border border-zinc-800/80 shadow-lg">
        <div className="flex flex-col gap-4 p-6 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-1">
            <p className="font-mono text-[11px] font-medium uppercase tracking-wider text-brand">
              Library Overview
            </p>
            <h1 className="text-2xl font-semibold tracking-tight text-zinc-50">Welcome back</h1>
            <p className="text-xs text-zinc-300/90">
              Stream lossless or transcoded audio from Navidrome, or import new tracks directly with yt-dlp.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              className="bg-brand text-brand-foreground hover:bg-brand/90 font-semibold"
              onClick={handleShuffleAll}
            >
              <Shuffle className="h-3.5 w-3.5" /> Shuffle Mix
            </Button>
            <Button size="sm" variant="outline" className="bg-zinc-950/60 backdrop-blur-sm" asChild>
              <Link to="/importer">
                <DownloadCloud className="h-3.5 w-3.5" /> Import Music
              </Link>
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="hover:bg-zinc-900/60"
              onClick={() => startScan.mutate()}
              disabled={startScan.isPending}
            >
              Scan Library
            </Button>
          </div>
        </div>
      </GradientBackground>

      <AlbumShelf title="Recently Added" albums={newest.data ?? []} loading={newest.isLoading} viewAllSort="newest" />
      <AlbumShelf title="Recently Played" albums={recent.data ?? []} loading={recent.isLoading} viewAllSort="recent" />
      <AlbumShelf title="Most Played" albums={frequent.data ?? []} loading={frequent.isLoading} viewAllSort="frequent" />
      <AlbumShelf title="Random Picks" albums={random.data ?? []} loading={random.isLoading} viewAllSort="random" />
    </div>
  );
}
