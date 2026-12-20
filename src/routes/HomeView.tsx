import { useMemo } from 'react';
import { Link } from '@tanstack/react-router';
import {
  ArrowRight,
  BarChart3,
  Clock,
  Disc3,
  DownloadCloud,
  ListMusic,
  Music2,
  Shuffle,
  Sliders,
  Tags,
  Users,
} from 'lucide-react';
import { toast } from 'sonner';
import { useListeningStatsQuery } from '@/lib/api/features';
import {
  useAlbumsQuery,
  useArtistsQuery,
  useGenresQuery,
  usePlaylistsQuery,
  useScanStatusQuery,
  useStartScanMutation,
} from '@/lib/subsonic/queries';
import { useModuleContext } from '@/lib/modules/useModuleContext';
import { formatDuration } from '@/lib/utils';
import { useAuthStore } from '@/stores/authStore';
import { usePlayerStore } from '@/stores/playerStore';
import { useSettingsStore, type HomeShelfId } from '@/stores/settingsStore';
import { AlbumCard } from '@/components/shared/AlbumCard';
import { Artwork } from '@/components/shared/Artwork';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';
import { GradientBackground } from '@/components/ui/gradient-background';
import { Skeleton } from '@/components/ui/skeleton';
import type { AlbumListType, SubsonicAlbum } from '@/lib/subsonic/types';

function AlbumShelf({
  title,
  subtitle,
  albums,
  loading,
  viewAllSort,
}: {
  title: string;
  subtitle?: string;
  albums: SubsonicAlbum[];
  loading: boolean;
  viewAllSort?: AlbumListType;
}) {
  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold tracking-tight text-foreground">{title}</h3>
          {subtitle && <p className="text-[11px] text-muted-foreground">{subtitle}</p>}
        </div>
        {viewAllSort && (
          <Link
            to="/albums"
            search={{ sort: viewAllSort }}
            className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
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

function RecentShelf() {
  const recent = useAlbumsQuery({ type: 'recent', size: 12 });
  return (
    <AlbumShelf
      title="Recently Played"
      albums={recent.data ?? []}
      loading={recent.isLoading}
      viewAllSort="recent"
    />
  );
}

function NewestShelf() {
  const newest = useAlbumsQuery({ type: 'newest', size: 12 });
  return (
    <AlbumShelf
      title="Recently Added"
      albums={newest.data ?? []}
      loading={newest.isLoading}
      viewAllSort="newest"
    />
  );
}

function RandomShelf() {
  const random = useAlbumsQuery({ type: 'random', size: 12 });
  return (
    <AlbumShelf
      title="Random Picks"
      albums={random.data ?? []}
      loading={random.isLoading}
      viewAllSort="random"
    />
  );
}

function ForgottenShelf() {
  const candidates = useAlbumsQuery({ type: 'random', size: 24 });
  const forgotten = useMemo(() => {
    const items = candidates.data ?? [];
    return items.slice().sort((a, b) => {
      const playsA = a.playCount ?? 0;
      const playsB = b.playCount ?? 0;
      if (playsA !== playsB) return playsA - playsB;
      const createdA = a.created ? Date.parse(a.created) : Number.MAX_SAFE_INTEGER;
      const createdB = b.created ? Date.parse(b.created) : Number.MAX_SAFE_INTEGER;
      if (Number.isFinite(createdA) && Number.isFinite(createdB) && createdA !== createdB) {
        return createdA - createdB;
      }
      return (a.year ?? 9999) - (b.year ?? 9999);
    });
  }, [candidates.data]);

  return (
    <AlbumShelf
      title="Forgotten Gems"
      subtitle="Unplayed or rarely revisited albums from your catalog"
      albums={forgotten}
      loading={candidates.isLoading}
      viewAllSort="random"
    />
  );
}

function PinnedPlaylistsShelf() {
  const playlistsQuery = usePlaylistsQuery();
  const playlists = playlistsQuery.data ?? [];

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold tracking-tight text-foreground">Pinned Playlists</h3>
          <p className="text-[11px] text-muted-foreground">Jump straight into your saved mixes</p>
        </div>
        <Link
          to="/playlists"
          className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          View all <ArrowRight className="h-3 w-3" />
        </Link>
      </div>

      {playlistsQuery.isLoading ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-16 w-full rounded-lg" />
          ))}
        </div>
      ) : playlists.length === 0 ? (
        <Empty className="border border-dashed border-border py-6">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <ListMusic />
            </EmptyMedia>
            <EmptyTitle className="text-xs">No playlists created yet</EmptyTitle>
            <EmptyDescription className="text-[11px]">
              Create a playlist from the sidebar to pin quick access here.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {playlists.slice(0, 6).map((pl) => (
            <Link
              key={pl.id}
              to="/playlists/$playlistId"
              params={{ playlistId: pl.id }}
              className="group flex items-center gap-3 rounded-lg border border-border bg-card/50 p-3 transition-colors hover:border-ring/60 hover:bg-card"
            >
              {pl.coverArt ? (
                <Artwork
                  coverArtId={pl.coverArt}
                  alt={pl.name}
                  size={120}
                  className="size-11 shrink-0 rounded-md"
                />
              ) : (
                <div className="flex size-11 shrink-0 items-center justify-center rounded-md border border-border bg-secondary text-muted-foreground group-hover:text-brand">
                  <ListMusic className="size-4" />
                </div>
              )}
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-foreground">{pl.name}</p>
                <p className="font-mono text-[11px] tabular-nums text-muted-foreground">
                  {pl.songCount} {pl.songCount === 1 ? 'track' : 'tracks'}
                  {pl.duration > 0 ? ` · ${formatDuration(pl.duration)}` : ''}
                </p>
              </div>
              <ArrowRight className="size-3.5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-foreground" />
            </Link>
          ))}
        </div>
      )}
    </section>
  );
}

