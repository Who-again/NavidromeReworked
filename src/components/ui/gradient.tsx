import type { CSSProperties, ReactNode } from 'react';
import { useMemo } from 'react';
import { mixOklabHex } from '@/lib/theme/colorMath';
import { useSettingsStore } from '@/stores/settingsStore';
import { cn } from '@/lib/utils';

export type GradientType = 'radial' | 'conic' | 'linear';
export type GradientOrigin = 'top' | 'bottom' | 'left' | 'right' | 'center' | 'top-right';

export interface GradientProps {
  colors?: string[];
  type?: GradientType;
  origin?: GradientOrigin;
  scale?: number;
  angle?: number;
  grain?: number;
  animate?: boolean;
  className?: string;
  children?: ReactNode;
}

const ORIGIN_POSITION: Record<GradientOrigin, string> = {
  top: '50% 0%',
  bottom: '50% 100%',
  left: '0% 50%',
  right: '100% 50%',
  center: '50% 50%',
  'top-right': '84% 12%',
};

const SECONDARY_ORIGIN: Record<GradientOrigin, string> = {
  top: '20% 85%',
  bottom: '80% 15%',
  left: '85% 75%',
  right: '15% 25%',
  center: '18% 82%',
  'top-right': '14% 88%',
};

const GRAIN_DATA_URI =
  "url(\"data:image/svg+xml,%3Csvg viewBox='0 0 180 180' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.82' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E\")";

/** Applies percentage alpha to any valid CSS color token via `color-mix`. */
export function withAlpha(color: string, pct: number): string {
  return `color-mix(in srgb, ${color} ${pct}%, transparent)`;
}

/** Builds multi-layer CSS gradient background strings for the given color stops and geometry. */
export function buildGradientImages({
  stops,
  type,
  origin,
  scale,
  angle,
}: {
  stops: string[];
  type: GradientType;
  origin: GradientOrigin;
  scale: number;
  angle: number;
}): { baseImage: string; glowImage: string } {
  const primaryPos = ORIGIN_POSITION[origin];
  const secondaryPos = SECONDARY_ORIGIN[origin];
  const primaryExtent = `${Math.round(92 * scale)}% ${Math.round(88 * scale)}%`;
  const secondaryExtent = `${Math.round(78 * scale)}% ${Math.round(74 * scale)}%`;

  const c0 = stops[0];
  const c1 = stops[1] ?? c0;
  const c2 = stops[2] ?? c1;
  const c3 = stops[stops.length - 1] ?? c2;

  if (type === 'conic') {
    return {
      baseImage: `conic-gradient(from ${angle}deg at ${primaryPos}, ${c0} 0deg, ${c2} 115deg, ${c3} 210deg, ${c1} 305deg, ${c0} 360deg)`,
      glowImage: `radial-gradient(ellipse ${secondaryExtent} at ${secondaryPos}, ${withAlpha(c2, 60)} 0%, ${withAlpha(c1, 27)} 45%, transparent 78%)`,
    };
  }

  if (type === 'linear') {
    return {
      baseImage: `linear-gradient(${angle}deg, ${c0} 0%, ${c1} 38%, ${c2} 72%, ${c3} 100%)`,
      glowImage: `radial-gradient(ellipse ${primaryExtent} at ${primaryPos}, ${withAlpha(c3, 53)} 0%, ${withAlpha(c2, 20)} 48%, transparent 76%)`,
    };
  }

  return {
    baseImage: [
      `radial-gradient(ellipse ${primaryExtent} at ${primaryPos}, ${c3} 0%, ${withAlpha(c2, 80)} 36%, ${withAlpha(c1, 60)} 66%, ${c0} 100%)`,
      `linear-gradient(${angle}deg, ${c0} 0%, ${c1} 52%, ${c0} 100%)`,
    ].join(', '),
    glowImage: `radial-gradient(ellipse ${secondaryExtent} at ${secondaryPos}, ${withAlpha(c2, 67)} 0%, ${withAlpha(c1, 33)} 46%, transparent 78%)`,
  };
}

/**
 * Pure GPU-composited ShadCN-style multi-stop gradient surface.
 * Uses CSS gradients rather than WebGL canvas so container resize transitions never flash or lose color.
 */
export function Gradient({
  colors,
  type = 'radial',
  origin = 'top-right',
  scale = 1,
  angle = 135,
  grain = 0.04,
  animate = true,
  className,
  children,
}: GradientProps) {
  const resolvedTheme = useSettingsStore((s) => s.resolvedTheme);

  const stops = useMemo(() => {
    if (colors && colors.length >= 2) {
      return colors;
    }
    const { background, card, brand } = resolvedTheme.tokens;
    const isLight = resolvedTheme.mode === 'light';
    return [
      background,
      mixOklabHex(background, brand, isLight ? 0.14 : 0.11),
      mixOklabHex(card, brand, isLight ? 0.24 : 0.19),
      mixOklabHex(background, brand, isLight ? 0.36 : 0.28),
    ];
  }, [colors, resolvedTheme]);

  const { baseImage, glowImage } = useMemo(
    () => buildGradientImages({ stops, type, origin, scale, angle }),
    [angle, origin, scale, stops, type],
  );

  const baseStyle: CSSProperties = {
    backgroundColor: stops[0],
    backgroundImage: baseImage,
  };

  const glowStyle: CSSProperties = {
    backgroundImage: glowImage,
    animation: animate ? 'nr-gradient-drift 18s ease-in-out infinite alternate' : undefined,
  };

  return (
    <div
      data-slot="gradient"
      className={cn('relative isolate overflow-hidden', className)}
      style={baseStyle}
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -inset-[12%] -z-10 transform-gpu will-change-transform"
        style={glowStyle}
      />
      {grain > 0 && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 -z-10 mix-blend-overlay"
          style={{
            backgroundImage: GRAIN_DATA_URI,
            opacity: grain,
          }}
        />
      )}
      {children}
    </div>
  );
}
