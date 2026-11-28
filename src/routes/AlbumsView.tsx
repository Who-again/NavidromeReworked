import { useState } from 'react';
import type { AlbumListType } from '@/lib/subsonic/types';
import { useAlbumsQuery, useGenresQuery } from '@/lib/subsonic/queries';
import { AlbumCard } from '@/components/shared/AlbumCard';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';

const SORT_OPTIONS: { value: AlbumListType; label: string }[] = [
  { value: 'newest', label: 'Recently Added' },
  { value: 'recent', label: 'Recently Played' },
  { value: 'frequent', label: 'Most Played' },
  { value: 'alphabeticalByName', label: 'Alphabetical (Album)' },
  { value: 'alphabeticalByArtist', label: 'Alphabetical (Artist)' },
  { value: 'starred', label: 'Favorites' },
  { value: 'random', label: 'Random' },
];

export function AlbumsView() {
  const [sortType, setSortType] = useState<AlbumListType>('newest');
  const [genre, setGenre] = useState<string>('all');
  const [page, setPage] = useState(0);
  const [filterText, setFilterText] = useState('');
  const pageSize = 48;

  const { data: genres = [] } = useGenresQuery();
  const { data: albums = [], isLoading } = useAlbumsQuery({
    type: genre !== 'all' ? 'byGenre' : sortType,
    genre: genre !== 'all' ? genre : undefined,
    size: pageSize,
    offset: page * pageSize,
  });

  const filtered = filterText.trim()
    ? albums.filter(
        (a) =>
          a.name.toLowerCase().includes(filterText.toLowerCase()) ||
          (a.artist ?? '').toLowerCase().includes(filterText.toLowerCase()),
      )
    : albums;

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Albums</h1>
          <p className="text-xs text-muted-foreground">Browse and filter your Navidrome album catalog</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Input
            id="albums-filter"
            name="albumsFilter"
            aria-label="Filter visible albums"
            placeholder="Filter visible albums..."
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            className="h-8 w-44 text-xs"
          />

          <Select
            value={genre}
            onValueChange={(v) => {
              setGenre(v);
              setPage(0);
            }}
          >
            <SelectTrigger className="h-8 w-40 text-xs">
              <SelectValue placeholder="All Genres" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Genres</SelectItem>
              {genres.map((g) => (
                <SelectItem key={g.value} value={g.value}>
                  {g.value} ({g.albumCount})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select
            value={sortType}
            disabled={genre !== 'all'}
            onValueChange={(v) => {
              setSortType(v as AlbumListType);
              setPage(0);
            }}
          >
            <SelectTrigger className="h-8 w-44 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SORT_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {isLoading ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
          {Array.from({ length: 18 }).map((_, i) => (
            <div key={i} className="space-y-2 p-2">
              <Skeleton className="aspect-square w-full" />
              <Skeleton className="h-3.5 w-3/4" />
              <Skeleton className="h-3 w-1/2" />
            </div>
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
          {filtered.map((album) => (
            <AlbumCard key={album.id} album={album} />
          ))}
        </div>
      )}

      <div className="flex items-center justify-between border-t border-border pt-4">
        <span className="font-mono text-xs text-muted-foreground">Page {page + 1}</span>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
            Previous
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={albums.length < pageSize}
            onClick={() => setPage((p) => p + 1)}
          >
            Next
          </Button>
        </div>
      </div>
    </div>
  );
}