function QuickStatsShelf() {
  const { ctx: moduleCtx } = useModuleContext();
  const scanStatus = useScanStatusQuery();
  const artists = useArtistsQuery();
  const genres = useGenresQuery();
  const playlists = usePlaylistsQuery();
  const listeningStats = useListeningStatsQuery('30d', moduleCtx.isNativeApi);

  const trackCount = scanStatus.data?.count ?? listeningStats.data?.uniqueSongs;
  const artistCount = artists.data?.length;
  const genreCount = genres.data?.length;
  const playlistCount = playlists.data?.length;

  const tiles = [
    {
      label: 'Tracks',
      value: trackCount !== undefined ? trackCount.toLocaleString() : '—',
      icon: Music2,
    },
    {
      label: 'Artists',
      value: artistCount !== undefined ? artistCount.toLocaleString() : '—',
      icon: Users,
    },
    {
      label: 'Genres',
      value: genreCount !== undefined ? genreCount.toLocaleString() : '—',
      icon: Tags,
    },
    {
      label: 'Playlists',
      value: playlistCount !== undefined ? playlistCount.toLocaleString() : '—',
      icon: ListMusic,
    },
  ];

  const recentPlays = listeningStats.data?.totalPlays;

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-semibold tracking-tight text-foreground">Quick Stats</h3>
          {typeof recentPlays === 'number' && recentPlays > 0 && (
            <Badge variant="outline" className="gap-1 font-mono text-[10px] tabular-nums">
              <Clock className="size-3 text-brand" />
              {recentPlays.toLocaleString()} plays (30d)
            </Badge>
          )}
        </div>
        <Link
          to={'/stats' as '/'}
          className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          <BarChart3 className="h-3 w-3 text-brand" /> View listening stats{' '}
          <ArrowRight className="h-3 w-3" />
        </Link>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {tiles.map((tile) => {
          const Icon = tile.icon;
          return (
            <div
              key={tile.label}
              className="flex items-center justify-between rounded-lg border border-border bg-card/50 px-3.5 py-3"
            >
              <div className="min-w-0">
                <p className="text-[11px] font-medium text-muted-foreground">{tile.label}</p>
                <p className="font-mono text-lg font-semibold tabular-nums text-foreground">
                  {tile.value}
                </p>
              </div>
              <div className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-background/60 text-muted-foreground">
                <Icon className="size-4" />
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function renderShelf(id: HomeShelfId) {
  switch (id) {
    case 'recent':
      return <RecentShelf key="recent" />;
    case 'newest':
      return <NewestShelf key="newest" />;
    case 'forgotten':
      return <ForgottenShelf key="forgotten" />;
    case 'pinnedPlaylists':
      return <PinnedPlaylistsShelf key="pinnedPlaylists" />;
    case 'quickStats':
      return <QuickStatsShelf key="quickStats" />;
    case 'random':
      return <RandomShelf key="random" />;
  }
}

export function HomeView() {
  const client = useAuthStore((s) => s.getClient());
  const playTracks = usePlayerStore((s) => s.playTracks);
  const startScan = useStartScanMutation();
  const { ctx: moduleCtx } = useModuleContext();
  const homeShelves = useSettingsStore((s) => s.homeShelves);
  const canScan = !moduleCtx.isNativeApi || moduleCtx.isAdmin;
  const canImport = moduleCtx.isNativeApi && moduleCtx.enabledPlugins.has('builtin.ytdlp');

  const enabledShelves = useMemo(
    () => homeShelves.filter((shelf) => shelf.enabled),
    [homeShelves],
  );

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
      <GradientBackground className="rounded-xl border border-border shadow-lg">
        <div className="flex flex-col gap-4 p-6 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-1">
            <p className="font-mono text-[11px] font-medium uppercase tracking-wider text-brand">
              Library Overview
            </p>
            <h1 className="text-2xl font-semibold tracking-tight text-foreground">Welcome back</h1>
            <p className="text-xs text-muted-foreground">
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
            {canImport && (
              <Button size="sm" variant="outline" className="bg-background/60 backdrop-blur-sm" asChild>
                <Link to="/importer">
                  <DownloadCloud className="h-3.5 w-3.5" /> Import Music
                </Link>
              </Button>
            )}
            {canScan && (
              <Button
                size="sm"
                variant="ghost"
                className="hover:bg-accent/60"
                onClick={() => startScan.mutate()}
                disabled={startScan.isPending}
              >
                Scan Library
              </Button>
            )}
          </div>
        </div>
      </GradientBackground>

      {enabledShelves.length === 0 ? (
        <Empty className="border border-dashed border-border py-10">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Sliders />
            </EmptyMedia>
            <EmptyTitle className="text-sm">All Home shelves are hidden</EmptyTitle>
            <EmptyDescription className="text-xs">
              Enable or reorder shelves anytime from Appearance &amp; Workspace settings.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button size="sm" variant="outline" asChild>
              <Link to="/settings" search={{ section: 'appearance' }}>
                Customize Home Shelves
              </Link>
            </Button>
          </EmptyContent>
        </Empty>
      ) : (
        enabledShelves.map((shelf) => renderShelf(shelf.id))
      )}
    </div>
  );
}
