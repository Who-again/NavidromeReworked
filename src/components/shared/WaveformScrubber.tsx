import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import { Slider } from '@/components/ui/slider';
import { useWaveformQuery } from '@/lib/api/features';
import { cn, formatDuration } from '@/lib/utils';
import { useSettingsStore } from '@/stores/settingsStore';

const DEFAULT_BAR_COUNT = 120;
const SEEK_STEP_SECONDS = 5;
const SEEK_STEP_SHIFT_SECONDS = 10;

export interface WaveformScrubberProps {
  songId?: string;
  currentTime: number;
  duration: number;
  disabled?: boolean;
  onSeek: (seconds: number) => void;
  className?: string;
  heightClassName?: string;
  barCount?: number;
  enabled?: boolean;
}

/**
 * Normalizes backend peak arrays (either `0..255` uint8 or `0..1` float) and
 * resamples cleanly to `targetBars` entries in `[0, 1]`.
 */
function normalizePeaks(rawPeaks: number[], targetBars: number): number[] {
  if (targetBars <= 0 || rawPeaks.length === 0) return [];

  let maxVal = 0;
  const cleaned = rawPeaks.map((value) => {
    const safe = Number.isFinite(value) && value > 0 ? value : 0;
    if (safe > maxVal) maxVal = safe;
    return safe;
  });

  const scale = maxVal > 1.5 ? 255 : 1;
  const unit = cleaned.map((v) => Math.max(0, Math.min(1, v / scale)));

  if (unit.length === targetBars) {
    return unit;
  }

  const out = new Array<number>(targetBars);
  if (unit.length > targetBars) {
    for (let i = 0; i < targetBars; i++) {
      const start = Math.floor((i * unit.length) / targetBars);
      const end = Math.max(start + 1, Math.min(unit.length, Math.floor(((i + 1) * unit.length) / targetBars)));
      let bucketMax = 0;
      for (let j = start; j < end; j++) {
        if (unit[j] > bucketMax) bucketMax = unit[j];
      }
      out[i] = bucketMax;
    }
  } else if (unit.length === 1) {
    out.fill(unit[0]);
  } else {
    const maxIdx = unit.length - 1;
    const denom = Math.max(1, targetBars - 1);
    for (let i = 0; i < targetBars; i++) {
      const pos = (i * maxIdx) / denom;
      const lo = Math.min(maxIdx, Math.floor(pos));
      const hi = Math.min(maxIdx, lo + 1);
      const frac = pos - lo;
      out[i] = unit[lo] + (unit[hi] - unit[lo]) * frac;
    }
  }

  return out;
}

