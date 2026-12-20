import { useEffect, useRef, useState } from 'react';
import {
  BarChart3,
  Disc3,
  Download,
  LayoutPanelLeft,
  Mic2,
  Minimize2,
  Minus,
  Pause,
  Play,
  Plus,
  Repeat,
  Repeat1,
  RotateCcw,
  Shuffle,
  SkipBack,
  SkipForward,
} from 'lucide-react';
import { toast } from 'sonner';
import { cn, formatAudioSpecs, formatDuration } from '@/lib/utils';
import {
  useFetchLrclibLyricsMutation,
  useLyricsOffsetQuery,
  useSetLyricsOffsetMutation,
} from '@/lib/api/features';
import type { StructuredLyrics, SubsonicSong } from '@/lib/subsonic/types';
import { useLyricsQuery } from '@/lib/subsonic/queries';
import { useAuthStore } from '@/stores/authStore';
import { usePlayerStore } from '@/stores/playerStore';
import {
  useSettingsStore,
  type FullscreenMode,
  type LyricsFontSize,
  type VisualizerStyle,
} from '@/stores/settingsStore';
import { Artwork } from '@/components/shared/Artwork';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Slider } from '@/components/ui/slider';
import { Spinner } from '@/components/ui/spinner';
import { WaveformScrubber } from './PlayerBar';

const FULLSCREEN_MODES: ReadonlyArray<{ id: FullscreenMode; label: string }> = [
  { id: 'classic', label: 'Classic' },
  { id: 'vinyl', label: 'Vinyl' },
  { id: 'karaoke', label: 'Karaoke' },
];

const VISUALIZER_STYLES: ReadonlyArray<{ id: VisualizerStyle; label: string }> = [
  { id: 'bars', label: 'Bars' },
  { id: 'mirror', label: 'Mirror' },
  { id: 'oscilloscope', label: 'Scope' },
  { id: 'vinyl', label: 'Vinyl' },
];

const KARAOKE_FONT_CLASSES: Record<LyricsFontSize, string> = {
  sm: 'text-xl sm:text-2xl',
  md: 'text-2xl sm:text-3xl',
  lg: 'text-3xl sm:text-4xl',
  xl: 'text-4xl sm:text-5xl',
};

const MIN_OFFSET_MS = -5000;
const MAX_OFFSET_MS = 5000;

