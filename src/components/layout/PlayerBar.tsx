import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from '@tanstack/react-router';
import {
  AudioLines,
  ChevronUp,
  Heart,
  ListMusic,
  Maximize2,
  Mic2,
  Pause,
  Pin,
  PinOff,
  Play,
  Radio,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { cn, formatAudioSpecs, formatDuration } from '@/lib/utils';
import type { ReplayGainMode } from '@/lib/audio/replayGain';
import { STREAM_QUALITY_PRESETS, type StreamQualityId } from '@/lib/audio/playerEngine';
import { useSetRatingMutation, useToggleStarMutation } from '@/lib/subsonic/queries';
import { usePlayerStore } from '@/stores/playerStore';
import { Artwork } from '@/components/shared/Artwork';
import { StarRating } from '@/components/shared/StarRating';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Slider } from '@/components/ui/slider';
import { Spinner } from '@/components/ui/spinner';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { SoundwaveCanvas } from './SoundwaveCanvas';

const AUTO_HIDE_DELAY_MS = 4000;

function PlayerScrubber({ disabled, isLive }: { disabled: boolean; isLive: boolean }) {
  const currentTrackId = usePlayerStore((s) => s.currentTrack?.id);
  const currentTime = usePlayerStore((s) => s.currentTime);
  const duration = usePlayerStore((s) => s.duration);
  const seek = usePlayerStore((s) => s.seek);
  const [dragTime, setDragTime] = useState<number | null>(null);

  useEffect(() => {
    setDragTime(null);
  }, [currentTrackId]);

  const displayedTime = dragTime ?? currentTime;

  return (
    <div className="hidden w-full items-center gap-2.5 sm:flex">
      <span className="w-10 text-right font-mono text-[11px] tabular-nums text-muted-foreground">
        {formatDuration(displayedTime)}
      </span>
      <Slider
        value={[displayedTime]}
        max={Math.max(duration, 1)}
        step={0.5}
        disabled={disabled}
        onValueChange={([v]) => setDragTime(v)}
        onValueCommit={([v]) => {
          setDragTime(null);
          seek(v);
        }}
        className="group flex-1 cursor-pointer"
      />
      <span className="w-10 font-mono text-[11px] tabular-nums text-muted-foreground">
        {isLive ? 'LIVE' : formatDuration(duration)}
      </span>
    </div>
  );
}

