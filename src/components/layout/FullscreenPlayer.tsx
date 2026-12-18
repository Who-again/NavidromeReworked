import { useEffect, useRef, useState } from 'react';
import { Mic2, Minimize2, Pause, Play, Repeat, Repeat1, Shuffle, SkipBack, SkipForward } from 'lucide-react';
import { cn, formatAudioSpecs, formatDuration } from '@/lib/utils';
import type { SubsonicSong } from '@/lib/subsonic/types';
import { useLyricsQuery } from '@/lib/subsonic/queries';
import { useAuthStore } from '@/stores/authStore';
import { usePlayerStore } from '@/stores/playerStore';
import { Artwork } from '@/components/shared/Artwork';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Slider } from '@/components/ui/slider';

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const selector =
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  return Array.from(container.querySelectorAll<HTMLElement>(selector)).filter(
    (el) => el.tabIndex >= 0 && !el.closest('[aria-hidden="true"], [inert]'),
  );
}

export function FullscreenPlayer() {
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const fullscreenOpen = usePlayerStore((s) => s.fullscreenOpen);
  const setFullscreenOpen = usePlayerStore((s) => s.setFullscreenOpen);

  if (!fullscreenOpen || !currentTrack) return null;

  return (
    <FullscreenPlayerContent
      currentTrack={currentTrack}
      setFullscreenOpen={setFullscreenOpen}
    />
  );
}

