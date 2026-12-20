import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Link } from '@tanstack/react-router';
import {
  AudioLines,
  Check,
  ChevronUp,
  Gauge,
  Heart,
  ListMusic,
  Maximize2,
  Mic2,
  MonitorSpeaker,
  Pause,
  PictureInPicture2,
  Pin,
  PinOff,
  Play,
  Radio,
  RefreshCw,
  Repeat,
  Repeat1,
  RotateCcw,
  Shuffle,
  SkipBack,
  SkipForward,
  Sliders,
  SlidersHorizontal,
  Timer,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { cn, formatAudioSpecs, formatDuration, safeExternalUrl } from '@/lib/utils';
import {
  connectApi,
  useWaveformQuery,
  type ConnectCommand,
  type ConnectDevice,
} from '@/lib/api/features';
import type { ReplayGainMode } from '@/lib/audio/replayGain';
import { STREAM_QUALITY_PRESETS, type StreamQualityId } from '@/lib/audio/playerEngine';
import { useSetRatingMutation, useToggleStarMutation } from '@/lib/subsonic/queries';
import { useAuthStore } from '@/stores/authStore';
import { usePlayerStore, type AbLoopState } from '@/stores/playerStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { Artwork } from '@/components/shared/Artwork';
import { StarRating } from '@/components/shared/StarRating';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Separator } from '@/components/ui/separator';
import { Slider } from '@/components/ui/slider';
import { Spinner } from '@/components/ui/spinner';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { SoundwaveCanvas } from './SoundwaveCanvas';

const AUTO_HIDE_DELAY_MS = 4000;
const SLEEP_TIMER_PRESETS = [15, 30, 45, 60] as const;
const PLAYBACK_RATE_PRESETS = [0.75, 1, 1.25, 1.5, 2] as const;
const CONNECT_DEVICE_ID_KEY = 'nr-connect-device-id';
const WAVEFORM_BAR_CAP = 96;

interface DocumentPictureInPictureApi {
  requestWindow: (options?: { width?: number; height?: number }) => Promise<Window>;
  window?: Window | null;
}

function getDocumentPipApi(): DocumentPictureInPictureApi | null {
  if (typeof window === 'undefined') return null;
  const candidate = (
    window as unknown as { documentPictureInPicture?: DocumentPictureInPictureApi }
  ).documentPictureInPicture;
  return candidate && typeof candidate.requestWindow === 'function' ? candidate : null;
}

