import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { User } from 'lucide-react';
import { useArtistsQuery } from '@/lib/subsonic/queries';
import { Artwork } from '@/components/shared/Artwork';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';

export function ArtistsView() {
  const { data: artists = [], isLoading } = useArtistsQuery();
  const [filter, setFilter] = useState('');

  const filtered = filter.trim()
    ? artists.filter((a) => a.name.toLowerCase().includes(filter.toLowerCase()))
    : artists;

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Artists</h1>
          <p className="text-xs text-muted-foreground">{artists.length} artists indexed</p>
        </div>
        <Input
          id="artists-filter"
          name="artistsFilter"
          aria-label="Search artists"
          placeholder="Search artists..."
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          className="h-8 w-56 text-xs"
        />
      </div>

      {isLoading ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
          {Array.from({ length: 15 }).map((_, i) => (
            <Skeleton key={i} className="h-16 rounded-lg" />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
          {filtered.map((artist) => {
            const albumCount = artist.albumCount ?? 0;
            return (
              <Link
                key={artist.id}
                to="/artists/$artistId"
                params={{ artistId: artist.id }}
                className="flex items-center gap-3 rounded-lg border border-border bg-card/50 p-3 transition-colors hover:border-zinc-700 hover:bg-card"
              >
                {artist.coverArt ? (
                  <Artwork
                    coverArtId={artist.coverArt}
                    alt={artist.name}
                    size={120}
                    className="h-10 w-10 shrink-0 rounded-full"
                  />
                ) : (
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-border bg-zinc-900">
                    <User className="h-4 w-4 text-zinc-400" />
                  </div>
                )}
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-zinc-100">{artist.name}</p>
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