function formatOffsetMs(ms: number): string {
  if (ms === 0) return '0ms';
  return `${ms > 0 ? '+' : ''}${ms}ms`;
}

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
  const abLoop = usePlayerStore((s) => s.abLoop);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const next = usePlayerStore((s) => s.next);
  const previous = usePlayerStore((s) => s.previous);
  const seek = usePlayerStore((s) => s.seek);
  const toggleShuffle = usePlayerStore((s) => s.toggleShuffle);
  const cycleRepeat = usePlayerStore((s) => s.cycleRepeat);

  const fullscreenMode = useSettingsStore((s) => s.fullscreenMode);
  const setFullscreenMode = useSettingsStore((s) => s.setFullscreenMode);
  const visualizerStyle = useSettingsStore((s) => s.visualizerStyle);
  const setVisualizerStyle = useSettingsStore((s) => s.setVisualizerStyle);
  const lyricsFontSize = useSettingsStore((s) => s.lyricsFontSize);
  const waveformScrubberEnabled = useSettingsStore((s) => s.waveformScrubberEnabled);

  const client = useAuthStore((s) => s.getClient());
  const { data: lyrics } = useLyricsQuery(currentTrack.id, currentTrack.artist, currentTrack.title);
  const { data: offsetData } = useLyricsOffsetQuery(currentTrack.id);
  const fetchLrclib = useFetchLrclibLyricsMutation();
  const setLyricsOffset = useSetLyricsOffsetMutation();

  const [fetchedLyrics, setFetchedLyrics] = useState<StructuredLyrics | null>(null);
  const [dragTime, setDragTime] = useState<number | null>(null);

  useEffect(() => {
    setDragTime(null);
    setFetchedLyrics(null);
  }, [currentTrack.id]);

  const displayedLyrics = lyrics && lyrics.line.length > 0 ? lyrics : fetchedLyrics;
  const offsetMs = offsetData?.offsetMs ?? 0;
  const displayedTime = dragTime ?? currentTime;
  const maxDuration = Math.max(duration, 1);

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

  const adjustedMs = currentTime * 1000 - offsetMs;
  let activeLyricIndex = -1;
  if (displayedLyrics?.synced && displayedLyrics.line.length > 0) {
    for (let i = 0; i < displayedLyrics.line.length; i++) {
      const start = displayedLyrics.line[i].start;
      if (start !== undefined && start <= adjustedMs + 150) {
        activeLyricIndex = i;
      }
    }
  }

  useEffect(() => {
    if (activeLineRef.current) {
      activeLineRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [activeLyricIndex, fullscreenMode]);

  const handleCycleVisualizer = () => {
    const idx = VISUALIZER_STYLES.findIndex((s) => s.id === visualizerStyle);
    const nextStyle = VISUALIZER_STYLES[(idx + 1) % VISUALIZER_STYLES.length];
    setVisualizerStyle(nextStyle.id);
    toast.info(`Visualizer style: ${nextStyle.label}`);
  };

  const handleFetchLyrics = async () => {
    try {
      const res = await fetchLrclib.mutateAsync({
        songId: currentTrack.id,
        artist: currentTrack.artist ?? '',
        title: currentTrack.title,
        album: currentTrack.album,
        duration: currentTrack.duration,
        save: true,
      });
      if (res.found) {
        if (res.structuredLyrics) {
          setFetchedLyrics(res.structuredLyrics);
        }
        toast.success(
          res.synced ? 'Fetched synced lyrics from LRCLIB' : 'Fetched plain lyrics from LRCLIB',
        );
      } else {
        toast.info('No matching lyrics found on LRCLIB');
      }
    } catch {
      toast.error('Failed to fetch lyrics from LRCLIB');
    }
  };

  const handleNudgeOffset = (delta: number) => {
    const nextOffset = Math.max(MIN_OFFSET_MS, Math.min(MAX_OFFSET_MS, offsetMs + delta));
    if (nextOffset === offsetMs) return;
    setLyricsOffset.mutate(
      { songId: currentTrack.id, offsetMs: nextOffset },
      { onError: () => toast.error('Failed to save lyrics timing offset') },
    );
  };

  const handleResetOffset = () => {
    if (offsetMs === 0) return;
    setLyricsOffset.mutate(
      { songId: currentTrack.id, offsetMs: 0 },
      { onError: () => toast.error('Failed to reset lyrics timing offset') },
    );
  };

  const activeVisMeta =
    VISUALIZER_STYLES.find((s) => s.id === visualizerStyle) ?? VISUALIZER_STYLES[0];
  const bgArt = client?.getCoverArtUrl(currentTrack.coverArt ?? currentTrack.albumId, 600);

  const scrubberControl = (
    <div className="flex items-center gap-3">
      <span className="w-10 text-right font-mono text-xs tabular-nums text-muted-foreground">
        {formatDuration(displayedTime)}
      </span>
      {waveformScrubberEnabled ? (
        <WaveformScrubber
          songId={currentTrack.id}
          value={displayedTime}
          max={maxDuration}
          heightClassName="h-8"
          abLoop={abLoop}
          onValueChange={setDragTime}
          onValueCommit={(v) => {
            setDragTime(null);
            seek(v);
          }}
        />
      ) : (
        <Slider
          value={[displayedTime]}
          max={maxDuration}
          step={0.5}
          onValueChange={([v]) => setDragTime(v)}
          onValueCommit={([v]) => {
            setDragTime(null);
            seek(v);
          }}
          className="group flex-1 cursor-pointer"
        />
      )}
      <span className="w-10 text-left font-mono text-xs tabular-nums text-muted-foreground">
        {formatDuration(duration)}
      </span>
    </div>
  );

  const transportControls = (compact = false) => (
    <div className={cn('flex items-center justify-center', compact ? 'gap-2.5' : 'gap-4')}>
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
        className={cn(
          'rounded-full bg-brand text-brand-foreground hover:bg-brand/90',
          compact ? 'size-10' : 'size-12',
        )}
        onClick={togglePlay}
        aria-label={isPlaying ? 'Pause' : 'Play'}
      >
        {isPlaying ? (
          <Pause className={cn('fill-current', compact ? 'size-4' : 'size-5')} />
        ) : (
          <Play className={cn('ml-0.5 fill-current', compact ? 'size-4' : 'size-5')} />
        )}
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
  );

  const lyricsToolbar = (
    <div className="flex flex-wrap items-center gap-1.5">
      <div className="flex items-center rounded-lg border border-border bg-background/60 p-0.5">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          disabled={!displayedLyrics?.synced || setLyricsOffset.isPending}
          onClick={() => handleNudgeOffset(-100)}
          aria-label="Shift lyrics 100ms earlier"
          title="Shift lyrics -100ms"
          className={cn(!displayedLyrics?.synced && 'opacity-55')}
        >
          <Minus className="size-3" />
        </Button>
        <button
          type="button"
          disabled={offsetMs === 0 || setLyricsOffset.isPending}
          onClick={handleResetOffset}
          title="Reset lyrics timing offset"
          className={cn(
            'min-w-[52px] px-1.5 font-mono text-[10px] tabular-nums text-muted-foreground transition-colors',
            offsetMs !== 0 && 'cursor-pointer text-brand hover:text-brand/80',
            offsetMs === 0 && 'cursor-default opacity-75',
          )}
        >
          {formatOffsetMs(offsetMs)}
        </button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          disabled={!displayedLyrics?.synced || setLyricsOffset.isPending}
          onClick={() => handleNudgeOffset(100)}
          aria-label="Shift lyrics 100ms later"
          title="Shift lyrics +100ms"
          className={cn(!displayedLyrics?.synced && 'opacity-55')}
        >
          <Plus className="size-3" />
        </Button>
        {offsetMs !== 0 && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={setLyricsOffset.isPending}
            onClick={handleResetOffset}
            aria-label="Reset lyrics offset"
            title="Reset offset to 0ms"
          >
            <RotateCcw className="size-3" />
          </Button>
        )}
      </div>

      <Button
        type="button"
        variant="outline"
        size="xs"
        disabled={fetchLrclib.isPending}
        onClick={() => void handleFetchLyrics()}
      >
        {fetchLrclib.isPending ? (
          <Spinner className="size-3" />
        ) : (
          <Download className="size-3" />
        )}
        Fetch Lyrics
      </Button>
    </div>
  );

  const renderLyricsLines = (karaoke: boolean) => {
    if (!displayedLyrics || displayedLyrics.line.length === 0) {
      return (
        <Empty className="border-0 py-16">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Mic2 />
            </EmptyMedia>
            <EmptyTitle className="text-sm">No lyrics available</EmptyTitle>
            <EmptyDescription>
              No synced or embedded lyrics were found for this track. Try fetching from LRCLIB.
            </EmptyDescription>
          </EmptyHeader>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={fetchLrclib.isPending}
            onClick={() => void handleFetchLyrics()}
          >
            {fetchLrclib.isPending ? (
              <Spinner className="size-3.5" />
            ) : (
              <Download className="size-3.5" />
            )}
            Fetch Lyrics (LRCLIB)
          </Button>
        </Empty>
      );
    }

    return (
      <div className={cn(karaoke ? 'mx-auto max-w-4xl space-y-6 py-24 text-center' : 'space-y-4 py-12')}>
        {displayedLyrics.line.map((line, i) => {
          const active = displayedLyrics.synced && i === activeLyricIndex;
          const distance =
            displayedLyrics.synced && activeLyricIndex >= 0 ? Math.abs(i - activeLyricIndex) : 0;
          const seekable = displayedLyrics.synced && line.start !== undefined;

          return (
            <button
              key={i}
              ref={active ? activeLineRef : undefined}
              type="button"
              disabled={!seekable}
              onClick={() => {
                if (line.start !== undefined) {
                  seek(Math.max(0, (line.start + offsetMs) / 1000));
                }
              }}
              className={cn(
                'block w-full leading-snug transition-all duration-300',
                karaoke ? cn('text-center', KARAOKE_FONT_CLASSES[lyricsFontSize]) : 'text-left text-xl',
                seekable && 'cursor-pointer hover:text-foreground hover:blur-0',
                active
                  ? karaoke
                    ? 'scale-105 font-semibold text-foreground'
                    : 'font-semibold text-foreground'
                  : karaoke
                    ? distance <= 1
                      ? 'text-muted-foreground/75 blur-[0.5px]'
                      : 'text-muted-foreground/35 blur-[2px]'
                    : 'text-muted-foreground/55',
              )}
            >
              {line.value || '···'}
            </button>
          );
        })}
      </div>
    );
  };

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

      <div className="relative z-10 flex flex-wrap items-center justify-between gap-3 border-b border-border/60 px-6 py-4">
        <div className="flex min-w-0 items-center gap-2">
          <Badge variant="outline" className="font-mono text-[10px]">
            {formatAudioSpecs(currentTrack)}
          </Badge>
          {currentTrack.album && (
            <span className="truncate text-xs text-muted-foreground">{currentTrack.album}</span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="Fullscreen mode"
            className="flex items-center rounded-lg border border-border bg-card/70 p-0.5"
          >
            {FULLSCREEN_MODES.map((mode) => {
              const active = fullscreenMode === mode.id;
              return (
                <button
                  key={mode.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setFullscreenMode(mode.id)}
                  className={cn(
                    'flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer',
                    active
                      ? 'bg-brand/15 text-brand'
                      : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground',
                  )}
                >
                  {mode.id === 'classic' && <LayoutPanelLeft className="size-3" />}
                  {mode.id === 'vinyl' && <Disc3 className="size-3" />}
                  {mode.id === 'karaoke' && <Mic2 className="size-3" />}
                  <span>{mode.label}</span>
                </button>
              );
            })}
          </div>

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleCycleVisualizer}
            aria-label="Cycle visualizer style"
            title="Cycle visualizer style"
          >
            <BarChart3 className="size-3.5" />
            <span className="hidden sm:inline">{activeVisMeta.label}</span>
          </Button>

          <Button ref={exitButtonRef} variant="outline" size="sm" onClick={() => setFullscreenOpen(false)}>
            <Minimize2 className="size-3.5" /> Exit Fullscreen
          </Button>
        </div>
      </div>

      {fullscreenMode === 'karaoke' ? (
        <div className="relative z-10 flex min-h-0 flex-1 flex-col gap-4 overflow-hidden px-6 py-5 lg:px-16">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <Artwork
                coverArtId={currentTrack.coverArt ?? currentTrack.albumId}
                alt={currentTrack.title}
                size={512}
                className="size-12 shrink-0 rounded-lg border border-border shadow-md"
              />
              <div className="min-w-0">
                <h2 className="truncate text-base font-semibold tracking-tight text-foreground">
                  {currentTrack.title}
                </h2>
                <p className="truncate text-xs text-muted-foreground">
                  {currentTrack.displayArtist ?? currentTrack.artist}
                </p>
              </div>
            </div>
            {lyricsToolbar}
          </div>

          <ScrollArea className="min-h-0 flex-1 px-2">
            {renderLyricsLines(true)}
          </ScrollArea>

          <div className="mx-auto w-full max-w-2xl space-y-3 border-t border-border/60 pt-4">
            {scrubberControl}
            {transportControls(true)}
          </div>
        </div>
      ) : (
        <div className="relative z-10 grid flex-1 grid-cols-1 gap-8 overflow-hidden p-8 lg:grid-cols-2 lg:px-16">
          <div className="flex flex-col items-center justify-center gap-6">
            {fullscreenMode === 'vinyl' ? (
              <div className="relative flex aspect-square w-full max-w-sm items-center justify-center">
                <div
                  className={cn(
                    'relative flex size-full items-center justify-center rounded-full border-4 border-border bg-secondary shadow-2xl',
                    'animate-[spin_18s_linear_infinite]',
                  )}
                  style={{
                    animationPlayState: isPlaying ? 'running' : 'paused',
                    backgroundImage:
                      'repeating-radial-gradient(circle at center, transparent 0, transparent 7px, color-mix(in oklch, var(--foreground) 8%, transparent) 8px, transparent 9px)',
                  }}
                >
                  <div className="flex size-[58%] items-center justify-center rounded-full border-4 border-border/80 bg-card p-1 shadow-inner">
                    <Artwork
                      coverArtId={currentTrack.coverArt ?? currentTrack.albumId}
                      alt={currentTrack.title}
                      size={512}
                      className="size-full rounded-full border border-border/60 object-cover"
                    />
                  </div>
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute size-5 rounded-full border-2 border-border bg-background shadow-sm"
                  />
                </div>
                <div
                  aria-hidden="true"
                  className={cn(
                    'pointer-events-none absolute -top-2 right-6 h-28 w-1.5 origin-top rounded-full bg-muted-foreground/70 shadow-sm transition-transform duration-500',
                    isPlaying ? 'rotate-[24deg]' : 'rotate-[6deg]',
                  )}
                >
                  <span className="absolute -top-1.5 -left-1.5 size-4 rounded-full border border-border bg-card" />
                  <span className="absolute -bottom-1 -left-1 h-4 w-3.5 rounded-sm border border-border bg-foreground/85" />
                </div>
              </div>
            ) : (
              <Artwork
                coverArtId={currentTrack.coverArt ?? currentTrack.albumId}
                alt={currentTrack.title}
                size={512}
                className="w-full max-w-sm rounded-xl border border-border shadow-2xl"
              />
            )}

            <div className="w-full max-w-sm space-y-4 text-center">
              <div>
                <h2 className="truncate text-xl font-semibold tracking-tight">{currentTrack.title}</h2>
                <p className="truncate text-sm text-muted-foreground">
                  {currentTrack.displayArtist ?? currentTrack.artist}
                </p>
              </div>

              {scrubberControl}
              {transportControls(false)}
            </div>
          </div>

          <div className="hidden lg:flex flex-col overflow-hidden rounded-xl border border-border/60 bg-card/50 p-6">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  Lyrics
                </p>
                {displayedLyrics && displayedLyrics.line.length > 0 && (
                  <Badge
                    variant={displayedLyrics.synced ? 'success' : 'secondary'}
                    className="h-4 px-1.5 text-[9px]"
                  >
                    {displayedLyrics.synced ? 'Synced' : 'Plain'}
                  </Badge>
                )}
              </div>
              {lyricsToolbar}
            </div>
            <ScrollArea className="min-h-0 flex-1 pr-4">
              {renderLyricsLines(false)}
            </ScrollArea>
          </div>
        </div>
      )}
    </div>
  );
}
