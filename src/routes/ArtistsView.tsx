import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Search, User, Users } from 'lucide-react';
import { useArtistsQuery } from '@/lib/subsonic/queries';
import { Artwork } from '@/components/shared/Artwork';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { Skeleton } from '@/components/ui/skeleton';

export function ArtistsView() {
  const { data: artists = [], isLoading } = useArtistsQuery();
  const [filter, setFilter] = useState('');

  const trimmedFilter = filter.trim().toLowerCase();
  const filtered = trimmedFilter
    ? artists.filter((a) => a.name.toLowerCase().includes(trimmedFilter))
    : artists;

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Artists</h1>
          <p className="text-xs text-muted-foreground">{artists.length} artists indexed</p>
        </div>
        <InputGroup className="h-8 w-56">
          <InputGroupAddon align="inline-start">
            <Search className="size-3.5" />
          </InputGroupAddon>
          <InputGroupInput
            id="artists-filter"
            name="artistsFilter"
            aria-label="Search artists"
            placeholder="Search artists..."
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            className="text-xs"
          />
        </InputGroup>
      </div>

      {isLoading ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
          {Array.from({ length: 15 }).map((_, i) => (
            <Skeleton key={i} className="h-16 rounded-lg" />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <Empty className="border border-dashed border-border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Users />
            </EmptyMedia>
            <EmptyTitle>No artists found</EmptyTitle>
            <EmptyDescription>Try clearing your filter or scanning your music library.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
          {filtered.map((artist) => {
            const albumCount = artist.albumCount ?? 0;
            return (
              <Link
                key={artist.id}
                to="/artists/$artistId"
                params={{ artistId: artist.id }}
                className="flex items-center gap-3 rounded-lg border border-border bg-card/50 p-3 transition-colors hover:border-ring/60 hover:bg-card"
              >
                {artist.coverArt ? (
                  <Artwork
                    coverArtId={artist.coverArt}
                    alt={artist.name}
                    size={120}
                    className="size-10 shrink-0 rounded-full"
                  />
                ) : (
                  <Avatar className="size-10 shrink-0 border border-border">
                    <AvatarFallback className="bg-secondary text-muted-foreground">
                      <User className="size-4" />
                    </AvatarFallback>
                  </Avatar>
                )}
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-foreground">{artist.name}</p>
                  <p className="font-mono text-[11px] text-muted-foreground">
                    {albumCount} {albumCount === 1 ? 'album' : 'albums'}
                  </p>
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}
