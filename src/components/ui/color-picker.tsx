import * as React from 'react';
import { Check, Pipette } from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  hexToHsl,
  hexToHsv,
  hexToRgb,
  hslToHex,
  hsvToHex,
  normalizeHex,
  rgbToHex,
  type HslColor,
  type HsvColor,
} from '@/lib/theme/colorMath';
import { InputGroup, InputGroupAddon } from '@/components/ui/input-group';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';

export type ColorPickerFormat = 'hex' | 'rgb' | 'hsl';

interface EyeDropperConstructor {
  new (): { open: () => Promise<{ sRGBHex: string }> };
}

interface ColorPickerContextValue {
  hex: string;
  hsv: HsvColor;
  format: ColorPickerFormat;
  disabled: boolean;
  setFormat: (format: ColorPickerFormat) => void;
  setFromHsv: (next: HsvColor) => void;
  setFromHex: (nextHex: string) => void;
}

const ColorPickerContext = React.createContext<ColorPickerContextValue | null>(null);

function useColorPickerContext(): ColorPickerContextValue {
  const ctx = React.useContext(ColorPickerContext);
  if (!ctx) {
    throw new Error('ColorPicker compound components must be used inside <ColorPicker>');
  }
  return ctx;
}

export interface ColorPickerProps {
  value: string;
  onValueChange: (hex: string) => void;
  defaultFormat?: ColorPickerFormat;
  disabled?: boolean;
  className?: string;
  children: React.ReactNode;
}

export function ColorPicker({
  value,
  onValueChange,
  defaultFormat = 'hex',
  disabled = false,
  className,
  children,
}: ColorPickerProps) {
  const normalizedValue = normalizeHex(value) ?? '#09090b';
  const [hsv, setHsv] = React.useState<HsvColor>(() => hexToHsv(normalizedValue));
  const [format, setFormat] = React.useState<ColorPickerFormat>(defaultFormat);
  const [open, setOpen] = React.useState(false);

  React.useEffect(() => {
    const currentFromHsv = hsvToHex(hsv.h, hsv.s, hsv.v);
    if (normalizedValue !== currentFromHsv) {
      const incoming = hexToHsv(normalizedValue);
      // Preserve existing hue if incoming color is achromatic (grayscale/black/white)
      setHsv((prev) => ({
        h: incoming.s === 0 ? prev.h : incoming.h,
        s: incoming.s,
        v: incoming.v,
      }));
    }
  }, [normalizedValue, hsv.h, hsv.s, hsv.v]);

  const setFromHsv = React.useCallback(
    (next: HsvColor) => {
      const clamped: HsvColor = {
        h: ((Math.round(next.h) % 360) + 360) % 360,
        s: Math.max(0, Math.min(100, Math.round(next.s))),
        v: Math.max(0, Math.min(100, Math.round(next.v))),
      };
      setHsv(clamped);
      const nextHex = hsvToHex(clamped.h, clamped.s, clamped.v);
      if (nextHex !== normalizedValue) {
        onValueChange(nextHex);
      }
    },
    [normalizedValue, onValueChange],
  );

  const setFromHex = React.useCallback(
    (rawHex: string) => {
      const norm = normalizeHex(rawHex);
      if (!norm) return;
      const incoming = hexToHsv(norm);
      setHsv((prev) => ({
        h: incoming.s === 0 ? prev.h : incoming.h,
        s: incoming.s,
        v: incoming.v,
      }));
      if (norm !== normalizedValue) {
        onValueChange(norm);
      }
    },
    [normalizedValue, onValueChange],
  );

  const ctx = React.useMemo<ColorPickerContextValue>(
    () => ({
      hex: normalizedValue,
      hsv,
      format,
      disabled,
      setFormat,
      setFromHsv,
      setFromHex,
    }),
    [normalizedValue, hsv, format, disabled, setFromHsv, setFromHex],
  );

  return (
    <ColorPickerContext.Provider value={ctx}>
      <Popover open={disabled ? false : open} onOpenChange={(next) => !disabled && setOpen(next)}>
        <div className={cn('w-full', className)}>{children}</div>
      </Popover>
    </ColorPickerContext.Provider>
  );
}

export function ColorPickerControl({
  className,
  children,
  ...props
}: React.ComponentProps<typeof InputGroup>) {
  const { disabled } = useColorPickerContext();
  return (
    <InputGroup
      data-disabled={disabled ? 'true' : undefined}
      className={cn(
        'h-9 bg-background/70 px-1.5 gap-1',
        disabled && 'cursor-not-allowed opacity-60',
        className,
      )}
      {...props}
    >
      {children}
    </InputGroup>
  );
}

