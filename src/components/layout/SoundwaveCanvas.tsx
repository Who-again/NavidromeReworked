import { useEffect, useRef } from 'react';
import { playerEngine } from '@/lib/audio/playerEngine';
import { usePlayerStore } from '@/stores/playerStore';
import { useSettingsStore } from '@/stores/settingsStore';

function barSeed(index: number): number {
  const x = Math.sin(index * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

export function SoundwaveCanvas() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const muted = usePlayerStore((s) => s.muted);
  const soundwave = useSettingsStore((s) => s.resolvedTheme.soundwave);
  const soundwaveRef = useRef(soundwave);
  const active = isPlaying && !muted;
  const activeRef = useRef(active);
  const amplitudeRef = useRef(active ? 1 : 0);
  const barHeightsRef = useRef<Float32Array>(new Float32Array(256));
  const clockRef = useRef(0);
  const rafIdRef = useRef(0);
  const ensureLoopRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    soundwaveRef.current = soundwave;
  }, [soundwave]);

  useEffect(() => {
    activeRef.current = active;
    if (active) {
      ensureLoopRef.current?.();
    }
  }, [active]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const bins = new Uint8Array(new ArrayBuffer(128));
    let running = true;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.floor(rect.width * dpr));
      const h = Math.max(1, Math.floor(rect.height * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
    };

    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    resize();

    const render = () => {
      rafIdRef.current = 0;
      if (!running) return;
      const targetAmp = activeRef.current ? 1 : 0;
      amplitudeRef.current += (targetAmp - amplitudeRef.current) * 0.12;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      if (amplitudeRef.current > 0.005) {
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

          targetNorm *= amplitudeRef.current;

          const prev = barHeights[i];
          const lerp = targetNorm > prev ? 0.45 : 0.16;
          const smoothed = prev + (targetNorm - prev) * lerp;
          barHeights[i] = smoothed;

          const barH = Math.max(barW, smoothed * maxBarH);
          const x = offsetX + i * pitch;
          const y = h - barH;

          const { baseRgb, peakRgb } = soundwaveRef.current;
          const grad = ctx.createLinearGradient(0, y, 0, h);
          if (smoothed > 0.5) {
            const peakBlend = Math.min(1, (smoothed - 0.5) / 0.42);
            const topAlpha = 0.22 + peakBlend * 0.16;
            const r = Math.round(baseRgb[0] + (peakRgb[0] - baseRgb[0]) * peakBlend);
            const g = Math.round(baseRgb[1] + (peakRgb[1] - baseRgb[1]) * peakBlend);
            const b = Math.round(baseRgb[2] + (peakRgb[2] - baseRgb[2]) * peakBlend);
            grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${topAlpha * amplitudeRef.current})`);
          } else {
            grad.addColorStop(0, `rgba(${baseRgb[0]}, ${baseRgb[1]}, ${baseRgb[2]}, ${0.2 * amplitudeRef.current})`);
          }
          grad.addColorStop(1, `rgba(${baseRgb[0]}, ${baseRgb[1]}, ${baseRgb[2]}, ${0.03 * amplitudeRef.current})`);

          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.moveTo(x, h);
          ctx.lineTo(x, y + radius);
          ctx.arc(x + radius, y + radius, radius, Math.PI, 0, false);
          ctx.lineTo(x + barW, h);
          ctx.closePath();
          ctx.fill();
        }

        rafIdRef.current = requestAnimationFrame(render);
      } else {
        amplitudeRef.current = 0;
        barHeightsRef.current.fill(0);
      }
    };

    const ensureLoop = () => {
      if (!running || rafIdRef.current !== 0) return;
      rafIdRef.current = requestAnimationFrame(render);
    };
    ensureLoopRef.current = ensureLoop;

    if (activeRef.current || amplitudeRef.current > 0.005) {
      ensureLoop();
    }

    return () => {
      running = false;
      ensureLoopRef.current = null;
      observer.disconnect();
      if (rafIdRef.current) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = 0;
      }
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
