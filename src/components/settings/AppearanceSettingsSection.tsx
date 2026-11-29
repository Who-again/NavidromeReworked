import { useEffect, useRef, useState } from 'react';
import { Check, Code2, Copy, Download, RotateCcw, Sparkles, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { QUICK_ACCENT_SWATCHES, QUICK_BASE_SWATCHES, THEME_PRESETS } from '@/lib/theme/presets';
import {
  MANUAL_COLOR_TOKENS,
  resolveTheme,
  SHADE_STEPS,
  type ManualColorTokenKey,
} from '@/lib/theme/themeEngine';
import { useSettingsStore } from '@/stores/settingsStore';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { ColorField } from './ColorField';

export function AppearanceSettingsSection() {
  const appearance = useSettingsStore((s) => s.appearance);
  const resolvedTheme = useSettingsStore((s) => s.resolvedTheme);
  const applyPreset = useSettingsStore((s) => s.applyPreset);
  const setAccentColor = useSettingsStore((s) => s.setAccentColor);
  const setBaseColor = useSettingsStore((s) => s.setBaseColor);
  const setManualOverridesEnabled = useSettingsStore((s) => s.setManualOverridesEnabled);
  const setTokenOverride = useSettingsStore((s) => s.setTokenOverride);
  const resetTokenOverride = useSettingsStore((s) => s.resetTokenOverride);
  const resetManualOverrides = useSettingsStore((s) => s.resetManualOverrides);
  const setCustomCssEnabled = useSettingsStore((s) => s.setCustomCssEnabled);
  const setCustomCss = useSettingsStore((s) => s.setCustomCss);
  const resetAppearance = useSettingsStore((s) => s.resetAppearance);
  const exportSettings = useSettingsStore((s) => s.exportSettings);
  const importSettings = useSettingsStore((s) => s.importSettings);

  const [cssDraft, setCssDraft] = useState(appearance.customCss);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setCssDraft(appearance.customCss);
  }, [appearance.customCss]);

  const cssDirty = cssDraft !== appearance.customCss;
  const overrideCount = Object.keys(appearance.overrides).length;
  const surfaceTokens = MANUAL_COLOR_TOKENS.filter((t) => t.group === 'surfaces');
  const borderTextTokens = MANUAL_COLOR_TOKENS.filter((t) => t.group === 'borders_text');

  const handleApplyCss = () => {
    setCustomCss(cssDraft);
    if (!appearance.customCssEnabled && cssDraft.trim()) {
      setCustomCssEnabled(true);
    }
    toast.success('Custom CSS applied');
  };

  const handleClearCss = () => {
    setCssDraft('');
    setCustomCss('');
    setCustomCssEnabled(false);
    toast.success('Custom CSS cleared');
  };

  const handleDownloadJson = () => {
    const payload = JSON.stringify(exportSettings(), null, 2);
    const blob = new Blob([payload], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `navidrome-reworked-theme-${resolvedTheme.mode}.json`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success('Theme JSON exported');
  };

  const handleCopyJson = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(exportSettings(), null, 2));
      toast.success('Theme JSON copied to clipboard');
    } catch {
      toast.error('Clipboard access denied');
    }
  };

  const handleImportSubmit = () => {
    const result = importSettings(importText);
    if (!result.ok) {
      toast.error(result.error);
      return;
    }
    setCssDraft(useSettingsStore.getState().appearance.customCss);
    setImportOpen(false);
    setImportText('');
    toast.success('Theme settings imported');
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      setImportText(text);
    } catch {
      toast.error('Failed to read JSON file');
    } finally {
      e.target.value = '';
    }
  };

  const getTokenValue = (key: ManualColorTokenKey): string => {
    return resolvedTheme.tokens[key];
  };

  return (
    <div className="space-y-5">
      {/* 1. Built-in Presets */}
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Theme Presets</CardTitle>
          <CardDescription className="text-xs">
            Switch instantly between the built-in Dark and Light studio presets, or customize any color below.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {THEME_PRESETS.map((preset) => {
              const preview = resolveTheme({
                presetId: preset.id,
                baseColor: preset.baseColor,
                accentColor: preset.accentColor,
                manualOverridesEnabled: false,
                overrides: {},
                customCssEnabled: false,
                customCss: '',
              });
              const isSelected =
                appearance.presetId === preset.id && !appearance.manualOverridesEnabled;

              return (
                <button
                  key={preset.id}
                  type="button"
                  data-testid={`preset-${preset.id}`}
                  onClick={() => applyPreset(preset.id)}
                  className={cn(
                    'group flex flex-col gap-3 rounded-lg border p-3.5 text-left transition-all cursor-pointer',
                    isSelected
                      ? 'border-brand bg-accent/60 ring-1 ring-brand/60'
                      : 'border-border bg-background/50 hover:border-ring/60 hover:bg-accent/30',
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-foreground">{preset.name}</span>
                      {preset.id === 'dark' && (
                        <Badge variant="outline" className="text-[9px] font-mono">
                          Original
                        </Badge>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Badge variant="secondary" className="text-[10px] capitalize">
                        {preview.mode}
                      </Badge>
                      {isSelected && (
                        <span className="flex h-4 w-4 items-center justify-center rounded-full bg-brand text-brand-foreground">
                          <Check className="h-2.5 w-2.5 stroke-[3]" />
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Mini IDE Inset Preview */}
                  <div
                    className="flex h-12 items-center gap-1.5 rounded-md p-1.5"
                    style={{ backgroundColor: preview.tokens.frame, border: `1px solid ${preview.tokens.border}` }}
                  >
                    <div
                      className="h-full w-6 rounded-sm"
                      style={{
                        backgroundColor: preview.tokens.card,
                        border: `1px solid ${preview.tokens.border}`,
                      }}
                    />
                    <div
                      className="flex h-full flex-1 items-center justify-between rounded-sm px-2"
                      style={{
                        backgroundColor: preview.tokens.background,
                        border: `1px solid ${preview.tokens.border}`,
                      }}
                    >
                      <div className="flex items-center gap-1.5">
                        <span
                          className="h-2.5 w-2.5 rounded-full"
                          style={{ backgroundColor: preview.tokens.brand }}
                        />
                        <span
                          className="h-1.5 w-10 rounded-full"
                          style={{ backgroundColor: preview.tokens.foreground, opacity: 0.75 }}
                        />
                      </div>
                      <span
                        className="rounded px-1.5 py-0.5 font-mono text-[9px] font-semibold"
                        style={{
                          backgroundColor: preview.tokens.brand,
                          color: preview.tokens.brandForeground,
                        }}
                      >
                        PLAY
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                    <span className="truncate">{preset.description}</span>
                    <span className="shrink-0 font-mono text-[10px]">
                      {preset.baseColor.toUpperCase()} · {preset.accentColor.toUpperCase()}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </CardContent>
      </Card>

      {/* 2. Core Colors & Live Adaptive Shade Scale */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-sm flex items-center gap-1.5">
                <Sparkles className="h-3.5 w-3.5 text-brand" />
                Core Colors & Adaptive Shade Scale
              </CardTitle>
              <CardDescription className="text-xs">
                Pick any Base Surface and Brand Accent color. All shades, borders, text contrast, WebGL hero aurora, and soundwave bars align automatically in OKLCH space.
              </CardDescription>
            </div>
            <Badge variant="outline" className="font-mono text-[10px] capitalize">
              {resolvedTheme.mode} polarity
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
            <div className="space-y-2.5">
              <ColorField
                id="brand-accent-color"
                label="Brand Accent Color"
                description="Used on Play/Shuffle CTAs, scrubber fill, active sidebar markers, and soundwave peaks."
                value={resolvedTheme.accentColor}
                swatches={QUICK_ACCENT_SWATCHES}
                onChange={setAccentColor}
              />
              <div className="flex flex-wrap items-center gap-1.5">
                {QUICK_ACCENT_SWATCHES.map((swatch) => {
                  const active = resolvedTheme.accentColor === swatch.hex;
                  return (
                    <button
                      key={swatch.hex}
                      type="button"
                      onClick={() => setAccentColor(swatch.hex)}
                      title={`${swatch.label} (${swatch.hex})`}
                      aria-label={`Select accent ${swatch.label}`}
                      className={cn(
                        'h-5 w-5 rounded-full border transition-transform cursor-pointer hover:scale-110',
                        active ? 'border-foreground ring-2 ring-foreground/40 scale-110' : 'border-border',
                      )}
                      style={{ backgroundColor: swatch.hex }}
                    />
                  );
                })}
              </div>
            </div>

            <ColorField
              id="base-surface-color"
              label="Base Surface Color"
              description="Drives the adaptive 11-step neutral scale and automatically chooses dark or light text polarity."
              value={resolvedTheme.baseColor}
              swatches={QUICK_BASE_SWATCHES}
              onChange={setBaseColor}
            />
          </div>

          {/* Live 11-step derived shade strip */}
          <div className="space-y-2 rounded-lg border border-border bg-background/50 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-foreground">
                Auto-Aligned OKLCH Shade Scale
              </span>
              <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] text-muted-foreground">
                <span>Text: {resolvedTheme.contrast.textOnBackground}:1</span>
                <span>·</span>
                <span>Muted: {resolvedTheme.contrast.mutedOnBackground}:1</span>
                <span>·</span>
                <span>CTA: {resolvedTheme.contrast.brandTextOnBrand}:1</span>
              </div>
            </div>

            <div className="grid grid-cols-11 gap-1" data-testid="shade-scale-strip">
              {SHADE_STEPS.map((step) => {
                const hex = resolvedTheme.scale[step];
                return (
                  <div key={step} className="space-y-1 text-center">
                    <div
                      className="h-7 w-full rounded border border-border/70"
                      style={{ backgroundColor: hex }}
                      title={`Shade ${step}: ${hex}`}
                    />
                    <p className="font-mono text-[9px] text-muted-foreground tabular-nums">{step}</p>
                  </div>
                );
              })}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* 3. Manual Token Overrides */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle className="text-sm">Manual Token Overrides</CardTitle>
              <CardDescription className="text-xs">
                Prefer fine-grained control? Override individual surfaces, borders, and text colors on top of the auto-derived palette.
              </CardDescription>
            </div>
            <div className="flex items-center gap-2.5">
              {overrideCount > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 text-xs"
                  onClick={() => {
                    resetManualOverrides();
                    toast.success('Manual overrides cleared');
                  }}
                >
                  <RotateCcw className="h-3 w-3" /> Reset Overrides ({overrideCount})
                </Button>
              )}
              <div className="flex items-center gap-2">
                <Label htmlFor="manual-overrides-switch" className="text-xs cursor-pointer">
                  Enable
                </Label>
                <Switch
                  id="manual-overrides-switch"
                  checked={appearance.manualOverridesEnabled}
                  onCheckedChange={setManualOverridesEnabled}
                />
              </div>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="space-y-2.5">
            <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
              Surfaces
            </p>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {surfaceTokens.map((meta) => (
                <ColorField
                  key={meta.key}
                  id={`override-${meta.key}`}
                  label={meta.label}
                  description={meta.description}
                  value={getTokenValue(meta.key)}
                  defaultValue={resolvedTheme.autoTokens[meta.key]}
                  isCustom={Boolean(appearance.overrides[meta.key])}
                  disabled={!appearance.manualOverridesEnabled}
                  onChange={(hex) => setTokenOverride(meta.key, hex)}
                  onReset={() => resetTokenOverride(meta.key)}
                />
              ))}
            </div>
          </div>

          <div className="space-y-2.5 border-t border-border pt-4">
            <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
              Borders & Typography
            </p>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {borderTextTokens.map((meta) => (
                <ColorField
                  key={meta.key}
                  id={`override-${meta.key}`}
                  label={meta.label}
                  description={meta.description}
                  value={getTokenValue(meta.key)}
                  defaultValue={resolvedTheme.autoTokens[meta.key]}
                  isCustom={Boolean(appearance.overrides[meta.key])}
                  disabled={!appearance.manualOverridesEnabled}
                  onChange={(hex) => setTokenOverride(meta.key, hex)}
                  onReset={() => resetTokenOverride(meta.key)}
                />
              ))}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* 4. Power-User Custom CSS */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle className="text-sm flex items-center gap-1.5">
                <Code2 className="h-3.5 w-3.5 text-brand" />
                Custom CSS Override (Advanced)
              </CardTitle>
              <CardDescription className="text-xs">
                Inject custom CSS rules or override <code className="font-mono">--nr-*</code> variables. Add <code className="font-mono">?resetTheme=1</code> to the URL if a rule ever hides the UI.
              </CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <Label htmlFor="custom-css-switch" className="text-xs cursor-pointer">
                Enable
              </Label>
              <Switch
                id="custom-css-switch"
                checked={appearance.customCssEnabled}
                onCheckedChange={setCustomCssEnabled}
              />
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <textarea
            id="custom-css-editor"
            name="customCss"
            value={cssDraft}
            onChange={(e) => setCssDraft(e.target.value)}
            spellCheck={false}
            rows={6}
            placeholder={`:root {\n  /* Example: customize border radius or variables */\n  --radius-lg: 0.75rem;\n}`}
            aria-label="Custom CSS editor"
            className="w-full rounded-md border border-input bg-background/70 p-3 font-mono text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] text-muted-foreground">
              {cssDirty
                ? 'Unapplied CSS edits — click Apply CSS to preview'
                : appearance.customCssEnabled && appearance.customCss.trim()
                  ? 'Custom CSS is active'
                  : 'No active custom CSS'}
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleClearCss}
                disabled={!cssDraft && !appearance.customCss}
              >
                Clear
              </Button>
              <Button type="button" size="sm" onClick={handleApplyCss}>
                Apply CSS
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* 5. Export, Import & Revert Appearance */}
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Theme Backup & Revert</CardTitle>
          <CardDescription className="text-xs">
            Export your theme as JSON to move across devices, import a saved theme, or revert appearance to the original Dark Mode defaults.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={handleDownloadJson}>
              <Download className="h-3.5 w-3.5" /> Export JSON
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={handleCopyJson}>
              <Copy className="h-3.5 w-3.5" /> Copy JSON
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => setImportOpen(true)}>
              <Upload className="h-3.5 w-3.5" /> Import JSON
            </Button>
          </div>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-muted-foreground hover:text-foreground"
            onClick={() => {
              resetAppearance();
              setCssDraft('');
              toast.success('Appearance reverted to original Dark Mode');
            }}
          >
            <RotateCcw className="h-3.5 w-3.5" /> Revert Appearance to Original
          </Button>
        </CardContent>
      </Card>

      <Dialog open={importOpen} onOpenChange={setImportOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Import Theme JSON</DialogTitle>
            <DialogDescription className="text-xs">
              Paste a previously exported NavidromeReworked theme JSON or choose a <code className="font-mono">.json</code> file.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json,.json"
              onChange={handleFileUpload}
              className="hidden"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload className="h-3.5 w-3.5" /> Choose JSON File
            </Button>
            <textarea
              id="import-theme-json"
              name="importThemeJson"
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              rows={7}
              spellCheck={false}
              placeholder='{ "app": "NavidromeReworked", "schemaVersion": 1, "appearance": { ... } }'
              className="w-full rounded-md border border-input bg-background/70 p-3 font-mono text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setImportOpen(false)}>
              Cancel
            </Button>
            <Button type="button" onClick={handleImportSubmit} disabled={!importText.trim()}>
              Import Theme
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