export function ColorPickerTrigger({
  className,
  children,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  const { disabled } = useColorPickerContext();
  return (
    <InputGroupAddon align="inline-start" className="p-0">
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          className={cn(
            'inline-flex shrink-0 items-center justify-center rounded-sm outline-none focus-visible:ring-1 focus-visible:ring-ring cursor-pointer disabled:cursor-not-allowed',
            className,
          )}
          {...props}
        >
          {children}
        </button>
      </PopoverTrigger>
    </InputGroupAddon>
  );
}

export function ColorPickerSwatchPreview({ className }: { className?: string }) {
  const { hex } = useColorPickerContext();
  return (
    <span
      className={cn('block h-6 w-7 rounded-sm border border-border/80 shadow-xs', className)}
      style={{ backgroundColor: hex }}
      aria-hidden="true"
    />
  );
}

export interface ColorPickerInputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> {}

export function ColorPickerInput({ className, ...props }: ColorPickerInputProps) {
  const { hex, disabled, setFromHex } = useColorPickerContext();
  const [draft, setDraft] = React.useState(hex);

  React.useEffect(() => {
    setDraft(hex);
  }, [hex]);

  const commit = () => {
    const norm = normalizeHex(draft);
    if (norm) {
      setDraft(norm);
      setFromHex(norm);
    } else {
      setDraft(hex);
    }
  };

  return (
    <input
      type="text"
      value={draft}
      disabled={disabled}
      spellCheck={false}
      maxLength={7}
      onChange={(e) => {
        const raw = e.target.value;
        setDraft(raw);
        if (/^#[0-9a-fA-F]{6}$/.test(raw.trim())) {
          setFromHex(raw);
        }
      }}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
        }
      }}
      className={cn(
        'h-7 min-w-0 flex-1 bg-transparent px-1 font-mono text-xs uppercase text-foreground outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed',
        className,
      )}
      {...props}
    />
  );
}

export function ColorPickerContent({
  className,
  align = 'start',
  children,
  ...props
}: React.ComponentPropsWithoutRef<typeof PopoverContent>) {
  return (
    <PopoverContent
      align={align}
      className={cn('w-64 space-y-3 p-3', className)}
      {...props}
    >
      {children}
    </PopoverContent>
  );
}

export function ColorPickerArea({
  className,
  children,
}: {
  className?: string;
  children?: React.ReactNode;
}) {
  const { hsv, disabled, setFromHsv } = useColorPickerContext();
  const areaRef = React.useRef<HTMLDivElement>(null);

  const updateFromPoint = (clientX: number, clientY: number) => {
    const el = areaRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const xRatio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const yRatio = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    setFromHsv({
      h: hsv.h,
      s: xRatio * 100,
      v: (1 - yRatio) * 100,
    });
  };

  const pureHueHex = hsvToHex(hsv.h, 100, 100);

  return (
    <div
      ref={areaRef}
      role="application"
      aria-label="Saturation and brightness picker"
      tabIndex={0}
      onPointerDown={(e) => {
        if (disabled || e.button !== 0) return;
        e.currentTarget.setPointerCapture?.(e.pointerId);
        updateFromPoint(e.clientX, e.clientY);
      }}
      onPointerMove={(e) => {
        if (disabled) return;
        if (e.buttons === 1 || e.pointerType === 'touch') {
          if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
            updateFromPoint(e.clientX, e.clientY);
          }
        }
      }}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 10 : 2;
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          setFromHsv({ ...hsv, s: hsv.s - step });
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          setFromHsv({ ...hsv, s: hsv.s + step });
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          setFromHsv({ ...hsv, v: hsv.v + step });
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          setFromHsv({ ...hsv, v: hsv.v - step });
        }
      }}
      className={cn(
        'relative h-36 w-full select-none overflow-hidden rounded-md border border-border/70 touch-none cursor-crosshair focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
        className,
      )}
      style={{ backgroundColor: pureHueHex }}
    >
      <div
        className="pointer-events-none absolute inset-0"
        style={{ background: 'linear-gradient(to right, #ffffff, transparent)' }}
      />
      <div
        className="pointer-events-none absolute inset-0"
        style={{ background: 'linear-gradient(to top, #000000, transparent)' }}
      />
      {children}
    </div>
  );
}

export function ColorPickerAreaThumb({ className }: { className?: string }) {
  const { hex, hsv } = useColorPickerContext();
  return (
    <div
      aria-hidden="true"
      className={cn(
        'pointer-events-none absolute h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.45)]',
        className,
      )}
      style={{
        left: `${hsv.s}%`,
        top: `${100 - hsv.v}%`,
        backgroundColor: hex,
      }}
    />
  );
}

