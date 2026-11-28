import { useEffect, useRef, useState } from 'react';
import { Link } from '@tanstack/react-router';
import {
  AudioLines,
  ChevronUp,
  Heart,
  ListMusic,
  Loader2,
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
import { STREAM_QUALITY_PRESETS, type StreamQualityId } from '@/lib/audio/playerEngine';
import { usePlayerStore } from '@/stores/playerStore';
import { useSetRatingMutation, useToggleStarMutation } from '@/lib/subsonic/queries';
import { Artwork } from '@/components/shared/Artwork';
import { StarRating } from '@/components/shared/StarRating';
import { Button } from '@/components/ui/button';
import { Slider } from '@/components/ui/slider';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Badge } from '@/components/ui/badge';
import { SoundwaveCanvas } from './SoundwaveCanvas';

const AUTO_HIDE_DELAY_MS = 4000;

export function PlayerBar() {
  const {
    currentTrack,
    radioStation,
    isPlaying,
    isBuffering,
    currentTime,
    duration,
    volume,
    muted,
    shuffle,
    repeat,
    streamQuality,
    replayGainMode,
    rightPanelTab,
    playerPinned,
    playerPeekNonce,
    togglePlay,
    next,
    previous,
    seek,
    setVolume,
    toggleMute,
    toggleShuffle,
    cycleRepeat,
    setStreamQuality,
    setReplayGainMode,
    toggleRightPanelTab,
    setFullscreenOpen,
    togglePlayerPinned,
  } = usePlayerStore();

  const toggleStar = useToggleStarMutation();
  const setRating = useSetRatingMutation();

  const [hovered, setHovered] = useState(false);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [visible, setVisible] = useState(true);
  const hideTimerRef = useRef<number | null>(null);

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

  // Reveal dock on track/playback/shortcut changes or pin state, then auto-hide if unpinned
  useEffect(() => {
    setVisible(true);
    scheduleHide();
    return clearHideTimer;
  }, [playerPeekNonce, currentTrack?.id, radioStation?.id, isPlaying, playerPinned, hovered, popoverOpen]);

  const revealNow = () => {
    setVisible(true);
    clearHideTimer();
  };

  const isShown = visible || playerPinned || hovered || popoverOpen;
  const activePreset = STREAM_QUALITY_PRESETS.find((p) => p.id === streamQuality) ?? STREAM_QUALITY_PRESETS[0];

  const miniLabel = currentTrack
    ? `${currentTrack.title} · ${currentTrack.displayArtist ?? currentTrack.artist ?? 'Unknown'}`
    : radioStation
      ? `${radioStation.name} · LIVE`
      : 'Player';

  return (
    <>
      {/* Invisible bottom-edge sensor to reveal the dock smoothly when hidden */}
      <div
        aria-hidden="true"
        onMouseEnter={revealNow}
        className="fixed inset-x-0 bottom-0 z-30 h-5"
      />

      {/* Centered Floating Dock Container */}
      <div className="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex flex-col items-center px-3 pb-4 sm:px-6">
        {/* Mini Reveal Pill (visible when dock is auto-hidden) */}
        <button
          type="button"
          onClick={revealNow}
          onMouseEnter={revealNow}
          aria-label="Show media player"
          className={cn(
            'pointer-events-auto mb-0.5 flex items-center gap-2 rounded-full border border-zinc-800/90 bg-zinc-950/90 px-3.5 py-1.5 text-xs text-zinc-200 shadow-[0_10px_30px_rgba(0,0,0,0.65)] backdrop-blur-xl transition-all duration-300 ease-out hover:border-zinc-700 hover:bg-zinc-900 cursor-pointer',
            isShown
              ? 'pointer-events-none translate-y-4 opacity-0 scale-95'
              : 'translate-y-0 opacity-100 scale-100',
          )}
        >
          <span
            className={cn(
              'h-2 w-2 rounded-full',
              isPlaying ? 'animate-pulse bg-brand shadow-[0_0_8px_#bcff1f]' : 'bg-zinc-500',
            )}
          />
          <span className="max-w-[240px] truncate font-medium">{miniLabel}</span>
          <ChevronUp className="h-3.5 w-3.5 text-zinc-400" />
        </button>

        {/* Main Floating Rounded Island */}
        <footer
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
            'pointer-events-auto relative w-full max-w-5xl overflow-hidden rounded-2xl border border-zinc-800/90 bg-zinc-950/85 px-4 py-2.5 shadow-[0_20px_55px_rgba(0,0,0,0.8)] backdrop-blur-xl transition-all duration-500 ease-[cubic-bezier(0.22,1,0.36,1)]',
            isShown
              ? 'translate-y-0 opacity-100 scale-100'
              : 'pointer-events-none translate-y-[calc(100%+28px)] opacity-0 scale-[0.98]',
          )}
        >
          <SoundwaveCanvas />

          <div className="relative z-10 flex items-center justify-between gap-4">
            {/* Left: Now Playing */}
            <div className="flex w-[28%] min-w-[165px] items-center gap-3">
              {currentTrack ? (
                <>
                  <button
                    type="button"
                    onClick={() => setFullscreenOpen(true)}
                    className="group relative shrink-0 cursor-pointer"
                    title="Open fullscreen player (F)"
                  >
                    <Artwork
                      coverArtId={currentTrack.coverArt ?? currentTrack.albumId}
                      alt={currentTrack.title}
                      size={120}
                      className="h-12 w-12 rounded-lg"
                    />
                  </button>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      {currentTrack.albumId ? (
                        <Link
                          to="/albums/$albumId"
                          params={{ albumId: currentTrack.albumId }}
                          className="truncate text-xs font-semibold text-zinc-100 hover:underline"
                        >
                          {currentTrack.title}
                        </Link>
                      ) : (
                        <p className="truncate text-xs font-semibold text-zinc-100">{currentTrack.title}</p>
                      )}
                    </div>
                    <p className="truncate text-[11px] text-muted-foreground">
                      {currentTrack.artistId ? (
                        <Link
                          to="/artists/$artistId"
                          params={{ artistId: currentTrack.artistId }}
                          className="hover:text-zinc-200 hover:underline"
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
                    className="h-8 w-8 shrink-0"
                    onClick={() =>
                      toggleStar.mutate({
                        id: currentTrack.id,
                        currentlyStarred: Boolean(currentTrack.starred),
                      })
                    }
                    title="Toggle favorite"
                  >
                    <Heart
                      className={cn(
                        'h-4 w-4',
                        currentTrack.starred ? 'fill-rose-500 text-rose-500' : 'text-muted-foreground',
                      )}
                    />
                  </Button>
                </>
              ) : radioStation ? (
                <div className="flex items-center gap-3">
                  <div className="flex h-12 w-12 items-center justify-center rounded-lg border border-border bg-zinc-900">
                    <Radio className="h-5 w-5 text-emerald-400" />
                  </div>
                  <div className="min-w-0">
                    <p className="truncate text-xs font-semibold text-zinc-100">{radioStation.name}</p>
                    <Badge variant="success" className="mt-1 text-[10px]">
                      LIVE STREAM
                    </Badge>
                  </div>
                </div>
              ) : (
                <div className="flex items-center gap-3 text-muted-foreground">
                  <div className="flex h-12 w-12 items-center justify-center rounded-lg border border-dashed border-border bg-zinc-950/70">
                    <AudioLines className="h-4 w-4 opacity-50" />
                  </div>
                  <div className="text-xs">
                    <p className="font-medium text-zinc-300">Ready to play</p>
                    <p className="text-[11px] text-zinc-500">Space to play · ? shortcuts</p>
                  </div>
                </div>
              )}
            </div>

            {/* Center: Transport & Scrubber */}
            <div className="flex max-w-md flex-1 flex-col items-center gap-1.5">
              <div className="flex items-center gap-2">
                <Button
                  variant="ghost"
                  size="icon"
                  aria-pressed={shuffle}
                  className={cn(
                    'h-7 w-7 transition-colors hover:bg-brand/10 hover:text-brand active:bg-brand/15 active:text-brand',
                    shuffle ? 'bg-brand/10 text-brand' : 'text-zinc-500',
                  )}
                  onClick={toggleShuffle}
                  title="Shuffle (S)"
                >
                  <Shuffle className="h-3.5 w-3.5" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 text-zinc-300"
                  onClick={previous}
                  disabled={!currentTrack}
                  title="Previous (Shift+←)"
                >
                  <SkipBack className="h-4 w-4 fill-current" />
                </Button>
                <Button
                  size="icon"
                  aria-label={isPlaying ? 'Pause' : 'Play'}
                  className="h-9 w-9 rounded-full bg-brand text-brand-foreground shadow-md hover:bg-brand/90"
                  onClick={togglePlay}
                  disabled={!currentTrack && !radioStation}
                  title={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
                >
                  {isBuffering ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : isPlaying ? (
                    <Pause className="h-4 w-4 fill-current" />
                  ) : (
                    <Play className="h-4 w-4 fill-current ml-0.5" />
                  )}
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 text-zinc-300"
                  onClick={next}
                  disabled={!currentTrack}
                  title="Next (Shift+→)"
                >
                  <SkipForward className="h-4 w-4 fill-current" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-pressed={repeat !== 'off'}
                  data-repeat={repeat}
                  className={cn(
                    'h-7 w-7 transition-colors hover:bg-brand/10 hover:text-brand active:bg-brand/15 active:text-brand',
                    repeat !== 'off' ? 'bg-brand/10 text-brand' : 'text-zinc-500',
                  )}
                  onClick={cycleRepeat}
                  title={`Repeat: ${repeat} (R)`}
                >
                  {repeat === 'one' ? <Repeat1 className="h-3.5 w-3.5" /> : <Repeat className="h-3.5 w-3.5" />}
                </Button>
              </div>

              <div className="flex w-full items-center gap-2.5">
                <span className="w-10 text-right font-mono text-[11px] tabular-nums text-muted-foreground">
                  {formatDuration(currentTime)}
                </span>
                <Slider
                  value={[currentTime]}
                  max={Math.max(duration, 1)}
                  step={0.5}
                  disabled={!currentTrack || Boolean(radioStation)}
                  onValueChange={([v]) => seek(v)}
                  className="flex-1"
                />
                <span className="w-10 font-mono text-[11px] tabular-nums text-muted-foreground">
                  {radioStation ? 'LIVE' : formatDuration(duration)}
                </span>
              </div>
            </div>

            {/* Right: Quality, Drawers, Volume, Pin, Fullscreen */}
            <div className="flex w-[28%] min-w-[175px] items-center justify-end gap-1">
              <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
                <PopoverTrigger asChild>
                  <Button variant="outline" size="sm" className="hidden lg:inline-flex h-7 px-2 font-mono text-[10px]">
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
                              ? 'bg-accent font-medium text-white'
                              : 'text-zinc-400 hover:bg-accent/50',
                          )}
                        >
                          <span>{preset.label}</span>
                          {streamQuality === preset.id && <span className="font-mono text-[10px]">ACTIVE</span>}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="border-t border-border pt-2.5 space-y-1.5">
                    <p className="text-xs font-semibold">ReplayGain Normalization</p>
                    <div className="grid grid-cols-3 gap-1">
                      {(['off', 'track', 'album'] as const).map((mode) => (
                        <Button
                          key={mode}
                          size="sm"
                          variant={replayGainMode === mode ? 'default' : 'outline'}
                          className="h-7 text-[11px] capitalize"
                          onClick={() => setReplayGainMode(mode)}
                        >
                          {mode}
                        </Button>
                      ))}
                    </div>
                  </div>
                </PopoverContent>
              </Popover>

              <Button
                variant={rightPanelTab === 'lyrics' ? 'secondary' : 'ghost'}
                size="icon"
                className="h-7 w-7"
                onClick={() => toggleRightPanelTab('lyrics')}
                title="Lyrics (L)"
              >
                <Mic2 className="h-3.5 w-3.5" />
              </Button>

              <Button
                variant={rightPanelTab === 'queue' ? 'secondary' : 'ghost'}
                size="icon"
                className="h-7 w-7"
                onClick={() => toggleRightPanelTab('queue')}
                title="Queue (Q)"
              >
                <ListMusic className="h-3.5 w-3.5" />
              </Button>

              <Button
                variant={rightPanelTab === 'details' ? 'secondary' : 'ghost'}
                size="icon"
                className="hidden sm:inline-flex h-7 w-7"
                onClick={() => toggleRightPanelTab('details')}
                title="Audio Specs"
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
              </Button>

              <div className="hidden md:flex items-center gap-1.5 pl-1">
                <Button variant="ghost" size="icon" className="h-7 w-7" onClick={toggleMute} title="Mute (M)">
                  {muted || volume === 0 ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
                </Button>
                <Slider
                  value={[muted ? 0 : volume * 100]}
                  max={100}
                  step={1}
                  onValueChange={([v]) => setVolume(v / 100)}
                  className="w-16 lg:w-20"
                />
              </div>

              <Button
                variant="ghost"
                size="icon"
                aria-pressed={playerPinned}
                className={cn(
                  'h-7 w-7 transition-colors hover:bg-brand/10 hover:text-brand active:bg-brand/15 active:text-brand',
                  playerPinned ? 'bg-brand/10 text-brand' : 'text-zinc-500',
                )}
                onClick={togglePlayerPinned}
                aria-label={playerPinned ? 'Unpin player (auto-hide)' : 'Pin player'}
                title={playerPinned ? 'Unpin player (enable auto-hide) (P)' : 'Pin player always visible (P)'}
              >
                {playerPinned ? <Pin className="h-3.5 w-3.5" /> : <PinOff className="h-3.5 w-3.5" />}
              </Button>

              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7"
                onClick={() => setFullscreenOpen(true)}
                disabled={!currentTrack}
                title="Fullscreen Player (F)"
              >
                <Maximize2 className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>
        </footer>
      </div>
    </>
  );
}