export function PlayerBar() {
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const radioStation = usePlayerStore((s) => s.radioStation);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const isBuffering = usePlayerStore((s) => s.isBuffering);
  const volume = usePlayerStore((s) => s.volume);
  const muted = usePlayerStore((s) => s.muted);
  const shuffle = usePlayerStore((s) => s.shuffle);
  const repeat = usePlayerStore((s) => s.repeat);
  const streamQuality = usePlayerStore((s) => s.streamQuality);
  const replayGainMode = usePlayerStore((s) => s.replayGainMode);
  const rightPanelTab = usePlayerStore((s) => s.rightPanelTab);
  const playerPinned = usePlayerStore((s) => s.playerPinned);
  const playerPeekNonce = usePlayerStore((s) => s.playerPeekNonce);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const next = usePlayerStore((s) => s.next);
  const previous = usePlayerStore((s) => s.previous);
  const setVolume = usePlayerStore((s) => s.setVolume);
  const toggleMute = usePlayerStore((s) => s.toggleMute);
  const toggleShuffle = usePlayerStore((s) => s.toggleShuffle);
  const cycleRepeat = usePlayerStore((s) => s.cycleRepeat);
  const setStreamQuality = usePlayerStore((s) => s.setStreamQuality);
  const setReplayGainMode = usePlayerStore((s) => s.setReplayGainMode);
  const toggleRightPanelTab = usePlayerStore((s) => s.toggleRightPanelTab);
  const setFullscreenOpen = usePlayerStore((s) => s.setFullscreenOpen);
  const togglePlayerPinned = usePlayerStore((s) => s.togglePlayerPinned);

  const toggleStar = useToggleStarMutation();
  const setRating = useSetRatingMutation();

  const [hovered, setHovered] = useState(false);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [visible, setVisible] = useState(true);
  const hideTimerRef = useRef<number | null>(null);
  const footerRef = useRef<HTMLElement>(null);
  const lastNonZeroVolumeRef = useRef(volume > 0 ? volume : 0.5);

  useEffect(() => {
    if (volume > 0) {
      lastNonZeroVolumeRef.current = volume;
    }
  }, [volume]);

  const clearHideTimer = () => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  };

  const scheduleHide = () => {
    clearHideTimer();
    if (playerPinned || hovered || popoverOpen) return;
    hideTimerRef.current = window.setTimeout(() => {
      setVisible(false);
    }, AUTO_HIDE_DELAY_MS);
  };

  useEffect(() => {
    setVisible(true);
    scheduleHide();
    return clearHideTimer;
  }, [playerPeekNonce, currentTrack?.id, radioStation?.id, isPlaying, playerPinned, hovered, popoverOpen]);

  const revealNow = () => {
    setVisible(true);
    scheduleHide();
  };

  const isShown = visible || playerPinned || hovered || popoverOpen;

  useLayoutEffect(() => {
    const el = footerRef.current;
    if (!el) return;
    if (!isShown) {
      const active = document.activeElement;
      if (active instanceof HTMLElement && el.contains(active)) {
        active.blur();
      }
      el.setAttribute('aria-hidden', 'true');
      el.inert = true;
    } else {
      el.removeAttribute('aria-hidden');
      el.inert = false;
      el.removeAttribute('inert');
    }
  }, [isShown]);

  const handleToggleMute = () => {
    if (volume === 0) {
      setVolume(lastNonZeroVolumeRef.current || 0.5);
    } else {
      toggleMute();
    }
  };
  const activePreset = STREAM_QUALITY_PRESETS.find((p) => p.id === streamQuality) ?? STREAM_QUALITY_PRESETS[0];

  const miniLabel = currentTrack
    ? `${currentTrack.title} · ${currentTrack.displayArtist ?? currentTrack.artist ?? 'Unknown'}`
    : radioStation
      ? `${radioStation.name} · LIVE`
      : 'Player';

  return (
    <>
      <div
        aria-hidden="true"
        onMouseEnter={revealNow}
        className="fixed inset-x-0 bottom-0 z-30 h-5"
      />

      <div className="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex flex-col items-center px-3 pb-4 sm:px-6">
        <button
          type="button"
          onClick={(e) => {
            e.currentTarget.blur();
            revealNow();
          }}
          onMouseEnter={revealNow}
          tabIndex={isShown ? -1 : 0}
          aria-hidden={isShown}
          aria-label="Show media player"
          className={cn(
            'pointer-events-auto mb-0.5 flex items-center gap-2 rounded-full border border-border/90 bg-popover/95 px-3.5 py-1.5 text-xs text-foreground shadow-[var(--nr-pill-shadow)] backdrop-blur-xl transition-all duration-300 ease-out hover:border-ring hover:bg-accent cursor-pointer',
            isShown
              ? 'pointer-events-none translate-y-4 opacity-0 scale-95'
              : 'translate-y-0 opacity-100 scale-100',
          )}
        >
          <span
            className={cn(
              'size-2 rounded-full',
              isPlaying ? 'animate-pulse bg-brand shadow-[0_0_8px_var(--nr-brand)]' : 'bg-muted-foreground',
            )}
          />
          <span className="max-w-[240px] truncate font-medium">{miniLabel}</span>
          <ChevronUp className="size-3.5 text-muted-foreground" />
        </button>

        <footer
          ref={footerRef}
          data-testid="floating-player"
          data-visible={isShown ? 'true' : 'false'}
          onMouseEnter={() => {
            setHovered(true);
            revealNow();
          }}
          onMouseLeave={() => {
            setHovered(false);
          }}
          className={cn(
            'pointer-events-auto relative w-full max-w-5xl overflow-hidden rounded-2xl border border-border/90 bg-card/90 px-3 py-2 sm:px-4 sm:py-2.5 shadow-[var(--nr-dock-shadow)] backdrop-blur-xl transition-all duration-500 ease-[cubic-bezier(0.22,1,0.36,1)]',
            isShown
              ? 'translate-y-0 opacity-100 scale-100'
              : 'pointer-events-none translate-y-[calc(100%+28px)] opacity-0 scale-[0.98]',
          )}
        >
          <SoundwaveCanvas visible={isShown} />

          <div className="relative z-10 flex items-center justify-between gap-2 sm:gap-4">
            {/* Left: Now Playing */}
            <div className="flex min-w-0 flex-1 items-center gap-2.5 sm:w-[28%] sm:min-w-[165px] sm:flex-none sm:gap-3">
              {currentTrack ? (
                <>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        onClick={() => setFullscreenOpen(true)}
                        className="group relative shrink-0 cursor-pointer"
                      >
                        <Artwork
                          coverArtId={currentTrack.coverArt ?? currentTrack.albumId}
                          alt={currentTrack.title}
                          size={120}
                          className="size-12 rounded-lg"
                        />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent>Open fullscreen player (F)</TooltipContent>
                  </Tooltip>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      {currentTrack.albumId ? (
                        <Link
                          to="/albums/$albumId"
                          params={{ albumId: currentTrack.albumId }}
                          className="truncate text-xs font-semibold text-foreground hover:underline"
                        >
                          {currentTrack.title}
                        </Link>
                      ) : (
                        <p className="truncate text-xs font-semibold text-foreground">{currentTrack.title}</p>
                      )}
                    </div>
                    <p className="truncate text-[11px] text-muted-foreground">
                      {currentTrack.artistId ? (
                        <Link
                          to="/artists/$artistId"
                          params={{ artistId: currentTrack.artistId }}
                          className="hover:text-foreground hover:underline"
                        >
                          {currentTrack.displayArtist ?? currentTrack.artist}
                        </Link>
                      ) : (
                        currentTrack.displayArtist ?? currentTrack.artist ?? 'Unknown Artist'
                      )}
                    </p>
                    <div className="mt-0.5 hidden sm:block">
                      <StarRating
                        value={currentTrack.userRating ?? 0}
                        onChange={(r) => setRating.mutate({ id: currentTrack.id, rating: r })}
                      />
                    </div>
                  </div>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-8 shrink-0"
                    onClick={() =>
                      toggleStar.mutate({
                        id: currentTrack.id,
                        currentlyStarred: Boolean(currentTrack.starred),
                      })
                    }
                    title="Toggle favorite"
                    aria-label="Toggle favorite"
                  >
                    <Heart
                      className={cn(
                        'size-4',
                        currentTrack.starred ? 'fill-rose-500 text-rose-500' : 'text-muted-foreground',
                      )}
                    />
                  </Button>
                </>
              ) : radioStation ? (
                <div className="flex items-center gap-3">
                  <div className="flex size-12 items-center justify-center rounded-lg border border-border bg-secondary">
                    <Radio className="size-5 text-success" />
                  </div>
                  <div className="min-w-0">
                    <p className="truncate text-xs font-semibold text-foreground">{radioStation.name}</p>
                    <Badge variant="success" className="mt-1 text-[10px]">
                      LIVE STREAM
                    </Badge>
                  </div>
                </div>
              ) : (
                <div className="flex items-center gap-3 text-muted-foreground">
                  <div className="flex size-12 items-center justify-center rounded-lg border border-dashed border-border bg-background/70">
                    <AudioLines className="size-4 opacity-50" />
                  </div>
                  <div className="text-xs">
                    <p className="font-medium text-foreground/80">Ready to play</p>
                    <p className="text-[11px] text-muted-foreground">Space to play · ? shortcuts</p>
                  </div>
                </div>
              )}
            </div>

            {/* Center: Transport & Scrubber */}
            <div className="flex shrink-0 flex-col items-center gap-1.5 sm:max-w-md sm:flex-1">
              <div className="flex items-center gap-1 sm:gap-2">
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-pressed={shuffle}
                  className={cn(
                    'hidden sm:inline-flex transition-colors hover:bg-brand/10 hover:text-brand active:bg-brand/15 active:text-brand',
                    shuffle ? 'bg-brand/10 text-brand' : 'text-muted-foreground',
                  )}
                  onClick={toggleShuffle}
                  title="Shuffle (S)"
                  aria-label="Shuffle"
                >
                  <Shuffle className="size-3.5" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-8 text-foreground/85"
                  onClick={previous}
                  disabled={!currentTrack}
                  title="Previous (Shift+←)"
                  aria-label="Previous track"
                >
                  <SkipBack className="size-4 fill-current" />
                </Button>
                <Button
                  size="icon"
                  aria-label={isPlaying ? 'Pause' : 'Play'}
                  className="size-9 rounded-full bg-brand text-brand-foreground shadow-md hover:bg-brand/90"
                  onClick={togglePlay}
                  disabled={!currentTrack && !radioStation}
                  title={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
                >
                  {isBuffering ? (
                    <Spinner className="size-4" />
                  ) : isPlaying ? (
                    <Pause className="size-4 fill-current" />
                  ) : (
                    <Play className="size-4 fill-current ml-0.5" />
                  )}
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-8 text-foreground/85"
                  onClick={next}
                  disabled={!currentTrack}
                  title="Next (Shift+→)"
                  aria-label="Next track"
                >
                  <SkipForward className="size-4 fill-current" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-pressed={repeat !== 'off'}
                  data-repeat={repeat}
                  className={cn(
                    'hidden sm:inline-flex transition-colors hover:bg-brand/10 hover:text-brand active:bg-brand/15 active:text-brand',
                    repeat !== 'off' ? 'bg-brand/10 text-brand' : 'text-muted-foreground',
                  )}
                  onClick={cycleRepeat}
                  title={`Repeat: ${repeat} (R)`}
                  aria-label="Cycle repeat"
                >
                  {repeat === 'one' ? <Repeat1 className="size-3.5" /> : <Repeat className="size-3.5" />}
                </Button>
              </div>

              <PlayerScrubber disabled={!currentTrack || Boolean(radioStation)} isLive={Boolean(radioStation)} />
            </div>

            {/* Right: Quality, Drawers, Volume, Pin, Fullscreen */}
            <div className="flex shrink-0 items-center justify-end gap-0.5 sm:w-[28%] sm:min-w-[175px] sm:gap-1">
              <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
                <PopoverTrigger asChild>
                  <Button variant="outline" size="xs" className="hidden lg:inline-flex font-mono text-[10px]">
                    {currentTrack && streamQuality === 'raw' ? formatAudioSpecs(currentTrack) : activePreset.shortLabel}
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="end" className="w-64 space-y-3 p-3">
                  <div className="space-y-1.5">
                    <p className="text-xs font-semibold">Stream Quality</p>
                    <div className="space-y-1">
                      {STREAM_QUALITY_PRESETS.map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => setStreamQuality(preset.id as StreamQualityId)}
                          className={cn(
                            'flex w-full items-center justify-between rounded px-2 py-1 text-xs cursor-pointer',
                            streamQuality === preset.id
                              ? 'bg-accent font-medium text-foreground'
                              : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
                          )}
                        >
                          <span>{preset.label}</span>
                          {streamQuality === preset.id && (
                            <Badge variant="outline" className="font-mono text-[9px]">
                              ACTIVE
                            </Badge>
                          )}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="border-t border-border pt-2.5 space-y-1.5">
                    <p className="text-xs font-semibold">ReplayGain Normalization</p>
                    <ToggleGroup
                      type="single"
                      value={replayGainMode}
                      onValueChange={(v) => {
                        if (v) setReplayGainMode(v as ReplayGainMode);
                      }}
                      className="grid w-full grid-cols-3"
                    >
                      {(['off', 'track', 'album'] as const).map((mode) => (
                        <ToggleGroupItem
                          key={mode}
                          value={mode}
                          size="sm"
                          className="h-7 text-[11px] capitalize"
                        >
                          {mode}
                        </ToggleGroupItem>
                      ))}
                    </ToggleGroup>
                  </div>
                </PopoverContent>
              </Popover>

              <Button
                variant={rightPanelTab === 'lyrics' ? 'secondary' : 'ghost'}
                size="icon-xs"
                className="hidden sm:inline-flex"
                onClick={() => toggleRightPanelTab('lyrics')}
                title="Lyrics (L)"
                aria-label="Toggle lyrics"
              >
                <Mic2 className="size-3.5" />
              </Button>

              <Button
                variant={rightPanelTab === 'queue' ? 'secondary' : 'ghost'}
                size="icon-xs"
                onClick={() => toggleRightPanelTab('queue')}
                title="Queue (Q)"
                aria-label="Toggle queue"
              >
                <ListMusic className="size-3.5" />
              </Button>

              <Button
                variant={rightPanelTab === 'details' ? 'secondary' : 'ghost'}
                size="icon-xs"
                className="hidden sm:inline-flex"
                onClick={() => toggleRightPanelTab('details')}
                title="Audio Specs"
                aria-label="Toggle audio specs"
              >
                <SlidersHorizontal className="size-3.5" />
              </Button>

              <div className="hidden md:flex items-center gap-1.5 pl-1">
                <Button
                  variant="ghost"
                  size="icon-xs"
                  onClick={handleToggleMute}
                  title="Mute (M)"
                  aria-label="Toggle mute"
                >
                  {muted || volume === 0 ? <VolumeX className="size-3.5" /> : <Volume2 className="size-3.5" />}
                </Button>
                <Slider
                  value={[muted ? 0 : volume * 100]}
                  max={100}
                  step={1}
                  onValueChange={([v]) => setVolume(v / 100)}
                  className="group w-16 lg:w-20 cursor-pointer"
                />
              </div>

              <Button
                variant="ghost"
                size="icon-xs"
                aria-pressed={playerPinned}
                className={cn(
                  'transition-colors hover:bg-brand/10 hover:text-brand active:bg-brand/15 active:text-brand',
                  playerPinned ? 'bg-brand/10 text-brand' : 'text-muted-foreground',
                )}
                onClick={togglePlayerPinned}
                aria-label={playerPinned ? 'Unpin player (auto-hide)' : 'Pin player'}
                title={playerPinned ? 'Unpin player (enable auto-hide) (P)' : 'Pin player always visible (P)'}
              >
                {playerPinned ? <Pin className="size-3.5" /> : <PinOff className="size-3.5" />}
              </Button>

              <Button
                variant="ghost"
                size="icon-xs"
                onClick={() => setFullscreenOpen(true)}
                disabled={!currentTrack}
                title="Fullscreen Player (F)"
                aria-label="Open fullscreen player"
              >
                <Maximize2 className="size-3.5" />
              </Button>
            </div>
          </div>
        </footer>
      </div>
    </>
  );
}
