import { useEffect, useRef, useState } from 'react';
import {
  BookmarkPlus,
  Check,
  Code2,
  Copy,
  Download,
  Palette,
  Pencil,
  RefreshCw,
  RotateCcw,
  Trash2,
  Upload,
} from 'lucide-react';
import { toast } from 'sonner';
import { cn, copyTextToClipboard } from '@/lib/utils';
import { QUICK_ACCENT_SWATCHES, QUICK_BASE_SWATCHES, THEME_PRESETS } from '@/lib/theme/presets';
import {
  MANUAL_COLOR_TOKENS,
  resolveTheme,
  SHADE_STEPS,
  type ManualColorTokenKey,
} from '@/lib/theme/themeEngine';
import { useSettingsStore, type SavedThemePreset } from '@/stores/settingsStore';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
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
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { ColorField } from './ColorField';

export function AppearanceSettingsSection() {
  const appearance = useSettingsStore((s) => s.appearance);
  const savedPresets = useSettingsStore((s) => s.savedPresets);
  const resolvedTheme = useSettingsStore((s) => s.resolvedTheme);
  const applyPreset = useSettingsStore((s) => s.applyPreset);
  const saveCustomPreset = useSettingsStore((s) => s.saveCustomPreset);
  const updateCustomPreset = useSettingsStore((s) => s.updateCustomPreset);
  const deleteCustomPreset = useSettingsStore((s) => s.deleteCustomPreset);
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
  const [presetDialogOpen, setPresetDialogOpen] = useState(false);
  const [editingPresetId, setEditingPresetId] = useState<string | null>(null);
  const [presetName, setPresetName] = useState('');
  const [presetDescription, setPresetDescription] = useState('');
  const [confirmAction, setConfirmAction] = useState<
    { type: 'overwrite' | 'delete'; preset: SavedThemePreset } | null
  >(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setCssDraft(appearance.customCss);
  }, [appearance.customCss]);

  const cssDirty = cssDraft !== appearance.customCss;
  const overrideCount = Object.keys(appearance.overrides).length;
  const surfaceTokens = MANUAL_COLOR_TOKENS.filter((t) => t.group === 'surfaces');
  const borderTextTokens = MANUAL_COLOR_TOKENS.filter((t) => t.group === 'borders_text');

  const handleApplyCss = () => {
    if (!appearance.customCssEnabled) return;
    setCustomCss(cssDraft);
    toast.success('Custom CSS applied');
  };

  const handleClearCss = () => {
    if (!appearance.customCssEnabled) return;
    setCssDraft('');
    setCustomCss('');
    toast.success('Custom CSS cleared');
  };

  const openSavePresetDialog = () => {
    setEditingPresetId(null);
    setPresetName('');
    setPresetDescription('');
    setPresetDialogOpen(true);
  };

  const openRenamePresetDialog = (preset: SavedThemePreset) => {
    setEditingPresetId(preset.id);
    setPresetName(preset.name);
    setPresetDescription(preset.description ?? '');
    setPresetDialogOpen(true);
  };

  const handlePresetSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = presetName.trim();
    if (!trimmed) return;

    if (editingPresetId) {
      const ok = updateCustomPreset(editingPresetId, {
        name: trimmed,
        description: presetDescription,
      });
      if (ok) {
        toast.success(`Updated preset "${trimmed}"`);
      }
    } else {
      const created = saveCustomPreset(trimmed, presetDescription);
      if (created) {
        toast.success(`Saved preset "${created.name}"`);
      }
    }
    setPresetDialogOpen(false);
    setEditingPresetId(null);
    setPresetName('');
    setPresetDescription('');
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
    const payload = JSON.stringify(exportSettings(), null, 2);
    if (await copyTextToClipboard(payload)) {
      toast.success('Theme JSON copied to clipboard');
    } else {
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
      {/* 1. Built-in & Saved Presets */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-sm">Theme Presets</CardTitle>
              <CardDescription className="text-xs">
                Switch between built-in studio themes or save your own reusable color, override, and CSS presets.
              </CardDescription>
            </div>
            <Button type="button" variant="outline" size="sm" onClick={openSavePresetDialog}>
              <BookmarkPlus className="h-3.5 w-3.5" /> Save Current Theme
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-5">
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

          {/* Saved Custom Presets */}
          <div className="space-y-3 border-t border-border pt-4">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                Saved Presets ({savedPresets.length})
              </p>
            </div>

            {savedPresets.length === 0 ? (
              <div className="rounded-lg border border-dashed border-border/80 bg-background/30 px-3.5 py-4 text-center text-xs text-muted-foreground">
                No saved presets yet. Customize your colors, overrides, or CSS below, then click{' '}
                <span className="font-medium text-foreground">Save Current Theme</span> to store it here.
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {savedPresets.map((preset) => {
                  const preview = resolveTheme({
                    presetId: preset.id,
                    ...preset.appearance,
                  });
                  const isSelected = appearance.presetId === preset.id;
                  const hasOverrides =
                    preset.appearance.manualOverridesEnabled &&
                    Object.keys(preset.appearance.overrides).length > 0;
                  const hasCss =
                    preset.appearance.customCssEnabled && Boolean(preset.appearance.customCss.trim());

                  return (
                    <div
                      key={preset.id}
                      data-testid={`preset-${preset.id}`}
                      className={cn(
                        'group flex flex-col gap-2.5 rounded-lg border p-3.5 transition-all',
                        isSelected
                          ? 'border-brand bg-accent/60 ring-1 ring-brand/60'
                          : 'border-border bg-background/50 hover:border-ring/60 hover:bg-accent/30',
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            applyPreset(preset.id);
                            setCssDraft(preset.appearance.customCss);
                            toast.success(`Applied preset "${preset.name}"`);
                          }}
                          className="flex min-w-0 flex-1 items-center gap-1.5 text-left cursor-pointer"
                        >
                          <span className="truncate text-xs font-semibold text-foreground">
                            {preset.name}
                          </span>
                          <Badge variant="secondary" className="shrink-0 text-[10px] capitalize">
                            {preview.mode}
                          </Badge>
                          {hasOverrides && (
                            <Badge variant="outline" className="shrink-0 text-[9px] font-mono">
                              Overrides
                            </Badge>
                          )}
                          {hasCss && (
                            <Badge variant="outline" className="shrink-0 text-[9px] font-mono">
                              CSS
                            </Badge>
                          )}
                          {isSelected && (
                            <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-brand text-brand-foreground">
                              <Check className="h-2.5 w-2.5 stroke-[3]" />
                            </span>
                          )}
                        </button>

                        <div className="flex shrink-0 items-center gap-0.5">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            className="text-muted-foreground hover:text-foreground"
                            title="Update preset with current theme"
                            aria-label={`Update ${preset.name} with current theme`}
                            onClick={() => setConfirmAction({ type: 'overwrite', preset })}
                          >
                            <RefreshCw className="h-3 w-3" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            className="text-muted-foreground hover:text-foreground"
                            title="Rename preset"
                            aria-label={`Rename ${preset.name}`}
                            onClick={() => openRenamePresetDialog(preset)}
                          >
                            <Pencil className="h-3 w-3" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            className="text-muted-foreground hover:text-danger"
                            title="Delete preset"
                            aria-label={`Delete ${preset.name}`}
                            onClick={() => setConfirmAction({ type: 'delete', preset })}
                          >
                            <Trash2 className="h-3 w-3" />
                          </Button>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          applyPreset(preset.id);
                          setCssDraft(preset.appearance.customCss);
                          toast.success(`Applied preset "${preset.name}"`);
                        }}
                        className="flex flex-col gap-2 text-left cursor-pointer"
                      >
                        <div
                          className="flex h-12 items-center gap-1.5 rounded-md p-1.5"
                          style={{
                            backgroundColor: preview.tokens.frame,
                            border: `1px solid ${preview.tokens.border}`,
                          }}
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
                          <span className="truncate">
                            {preset.description || 'Saved custom theme preset'}
                          </span>
                          <span className="shrink-0 font-mono text-[10px]">
                            {preset.appearance.baseColor.toUpperCase()} ·{' '}
                            {preset.appearance.accentColor.toUpperCase()}
                          </span>
                        </div>
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* 2. Core Colors & Live Adaptive Shade Scale */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-sm flex items-center gap-1.5">
                <Palette className="h-3.5 w-3.5 text-brand" />
                Core Colors & Adaptive Shade Scale
              </CardTitle>
              <CardDescription className="text-xs">
                Pick any Base Surface and Brand Accent color. All shades, borders, text contrast, hero ambient gradient, and soundwave bars align automatically in OKLCH space.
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
        <CardContent
          className={cn(
            'space-y-3 transition-opacity',
            !appearance.customCssEnabled && 'opacity-55',
          )}
        >
          <Textarea
            id="custom-css-editor"
            name="customCss"
            value={cssDraft}
            onChange={(e) => setCssDraft(e.target.value)}
            disabled={!appearance.customCssEnabled}
            spellCheck={false}
            rows={6}
            placeholder={`:root {\n  /* Example: customize border radius or variables */\n  --radius: 0.75rem;\n}`}
            aria-label="Custom CSS editor"
            className="bg-background/70 font-mono text-xs"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] text-muted-foreground">
              {!appearance.customCssEnabled
                ? 'Enable Custom CSS above to edit and apply rules'
                : cssDirty
                  ? 'Unapplied CSS edits — click Apply CSS to preview'
                  : appearance.customCss.trim()
                    ? 'Custom CSS is active'
                    : 'No active custom CSS'}
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleClearCss}
                disabled={
                  !appearance.customCssEnabled || (!cssDraft && !appearance.customCss)
                }
              >
                Clear
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={handleApplyCss}
                disabled={!appearance.customCssEnabled}
              >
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
            <Textarea
              id="import-theme-json"
              name="importThemeJson"
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              rows={7}
              spellCheck={false}
              placeholder='{ "app": "NavidromeReworked", "schemaVersion": 1, "appearance": { ... } }'
              className="bg-background/70 font-mono text-xs"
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

      <Dialog open={presetDialogOpen} onOpenChange={setPresetDialogOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{editingPresetId ? 'Rename Theme Preset' : 'Save Theme Preset'}</DialogTitle>
            <DialogDescription className="text-xs">
              {editingPresetId
                ? 'Update the name or description for this saved preset.'
                : 'Save your current base color, accent color, token overrides, and custom CSS as a reusable preset.'}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handlePresetSubmit} className="space-y-4">
            <Field>
              <FieldLabel htmlFor="theme-preset-name">Preset Name</FieldLabel>
              <Input
                id="theme-preset-name"
                placeholder="Midnight Neon..."
                value={presetName}
                onChange={(e) => setPresetName(e.target.value)}
                autoFocus
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="theme-preset-description">Description (Optional)</FieldLabel>
              <Input
                id="theme-preset-description"
                placeholder="Deep navy surfaces with cyan accents"
                value={presetDescription}
                onChange={(e) => setPresetDescription(e.target.value)}
              />
            </Field>
            {!editingPresetId && (
              <div className="flex items-center justify-between rounded-md border border-border bg-background/60 px-3 py-2 text-[11px] text-muted-foreground">
                <span>Current palette</span>
                <span className="flex items-center gap-1.5 font-mono text-[10px]">
                  <span
                    className="inline-block h-3 w-3 rounded-full border border-border"
                    style={{ backgroundColor: resolvedTheme.baseColor }}
                  />
                  {resolvedTheme.baseColor.toUpperCase()} ·
                  <span
                    className="inline-block h-3 w-3 rounded-full border border-border"
                    style={{ backgroundColor: resolvedTheme.accentColor }}
                  />
                  {resolvedTheme.accentColor.toUpperCase()}
                </span>
              </div>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setPresetDialogOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={!presetName.trim()}>
                {editingPresetId ? 'Save Changes' : 'Save Preset'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={Boolean(confirmAction)}
        onOpenChange={(open) => {
          if (!open) setConfirmAction(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirmAction?.type === 'overwrite'
                ? `Overwrite “${confirmAction.preset.name}”?`
                : `Delete “${confirmAction?.preset.name ?? ''}”?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirmAction?.type === 'overwrite'
                ? `This will replace the saved colors, manual token overrides, and custom CSS in “${confirmAction.preset.name}” with your current active theme.`
                : 'This permanently removes this saved theme preset. Your currently active theme colors will remain unchanged.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {confirmAction?.type === 'overwrite' && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-background/60 px-3 py-2 text-[11px] text-muted-foreground">
              <span className="flex items-center gap-1.5 font-mono text-[10px]">
                Saved:
                <span
                  className="inline-block h-3 w-3 rounded-full border border-border"
                  style={{ backgroundColor: confirmAction.preset.appearance.baseColor }}
                />
                <span
                  className="inline-block h-3 w-3 rounded-full border border-border"
                  style={{ backgroundColor: confirmAction.preset.appearance.accentColor }}
                />
                {confirmAction.preset.appearance.baseColor.toUpperCase()} ·{' '}
                {confirmAction.preset.appearance.accentColor.toUpperCase()}
              </span>
              <span className="flex items-center gap-1.5 font-mono text-[10px] text-foreground">
                Current:
                <span
                  className="inline-block h-3 w-3 rounded-full border border-border"
                  style={{ backgroundColor: resolvedTheme.baseColor }}
                />
                <span
                  className="inline-block h-3 w-3 rounded-full border border-border"
                  style={{ backgroundColor: resolvedTheme.accentColor }}
                />
                {resolvedTheme.baseColor.toUpperCase()} ·{' '}
                {resolvedTheme.accentColor.toUpperCase()}
              </span>
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            {confirmAction?.type === 'overwrite' ? (
              <AlertDialogAction
                onClick={() => {
                  const target = confirmAction.preset;
                  updateCustomPreset(target.id, { overwriteWithCurrent: true });
                  toast.success(`Updated "${target.name}" with current theme`);
                  setConfirmAction(null);
                }}
              >
                Overwrite Preset
              </AlertDialogAction>
            ) : (
              <AlertDialogAction
                variant="destructive"
                onClick={() => {
                  if (!confirmAction) return;
                  const target = confirmAction.preset;
                  deleteCustomPreset(target.id);
                  toast.success(`Deleted preset "${target.name}"`);
                  setConfirmAction(null);
                }}
              >
                Delete Preset
              </AlertDialogAction>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