export function WaveformScrubber({
  songId,
  currentTime,
  duration,
  disabled = false,
  onSeek,
  className,
  heightClassName = 'h-7',
  barCount = DEFAULT_BAR_COUNT,
  enabled,
}: WaveformScrubberProps) {
  const prefEnabled = useSettingsStore((s) => s.waveformScrubberEnabled);
  const waveformActive = Boolean((enabled ?? prefEnabled) && songId && !disabled);

  const { data, isLoading, isError } = useWaveformQuery(waveformActive ? songId : undefined);

  const [dragTime, setDragTime] = useState<number | null>(null);
  const [hoverRatio, setHoverRatio] = useState<number | null>(null);
  const draggingRef = useRef(false);
  const trackRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    draggingRef.current = false;
    setDragTime(null);
    setHoverRatio(null);
  }, [songId]);

  const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const safeCurrentTime =
    Number.isFinite(currentTime) && currentTime > 0
      ? safeDuration > 0
        ? Math.min(currentTime, safeDuration)
        : currentTime
      : 0;
  const displayedTime = dragTime ?? safeCurrentTime;

  const peaks = useMemo(() => {
    if (!data?.peaks || !Array.isArray(data.peaks) || data.peaks.length === 0) {
      return null;
    }
    return normalizePeaks(data.peaks, barCount);
  }, [data?.peaks, barCount]);

  const showWaveform = waveformActive && !isLoading && !isError && peaks !== null && peaks.length > 0;

  if (!showWaveform) {
    return (
      <Slider
        aria-label="Seek track"
        value={[displayedTime]}
        max={Math.max(safeDuration, 1)}
        step={0.5}
        disabled={disabled || safeDuration <= 0}
        onValueChange={([v]) => setDragTime(v)}
        onValueCommit={([v]) => {
          setDragTime(null);
          onSeek(v);
        }}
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

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (disabled || safeDuration <= 0) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore capture errors in synthetic test environments.
    }
    draggingRef.current = true;
    const ratio = ratioFromClientX(e.clientX);
    setHoverRatio(ratio);
    setDragTime(ratio * safeDuration);
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (disabled || safeDuration <= 0) return;
    const ratio = ratioFromClientX(e.clientX);
    setHoverRatio(ratio);
    if (draggingRef.current) {
      setDragTime(ratio * safeDuration);
    }
  };

  const handlePointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore release errors if capture was never active.
    }
    const targetTime = ratioFromClientX(e.clientX) * safeDuration;
    setDragTime(null);
    onSeek(targetTime);
  };

  const handlePointerCancel = (e: PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore release errors.
    }
    setDragTime(null);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (disabled || safeDuration <= 0) return;
    const step = e.shiftKey ? SEEK_STEP_SHIFT_SECONDS : SEEK_STEP_SECONDS;
    let nextTime: number | null = null;

    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      nextTime = Math.min(safeDuration, safeCurrentTime + step);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      nextTime = Math.max(0, safeCurrentTime - step);
    } else if (e.key === 'Home') {
      nextTime = 0;
    } else if (e.key === 'End') {
      nextTime = safeDuration;
    }

    if (nextTime !== null) {
      e.preventDefault();
      e.stopPropagation();
      setDragTime(null);
      onSeek(nextTime);
    }
  };

  const progressRatio = safeDuration > 0 ? Math.max(0, Math.min(1, displayedTime / safeDuration)) : 0;
  const totalBars = peaks.length;

  return (
    <div
      ref={trackRef}
      role="slider"
      tabIndex={disabled || safeDuration <= 0 ? -1 : 0}
      aria-label="Seek track"
      aria-valuemin={0}
      aria-valuemax={Math.max(0, Math.round(safeDuration))}
      aria-valuenow={Math.max(0, Math.min(Math.round(safeDuration), Math.round(displayedTime)))}
      aria-valuetext={formatDuration(displayedTime)}
      aria-disabled={disabled || undefined}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onPointerLeave={() => {
        if (!draggingRef.current) setHoverRatio(null);
      }}
      onKeyDown={handleKeyDown}
      className={cn(
        'group relative flex flex-1 touch-none items-center gap-px rounded-md px-0.5 select-none outline-none focus-visible:ring-2 focus-visible:ring-ring/60',
        heightClassName,
        disabled || safeDuration <= 0 ? 'cursor-default opacity-55' : 'cursor-pointer',
        className,
      )}
    >
      {peaks.map((peak, idx) => {
        const barRatio = totalBars > 1 ? idx / (totalBars - 1) : 0;
        const isPlayed = barRatio <= progressRatio;
        const isHoveredPreview =
          hoverRatio !== null &&
          ((barRatio > progressRatio && barRatio <= hoverRatio) ||
            (barRatio < progressRatio && barRatio >= hoverRatio));
        const heightPct = Math.max(12, Math.round(peak * 100));

        return (
          <span
            key={idx}
            aria-hidden="true"
            style={{ height: `${heightPct}%` }}
            className={cn(
              'min-w-px flex-1 rounded-full transition-colors duration-75',
              isPlayed
                ? 'bg-brand'
                : isHoveredPreview
                  ? 'bg-brand/45'
                  : 'bg-muted-foreground/30 group-hover:bg-muted-foreground/40',
            )}
          />
        );
      })}

      {hoverRatio !== null && safeDuration > 0 && (
        <span
          aria-hidden="true"
          style={{ left: `clamp(22px, ${(hoverRatio * 100).toFixed(2)}%, calc(100% - 22px))` }}
          className="pointer-events-none absolute -top-6 -translate-x-1/2 rounded border border-border bg-popover px-1.5 py-0.5 font-mono text-[10px] leading-none tabular-nums text-popover-foreground shadow-sm"
        >
          {formatDuration(hoverRatio * safeDuration)}
        </span>
      )}
    </div>
  );
}
