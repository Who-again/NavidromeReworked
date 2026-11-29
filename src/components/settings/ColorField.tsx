import { RotateCcw } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  ColorPicker,
  ColorPickerArea,
  ColorPickerAreaThumb,
  ColorPickerChannelInputs,
  ColorPickerContent,
  ColorPickerControl,
  ColorPickerEyeDropperTrigger,
  ColorPickerFormatSelect,
  ColorPickerInput,
  ColorPickerSlider,
  ColorPickerSwatchGroup,
  ColorPickerSwatchPreview,
  ColorPickerSwatchTrigger,
  ColorPickerTrigger,
} from '@/components/ui/color-picker';
import { Label } from '@/components/ui/label';

export interface ColorSwatchOption {
  label: string;
  hex: string;
}

interface ColorFieldProps {
  id: string;
  label: string;
  description?: string;
  value: string;
  defaultValue?: string;
  isCustom?: boolean;
  disabled?: boolean;
  swatches?: readonly ColorSwatchOption[];
  onChange: (hex: string) => void;
  onReset?: () => void;
}

export function ColorField({
  id,
  label,
  description,
  value,
  defaultValue,
  isCustom = false,
  disabled = false,
  swatches,
  onChange,
  onReset,
}: ColorFieldProps) {
  return (
    <div className={cn('space-y-1.5', disabled && 'opacity-55')}>
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={id} className="text-xs font-medium">
          {label}
        </Label>
        <div className="flex items-center gap-1.5">
          {isCustom ? (
            <Badge variant="outline" className="border-brand/50 px-1.5 py-0 font-mono text-[9px] text-brand">
              Custom
            </Badge>
          ) : (
            defaultValue && (
              <span className="font-mono text-[10px] text-muted-foreground">Auto</span>
            )
          )}
          {onReset && isCustom && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-5 w-5 text-muted-foreground hover:text-foreground"
              onClick={onReset}
              disabled={disabled}
              title={`Reset ${label} to auto`}
              aria-label={`Reset ${label}`}
            >
              <RotateCcw className="h-3 w-3" />
            </Button>
          )}
        </div>
      </div>

      <ColorPicker value={value} onValueChange={onChange} disabled={disabled}>
        <ColorPickerControl>
          <ColorPickerTrigger
            aria-label={`Open ${label} color picker`}
            title={`Pick ${label} color`}
          >
            <ColorPickerSwatchPreview />
          </ColorPickerTrigger>
          <ColorPickerInput id={id} name={id} aria-label={`${label} hex value`} />
          <ColorPickerEyeDropperTrigger className="h-6 w-6 border-0 bg-transparent hover:bg-accent" />
        </ColorPickerControl>

        <ColorPickerContent>
          <ColorPickerArea>
            <ColorPickerAreaThumb />
          </ColorPickerArea>

          <div className="flex items-center gap-2">
            <ColorPickerEyeDropperTrigger />
            <ColorPickerSlider channel="hue" />
          </div>

          <div className="flex items-center justify-between gap-2">
            <ColorPickerFormatSelect />
            <span className="font-mono text-[10px] uppercase text-muted-foreground">{value}</span>
          </div>

          <ColorPickerChannelInputs fieldId={id} />

          {swatches && swatches.length > 0 && (
            <ColorPickerSwatchGroup className="border-t border-border pt-2">
              {swatches.map((swatch) => (
                <ColorPickerSwatchTrigger
                  key={swatch.hex}
                  value={swatch.hex}
                  label={swatch.label}
                />
              ))}
            </ColorPickerSwatchGroup>
          )}
        </ColorPickerContent>
      </ColorPicker>

      {description && <p className="text-[11px] text-muted-foreground leading-snug">{description}</p>}
    </div>
  );
}
