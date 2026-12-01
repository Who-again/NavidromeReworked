import { Link } from '@tanstack/react-router';
import { Tags } from 'lucide-react';
import { useGenresQuery } from '@/lib/subsonic/queries';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Skeleton } from '@/components/ui/skeleton';

export function GenresView() {
  const { data: genres = [], isLoading } = useGenresQuery();

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Genres</h1>
        <p className="text-xs text-muted-foreground">Jump directly into songs tagged by genre</p>
      </div>

      {isLoading ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
          {Array.from({ length: 12 }).map((_, i) => (
            <Skeleton key={i} className="h-20 rounded-lg" />
          ))}
        </div>
      ) : genres.length === 0 ? (
        <Empty className="border border-dashed border-border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Tags />
            </EmptyMedia>
            <EmptyTitle>No genres indexed yet</EmptyTitle>
            <EmptyDescription>Genres appear automatically once tracks with genre tags are scanned.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
          {genres.map((g) => (
            <Link
              key={g.value}
              to="/songs"
              search={{ genre: g.value }}
              className="flex flex-col justify-between rounded-lg border border-border bg-card/50 p-4 transition-colors hover:border-ring/60 hover:bg-card"
            >
              <div className="flex items-center justify-between">
                <span className="truncate text-sm font-medium text-foreground">{g.value}</span>
                <Tags className="size-3.5 shrink-0 text-muted-foreground" />
              </div>
              <p className="mt-3 font-mono text-[11px] text-muted-foreground">
                {g.songCount} songs · {g.albumCount} albums
              </p>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
