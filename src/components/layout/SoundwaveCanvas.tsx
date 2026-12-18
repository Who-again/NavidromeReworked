import { useEffect, useRef } from 'react';
import { playerEngine } from '@/lib/audio/playerEngine';
import { usePlayerStore } from '@/stores/playerStore';
import { useSettingsStore } from '@/stores/settingsStore';

function barSeed(index: number): number {
  const x = Math.sin(index * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

export function SoundwaveCanvas({ visible = true }: { visible?: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const muted = usePlayerStore((s) => s.muted);
  const soundwave = useSettingsStore((s) => s.resolvedTheme.soundwave);
  const soundwaveRef = useRef(soundwave);
  const active = isPlaying && !muted;
  const activeRef = useRef(active);
  const visibleRef = useRef(visible);
  const documentHiddenRef = useRef(
    typeof document !== 'undefined' ? document.hidden : false,
  );
  const amplitudeRef = useRef(active ? 1 : 0);
  const barHeightsRef = useRef<Float32Array>(new Float32Array(256));
  const clockRef = useRef(0);
  const rafIdRef = useRef(0);
  const ensureLoopRef = useRef<(() => void) | null>(null);
  const stopLoopRef = useRef<(() => void) | null>(null);
  const gradientsDirtyRef = useRef(true);

  useEffect(() => {
    soundwaveRef.current = soundwave;
    gradientsDirtyRef.current = true;
  }, [soundwave]);

  useEffect(() => {
    activeRef.current = active;
    if (active && visibleRef.current && !documentHiddenRef.current) {
      ensureLoopRef.current?.();
    }
  }, [active]);

  useEffect(() => {
    visibleRef.current = visible;
    if (!visible) {
      stopLoopRef.current?.();
    } else if (activeRef.current && !documentHiddenRef.current) {
      ensureLoopRef.current?.();
    }
  }, [visible]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const bins = new Uint8Array(new ArrayBuffer(128));
    let running = true;
    let cachedBaseGrad: CanvasGradient | null = null;
    let cachedPeakGrad: CanvasGradient | null = null;
    let cachedGradHeight = 0;

    const rebuildGradients = (h: number) => {
      const { baseRgb, peakRgb } = soundwaveRef.current;
      const topY = Math.max(0, h - h * 0.8);
      const base = ctx.createLinearGradient(0, topY, 0, h);
      base.addColorStop(0, `rgba(${baseRgb[0]}, ${baseRgb[1]}, ${baseRgb[2]}, 0.28)`);
      base.addColorStop(1, `rgba(${baseRgb[0]}, ${baseRgb[1]}, ${baseRgb[2]}, 0.04)`);

      const peak = ctx.createLinearGradient(0, topY, 0, h);
      peak.addColorStop(0, `rgba(${peakRgb[0]}, ${peakRgb[1]}, ${peakRgb[2]}, 0.38)`);
      peak.addColorStop(0.55, `rgba(${baseRgb[0]}, ${baseRgb[1]}, ${baseRgb[2]}, 0.22)`);
      peak.addColorStop(1, `rgba(${baseRgb[0]}, ${baseRgb[1]}, ${baseRgb[2]}, 0.04)`);

      cachedBaseGrad = base;
      cachedPeakGrad = peak;
      cachedGradHeight = h;
      gradientsDirtyRef.current = false;
    };

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.floor(rect.width * dpr));
      const h = Math.max(1, Math.floor(rect.height * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        gradientsDirtyRef.current = true;
      }
    };

    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    resize();

    const render = () => {
      rafIdRef.current = 0;
      if (!running || !visibleRef.current || documentHiddenRef.current) return;
      const targetAmp = activeRef.current ? 1 : 0;
      amplitudeRef.current += (targetAmp - amplitudeRef.current) * 0.12;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      if (amplitudeRef.current > 0.005) {
        if (gradientsDirtyRef.current || !cachedBaseGrad || !cachedPeakGrad || cachedGradHeight !== h) {
          rebuildGradients(h);
        }

        clockRef.current += 0.06;
        const clock = clockRef.current;
        const hasLive = playerEngine.getFrequencyData(bins);

        const barW = Math.max(2, Math.round(2.5 * dpr));
        const gap = Math.max(2, Math.round(2.5 * dpr));
        const pitch = barW + gap;
        const barCount = Math.max(24, Math.floor((w + gap) / pitch));
        const totalUsedWidth = barCount * barW + (barCount - 1) * gap;
        const offsetX = Math.max(0, (w - totalUsedWidth) / 2);

        if (barHeightsRef.current.length < barCount) {
          const next = new Float32Array(barCount);
          next.set(barHeightsRef.current);
          barHeightsRef.current = next;
        }
        const barHeights = barHeightsRef.current;

        const maxBarH = h * 0.8;
        const radius = barW / 2;
        const beatPulse = 0.72 + 0.28 * Math.sin(clock * 2.2);
        const amp = amplitudeRef.current;

        for (let i = 0; i < barCount; i++) {
          const s1 = barSeed(i);
          const s2 = barSeed(i + 7919);
          let targetNorm = 0;

          if (hasLive) {
            // Stationary frequency-bin mapping: each bar holds a fixed bin & jumps purely vertically
            const binIdx = 1 + Math.floor(s1 * 48);
            const neighborIdx = Math.min(63, binIdx + 1);
            const rawEnergy = (bins[binIdx] * 0.7 + bins[neighborIdx] * 0.3) / 255;
            const barGain = 0.65 + s2 * 0.45;
            targetNorm = Math.min(1, Math.pow(rawEnergy, 0.82) * barGain);
          } else {
            // Stationary vertical equalizer bounce fallback (zero left-to-right drift)
            const speedA = 1.6 + s1 * 3.4;
            const speedB = 2.8 + s2 * 4.1;
            const bounceA = Math.sin(clock * speedA + s1 * Math.PI * 2) * 0.5 + 0.5;
            const bounceB = Math.cos(clock * speedB + s2 * Math.PI * 2) * 0.5 + 0.5;
            targetNorm = (0.12 + 0.76 * (bounceA * 0.6 + bounceB * 0.4)) * beatPulse;
          }

          targetNorm *= amp;

          const prev = barHeights[i];
          const lerp = targetNorm > prev ? 0.45 : 0.16;
          const smoothed = prev + (targetNorm - prev) * lerp;
          barHeights[i] = smoothed;

          const barH = Math.max(barW, smoothed * maxBarH);
          const x = offsetX + i * pitch;
          const y = h - barH;

          if (smoothed > 0.5) {
            ctx.fillStyle = cachedPeakGrad!;
            ctx.globalAlpha = amp * Math.min(1, 0.74 + (smoothed - 0.5) * 0.52);
          } else {
            ctx.fillStyle = cachedBaseGrad!;
            ctx.globalAlpha = amp * 0.74;
          }
          ctx.beginPath();
          ctx.moveTo(x, h);
          ctx.lineTo(x, y + radius);
          ctx.arc(x + radius, y + radius, radius, Math.PI, 0, false);
          ctx.lineTo(x + barW, h);
          ctx.closePath();
          ctx.fill();
        }
        ctx.globalAlpha = 1;

        rafIdRef.current = requestAnimationFrame(render);
      } else {
        amplitudeRef.current = 0;
        barHeightsRef.current.fill(0);
      }
    };

    const stopLoop = () => {
      if (rafIdRef.current) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = 0;
      }
    };
    stopLoopRef.current = stopLoop;

    const ensureLoop = () => {
      if (!running || !visibleRef.current || documentHiddenRef.current || rafIdRef.current !== 0) {
        return;
      }
      rafIdRef.current = requestAnimationFrame(render);
    };
    ensureLoopRef.current = ensureLoop;

    const handleVisibilityChange = () => {
      documentHiddenRef.current = document.hidden;
      if (document.hidden) {
        stopLoop();
      } else if (activeRef.current && visibleRef.current) {
        ensureLoop();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    if (activeRef.current && visibleRef.current && !documentHiddenRef.current) {
      ensureLoop();
    }

    return () => {
      running = false;
      ensureLoopRef.current = null;
      stopLoopRef.current = null;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      observer.disconnect();
      stopLoop();
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 h-full w-full"
    />
  );
}