export function ColorPickerSlider({
  channel = 'hue',
  className,
}: {
  channel?: 'hue';
  className?: string;
}) {
  const { hsv, disabled, setFromHsv } = useColorPickerContext();
  const trackRef = React.useRef<HTMLDivElement>(null);

  const updateFromClientX = (clientX: number) => {
    const el = trackRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    if (channel === 'hue') {
      setFromHsv({ ...hsv, h: Math.min(359, Math.round(ratio * 359)) });
    }
  };

  const thumbColor = hsvToHex(hsv.h, 100, 100);
  const leftPercent = (hsv.h / 360) * 100;

  return (
    <div
      ref={trackRef}
      role="slider"
      tabIndex={0}
      aria-label="Hue"
      aria-valuemin={0}
      aria-valuemax={360}
      aria-valuenow={hsv.h}
      onPointerDown={(e) => {
        if (disabled || e.button !== 0) return;
        e.currentTarget.setPointerCapture?.(e.pointerId);
        updateFromClientX(e.clientX);
      }}
      onPointerMove={(e) => {
        if (disabled) return;
        if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
          updateFromClientX(e.clientX);
        }
      }}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 15 : 3;
        if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
          e.preventDefault();
          setFromHsv({ ...hsv, h: hsv.h - step });
        } else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
          e.preventDefault();
          setFromHsv({ ...hsv, h: hsv.h + step });
        }
      }}
      className={cn(
        'relative h-3 w-full flex-1 select-none rounded-full border border-border/70 touch-none cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
        className,
      )}
      style={{
        background:
          'linear-gradient(to right, #ff0000 0%, #ffff00 17%, #00ff00 33%, #00ffff 50%, #0000ff 67%, #ff00ff 83%, #ff0000 100%)',
      }}
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.45)]"
        style={{
          left: `${leftPercent}%`,
          backgroundColor: thumbColor,
        }}
      />
    </div>
  );
}

export function ColorPickerEyeDropperTrigger({ className }: { className?: string }) {
  const { disabled, setFromHex } = useColorPickerContext();
  const eyeDropperCtor =
    typeof window !== 'undefined'
      ? (window as unknown as { EyeDropper?: EyeDropperConstructor }).EyeDropper
      : undefined;

  if (!eyeDropperCtor) return null;

  const handleSample = async () => {
    if (disabled) return;
    try {
      const picker = new eyeDropperCtor();
      const result = await picker.open();
      if (result?.sRGBHex) {
        setFromHex(result.sRGBHex);
      }
    } catch {
      // User cancelled eyedropper
    }
  };

  return (
    <button
      type="button"
      disabled={disabled}
      onClick={handleSample}
      title="Pick color from screen"
      aria-label="Pick color from screen"
      className={cn(
        'inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border bg-secondary/70 text-foreground transition-colors hover:bg-accent cursor-pointer disabled:pointer-events-none disabled:opacity-50',
        className,
      )}
    >
      <Pipette className="h-3.5 w-3.5" />
    </button>
  );
}

