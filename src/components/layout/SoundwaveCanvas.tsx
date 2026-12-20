import { useEffect, useRef } from 'react';
import { playerEngine } from '@/lib/audio/playerEngine';
import { usePlayerStore } from '@/stores/playerStore';
import { useSettingsStore, type VisualizerStyle } from '@/stores/settingsStore';

type TimeDomainCapableEngine = typeof playerEngine & {
  getTimeDomainData?: (target: Uint8Array<ArrayBuffer>) => boolean;
};

function barSeed(index: number): number {
  const x = Math.sin(index * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

function drawCapsule(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.min(radius, width * 0.5, height * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.arc(x + width - r, y + r, r, -Math.PI / 2, 0, false);
  ctx.lineTo(x + width, y + height - r);
  ctx.arc(x + width - r, y + height - r, r, 0, Math.PI / 2, false);
  ctx.lineTo(x + r, y + height);
  ctx.arc(x + r, y + height - r, r, Math.PI / 2, Math.PI, false);
  ctx.lineTo(x, y + r);
  ctx.arc(x + r, y + r, r, Math.PI, Math.PI * 1.5, false);
  ctx.closePath();
  ctx.fill();
}

export function SoundwaveCanvas({ visible = true }: { visible?: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const muted = usePlayerStore((s) => s.muted);
  const soundwave = useSettingsStore((s) => s.resolvedTheme.soundwave);
  const visualizerStyle = useSettingsStore((s) => s.visualizerStyle);

  const soundwaveRef = useRef(soundwave);
  const styleRef = useRef<VisualizerStyle>(visualizerStyle);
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
    styleRef.current = visualizerStyle;
    gradientsDirtyRef.current = true;
  }, [visualizerStyle]);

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
    const timeDomain = new Uint8Array(new ArrayBuffer(256));
    const engine = playerEngine as TimeDomainCapableEngine;
    let running = true;

    let cachedBaseGrad: CanvasGradient | null = null;
    let cachedPeakGrad: CanvasGradient | null = null;
    let cachedMirrorBaseGrad: CanvasGradient | null = null;
    let cachedMirrorPeakGrad: CanvasGradient | null = null;
    let cachedLineGrad: CanvasGradient | null = null;
    let cachedGradWidth = 0;
    let cachedGradHeight = 0;

    const rebuildGradients = (w: number, h: number) => {
      const { baseRgb, peakRgb } = soundwaveRef.current;
      const topY = Math.max(0, h - h * 0.8);

      const base = ctx.createLinearGradient(0, topY, 0, h);
      base.addColorStop(0, `rgba(${baseRgb[0]}, ${baseRgb[1]}, ${baseRgb[2]}, 0.28)`);
      base.addColorStop(1, `rgba(${baseRgb[0]}, ${baseRgb[1]}, ${baseRgb[2]}, 0.04)`);

      const peak = ctx.createLinearGradient(0, topY, 0, h);
      peak.addColorStop(0, `rgba(${peakRgb[0]}, ${peakRgb[1]}, ${peakRgb[2]}, 0.38)`);
      peak.addColorStop(0.55, `rgba(${baseRgb[0]}, ${baseRgb[1]}, ${baseRgb[2]}, 0.22)`);
      peak.addColorStop(1, `rgba(${baseRgb[0]}, ${baseRgb[1]}, ${baseRgb[2]}, 0.04)`);

      const mirrorBase = ctx.createLinearGradient(0, 0, 0, h);
      mirrorBase.addColorStop(0, `rgba(${baseRgb[0]}, ${baseRgb[1]}, ${baseRgb[2]}, 0.30)`);
      mirrorBase.addColorStop(0.5, `rgba(${baseRgb[0]}, ${baseRgb[1]}, ${baseRgb[2]}, 0.08)`);
      mirrorBase.addColorStop(1, `rgba(${baseRgb[0]}, ${baseRgb[1]}, ${baseRgb[2]}, 0.30)`);

      const mirrorPeak = ctx.createLinearGradient(0, 0, 0, h);
      mirrorPeak.addColorStop(0, `rgba(${peakRgb[0]}, ${peakRgb[1]}, ${peakRgb[2]}, 0.42)`);
      mirrorPeak.addColorStop(0.32, `rgba(${baseRgb[0]}, ${baseRgb[1]}, ${baseRgb[2]}, 0.20)`);
      mirrorPeak.addColorStop(0.5, `rgba(${baseRgb[0]}, ${baseRgb[1]}, ${baseRgb[2]}, 0.09)`);
      mirrorPeak.addColorStop(0.68, `rgba(${baseRgb[0]}, ${baseRgb[1]}, ${baseRgb[2]}, 0.20)`);
      mirrorPeak.addColorStop(1, `rgba(${peakRgb[0]}, ${peakRgb[1]}, ${peakRgb[2]}, 0.42)`);

      const lineGrad = ctx.createLinearGradient(0, 0, Math.max(1, w), 0);
      lineGrad.addColorStop(0, `rgba(${baseRgb[0]}, ${baseRgb[1]}, ${baseRgb[2]}, 0.06)`);
      lineGrad.addColorStop(0.25, `rgba(${baseRgb[0]}, ${baseRgb[1]}, ${baseRgb[2]}, 0.28)`);
      lineGrad.addColorStop(0.5, `rgba(${peakRgb[0]}, ${peakRgb[1]}, ${peakRgb[2]}, 0.44)`);
      lineGrad.addColorStop(0.75, `rgba(${baseRgb[0]}, ${baseRgb[1]}, ${baseRgb[2]}, 0.28)`);
      lineGrad.addColorStop(1, `rgba(${baseRgb[0]}, ${baseRgb[1]}, ${baseRgb[2]}, 0.06)`);

      cachedBaseGrad = base;
      cachedPeakGrad = peak;
      cachedMirrorBaseGrad = mirrorBase;
      cachedMirrorPeakGrad = mirrorPeak;
      cachedLineGrad = lineGrad;
      cachedGradWidth = w;
      cachedGradHeight = h;
      gradientsDirtyRef.current = false;
    };

    const ensureBarHeights = (barCount: number): Float32Array => {
      if (barHeightsRef.current.length < barCount) {
        const next = new Float32Array(barCount);
        next.set(barHeightsRef.current);
        barHeightsRef.current = next;
      }
      return barHeightsRef.current;
    };

    const sampleBarTarget = (
      i: number,
      hasLive: boolean,
      clock: number,
      beatPulse: number,
      amp: number,
    ): number => {
      const s1 = barSeed(i);
      const s2 = barSeed(i + 7919);
      let targetNorm = 0;

      if (hasLive) {
        // Stationary frequency-bin mapping: each bar holds a fixed bin & jumps purely vertically.
        const binIdx = 1 + Math.floor(s1 * 48);
        const neighborIdx = Math.min(63, binIdx + 1);
        const rawEnergy = (bins[binIdx] * 0.7 + bins[neighborIdx] * 0.3) / 255;
        const barGain = 0.65 + s2 * 0.45;
        targetNorm = Math.min(1, Math.pow(rawEnergy, 0.82) * barGain);
      } else {
        // Stationary vertical equalizer bounce fallback (zero left-to-right drift).
        const speedA = 1.6 + s1 * 3.4;
        const speedB = 2.8 + s2 * 4.1;
        const bounceA = Math.sin(clock * speedA + s1 * Math.PI * 2) * 0.5 + 0.5;
        const bounceB = Math.cos(clock * speedB + s2 * Math.PI * 2) * 0.5 + 0.5;
        targetNorm = (0.12 + 0.76 * (bounceA * 0.6 + bounceB * 0.4)) * beatPulse;
      }

      return targetNorm * amp;
    };

    const renderBars = (
      w: number,
      h: number,
      dpr: number,
      hasLive: boolean,
      clock: number,
      beatPulse: number,
      amp: number,
      mirrored: boolean,
    ) => {
      const barW = Math.max(2, Math.round(2.5 * dpr));
      const gap = Math.max(2, Math.round(2.5 * dpr));
      const pitch = barW + gap;
      const barCount = Math.max(24, Math.floor((w + gap) / pitch));
      const totalUsedWidth = barCount * barW + (barCount - 1) * gap;
      const offsetX = Math.max(0, (w - totalUsedWidth) / 2);
      const barHeights = ensureBarHeights(barCount);

      const maxBarH = mirrored ? h * 0.78 : h * 0.8;
      const radius = barW / 2;
      const centerY = h * 0.5;
      const baseFill = mirrored ? cachedMirrorBaseGrad! : cachedBaseGrad!;
      const peakFill = mirrored ? cachedMirrorPeakGrad! : cachedPeakGrad!;

      for (let i = 0; i < barCount; i++) {
        const targetNorm = sampleBarTarget(i, hasLive, clock, beatPulse, amp);
        const prev = barHeights[i];
        const lerp = targetNorm > prev ? 0.45 : 0.16;
        const smoothed = prev + (targetNorm - prev) * lerp;
        barHeights[i] = smoothed;

        const barH = Math.max(barW, smoothed * maxBarH);
        const x = offsetX + i * pitch;

        if (smoothed > 0.5) {
          ctx.fillStyle = peakFill;
          ctx.globalAlpha = amp * Math.min(1, 0.74 + (smoothed - 0.5) * 0.52);
        } else {
          ctx.fillStyle = baseFill;
          ctx.globalAlpha = amp * 0.74;
        }

        if (mirrored) {
          drawCapsule(ctx, x, centerY - barH * 0.5, barW, barH, radius);
        } else {
          const y = h - barH;
          ctx.beginPath();
          ctx.moveTo(x, h);
          ctx.lineTo(x, y + radius);
          ctx.arc(x + radius, y + radius, radius, Math.PI, 0, false);
          ctx.lineTo(x + barW, h);
          ctx.closePath();
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
    };

    const renderOscilloscope = (
      w: number,
      h: number,
      dpr: number,
      clock: number,
      beatPulse: number,
      amp: number,
    ) => {
      const { baseRgb, peakRgb } = soundwaveRef.current;
      const centerY = h * 0.5;
      const maxOffset = h * 0.36 * amp;
      const hasTimeDomain =
        typeof engine.getTimeDomainData === 'function' && engine.getTimeDomainData(timeDomain);

      // Subtle center reference line.
      ctx.strokeStyle = `rgba(${baseRgb[0]}, ${baseRgb[1]}, ${baseRgb[2]}, 0.12)`;
      ctx.lineWidth = Math.max(1, dpr * 0.75);
      ctx.beginPath();
      ctx.moveTo(0, centerY);
      ctx.lineTo(w, centerY);
      ctx.stroke();

      const sampleCount = hasTimeDomain ? 96 : 80;
      const stepX = w / (sampleCount - 1);

      const sampleY = (idx: number, phaseOffset: number, scale: number): number => {
        if (hasTimeDomain) {
          const tdIdx = Math.min(
            timeDomain.length - 1,
            Math.floor((idx / (sampleCount - 1)) * (timeDomain.length - 1)),
          );
          const norm = (timeDomain[tdIdx] - 128) / 128;
          return centerY + norm * maxOffset * scale;
        }
        const t = idx / (sampleCount - 1);
        const envelope = Math.sin(t * Math.PI);
        const wave =
          Math.sin(t * Math.PI * 5 + clock * 1.45 + phaseOffset) * 0.62 +
          Math.sin(t * Math.PI * 11 - clock * 0.95 + phaseOffset * 0.6) * 0.38;
        return centerY + wave * envelope * beatPulse * maxOffset * 0.85 * scale;
      };

      const strokeWave = (phaseOffset: number, scale: number, width: number, alpha: number, usePeak: boolean) => {
        ctx.beginPath();
        let prevX = 0;
        let prevY = sampleY(0, phaseOffset, scale);
        ctx.moveTo(prevX, prevY);
        for (let i = 1; i < sampleCount; i++) {
          const x = i * stepX;
          const y = sampleY(i, phaseOffset, scale);
          const midX = (prevX + x) * 0.5;
          const midY = (prevY + y) * 0.5;
          ctx.quadraticCurveTo(prevX, prevY, midX, midY);
          prevX = x;
          prevY = y;
        }
        ctx.lineTo(w, prevY);
        ctx.strokeStyle = usePeak
          ? `rgba(${peakRgb[0]}, ${peakRgb[1]}, ${peakRgb[2]}, 0.35)`
          : cachedLineGrad!;
        ctx.lineWidth = width;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.globalAlpha = alpha * amp;
        ctx.stroke();
      };

      strokeWave(0.65, 0.72, Math.max(1.2, 1.5 * dpr), 0.42, true);
      strokeWave(0, 1.0, Math.max(1.8, 2.2 * dpr), 0.92, false);
      ctx.globalAlpha = 1;
    };

    const renderVinyl = (
      w: number,
      h: number,
      dpr: number,
      hasLive: boolean,
      clock: number,
      beatPulse: number,
      amp: number,
    ) => {
      const { baseRgb, peakRgb } = soundwaveRef.current;
      let energy = 0;
      if (hasLive) {
        let sum = 0;
        for (let i = 1; i <= 24; i++) {
          sum += bins[i];
        }
        energy = Math.min(1, sum / (24 * 255));
      } else {
        energy = 0.25 + 0.55 * beatPulse;
      }

      const centerX = w * 0.5;
      const centerY = h * 0.5;
      const maxRx = Math.min(w * 0.46, h * 4.2);
      const maxRy = h * 0.44;
      const rot = clock * 0.55;

      // Subtle spinning elliptical vinyl groove arcs sized for the thin horizontal strip.
      for (let ring = 0; ring < 3; ring++) {
        const ringRatio = 0.48 + ring * 0.26;
        const pulse = 1 + (energy * 0.08 * amp) * Math.sin(clock * 2.2 + ring * 1.1);
        const rx = maxRx * ringRatio * pulse;
        const ry = Math.max(6 * dpr, maxRy * ringRatio * pulse);
        const startA = rot * (ring % 2 === 0 ? 1 : -0.75) + ring * 1.9;

        ctx.beginPath();
        ctx.ellipse(centerX, centerY, rx, ry, 0, startA, startA + Math.PI * 0.58);
        ctx.strokeStyle =
          ring === 1
            ? `rgba(${peakRgb[0]}, ${peakRgb[1]}, ${peakRgb[2]}, ${(0.28 + energy * 0.16) * amp})`
            : `rgba(${baseRgb[0]}, ${baseRgb[1]}, ${baseRgb[2]}, ${(0.12 + energy * 0.08) * amp})`;
        ctx.lineWidth = Math.max(1.2, (ring === 1 ? 1.8 : 1.1) * dpr);
        ctx.lineCap = 'round';
        ctx.stroke();

        ctx.beginPath();
        ctx.ellipse(centerX, centerY, rx, ry, 0, startA + Math.PI, startA + Math.PI * 1.58);
        ctx.stroke();
      }

      // Subtle bottom horizontal tick readout along the strip (stationary horizontally).
      const tickCount = 36;
      const tickW = Math.max(2, Math.round(3 * dpr));
      const tickSpan = Math.min(w * 0.72, 420 * dpr);
      const tickStep = tickCount > 1 ? (tickSpan - tickW) / (tickCount - 1) : 0;
      const startX = (w - tickSpan) * 0.5;
      const barHeights = ensureBarHeights(tickCount);

      for (let i = 0; i < tickCount; i++) {
        const targetNorm = sampleBarTarget(i, hasLive, clock, beatPulse, amp);
        const prev = barHeights[i];
        const smoothed = prev + (targetNorm - prev) * (targetNorm > prev ? 0.38 : 0.14);
        barHeights[i] = smoothed;

        const centerWeight = 1 - Math.abs((i / (tickCount - 1)) * 2 - 1);
        const tickH = Math.max(2 * dpr, smoothed * h * (0.14 + 0.16 * centerWeight));
        const x = startX + i * tickStep;
        const y = h - tickH;

        ctx.fillStyle = smoothed > 0.5 ? cachedPeakGrad! : cachedBaseGrad!;
        ctx.globalAlpha = amp * (0.28 + 0.42 * centerWeight);
        drawCapsule(ctx, x, y, tickW, tickH, tickW * 0.5);
      }
      ctx.globalAlpha = 1;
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
        if (
          gradientsDirtyRef.current ||
          !cachedBaseGrad ||
          !cachedPeakGrad ||
          !cachedMirrorBaseGrad ||
          !cachedMirrorPeakGrad ||
          !cachedLineGrad ||
          cachedGradWidth !== w ||
          cachedGradHeight !== h
        ) {
          rebuildGradients(w, h);
        }

        clockRef.current += 0.06;
        const clock = clockRef.current;
        const hasLive = playerEngine.getFrequencyData(bins);
        const beatPulse = 0.72 + 0.28 * Math.sin(clock * 2.2);
        const amp = amplitudeRef.current;
        const style = styleRef.current;

        if (style === 'mirror') {
          renderBars(w, h, dpr, hasLive, clock, beatPulse, amp, true);
        } else if (style === 'oscilloscope') {
          renderOscilloscope(w, h, dpr, clock, beatPulse, amp);
        } else if (style === 'vinyl') {
          renderVinyl(w, h, dpr, hasLive, clock, beatPulse, amp);
        } else {
          renderBars(w, h, dpr, hasLive, clock, beatPulse, amp, false);
        }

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
