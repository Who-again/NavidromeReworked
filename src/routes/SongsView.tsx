import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { Search, Shuffle } from 'lucide-react';
import { useGenresQuery, useSongsQuery } from '@/lib/subsonic/queries';
import { usePlayerStore } from '@/stores/playerStore';
import { VirtualizedSongTable } from '@/components/shared/VirtualizedSongTable';
import { Button } from '@/components/ui/button';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';

export function SongsView() {
  const search = useSearch({ strict: false }) as { genre?: string };
  const navigate = useNavigate();
  const [genre, setGenre] = useState(search.genre ?? 'all');
  const [filter, setFilter] = useState('');

  useEffect(() => {
    setGenre(search.genre ?? 'all');
  }, [search.genre]);

  const handleGenreChange = (next: string) => {
    setGenre(next);
    void navigate({
      to: '/songs',
      search: next === 'all' ? {} : { genre: next },
      replace: true,
    });
  };

  const { data: genres = [] } = useGenresQuery();
  const { data: songs = [], isLoading } = useSongsQuery(genre === 'all' ? undefined : genre);
  const playTracks = usePlayerStore((s) => s.playTracks);

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return songs;
    return songs.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        (s.artist ?? '').toLowerCase().includes(q) ||
        (s.album ?? '').toLowerCase().includes(q),
    );
  }, [songs, filter]);

  const handleShuffleAll = () => {
    if (filtered.length === 0) return;
    const shuffled = filtered.slice().sort(() => Math.random() - 0.5);
    playTracks(shuffled, 0);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Songs</h1>
          <p className="font-mono text-xs text-muted-foreground">{filtered.length} tracks loaded</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <InputGroup className="h-8 w-56">
            <InputGroupAddon align="inline-start">
              <Search className="size-3.5" />
            </InputGroupAddon>
            <InputGroupInput
              id="songs-filter"
              name="songsFilter"
              aria-label="Filter songs"
              placeholder="Filter title, artist, album..."
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              className="text-xs"
            />
          </InputGroup>
          <Select value={genre} onValueChange={handleGenreChange}>
            <SelectTrigger className="h-8 w-44 text-xs">
              <SelectValue placeholder="All Genres" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Genres</SelectItem>
              {genres.map((g) => (
                <SelectItem key={g.value} value={g.value}>
                  {g.value} ({g.songCount})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button size="sm" className="h-8" onClick={handleShuffleAll} disabled={filtered.length === 0}>
            <Shuffle className="h-3.5 w-3.5" /> Shuffle
          </Button>
        </div>
      </div>

      {isLoading ? (
        <Skeleton className="h-96 w-full rounded-lg" />
      ) : (
        <VirtualizedSongTable songs={filtered} />
      )}
    </div>
  );
}
