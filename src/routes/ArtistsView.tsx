import { useEffect, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { ChevronRight, LayoutGrid, List, Search, User, Users } from 'lucide-react';
import { useArtistsQuery } from '@/lib/subsonic/queries';
import { useSettingsStore } from '@/stores/settingsStore';
import { Artwork } from '@/components/shared/Artwork';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { Skeleton } from '@/components/ui/skeleton';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';

const VISIBLE_ARTISTS_STEP = 60;

export function ArtistsView() {
  const { data: artists = [], isLoading } = useArtistsQuery();
  const artistsViewMode = useSettingsStore((s) => s.artistsViewMode);
  const setArtistsViewMode = useSettingsStore((s) => s.setArtistsViewMode);
  const [filter, setFilter] = useState('');
  const [visibleCount, setVisibleCount] = useState(VISIBLE_ARTISTS_STEP);

  const trimmedFilter = filter.trim().toLowerCase();
  const filtered = trimmedFilter
    ? artists.filter((a) => a.name.toLowerCase().includes(trimmedFilter))
    : artists;

  useEffect(() => {
    setVisibleCount(VISIBLE_ARTISTS_STEP);
  }, [trimmedFilter]);

  const visibleArtists = filtered.slice(0, visibleCount);
  const remainingCount = Math.max(0, filtered.length - visibleCount);

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Artists</h1>
          <p className="text-xs text-muted-foreground">{artists.length} artists indexed</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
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

          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            spacing={0}
            value={artistsViewMode}
            onValueChange={(v) => {
              if (v === 'grid' || v === 'list') setArtistsViewMode(v);
            }}
            aria-label="Artists view mode"
          >
            <ToggleGroupItem
              value="grid"
              aria-label="Grid view"
              title="Grid view"
              className="h-8 px-2.5 data-[state=on]:bg-accent data-[state=on]:text-foreground"
            >
              <LayoutGrid className="size-3.5" />
            </ToggleGroupItem>
            <ToggleGroupItem
              value="list"
              aria-label="List view"
              title="List view"
              className="h-8 px-2.5 data-[state=on]:bg-accent data-[state=on]:text-foreground"
            >
              <List className="size-3.5" />
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
      </div>

      {isLoading ? (
        artistsViewMode === 'list' ? (
          <div className="divide-y divide-border/60 rounded-lg border border-border bg-card/40">
            {Array.from({ length: 12 }).map((_, i) => (
              <div key={i} className="flex items-center gap-3 px-3 py-2">
                <Skeleton className="size-9 shrink-0 rounded-full" />
                <Skeleton className="h-4 flex-1" />
                <Skeleton className="h-3.5 w-16" />
              </div>
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
            {Array.from({ length: 15 }).map((_, i) => (
              <Skeleton key={i} className="h-16 rounded-lg" />
            ))}
          </div>
        )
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
        <div className="space-y-4">
          {artistsViewMode === 'list' ? (
            <div
              data-testid="artists-list-view"
              className="divide-y divide-border/60 rounded-lg border border-border bg-card/40"
            >
              {visibleArtists.map((artist) => {
                const albumCount = artist.albumCount ?? 0;
                return (
                  <Link
                    key={artist.id}
                    to="/artists/$artistId"
                    params={{ artistId: artist.id }}
                    className="group flex items-center gap-3 px-3 py-2 transition-colors hover:bg-accent/40"
                  >
                    {artist.coverArt ? (
                      <Artwork
                        coverArtId={artist.coverArt}
                        alt={artist.name}
                        size={96}
                        className="size-9 shrink-0 rounded-full"
                      />
                    ) : (
                      <Avatar className="size-9 shrink-0 border border-border">
                        <AvatarFallback className="bg-secondary text-muted-foreground">
                          <User className="size-4" />
                        </AvatarFallback>
                      </Avatar>
                    )}
                    <p className="min-w-0 flex-1 truncate text-sm font-medium text-foreground group-hover:text-brand">
                      {artist.name}
                    </p>
                    <p className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
                      {albumCount} {albumCount === 1 ? 'album' : 'albums'}
                    </p>
                    <ChevronRight className="size-3.5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-foreground" />
                  </Link>
                );
              })}
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
              {visibleArtists.map((artist) => {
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
                      <p className="font-mono text-[11px] tabular-nums text-muted-foreground">
                        {albumCount} {albumCount === 1 ? 'album' : 'albums'}
                      </p>
                    </div>
                  </Link>
                );
              })}
            </div>
          )}

          {remainingCount > 0 && (
            <div className="flex items-center justify-center gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setVisibleCount((c) => c + VISIBLE_ARTISTS_STEP)}
              >
                Show More ({Math.min(VISIBLE_ARTISTS_STEP, remainingCount)} more · {remainingCount} remaining)
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setVisibleCount(filtered.length)}
              >
                Show All ({filtered.length})
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
