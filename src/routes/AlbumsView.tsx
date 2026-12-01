import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { ChevronLeft, ChevronRight, Disc3, Search, X } from 'lucide-react';
import {
  filterAlbumsAcrossCatalog,
  getPaginationItems,
  type AlbumsSearchParams,
} from '@/lib/subsonic/albumsFilter';
import type { AlbumListType } from '@/lib/subsonic/types';
import {
  useAllAlbumsQuery,
  useGenreAlbumIdsQuery,
  useGenresQuery,
} from '@/lib/subsonic/queries';
import { AlbumCard } from '@/components/shared/AlbumCard';
import { Button } from '@/components/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Input } from '@/components/ui/input';
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group';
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

const PAGE_SIZE = 48;

export function AlbumsView() {
  const search = useSearch({ from: '/albums' });
  const navigate = useNavigate({ from: '/albums' });
  const rootRef = useRef<HTMLDivElement>(null);

  const sortType: AlbumListType = search.sort ?? 'newest';
  const activeGenre = search.genre ?? 'all';
  const filterText = search.q ?? '';

  const { data: genres = [] } = useGenresQuery();
  const { data: allAlbums = [], isLoading: albumsLoading } = useAllAlbumsQuery(sortType);
  const { data: genreAlbumIdsList, isLoading: genreLoading } = useGenreAlbumIdsQuery(
    activeGenre !== 'all' ? activeGenre : undefined,
  );

  const genreAlbumIds = useMemo(
    () => (genreAlbumIdsList ? new Set(genreAlbumIdsList) : null),
    [genreAlbumIdsList],
  );

  const filtered = useMemo(
    () =>
      filterAlbumsAcrossCatalog({
        albums: allAlbums,
        query: filterText,
        genre: activeGenre,
        genreAlbumIds,
      }),
    [allAlbums, filterText, activeGenre, genreAlbumIds],
  );

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(Math.max(search.page ?? 1, 1), totalPages);
  const startIdx = (currentPage - 1) * PAGE_SIZE;
  const pagedAlbums = filtered.slice(startIdx, startIdx + PAGE_SIZE);
  const paginationItems = useMemo(
    () => getPaginationItems(currentPage, totalPages),
    [currentPage, totalPages],
  );

  const [jumpValue, setJumpValue] = useState(String(currentPage));
  const jumpFocusedRef = useRef(false);
  const jumpTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!jumpFocusedRef.current) {
      setJumpValue(String(currentPage));
    }
  }, [currentPage]);

  useEffect(() => {
    return () => {
      if (jumpTimerRef.current) clearTimeout(jumpTimerRef.current);
    };
  }, []);

  const updateSearch = (patch: Partial<AlbumsSearchParams>, resetPage = false, replace = false) => {
    void navigate({
      search: (prev) => {
        const next: AlbumsSearchParams = { ...prev, ...patch };
        if (resetPage) delete next.page;
        if (next.genre === 'all' || !next.genre?.trim()) delete next.genre;
        if (!next.q?.trim()) delete next.q;
        if (!next.page || next.page <= 1) delete next.page;
        return next;
      },
      replace,
    });
  };

  const goToPage = (targetPage: number) => {
    const clamped = Math.min(Math.max(targetPage, 1), totalPages);
    updateSearch({ page: clamped > 1 ? clamped : undefined });
    const scrollViewport = rootRef.current?.closest('[data-radix-scroll-area-viewport]');
    scrollViewport?.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const commitJumpValue = (rawValue: string) => {
    if (jumpTimerRef.current) {
      clearTimeout(jumpTimerRef.current);
      jumpTimerRef.current = null;
    }
    const parsed = Number.parseInt(rawValue.trim(), 10);
    if (!Number.isFinite(parsed)) {
      setJumpValue(String(currentPage));
      return;
    }
    const clamped = Math.min(Math.max(parsed, 1), totalPages);
    setJumpValue(String(clamped));
    if (clamped !== currentPage) {
      goToPage(clamped);
    }
  };

  const handleJumpChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const digitsOnly = e.target.value.replace(/\D+/g, '');
    setJumpValue(digitsOnly);
    if (jumpTimerRef.current) {
      clearTimeout(jumpTimerRef.current);
      jumpTimerRef.current = null;
    }
    if (!digitsOnly) return;
    const parsed = Number.parseInt(digitsOnly, 10);
    if (!Number.isFinite(parsed)) return;
    jumpTimerRef.current = setTimeout(() => {
      jumpTimerRef.current = null;
      const clamped = Math.min(Math.max(parsed, 1), totalPages);
      setJumpValue(String(clamped));
      if (clamped !== currentPage) {
        goToPage(clamped);
      }
    }, 250);
  };

  const handleJumpSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    commitJumpValue(jumpValue);
  };

  const isLoading = albumsLoading || (activeGenre !== 'all' && genreLoading);
  const rangeStart = filtered.length === 0 ? 0 : startIdx + 1;
  const rangeEnd = Math.min(startIdx + PAGE_SIZE, filtered.length);

  return (
    <div ref={rootRef} className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Albums</h1>
          <p className="text-xs text-muted-foreground">Browse and filter your entire Navidrome album catalog</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <InputGroup className="h-8 w-48">
            <InputGroupAddon align="inline-start">
              <Search className="size-3.5" />
            </InputGroupAddon>
            <InputGroupInput
              id="albums-filter"
              name="albumsFilter"
              aria-label="Search all albums"
              placeholder="Search all albums..."
              value={filterText}
              onChange={(e) => updateSearch({ q: e.target.value }, true, true)}
              className="text-xs"
            />
            {filterText && (
              <InputGroupAddon align="inline-end">
                <InputGroupButton
                  size="icon-xs"
                  aria-label="Clear album search"
                  onClick={() => updateSearch({ q: undefined }, true)}
                >
                  <X className="size-3.5" />
                </InputGroupButton>
              </InputGroupAddon>
            )}
          </InputGroup>

          <Select
            value={activeGenre}
            onValueChange={(v) => updateSearch({ genre: v === 'all' ? undefined : v }, true)}
          >
            <SelectTrigger aria-label="Filter by genre" className="h-8 w-44 text-xs">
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
            onValueChange={(v) => updateSearch({ sort: v as AlbumListType }, true)}
          >
            <SelectTrigger aria-label="Sort albums" className="h-8 w-48 text-xs">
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
      ) : pagedAlbums.length === 0 ? (
        <Empty className="border border-dashed border-border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Disc3 />
            </EmptyMedia>
            <EmptyTitle>No albums match your filters</EmptyTitle>
            <EmptyDescription>Try clearing the search query or switching genre.</EmptyDescription>
          </EmptyHeader>
          {(filterText || activeGenre !== 'all') && (
            <EmptyContent>
              <Button
                size="sm"
                variant="outline"
                onClick={() => updateSearch({ q: undefined, genre: undefined }, true)}
              >
                Reset Filters
              </Button>
            </EmptyContent>
          )}
        </Empty>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
          {pagedAlbums.map((album) => (
            <AlbumCard key={album.id} album={album} />
          ))}
        </div>
      )}

      <div className="flex flex-col gap-3 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between">
        <span className="font-mono text-xs tabular-nums text-muted-foreground">
          {filtered.length === 0
            ? '0 albums · Page 1 of 1'
            : `Showing ${rangeStart}–${rangeEnd} of ${filtered.length} albums · Page ${currentPage} of ${totalPages}`}
        </span>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            variant="outline"
            size="sm"
            className="h-8 px-2.5 text-xs"
            disabled={currentPage <= 1}
            onClick={() => goToPage(currentPage - 1)}
          >
            <ChevronLeft className="h-3.5 w-3.5" /> Prev
          </Button>

          {paginationItems.map((item, idx) =>
            item === 'ellipsis' ? (
              <span
                key={`ellipsis-${idx}`}
                className="px-1.5 font-mono text-xs text-zinc-500 select-none"
                aria-hidden="true"
              >
                …
              </span>
            ) : (
              <Button
                key={item}
                variant={item === currentPage ? 'default' : 'outline'}
                size="sm"
                aria-label={`Page ${item}`}
                aria-current={item === currentPage ? 'page' : undefined}
                onClick={() => goToPage(item)}
                className={
                  item === currentPage
                    ? 'h-8 min-w-8 px-2.5 font-mono text-xs tabular-nums bg-brand text-brand-foreground hover:bg-brand/90 font-semibold'
                    : 'h-8 min-w-8 px-2.5 font-mono text-xs tabular-nums'
                }
              >
                {item}
              </Button>
            ),
          )}

          <Button
            variant="outline"
            size="sm"
            className="h-8 px-2.5 text-xs"
            disabled={currentPage >= totalPages}
            onClick={() => goToPage(currentPage + 1)}
          >
            Next <ChevronRight className="h-3.5 w-3.5" />
          </Button>
        </div>

        <form noValidate onSubmit={handleJumpSubmit} className="flex items-center gap-1.5">
          <label htmlFor="albums-page-jump" className="text-xs text-muted-foreground whitespace-nowrap">
            Page
          </label>
          <Input
            id="albums-page-jump"
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            aria-label="Go to page"
            value={jumpValue}
            onFocus={(e) => {
              jumpFocusedRef.current = true;
              e.currentTarget.select();
            }}
            onBlur={() => {
              jumpFocusedRef.current = false;
              commitJumpValue(jumpValue);
            }}
            onChange={handleJumpChange}
            className="h-8 w-12 px-2 text-center font-mono text-xs tabular-nums"
          />
        </form>
      </div>
    </div>
  );
}