function getOrCreateConnectDeviceId(): string {
  try {
    const existing = window.localStorage.getItem(CONNECT_DEVICE_ID_KEY);
    if (existing && existing.length > 0 && existing.length <= 80) {
      return existing;
    }
    const generated =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? `web-${crypto.randomUUID()}`
        : `web-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    window.localStorage.setItem(CONNECT_DEVICE_ID_KEY, generated);
    return generated;
  } catch {
    return `web-${Date.now().toString(36)}`;
  }
}

function getDefaultDeviceName(): string {
  if (typeof navigator === 'undefined') return 'Web Player';
  const ua = navigator.userAgent;
  if (/Edg\//.test(ua)) return 'Edge Web Player';
  if (/Firefox\//.test(ua)) return 'Firefox Web Player';
  if (/Chrome\//.test(ua)) return 'Chrome Web Player';
  if (/Safari\//.test(ua)) return 'Safari Web Player';
  return 'Web Player';
}

function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function normalizeWaveformPeaks(rawPeaks: number[]): number[] {
  if (rawPeaks.length === 0) return [];
  let maxVal = 0;
  for (const peak of rawPeaks) {
    if (Number.isFinite(peak) && peak > maxVal) {
      maxVal = peak;
    }
  }
  if (maxVal <= 0) return [];
  const scale = maxVal > 1 ? maxVal : 1;

  const targetCount = Math.min(rawPeaks.length, WAVEFORM_BAR_CAP);
  if (rawPeaks.length <= targetCount) {
    return rawPeaks.map((p) =>
      Number.isFinite(p) ? Math.max(0.12, Math.min(1, p / scale)) : 0.12,
    );
  }

  const out: number[] = [];
  const bucketSize = rawPeaks.length / targetCount;
  for (let i = 0; i < targetCount; i++) {
    const start = Math.floor(i * bucketSize);
    const end = Math.min(rawPeaks.length, Math.max(start + 1, Math.floor((i + 1) * bucketSize)));
    let peak = 0;
    for (let j = start; j < end; j++) {
      const value = rawPeaks[j];
      if (Number.isFinite(value) && value > peak) peak = value;
    }
    out.push(Math.max(0.12, Math.min(1, peak / scale)));
  }
  return out;
}

export interface WaveformScrubberProps {
  songId?: string;
  value: number;
  max: number;
  disabled?: boolean;
  isLive?: boolean;
  heightClassName?: string;
  abLoop?: AbLoopState;
  onValueChange: (seconds: number) => void;
  onValueCommit: (seconds: number) => void;
  className?: string;
}

export function WaveformScrubber({
  songId,
  value,
  max,
  disabled = false,
  isLive = false,
  heightClassName = 'h-7',
  abLoop,
  onValueChange,
  onValueCommit,
  className,
}: WaveformScrubberProps) {
  const safeMax = Math.max(max, 1);
  const clampedValue = Math.max(0, Math.min(value, safeMax));
  const queryEnabled = !disabled && !isLive && Boolean(songId);
  const { data, isLoading, isError } = useWaveformQuery(queryEnabled ? songId : undefined);
  const bars = useMemo(
    () => (Array.isArray(data?.peaks) ? normalizeWaveformPeaks(data.peaks) : []),
    [data?.peaks],
  );

  const trackRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const lastSecondsRef = useRef(clampedValue);
  const [hoverRatio, setHoverRatio] = useState<number | null>(null);

  if (!queryEnabled || isLoading || isError || bars.length === 0) {
    return (
      <Slider
        value={[clampedValue]}
        max={safeMax}
        step={0.5}
        disabled={disabled}
        onValueChange={([v]) => onValueChange(v)}
        onValueCommit={([v]) => onValueCommit(v)}
        className={cn('group flex-1 cursor-pointer', className)}
      />
    );
  }

  const ratioFromClientX = (clientX: number): number => {
    const el = trackRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };

  const progressRatio = Math.max(0, Math.min(1, clampedValue / safeMax));
  const loopStartRatio =
    abLoop && abLoop.a !== null ? Math.max(0, Math.min(1, abLoop.a / safeMax)) : null;
  const loopEndRatio =
    abLoop && abLoop.b !== null ? Math.max(0, Math.min(1, abLoop.b / safeMax)) : null;

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (disabled || e.button !== 0) return;
    e.preventDefault();
    draggingRef.current = true;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const ratio = ratioFromClientX(e.clientX);
    const nextSec = ratio * safeMax;
    lastSecondsRef.current = nextSec;
    setHoverRatio(ratio);
    onValueChange(nextSec);
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (disabled) return;
    const ratio = ratioFromClientX(e.clientX);
    setHoverRatio(ratio);
    if (!draggingRef.current) return;
    const nextSec = ratio * safeMax;
    lastSecondsRef.current = nextSec;
    onValueChange(nextSec);
  };

  const finishDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    onValueCommit(lastSecondsRef.current);
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const step = e.shiftKey ? 15 : 5;
    let nextSec: number | null = null;
    if (e.key === 'ArrowLeft') nextSec = Math.max(0, clampedValue - step);
    else if (e.key === 'ArrowRight') nextSec = Math.min(safeMax, clampedValue + step);
    else if (e.key === 'Home') nextSec = 0;
    else if (e.key === 'End') nextSec = safeMax;
    if (nextSec !== null) {
      e.preventDefault();
      onValueCommit(nextSec);
    }
  };

  return (
    <div
      ref={trackRef}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label="Seek waveform"
      aria-valuemin={0}
      aria-valuemax={Math.round(safeMax)}
      aria-valuenow={Math.round(clampedValue)}
      aria-disabled={disabled}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishDrag}
      onPointerCancel={finishDrag}
      onLostPointerCapture={finishDrag}
      onPointerLeave={() => {
        if (!draggingRef.current) setHoverRatio(null);
      }}
      onKeyDown={handleKeyDown}
      className={cn(
        'relative flex flex-1 touch-none select-none items-center gap-[2px] rounded-md px-0.5 outline-none focus-visible:ring-2 focus-visible:ring-ring/60',
        heightClassName,
        disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer',
        className,
      )}
    >
      {loopStartRatio !== null && loopEndRatio !== null && loopEndRatio > loopStartRatio && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 rounded-sm bg-brand/15"
          style={{
            left: `${loopStartRatio * 100}%`,
            width: `${(loopEndRatio - loopStartRatio) * 100}%`,
          }}
        />
      )}
      {loopStartRatio !== null && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 w-0.5 bg-brand"
          style={{ left: `${loopStartRatio * 100}%` }}
        />
      )}
      {loopEndRatio !== null && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 w-0.5 bg-brand"
          style={{ left: `${loopEndRatio * 100}%` }}
        />
      )}

      {bars.map((amp, i) => {
        const barRatio = (i + 0.5) / bars.length;
        const isPlayed = barRatio <= progressRatio;
        const isHovered =
          hoverRatio !== null &&
          ((hoverRatio > progressRatio && barRatio > progressRatio && barRatio <= hoverRatio) ||
            (hoverRatio < progressRatio && barRatio >= hoverRatio && barRatio <= progressRatio));
        return (
          <span
            key={i}
            aria-hidden="true"
            className={cn(
              'min-w-[1px] flex-1 rounded-full transition-colors duration-75',
              isPlayed
                ? 'bg-brand'
                : isHovered
                  ? 'bg-brand/45'
                  : 'bg-muted-foreground/30',
            )}
            style={{ height: `${Math.round(amp * 100)}%` }}
          />
        );
      })}
    </div>
  );
}

function PlayerScrubber({ disabled, isLive }: { disabled: boolean; isLive: boolean }) {
  const currentTrackId = usePlayerStore((s) => s.currentTrack?.id);
  const currentTime = usePlayerStore((s) => s.currentTime);
  const duration = usePlayerStore((s) => s.duration);
  const abLoop = usePlayerStore((s) => s.abLoop);
  const seek = usePlayerStore((s) => s.seek);
  const waveformScrubberEnabled = useSettingsStore((s) => s.waveformScrubberEnabled);
  const [dragTime, setDragTime] = useState<number | null>(null);

  useEffect(() => {
    setDragTime(null);
  }, [currentTrackId]);

  const displayedTime = dragTime ?? currentTime;
  const maxDuration = Math.max(duration, 1);

  return (
    <div className="hidden w-full items-center gap-2.5 sm:flex">
      <span className="w-10 text-right font-mono text-[11px] tabular-nums text-muted-foreground">
        {formatDuration(displayedTime)}
      </span>
      {waveformScrubberEnabled && !isLive && !disabled && currentTrackId ? (
        <WaveformScrubber
          songId={currentTrackId}
          value={displayedTime}
          max={maxDuration}
          disabled={disabled}
          isLive={isLive}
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
          disabled={disabled}
          onValueChange={([v]) => setDragTime(v)}
          onValueCommit={([v]) => {
            setDragTime(null);
            seek(v);
          }}
          className="group flex-1 cursor-pointer"
        />
      )}
      <span className="w-10 font-mono text-[11px] tabular-nums text-muted-foreground">
        {isLive ? 'LIVE' : formatDuration(duration)}
      </span>
    </div>
  );
}

function SleepTimerPopover({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const sleepTimer = usePlayerStore((s) => s.sleepTimer);
  const setSleepTimer = usePlayerStore((s) => s.setSleepTimer);
  const cancelSleepTimer = usePlayerStore((s) => s.cancelSleepTimer);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (sleepTimer.mode !== 'duration' || sleepTimer.endsAt === null) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => {
      const now = Date.now();
      setNowMs(now);
      const latest = usePlayerStore.getState();
      if (
        latest.sleepTimer.mode === 'duration' &&
        latest.sleepTimer.endsAt !== null &&
        now >= latest.sleepTimer.endsAt
      ) {
        if (latest.isPlaying) {
          latest.togglePlay();
        }
        latest.cancelSleepTimer();
        toast.info('Sleep timer ended — playback paused');
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [sleepTimer.mode, sleepTimer.endsAt]);

  const isActive = sleepTimer.mode !== 'off';
  const remainingMs =
    sleepTimer.mode === 'duration' && sleepTimer.endsAt !== null
      ? Math.max(0, sleepTimer.endsAt - nowMs)
      : null;

  const badgeText =
    sleepTimer.mode === 'duration' && remainingMs !== null
      ? formatCountdown(remainingMs)
      : sleepTimer.mode === 'endOfTrack'
        ? '1T'
        : sleepTimer.mode === 'endOfAlbum'
          ? '1A'
          : null;

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size={badgeText ? 'xs' : 'icon-xs'}
          aria-pressed={isActive}
          aria-label="Sleep timer"
          title={
            badgeText
              ? `Sleep timer active (${badgeText})`
              : 'Sleep timer'
          }
          className={cn(
            'hidden sm:inline-flex transition-colors hover:bg-brand/10 hover:text-brand',
            isActive ? 'bg-brand/10 text-brand' : 'text-muted-foreground',
            badgeText && 'gap-1 px-1.5 font-mono text-[10px] tabular-nums',
          )}
        >
          <Timer className="size-3.5" />
          {badgeText && <span>{badgeText}</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-56 space-y-2.5 p-3">
        <div className="flex items-center justify-between">
          <p className="text-xs font-semibold text-foreground">Sleep Timer</p>
          {badgeText && (
            <Badge variant="outline" className="font-mono text-[10px] tabular-nums text-brand">
              {badgeText}
            </Badge>
          )}
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          {SLEEP_TIMER_PRESETS.map((mins) => (
            <Button
              key={mins}
              type="button"
              variant="outline"
              size="xs"
              className="font-mono tabular-nums"
              onClick={() => {
                setSleepTimer('duration', mins);
                onOpenChange(false);
                toast.success(`Sleep timer set for ${mins} minutes`);
              }}
            >
              {mins} min
            </Button>
          ))}
        </div>
        <div className="space-y-1">
          <button
            type="button"
            onClick={() => {
              setSleepTimer('endOfTrack');
              onOpenChange(false);
              toast.success('Will pause at end of current track');
            }}
            className={cn(
              'flex w-full items-center justify-between rounded-md px-2 py-1.5 text-xs transition-colors cursor-pointer',
              sleepTimer.mode === 'endOfTrack'
                ? 'bg-accent font-medium text-foreground'
                : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
            )}
          >
            <span>End of Track</span>
            {sleepTimer.mode === 'endOfTrack' && <Check className="size-3.5 text-brand" />}
          </button>
          <button
            type="button"
            onClick={() => {
              setSleepTimer('endOfAlbum');
              onOpenChange(false);
              toast.success('Will pause at end of current album');
            }}
            className={cn(
              'flex w-full items-center justify-between rounded-md px-2 py-1.5 text-xs transition-colors cursor-pointer',
              sleepTimer.mode === 'endOfAlbum'
                ? 'bg-accent font-medium text-foreground'
                : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
            )}
          >
            <span>End of Album</span>
            {sleepTimer.mode === 'endOfAlbum' && <Check className="size-3.5 text-brand" />}
          </button>
        </div>
        <Separator />
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={!isActive}
          className={cn('w-full justify-center', !isActive && 'opacity-55')}
          onClick={() => {
            cancelSleepTimer();
            onOpenChange(false);
            toast.info('Sleep timer cancelled');
          }}
        >
          <X className="size-3" /> Cancel Timer
        </Button>
      </PopoverContent>
    </Popover>
  );
}

function SpeedAbLoopPopover({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const playbackRate = usePlayerStore((s) => s.playbackRate);
  const abLoop = usePlayerStore((s) => s.abLoop);
  const hasTrack = usePlayerStore((s) => Boolean(s.currentTrack));
  const isLive = usePlayerStore((s) => Boolean(s.radioStation));
  const setPlaybackRate = usePlayerStore((s) => s.setPlaybackRate);
  const setAbLoopA = usePlayerStore((s) => s.setAbLoopA);
  const setAbLoopB = usePlayerStore((s) => s.setAbLoopB);
  const clearAbLoop = usePlayerStore((s) => s.clearAbLoop);

  const hasLoopBounds = abLoop.a !== null && abLoop.b !== null;
  const hasAnyLoop = abLoop.a !== null || abLoop.b !== null;
  const isModified = Math.abs(playbackRate - 1) > 0.001 || hasAnyLoop;

  // Enforce A-B loop jump via store subscription so PlayerBar never re-renders on currentTime ticks
  useEffect(() => {
    if (!hasLoopBounds) return;
    let lastJumpAt = 0;
    return usePlayerStore.subscribe((state) => {
      if (!state.isPlaying) return;
      if (state.abLoop.a === null || state.abLoop.b === null) return;
      if (state.currentTime >= state.abLoop.b) {
        const now = Date.now();
        if (now - lastJumpAt < 350) return;
        lastJumpAt = now;
        state.seek(state.abLoop.a);
      }
    });
  }, [hasLoopBounds]);

  const loopDisabled = !hasTrack || isLive;

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-pressed={isModified}
          aria-label="Playback speed and A-B loop"
          title="Speed & A-B Loop"
          className={cn(
            'hidden md:inline-flex transition-colors hover:bg-brand/10 hover:text-brand',
            isModified ? 'bg-brand/10 text-brand' : 'text-muted-foreground',
          )}
        >
          <Gauge className="size-3.5" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 space-y-3 p-3">
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold text-foreground">Playback Speed</p>
            <div className="flex items-center gap-1.5">
              <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                {playbackRate.toFixed(2)}x
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                disabled={Math.abs(playbackRate - 1) <= 0.001}
                aria-label="Reset playback speed"
                className={cn(Math.abs(playbackRate - 1) <= 0.001 && 'opacity-55')}
                onClick={() => setPlaybackRate(1)}
              >
                <RotateCcw className="size-3" />
              </Button>
            </div>
          </div>
          <Slider
            value={[playbackRate]}
            min={0.5}
            max={2}
            step={0.05}
            onValueChange={([v]) => setPlaybackRate(v)}
            className="group cursor-pointer"
          />
          <div className="grid grid-cols-5 gap-1">
            {PLAYBACK_RATE_PRESETS.map((rate) => {
              const active = Math.abs(playbackRate - rate) < 0.01;
              return (
                <Button
                  key={rate}
                  type="button"
                  variant={active ? 'secondary' : 'outline'}
                  size="xs"
                  className={cn('px-1 font-mono text-[10px] tabular-nums', active && 'text-brand')}
                  onClick={() => setPlaybackRate(rate)}
                >
                  {rate}x
                </Button>
              );
            })}
          </div>
        </div>

        <Separator />

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold text-foreground">A–B Loop</p>
            <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
              {abLoop.a !== null ? formatDuration(abLoop.a) : '—'} /{' '}
              {abLoop.b !== null ? formatDuration(abLoop.b) : '—'}
            </span>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            <Button
              type="button"
              variant={abLoop.a !== null ? 'secondary' : 'outline'}
              size="xs"
              disabled={loopDisabled}
              className={cn(
                abLoop.a !== null && 'border-brand/40 text-brand',
                loopDisabled && 'opacity-55',
              )}
              onClick={() => setAbLoopA(usePlayerStore.getState().currentTime)}
            >
              Set A
            </Button>
            <Button
              type="button"
              variant={abLoop.b !== null ? 'secondary' : 'outline'}
              size="xs"
              disabled={loopDisabled}
              className={cn(
                abLoop.b !== null && 'border-brand/40 text-brand',
                loopDisabled && 'opacity-55',
              )}
              onClick={() => setAbLoopB(usePlayerStore.getState().currentTime)}
            >
              Set B
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={!hasAnyLoop}
              className={cn(!hasAnyLoop && 'opacity-55')}
              onClick={clearAbLoop}
            >
              Clear
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function MiniPlayerButton() {
  const [pipSupported] = useState(() => Boolean(getDocumentPipApi()));
  const [pipActive, setPipActive] = useState(false);
  const pipWindowRef = useRef<Window | null>(null);
  const unsubscribeRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      unsubscribeRef.current?.();
      unsubscribeRef.current = null;
      try {
        pipWindowRef.current?.close();
      } catch {
        // Ignore close errors on teardown
      }
      pipWindowRef.current = null;
    };
  }, []);

  const handleTogglePip = async () => {
    const pip = getDocumentPipApi();
    if (!pip) return;

    if (pipWindowRef.current && !pipWindowRef.current.closed) {
      pipWindowRef.current.close();
      pipWindowRef.current = null;
      setPipActive(false);
      return;
    }

    try {
      const pipWin = await pip.requestWindow({ width: 340, height: 156 });
      pipWindowRef.current = pipWin;
      setPipActive(true);

      const doc = pipWin.document;
      const styles = getComputedStyle(document.documentElement);
      const bg = styles.getPropertyValue('--nr-background').trim() || '#09090b';
      const card = styles.getPropertyValue('--nr-card').trim() || '#0c0c0f';
      const fg = styles.getPropertyValue('--nr-foreground').trim() || '#fafafa';
      const muted = styles.getPropertyValue('--nr-muted-foreground').trim() || '#a1a1aa';
      const border = styles.getPropertyValue('--nr-border').trim() || '#27272a';
      const brand = styles.getPropertyValue('--nr-brand').trim() || '#bcff1f';
      const brandFg = styles.getPropertyValue('--nr-brand-foreground').trim() || '#09090b';

      doc.title = 'NavidromeReworked Mini Player';
      doc.body.style.margin = '0';
      doc.body.style.padding = '12px';
      doc.body.style.background = bg;
      doc.body.style.color = fg;
      doc.body.style.fontFamily = 'system-ui, -apple-system, sans-serif';
      doc.body.style.boxSizing = 'border-box';

      const root = doc.createElement('div');
      root.style.display = 'flex';
      root.style.flexDirection = 'column';
      root.style.gap = '10px';
      root.style.height = '100%';
      root.style.borderRadius = '12px';
      root.style.border = `1px solid ${border}`;
      root.style.background = card;
      root.style.padding = '10px';
      root.style.boxSizing = 'border-box';

      const row = doc.createElement('div');
      row.style.display = 'flex';
      row.style.alignItems = 'center';
      row.style.gap = '10px';

      const cover = doc.createElement('img');
      cover.style.width = '52px';
      cover.style.height = '52px';
      cover.style.borderRadius = '8px';
      cover.style.objectFit = 'cover';
      cover.style.border = `1px solid ${border}`;
      cover.style.flexShrink = '0';
      cover.alt = 'Track artwork';

      const meta = doc.createElement('div');
      meta.style.minWidth = '0';
      meta.style.flex = '1';

      const titleEl = doc.createElement('div');
      titleEl.style.fontSize = '13px';
      titleEl.style.fontWeight = '600';
      titleEl.style.whiteSpace = 'nowrap';
      titleEl.style.overflow = 'hidden';
      titleEl.style.textOverflow = 'ellipsis';

      const artistEl = doc.createElement('div');
      artistEl.style.fontSize = '11px';
      artistEl.style.color = muted;
      artistEl.style.whiteSpace = 'nowrap';
      artistEl.style.overflow = 'hidden';
      artistEl.style.textOverflow = 'ellipsis';

      meta.appendChild(titleEl);
      meta.appendChild(artistEl);
      row.appendChild(cover);
      row.appendChild(meta);

      const barWrap = doc.createElement('div');
      barWrap.style.height = '4px';
      barWrap.style.width = '100%';
      barWrap.style.borderRadius = '999px';
      barWrap.style.background = border;
      barWrap.style.overflow = 'hidden';

      const barFill = doc.createElement('div');
      barFill.style.height = '100%';
      barFill.style.width = '0%';
      barFill.style.background = brand;
      barWrap.appendChild(barFill);

      const controls = doc.createElement('div');
      controls.style.display = 'flex';
      controls.style.alignItems = 'center';
      controls.style.justifyContent = 'center';
      controls.style.gap = '10px';

      const makeBtn = (label: string, accent = false) => {
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.textContent = label;
        btn.style.border = `1px solid ${accent ? brand : border}`;
        btn.style.background = accent ? brand : 'transparent';
        btn.style.color = accent ? brandFg : fg;
        btn.style.borderRadius = '999px';
        btn.style.padding = accent ? '6px 14px' : '5px 10px';
        btn.style.fontSize = '11px';
        btn.style.fontWeight = '600';
        btn.style.cursor = 'pointer';
        return btn;
      };

      const prevBtn = makeBtn('Prev');
      const playBtn = makeBtn('Play', true);
      const nextBtn = makeBtn('Next');

      prevBtn.addEventListener('click', () => usePlayerStore.getState().previous());
      playBtn.addEventListener('click', () => usePlayerStore.getState().togglePlay());
      nextBtn.addEventListener('click', () => usePlayerStore.getState().next());

      controls.appendChild(prevBtn);
      controls.appendChild(playBtn);
      controls.appendChild(nextBtn);

      root.appendChild(row);
      root.appendChild(barWrap);
      root.appendChild(controls);
      doc.body.appendChild(root);

      const sync = () => {
        const state = usePlayerStore.getState();
        const track = state.currentTrack;
        titleEl.textContent = track?.title ?? state.radioStation?.name ?? 'Ready to play';
        artistEl.textContent =
          track?.displayArtist ??
          track?.artist ??
          (state.radioStation ? 'Live Radio' : 'NavidromeReworked');
        playBtn.textContent = state.isPlaying ? 'Pause' : 'Play';
        const pct =
          state.duration > 0 ? Math.max(0, Math.min(100, (state.currentTime / state.duration) * 100)) : 0;
        barFill.style.width = `${pct}%`;

        const rawArt = useAuthStore
          .getState()
          .getClient()
          ?.getCoverArtUrl(track?.coverArt ?? track?.albumId, 160);
        const safeArt =
          rawArt && (rawArt.startsWith('/') || safeExternalUrl(rawArt)) ? rawArt : null;
        if (safeArt) {
          if (cover.getAttribute('src') !== safeArt) {
            cover.setAttribute('src', safeArt);
          }
          cover.style.display = 'block';
        } else {
          cover.style.display = 'none';
        }
      };

      sync();
      unsubscribeRef.current?.();
      unsubscribeRef.current = usePlayerStore.subscribe(sync);

      pipWin.addEventListener('pagehide', () => {
        unsubscribeRef.current?.();
        unsubscribeRef.current = null;
        pipWindowRef.current = null;
        setPipActive(false);
      });
    } catch {
      pipWindowRef.current = null;
      setPipActive(false);
      toast.error('Unable to open mini player window');
    }
  };

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      disabled={!pipSupported}
      aria-pressed={pipActive}
      aria-label="Toggle mini player"
      title={
        pipSupported
          ? pipActive
            ? 'Close mini player'
            : 'Open mini player (Picture-in-Picture)'
          : 'Mini player requires Document Picture-in-Picture support'
      }
      onClick={() => void handleTogglePip()}
      className={cn(
        'hidden md:inline-flex transition-colors hover:bg-brand/10 hover:text-brand',
        pipActive ? 'bg-brand/10 text-brand' : 'text-muted-foreground',
        !pipSupported && 'opacity-55',
      )}
    >
      <PictureInPicture2 className="size-3.5" />
    </Button>
  );
}

export function DeviceConnectPopover({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const sessionId = useAuthStore((s) => s.activeSessionId);
  const [deviceId] = useState(getOrCreateConnectDeviceId);
  const [devices, setDevices] = useState<ConnectDevice[]>([]);
  const [connected, setConnected] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadDevices = async () => {
    if (!sessionId) return;
    setLoading(true);
    setError(null);
    try {
      await connectApi.register({
        id: deviceId,
        name: getDefaultDeviceName(),
        kind: 'web',
      });
      const state = usePlayerStore.getState();
      await connectApi
        .reportState({
          deviceId,
          isPlaying: state.isPlaying,
          currentSong: state.currentTrack,
          currentTime: state.currentTime,
          duration: state.duration,
          volume: state.volume,
          muted: state.muted,
        })
        .catch(() => undefined);
      const res = await connectApi.listDevices();
      setDevices(Array.isArray(res?.devices) ? res.devices : []);
    } catch {
      setError('LAN Connect unavailable on this server.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open || !sessionId) return;
    void loadDevices();
    const unsubscribe = connectApi.subscribeEvents({
      onConnectionChange: setConnected,
      onDevices: (nextDevices) => setDevices(nextDevices),
      onCommand: (command: ConnectCommand) => {
        if (command.targetDeviceId !== deviceId) return;
        const store = usePlayerStore.getState();
        switch (command.type) {
          case 'play':
            if (!store.isPlaying) store.togglePlay();
            break;
          case 'pause':
            if (store.isPlaying) store.togglePlay();
            break;
          case 'togglePlay':
            store.togglePlay();
            break;
          case 'next':
            store.next();
            break;
          case 'previous':
            store.previous();
            break;
          case 'seek':
            if (typeof command.position === 'number') store.seek(command.position);
            break;
          case 'setVolume':
            if (typeof command.volume === 'number') store.setVolume(command.volume);
            break;
          case 'playTrack':
            if (command.song) store.playTrack(command.song);
            break;
          case 'queueTrack':
            if (command.song) store.addToQueue(command.song);
            break;
        }
      },
    });
    return () => {
      unsubscribe();
      setConnected(false);
    };
  }, [open, sessionId, deviceId]);

  const sendRemoteCommand = async (targetDeviceId: string, type: ConnectCommand['type']) => {
    try {
      await connectApi.sendCommand({ targetDeviceId, fromDeviceId: deviceId, type });
    } catch {
      toast.error('Failed to send command to device');
    }
  };

  const remoteCount = devices.filter((d) => d.id !== deviceId).length;

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="LAN Connect devices"
          title="LAN Connect"
          className={cn(
            'hidden sm:inline-flex transition-colors hover:bg-brand/10 hover:text-brand',
            remoteCount > 0 ? 'bg-brand/10 text-brand' : 'text-muted-foreground',
          )}
        >
          <MonitorSpeaker className="size-3.5" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 space-y-2.5 p-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <p className="text-xs font-semibold text-foreground">LAN Connect</p>
            <Badge
              variant={connected ? 'success' : 'secondary'}
              className="h-4 px-1.5 text-[9px]"
            >
              {connected ? 'Live' : 'Idle'}
            </Badge>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Refresh devices"
            disabled={loading || !sessionId}
            onClick={() => void loadDevices()}
          >
            <RefreshCw className={cn('size-3', loading && 'animate-spin')} />
          </Button>
        </div>

        {loading && devices.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-4 text-xs text-muted-foreground">
            <Spinner className="size-3.5" /> Discovering devices...
          </div>
        ) : error ? (
          <p className="py-2 text-xs text-muted-foreground">{error}</p>
        ) : devices.length === 0 ? (
          <p className="py-2 text-xs text-muted-foreground">
            No LAN devices registered yet. Open this app on another device signed into the same account.
          </p>
        ) : (
          <div className="max-h-56 space-y-1.5 overflow-y-auto">
            {devices.map((device) => {
              const isSelf = device.id === deviceId;
              return (
                <div
                  key={device.id}
                  className={cn(
                    'flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-xs',
                    isSelf ? 'border-brand/40 bg-brand/5' : 'border-border bg-background/60',
                  )}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate font-medium text-foreground">{device.name}</span>
                      {isSelf && (
                        <Badge variant="outline" className="h-4 px-1 text-[9px]">
                          This
                        </Badge>
                      )}
                    </div>
                    <p className="truncate text-[10px] text-muted-foreground">
                      {device.currentSong
                        ? `${device.isPlaying ? 'Playing' : 'Paused'}: ${device.currentSong.title}`
                        : device.isPlaying
                          ? 'Playing'
                          : 'Standby'}
                    </p>
                  </div>
                  {!isSelf && (
                    <div className="flex shrink-0 items-center gap-0.5">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Previous on ${device.name}`}
                        onClick={() => void sendRemoteCommand(device.id, 'previous')}
                      >
                        <SkipBack className="size-3" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Toggle play on ${device.name}`}
                        onClick={() => void sendRemoteCommand(device.id, 'togglePlay')}
                      >
                        {device.isPlaying ? (
                          <Pause className="size-3" />
                        ) : (
                          <Play className="size-3" />
                        )}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Next on ${device.name}`}
                        onClick={() => void sendRemoteCommand(device.id, 'next')}
                      >
                        <SkipForward className="size-3" />
                      </Button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </PopoverContent>
    </Popover>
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
  const [qualityPopoverOpen, setQualityPopoverOpen] = useState(false);
  const [sleepPopoverOpen, setSleepPopoverOpen] = useState(false);
  const [speedPopoverOpen, setSpeedPopoverOpen] = useState(false);
  const [connectPopoverOpen, setConnectPopoverOpen] = useState(false);
  const [visible, setVisible] = useState(true);
  const hideTimerRef = useRef<number | null>(null);
  const footerRef = useRef<HTMLElement>(null);
  const lastNonZeroVolumeRef = useRef(volume > 0 ? volume : 0.5);

  const anyPopoverOpen =
    qualityPopoverOpen || sleepPopoverOpen || speedPopoverOpen || connectPopoverOpen;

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
    if (playerPinned || hovered || anyPopoverOpen) return;
    hideTimerRef.current = window.setTimeout(() => {
      setVisible(false);
    }, AUTO_HIDE_DELAY_MS);
  };

  useEffect(() => {
    setVisible(true);
    scheduleHide();
    return clearHideTimer;
  }, [playerPeekNonce, currentTrack?.id, radioStation?.id, isPlaying, playerPinned, hovered, anyPopoverOpen]);

  const revealNow = () => {
    setVisible(true);
    scheduleHide();
  };

  const isShown = visible || playerPinned || hovered || anyPopoverOpen;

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
  const activePreset =
    STREAM_QUALITY_PRESETS.find((p) => p.id === streamQuality) ?? STREAM_QUALITY_PRESETS[0];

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
            'pointer-events-auto relative w-full max-w-6xl overflow-hidden rounded-2xl border border-border/90 bg-card/90 px-3 py-2 sm:px-4 sm:py-2.5 shadow-[var(--nr-dock-shadow)] backdrop-blur-xl transition-all duration-500 ease-[cubic-bezier(0.22,1,0.36,1)]',
            isShown
              ? 'translate-y-0 opacity-100 scale-100'
              : 'pointer-events-none translate-y-[calc(100%+28px)] opacity-0 scale-[0.98]',
          )}
        >
          <SoundwaveCanvas visible={isShown} />

          <div className="relative z-10 flex items-center justify-between gap-2 sm:gap-3">
            {/* Left: Now Playing */}
            <div className="flex min-w-0 flex-1 items-center gap-2.5 sm:w-[24%] sm:min-w-[165px] sm:flex-none sm:gap-3">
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
            <div className="flex shrink-0 flex-col items-center gap-1 sm:max-w-md sm:flex-1">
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

            {/* Right: Quality, Sleep, Speed/A-B, EQ, Connect, Mini, Drawers, Volume, Pin, Fullscreen */}
            <div className="flex shrink-0 items-center justify-end gap-0.5 sm:w-auto sm:min-w-[180px] sm:gap-0.5">
              <Popover open={qualityPopoverOpen} onOpenChange={setQualityPopoverOpen}>
                <PopoverTrigger asChild>
                  <Button variant="outline" size="xs" className="hidden xl:inline-flex font-mono text-[10px]">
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

              <SleepTimerPopover open={sleepPopoverOpen} onOpenChange={setSleepPopoverOpen} />
              <SpeedAbLoopPopover open={speedPopoverOpen} onOpenChange={setSpeedPopoverOpen} />

              <Button
                variant="ghost"
                size="icon-xs"
                asChild
                className="hidden sm:inline-flex text-muted-foreground transition-colors hover:bg-brand/10 hover:text-brand"
              >
                <Link
                  to="/settings"
                  search={{ section: 'playback' }}
                  aria-label="Equalizer and playback settings"
                  title="Equalizer & playback settings"
                >
                  <Sliders className="size-3.5" />
                </Link>
              </Button>

              <DeviceConnectPopover open={connectPopoverOpen} onOpenChange={setConnectPopoverOpen} />
              <MiniPlayerButton />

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
                className="hidden lg:inline-flex"
                onClick={() => toggleRightPanelTab('details')}
                title="Audio Specs"
                aria-label="Toggle audio specs"
              >
                <SlidersHorizontal className="size-3.5" />
              </Button>

              <div className="hidden md:flex items-center gap-1 pl-1">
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
                  className="group w-14 lg:w-16 cursor-pointer"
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