export function ColorPickerFormatSelect({ className }: { className?: string }) {
  const { format, setFormat } = useColorPickerContext();
  const formats: readonly ColorPickerFormat[] = ['hex', 'rgb', 'hsl'];

  return (
    <ToggleGroup
      type="single"
      value={format}
      onValueChange={(next) => {
        if (next) setFormat(next as ColorPickerFormat);
      }}
      variant="outline"
      size="sm"
      spacing={0}
      aria-label="Color format"
      className={cn(className)}
    >
      {formats.map((f) => (
        <ToggleGroupItem
          key={f}
          value={f}
          className="h-6 px-2 font-mono text-[10px] uppercase"
        >
          {f}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

export function ColorPickerChannelInputs({ fieldId }: { fieldId: string }) {
  const { hex, format, disabled, setFromHex } = useColorPickerContext();
  const [r, g, b] = hexToRgb(hex);
  const [hslDraft, setHslDraft] = React.useState<HslColor>(() => hexToHsl(hex));

  React.useEffect(() => {
    setHslDraft((prev) => {
      if (hslToHex(prev.h, prev.s, prev.l) === hex) {
        return prev;
      }
      const incoming = hexToHsl(hex);
      const isAchromatic = incoming.s === 0 || incoming.l === 0 || incoming.l === 100;
      return {
        h: isAchromatic ? prev.h : incoming.h,
        s: incoming.l === 0 || incoming.l === 100 ? prev.s : incoming.s,
        l: incoming.l,
      };
    });
  }, [hex]);

  if (format === 'hex') {
    return (
      <div className="flex items-center gap-1.5">
        <span className="font-mono text-[10px] text-muted-foreground">HEX</span>
        <ColorPickerInput
          id={`${fieldId}-popover-hex`}
          name={`${fieldId}-popover-hex`}
          aria-label="Hex value"
          className="h-7 rounded border border-input bg-background/80 px-2"
        />
      </div>
    );
  }

  if (format === 'rgb') {
    const updateRgb = (nr: number, ng: number, nb: number) => {
      const clamp = (v: number) => Math.max(0, Math.min(255, Number.isFinite(v) ? v : 0));
      setFromHex(rgbToHex(clamp(nr), clamp(ng), clamp(nb)));
    };

    return (
      <div className="grid grid-cols-3 gap-1.5">
        {(
          [
            ['R', r, (v: number) => updateRgb(v, g, b)],
            ['G', g, (v: number) => updateRgb(r, v, b)],
            ['B', b, (v: number) => updateRgb(r, g, v)],
          ] as const
        ).map(([ch, val, onCh]) => (
          <label key={ch} className="flex items-center gap-1 rounded border border-input bg-background/80 px-1.5 py-0.5">
            <span className="font-mono text-[10px] text-muted-foreground">{ch}</span>
            <input
              id={`${fieldId}-rgb-${ch.toLowerCase()}`}
              name={`${fieldId}-rgb-${ch.toLowerCase()}`}
              type="number"
              min={0}
              max={255}
              value={val}
              disabled={disabled}
              onChange={(e) => onCh(Number(e.target.value))}
              className="w-full bg-transparent font-mono text-[11px] tabular-nums text-foreground outline-none disabled:cursor-not-allowed"
            />
          </label>
        ))}
      </div>
    );
  }

  const updateHsl = (nh: number, ns: number, nl: number) => {
    const clampHue = (v: number) => Math.max(0, Math.min(360, Number.isFinite(v) ? v : 0));
    const clampPct = (v: number) => Math.max(0, Math.min(100, Number.isFinite(v) ? v : 0));
    const next: HslColor = {
      h: clampHue(nh),
      s: clampPct(ns),
      l: clampPct(nl),
    };
    setHslDraft(next);
    setFromHex(hslToHex(next.h, next.s, next.l));
  };

  return (
    <div className="grid grid-cols-3 gap-1.5">
      {(
        [
          ['H', hslDraft.h, 360, (v: number) => updateHsl(v, hslDraft.s, hslDraft.l)],
          ['S', hslDraft.s, 100, (v: number) => updateHsl(hslDraft.h, v, hslDraft.l)],
          ['L', hslDraft.l, 100, (v: number) => updateHsl(hslDraft.h, hslDraft.s, v)],
        ] as const
      ).map(([ch, val, max, onCh]) => (
        <label key={ch} className="flex items-center gap-1 rounded border border-input bg-background/80 px-1.5 py-0.5">
          <span className="font-mono text-[10px] text-muted-foreground">{ch}</span>
          <input
            id={`${fieldId}-hsl-${ch.toLowerCase()}`}
            name={`${fieldId}-hsl-${ch.toLowerCase()}`}
            type="number"
            min={0}
            max={max}
            value={val}
            disabled={disabled}
            onChange={(e) => onCh(Number(e.target.value))}
            className="w-full bg-transparent font-mono text-[11px] tabular-nums text-foreground outline-none disabled:cursor-not-allowed"
          />
        </label>
      ))}
    </div>
  );
}

export function ColorPickerSwatchGroup({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return <div className={cn('flex flex-wrap items-center gap-1.5 pt-1', className)}>{children}</div>;
}

export function ColorPickerSwatchTrigger({
  value,
  label,
}: {
  value: string;
  label?: string;
}) {
  const { hex, setFromHex } = useColorPickerContext();
  const norm = normalizeHex(value) ?? value;
  const active = norm === hex;

  return (
    <button
      type="button"
      onClick={() => setFromHex(norm)}
      title={label ? `${label} (${norm})` : norm}
      aria-label={label ? `Select ${label}` : `Select ${norm}`}
      className={cn(
        'relative flex h-5 w-5 items-center justify-center rounded-sm border transition-transform cursor-pointer hover:scale-110',
        active ? 'border-foreground ring-1 ring-foreground/50' : 'border-border',
      )}
      style={{ backgroundColor: norm }}
    >
      {active && <Check className="h-3 w-3 text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.8)]" />}
    </button>
  );
}
