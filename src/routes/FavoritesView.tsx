import { Link } from '@tanstack/react-router';
import { Disc3, User, Users } from 'lucide-react';
import { useStarredQuery } from '@/lib/subsonic/queries';
import { AlbumCard } from '@/components/shared/AlbumCard';
import { VirtualizedSongTable } from '@/components/shared/VirtualizedSongTable';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

export function FavoritesView() {
  const { data, isLoading } = useStarredQuery();

  const songs = data?.song ?? [];
  const albums = data?.album ?? [];
  const artists = data?.artist ?? [];

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Favorites</h1>
        <p className="text-xs text-muted-foreground">Starred songs, albums, and artists across your library</p>
      </div>

      {isLoading ? (
        <div className="text-xs text-muted-foreground">Loading favorites...</div>
      ) : (
        <Tabs defaultValue="songs">
          <TabsList>
            <TabsTrigger value="songs">Songs ({songs.length})</TabsTrigger>
            <TabsTrigger value="albums">Albums ({albums.length})</TabsTrigger>
            <TabsTrigger value="artists">Artists ({artists.length})</TabsTrigger>
          </TabsList>

          <TabsContent value="songs">
            <VirtualizedSongTable songs={songs} />
          </TabsContent>

          <TabsContent value="albums">
            {albums.length === 0 ? (
              <Empty className="border border-dashed border-border">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <Disc3 />
                  </EmptyMedia>
                  <EmptyTitle>No starred albums yet</EmptyTitle>
                  <EmptyDescription>Heart an album to pin it to your favorites.</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
                {albums.map((album) => (
                  <AlbumCard key={album.id} album={album} />
                ))}
              </div>
            )}
          </TabsContent>

          <TabsContent value="artists">
            {artists.length === 0 ? (
              <Empty className="border border-dashed border-border">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <Users />
                  </EmptyMedia>
                  <EmptyTitle>No starred artists yet</EmptyTitle>
                  <EmptyDescription>Star an artist from their page to access them quickly here.</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
                {artists.map((artist) => (
                  <Link
                    key={artist.id}
                    to="/artists/$artistId"
                    params={{ artistId: artist.id }}
                    className="flex items-center gap-3 rounded-lg border border-border bg-card/50 p-3 hover:border-zinc-700"
                  >
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-border bg-zinc-900">
                      <User className="h-4 w-4 text-zinc-400" />
                    </div>
                    <span className="truncate text-sm font-medium">{artist.name}</span>
                  </Link>
                ))}
              </div>
            )}
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
}
