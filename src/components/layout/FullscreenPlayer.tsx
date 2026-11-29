import { useEffect, useRef } from 'react';
import { Minimize2, Pause, Play, Repeat, Repeat1, Shuffle, SkipBack, SkipForward } from 'lucide-react';
import { cn, formatAudioSpecs, formatDuration } from '@/lib/utils';
import { useAuthStore } from '@/stores/authStore';
import { usePlayerStore } from '@/stores/playerStore';
import { useLyricsQuery } from '@/lib/subsonic/queries';
import { Artwork } from '@/components/shared/Artwork';
import { Button } from '@/components/ui/button';
import { Slider } from '@/components/ui/slider';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';

export function FullscreenPlayer() {
  const {
    currentTrack,
    isPlaying,
    currentTime,
    duration,
    shuffle,
    repeat,
    fullscreenOpen,
    setFullscreenOpen,
    togglePlay,
    next,
    previous,
    seek,
    toggleShuffle,
    cycleRepeat,
  } = usePlayerStore();

  const client = useAuthStore((s) => s.getClient());
  const { data: lyrics } = useLyricsQuery(currentTrack?.id, currentTrack?.artist, currentTrack?.title);
  const activeLineRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && fullscreenOpen) {
        setFullscreenOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fullscreenOpen, setFullscreenOpen]);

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
    if (fullscreenOpen && activeLineRef.current) {
      activeLineRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [activeLyricIndex, fullscreenOpen]);

  if (!fullscreenOpen || !currentTrack) return null;

  const bgArt = client?.getCoverArtUrl(currentTrack.coverArt ?? currentTrack.albumId, 600);

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-zinc-950 text-zinc-50">
      {bgArt && (
        <div
          className="pointer-events-none absolute inset-0 scale-110 bg-cover bg-center opacity-15 blur-3xl"
          style={{ backgroundImage: `url(${bgArt})` }}
        />
      )}
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-zinc-950/60 via-zinc-950/80 to-zinc-950" />

      <div className="relative z-10 flex items-center justify-between border-b border-border/50 px-6 py-4">
        <div className="flex items-center gap-2">
          <Badge variant="outline" className="font-mono text-[10px]">
            {formatAudioSpecs(currentTrack)}
          </Badge>
          {currentTrack.album && (
            <span className="text-xs text-muted-foreground">{currentTrack.album}</span>
          )}
        </div>
        <Button variant="outline" size="sm" onClick={() => setFullscreenOpen(false)}>
          <Minimize2 className="h-3.5 w-3.5" /> Exit Fullscreen
        </Button>
      </div>

      <div className="relative z-10 grid flex-1 grid-cols-1 gap-8 overflow-hidden p-8 lg:grid-cols-2 lg:px-16">
        {/* Left: Artwork + Controls */}
        <div className="flex flex-col items-center justify-center gap-6">
          <Artwork
            coverArtId={currentTrack.coverArt ?? currentTrack.albumId}
            alt={currentTrack.title}
            size={600}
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
                {formatDuration(currentTime)}
              </span>
              <Slider
                value={[currentTime]}
                max={Math.max(duration, 1)}
                step={0.5}
                onValueChange={([v]) => seek(v)}
                className="flex-1"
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
                className={shuffle ? 'text-brand' : 'text-zinc-500'}
              >
                <Shuffle className="h-4 w-4" />
              </Button>
              <Button variant="ghost" size="icon" onClick={previous}>
                <SkipBack className="h-5 w-5 fill-current" />
              </Button>
              <Button
                size="icon"
                className="h-12 w-12 rounded-full bg-brand text-brand-foreground hover:bg-brand/90"
                onClick={togglePlay}
              >
                {isPlaying ? <Pause className="h-5 w-5 fill-current" /> : <Play className="h-5 w-5 fill-current ml-0.5" />}
              </Button>
              <Button variant="ghost" size="icon" onClick={next}>
                <SkipForward className="h-5 w-5 fill-current" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                onClick={cycleRepeat}
                className={repeat !== 'off' ? 'text-brand' : 'text-zinc-500'}
              >
                {repeat === 'one' ? <Repeat1 className="h-4 w-4" /> : <Repeat className="h-4 w-4" />}
              </Button>
            </div>
          </div>
        </div>

        {/* Right: Large Synced Lyrics */}
        <div className="hidden lg:flex flex-col overflow-hidden rounded-xl border border-border/50 bg-zinc-950/50 p-6">
          <p className="mb-4 text-xs font-medium uppercase tracking-wider text-muted-foreground">
            Lyrics
          </p>
          <ScrollArea className="flex-1 pr-4">
            {!lyrics || lyrics.line.length === 0 ? (
              <div className="flex h-64 items-center justify-center text-sm text-muted-foreground">
                No lyrics available for this track
              </div>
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
                        lyrics.synced && line.start !== undefined && 'cursor-pointer hover:text-zinc-200',
                        active ? 'font-semibold text-foreground' : 'text-zinc-600',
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