function FullscreenPlayerContent({
  currentTrack,
  setFullscreenOpen,
}: {
  currentTrack: SubsonicSong;
  setFullscreenOpen: (open: boolean) => void;
}) {
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const currentTime = usePlayerStore((s) => s.currentTime);
  const duration = usePlayerStore((s) => s.duration);
  const shuffle = usePlayerStore((s) => s.shuffle);
  const repeat = usePlayerStore((s) => s.repeat);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const next = usePlayerStore((s) => s.next);
  const previous = usePlayerStore((s) => s.previous);
  const seek = usePlayerStore((s) => s.seek);
  const toggleShuffle = usePlayerStore((s) => s.toggleShuffle);
  const cycleRepeat = usePlayerStore((s) => s.cycleRepeat);

  const client = useAuthStore((s) => s.getClient());
  const { data: lyrics } = useLyricsQuery(currentTrack.id, currentTrack.artist, currentTrack.title);
  const [dragTime, setDragTime] = useState<number | null>(null);

  useEffect(() => {
    setDragTime(null);
  }, [currentTrack.id]);

  const displayedTime = dragTime ?? currentTime;
  const activeLineRef = useRef<HTMLButtonElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const exitButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    exitButtonRef.current?.focus();

    return () => {
      if (previouslyFocused && document.contains(previouslyFocused)) {
        previouslyFocused.focus();
      }
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (document.querySelector('[role="dialog"]:not([data-fullscreen-player]), [role="alertdialog"]')) {
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        setFullscreenOpen(false);
        return;
      }

      if (e.key === 'Tab' && containerRef.current) {
        const focusables = getFocusableElements(containerRef.current);
        if (focusables.length === 0) {
          e.preventDefault();
          containerRef.current.focus();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (e.shiftKey) {
          if (active === first || !containerRef.current.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (active === last || !containerRef.current.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setFullscreenOpen]);

  const currentMs = currentTime * 1000;
  let activeLyricIndex = -1;
  if (lyrics?.synced && lyrics.line.length > 0) {
    for (let i = 0; i < lyrics.line.length; i++) {
      const start = lyrics.line[i].start;
      if (start !== undefined && start <= currentMs + 150) {
        activeLyricIndex = i;
      }
    }
  }

  useEffect(() => {
    if (activeLineRef.current) {
      activeLineRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [activeLyricIndex]);

  const bgArt = client?.getCoverArtUrl(currentTrack.coverArt ?? currentTrack.albumId, 600);

  return (
    <div
      ref={containerRef}
      data-fullscreen-player="true"
      role="dialog"
      aria-modal="true"
      aria-label="Fullscreen player"
      tabIndex={-1}
      className="fixed inset-0 z-50 flex flex-col bg-background text-foreground outline-none"
    >
      {bgArt && (
        <div
          className="pointer-events-none absolute inset-0 scale-110 bg-cover bg-center opacity-15 blur-3xl"
          style={{ backgroundImage: `url(${bgArt})` }}
        />
      )}
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-background/60 via-background/80 to-background" />

      <div className="relative z-10 flex items-center justify-between border-b border-border/60 px-6 py-4">
        <div className="flex items-center gap-2">
          <Badge variant="outline" className="font-mono text-[10px]">
            {formatAudioSpecs(currentTrack)}
          </Badge>
          {currentTrack.album && (
            <span className="text-xs text-muted-foreground">{currentTrack.album}</span>
          )}
        </div>
        <Button ref={exitButtonRef} variant="outline" size="sm" onClick={() => setFullscreenOpen(false)}>
          <Minimize2 className="size-3.5" /> Exit Fullscreen
        </Button>
      </div>

      <div className="relative z-10 grid flex-1 grid-cols-1 gap-8 overflow-hidden p-8 lg:grid-cols-2 lg:px-16">
        <div className="flex flex-col items-center justify-center gap-6">
          <Artwork
            coverArtId={currentTrack.coverArt ?? currentTrack.albumId}
            alt={currentTrack.title}
            size={512}
            className="w-full max-w-sm rounded-xl border border-border shadow-2xl"
          />

          <div className="w-full max-w-sm space-y-4 text-center">
            <div>
              <h2 className="truncate text-xl font-semibold tracking-tight">{currentTrack.title}</h2>
              <p className="truncate text-sm text-muted-foreground">
                {currentTrack.displayArtist ?? currentTrack.artist}
              </p>
            </div>

            <div className="flex items-center gap-3">
              <span className="w-10 text-right font-mono text-xs tabular-nums text-muted-foreground">
                {formatDuration(displayedTime)}
              </span>
              <Slider
                value={[displayedTime]}
                max={Math.max(duration, 1)}
                step={0.5}
                onValueChange={([v]) => setDragTime(v)}
                onValueCommit={([v]) => {
                  setDragTime(null);
                  seek(v);
                }}
                className="group flex-1 cursor-pointer"
              />
              <span className="w-10 text-left font-mono text-xs tabular-nums text-muted-foreground">
                {formatDuration(duration)}
              </span>
            </div>

            <div className="flex items-center justify-center gap-4">
              <Button
                variant="ghost"
                size="icon"
                onClick={toggleShuffle}
                className={shuffle ? 'text-brand' : 'text-muted-foreground'}
                aria-label="Toggle shuffle"
              >
                <Shuffle className="size-4" />
              </Button>
              <Button variant="ghost" size="icon" onClick={previous} aria-label="Previous track">
                <SkipBack className="size-5 fill-current" />
              </Button>
              <Button
                size="icon"
                className="size-12 rounded-full bg-brand text-brand-foreground hover:bg-brand/90"
                onClick={togglePlay}
                aria-label={isPlaying ? 'Pause' : 'Play'}
              >
                {isPlaying ? <Pause className="size-5 fill-current" /> : <Play className="size-5 fill-current ml-0.5" />}
              </Button>
              <Button variant="ghost" size="icon" onClick={next} aria-label="Next track">
                <SkipForward className="size-5 fill-current" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                onClick={cycleRepeat}
                className={repeat !== 'off' ? 'text-brand' : 'text-muted-foreground'}
                aria-label="Cycle repeat"
              >
                {repeat === 'one' ? <Repeat1 className="size-4" /> : <Repeat className="size-4" />}
              </Button>
            </div>
          </div>
        </div>

        <div className="hidden lg:flex flex-col overflow-hidden rounded-xl border border-border/60 bg-card/50 p-6">
          <p className="mb-4 text-xs font-medium uppercase tracking-wider text-muted-foreground">
            Lyrics
          </p>
          <ScrollArea className="min-h-0 flex-1 pr-4">
            {!lyrics || lyrics.line.length === 0 ? (
              <Empty className="border-0 py-16">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <Mic2 />
                  </EmptyMedia>
                  <EmptyTitle className="text-sm">No lyrics available</EmptyTitle>
                  <EmptyDescription>
                    No synced or embedded lyrics were found for this track.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <div className="space-y-4 py-12">
                {lyrics.line.map((line, i) => {
                  const active = lyrics.synced && i === activeLyricIndex;
                  return (
                    <button
                      key={i}
                      ref={active ? activeLineRef : undefined}
                      type="button"
                      disabled={!lyrics.synced || line.start === undefined}
                      onClick={() => {
                        if (line.start !== undefined) seek(line.start / 1000);
                      }}
                      className={cn(
                        'block w-full text-left text-xl leading-snug transition-all duration-200',
                        lyrics.synced && line.start !== undefined && 'cursor-pointer hover:text-foreground',
                        active ? 'font-semibold text-foreground' : 'text-muted-foreground/55',
                      )}
                    >
                      {line.value || '···'}
                    </button>
                  );
                })}
              </div>
            )}
          </ScrollArea>
        </div>
      </div>
    </div>
  );
}
