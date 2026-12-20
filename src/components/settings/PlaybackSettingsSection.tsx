import { useEffect, useState } from 'react';
import {
  Activity,
  BookmarkPlus,
  Gauge,
  Headphones,
  Layers,
  RotateCcw,
  Sliders,
  Timer,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  BUILT_IN_EQ_PRESETS,
  EQ_BANDS,
  formatEqFrequency,
} from '@/lib/audio/equalizerPresets';
import { STREAM_QUALITY_PRESETS, type StreamQualityId } from '@/lib/audio/playerEngine';
import type { ReplayGainMode } from '@/lib/audio/replayGain';
import { cn, formatDuration } from '@/lib/utils';
import { usePlayerStore, type SleepTimerMode } from '@/stores/playerStore';
import { useSettingsStore, type CustomEqPreset } from '@/stores/settingsStore';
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
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';

const SPEED_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;
const SLEEP_DURATIONS = [15, 30, 45, 60] as const;

const GENRE_PRESETS = BUILT_IN_EQ_PRESETS.filter((p) => p.category === 'genre');
const AUTOEQ_PRESETS = BUILT_IN_EQ_PRESETS.filter((p) => p.category === 'autoeq');

function formatDb(value: number): string {
  if (value > 0) return `+${value}`;
  return `${value}`;
}

export function PlaybackSettingsSection() {
  // Existing player state
  const streamQuality = usePlayerStore((s) => s.streamQuality);
  const replayGainMode = usePlayerStore((s) => s.replayGainMode);
  const replayGainPreAmp = usePlayerStore((s) => s.replayGainPreAmp);
  const setStreamQuality = usePlayerStore((s) => s.setStreamQuality);
  const setReplayGainMode = usePlayerStore((s) => s.setReplayGainMode);
  const setReplayGainPreAmp = usePlayerStore((s) => s.setReplayGainPreAmp);
  const resetPlaybackSettings = usePlayerStore((s) => s.resetPlaybackSettings);

  // Extended playback state
  const crossfadeSeconds = usePlayerStore((s) => s.crossfadeSeconds);
  const smartAlbumCrossfade = usePlayerStore((s) => s.smartAlbumCrossfade);
  const playbackRate = usePlayerStore((s) => s.playbackRate);
  const abLoop = usePlayerStore((s) => s.abLoop);
  const sleepTimer = usePlayerStore((s) => s.sleepTimer);
  const currentTime = usePlayerStore((s) => s.currentTime);
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const radioStation = usePlayerStore((s) => s.radioStation);
  const setCrossfadeSeconds = usePlayerStore((s) => s.setCrossfadeSeconds);
  const setSmartAlbumCrossfade = usePlayerStore((s) => s.setSmartAlbumCrossfade);
  const setPlaybackRate = usePlayerStore((s) => s.setPlaybackRate);
  const setAbLoopA = usePlayerStore((s) => s.setAbLoopA);
  const setAbLoopB = usePlayerStore((s) => s.setAbLoopB);
  const clearAbLoop = usePlayerStore((s) => s.clearAbLoop);
  const setSleepTimer = usePlayerStore((s) => s.setSleepTimer);
  const cancelSleepTimer = usePlayerStore((s) => s.cancelSleepTimer);

  // EQ & waveform scrubber state
  const eqEnabled = useSettingsStore((s) => s.eqEnabled);
  const eqPresetId = useSettingsStore((s) => s.eqPresetId);
  const eqBands = useSettingsStore((s) => s.eqBands);
  const eqPreAmp = useSettingsStore((s) => s.eqPreAmp);
  const customEqPresets = useSettingsStore((s) => s.customEqPresets);
  const waveformScrubberEnabled = useSettingsStore((s) => s.waveformScrubberEnabled);
  const setEqEnabled = useSettingsStore((s) => s.setEqEnabled);
  const setEqBand = useSettingsStore((s) => s.setEqBand);
  const setEqPreAmp = useSettingsStore((s) => s.setEqPreAmp);
  const applyEqPreset = useSettingsStore((s) => s.applyEqPreset);
  const saveCustomEqPreset = useSettingsStore((s) => s.saveCustomEqPreset);
  const deleteCustomEqPreset = useSettingsStore((s) => s.deleteCustomEqPreset);
  const resetEq = useSettingsStore((s) => s.resetEq);
  const setWaveformScrubberEnabled = useSettingsStore((s) => s.setWaveformScrubberEnabled);

  // Local dialog / countdown state
  const [saveDialogOpen, setSaveDialogOpen] = useState(false);
  const [presetNameDraft, setPresetNameDraft] = useState('');
  const [presetToDelete, setPresetToDelete] = useState<CustomEqPreset | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [activeDurationMin, setActiveDurationMin] = useState<number | null>(null);

  useEffect(() => {
    if (sleepTimer.mode !== 'duration' || sleepTimer.endsAt === null) {
      setActiveDurationMin(null);
      return;
    }
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [sleepTimer.mode, sleepTimer.endsAt]);

  const activeBuiltInPreset = BUILT_IN_EQ_PRESETS.find((p) => p.id === eqPresetId);
  const activeCustomPreset = customEqPresets.find((p) => p.id === eqPresetId);
  const canLoopTrack = Boolean(currentTrack && !radioStation);
  const hasAnyLoopPoint = abLoop.a !== null || abLoop.b !== null;
  const canSetB = canLoopTrack && (abLoop.a === null || currentTime > abLoop.a);

  const sleepRemainingSec =
    sleepTimer.mode === 'duration' && sleepTimer.endsAt !== null
      ? Math.max(0, Math.ceil((sleepTimer.endsAt - nowMs) / 1000))
      : null;

  const sleepBadgeLabel =
    sleepTimer.mode === 'duration' && sleepRemainingSec !== null
      ? `${formatDuration(sleepRemainingSec)} left`
      : sleepTimer.mode === 'endOfTrack'
        ? 'End of Track'
        : sleepTimer.mode === 'endOfAlbum'
          ? 'End of Album'
          : 'Off';

  const handleSelectEqPreset = (value: string) => {
    if (value === 'custom') return;
    applyEqPreset(value);
  };

  const handleSavePresetSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = presetNameDraft.trim();
    if (!trimmed) return;
    const created = saveCustomEqPreset(trimmed);
    if (created) {
      toast.success(`Saved EQ preset "${created.name}"`);
    }
    setPresetNameDraft('');
    setSaveDialogOpen(false);
  };

  const handleConfirmDeletePreset = () => {
    if (!presetToDelete) return;
    deleteCustomEqPreset(presetToDelete.id);
    toast.success(`Deleted EQ preset "${presetToDelete.name}"`);
    setPresetToDelete(null);
  };

  const handleSleepMode = (mode: SleepTimerMode, minutes?: number) => {
    if (mode === 'off') {
      setActiveDurationMin(null);
      cancelSleepTimer();
      return;
    }
    if (mode === 'duration' && minutes !== undefined) {
      setActiveDurationMin(minutes);
      setSleepTimer('duration', minutes);
      return;
    }
    setActiveDurationMin(null);
    setSleepTimer(mode);
  };

  return (
    <div className="space-y-5">
      {/* Existing Audio Playback & Transcoding Card (untouched) */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-sm">Audio Playback & Transcoding</CardTitle>
              <CardDescription className="text-xs">
                Choose raw lossless streaming or server-side transcoding for lower bandwidth
              </CardDescription>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 text-xs text-muted-foreground hover:text-foreground"
              onClick={() => {
                resetPlaybackSettings();
                toast.success('Playback settings reverted to original defaults');
              }}
            >
              <RotateCcw className="size-3" /> Revert Playback
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <FieldGroup>
            <Field>
              <FieldLabel>Streaming Quality</FieldLabel>
              <Select
                value={streamQuality}
                onValueChange={(v) => setStreamQuality(v as StreamQualityId)}
              >
                <SelectTrigger className="max-w-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {STREAM_QUALITY_PRESETS.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FieldDescription className="text-[11px]">
                Server-side Opus or MP3 transcoding reduces bandwidth on mobile networks.
              </FieldDescription>
            </Field>

            <Field>
              <FieldLabel>ReplayGain Mode</FieldLabel>
              <Select
                value={replayGainMode}
                onValueChange={(v) => setReplayGainMode(v as ReplayGainMode)}
              >
                <SelectTrigger className="max-w-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="off">Off</SelectItem>
                  <SelectItem value="track">Track Gain (Consistent Loudness)</SelectItem>
                  <SelectItem value="album">Album Gain (Preserve Album Dynamics)</SelectItem>
                </SelectContent>
              </Select>
            </Field>

            <Field className="max-w-xs">
              <div className="flex items-center justify-between">
                <FieldLabel>ReplayGain Pre-Amp</FieldLabel>
                <span className="font-mono text-xs text-muted-foreground tabular-nums">
                  {replayGainPreAmp > 0 ? `+${replayGainPreAmp}` : replayGainPreAmp} dB
                </span>
              </div>
              <Slider
                value={[replayGainPreAmp]}
                min={-12}
                max={12}
                step={0.5}
                onValueChange={([v]) => setReplayGainPreAmp(v)}
              />
            </Field>
          </FieldGroup>
        </CardContent>
      </Card>

      {/* 10-Band Equalizer & AutoEQ */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle className="flex items-center gap-1.5 text-sm">
                <Sliders className="size-3.5 text-brand" />
                10-Band Equalizer & AutoEQ
              </CardTitle>
              <CardDescription className="text-xs">
                Shape frequency response with genre curves, curated headphone AutoEQ profiles, or custom bands
              </CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <Label htmlFor="eq-enabled-switch" className="cursor-pointer text-xs">
                Enable
              </Label>
              <Switch
                id="eq-enabled-switch"
                checked={eqEnabled}
                onCheckedChange={setEqEnabled}
              />
            </div>
          </div>
        </CardHeader>
        <CardContent
          className={cn('space-y-5 transition-opacity', !eqEnabled && 'opacity-55')}
        >
          <div className="flex flex-wrap items-end justify-between gap-3">
            <Field className="min-w-56 flex-1 max-w-sm">
              <FieldLabel>EQ Preset</FieldLabel>
              <Select
                value={eqPresetId}
                onValueChange={handleSelectEqPreset}
                disabled={!eqEnabled}
              >
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="Select EQ preset" />
                </SelectTrigger>
                <SelectContent>
                  {eqPresetId === 'custom' && (
                    <>
                      <SelectGroup>
                        <SelectLabel>Active</SelectLabel>
                        <SelectItem value="custom">Custom (Modified)</SelectItem>
                      </SelectGroup>
                      <SelectSeparator />
                    </>
                  )}
                  <SelectGroup>
                    <SelectLabel>Genre</SelectLabel>
                    {GENRE_PRESETS.map((preset) => (
                      <SelectItem key={preset.id} value={preset.id}>
                        {preset.name}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                  <SelectSeparator />
                  <SelectGroup>
                    <SelectLabel className="flex items-center gap-1.5">
                      <Headphones className="size-3" />
                      AutoEQ Headphones
                    </SelectLabel>
                    {AUTOEQ_PRESETS.map((preset) => (
                      <SelectItem key={preset.id} value={preset.id}>
                        {preset.name}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                  {customEqPresets.length > 0 && (
                    <>
                      <SelectSeparator />
                      <SelectGroup>
                        <SelectLabel>Custom</SelectLabel>
                        {customEqPresets.map((preset) => (
                          <SelectItem key={preset.id} value={preset.id}>
                            {preset.name}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </>
                  )}
                </SelectContent>
              </Select>
              {activeBuiltInPreset?.description && (
                <FieldDescription className="text-[11px]">
                  {activeBuiltInPreset.description}
                </FieldDescription>
              )}
            </Field>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!eqEnabled}
                onClick={() => {
                  setPresetNameDraft('');
                  setSaveDialogOpen(true);
                }}
              >
                <BookmarkPlus className="size-3.5" /> Save Preset
              </Button>
              {activeCustomPreset && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!eqEnabled}
                  className="text-muted-foreground hover:text-danger"
                  onClick={() => setPresetToDelete(activeCustomPreset)}
                >
                  <Trash2 className="size-3.5" /> Delete
                </Button>
              )}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={!eqEnabled}
                className="text-muted-foreground hover:text-foreground"
                onClick={() => {
                  resetEq();
                  toast.success('Equalizer reset to Flat');
                }}
              >
                <RotateCcw className="size-3.5" /> Reset Flat
              </Button>
            </div>
          </div>

          <Field className="max-w-xs">
            <div className="flex items-center justify-between">
              <FieldLabel>EQ Pre-Amp</FieldLabel>
              <span className="font-mono text-xs text-muted-foreground tabular-nums">
                {formatDb(eqPreAmp)} dB
              </span>
            </div>
            <Slider
              value={[eqPreAmp]}
              min={-12}
              max={12}
              step={0.5}
              disabled={!eqEnabled}
              onValueChange={([v]) => setEqPreAmp(v)}
            />
          </Field>

          <div className="rounded-lg border border-border bg-background/50 p-4">
            <div className="grid grid-cols-5 gap-x-2 gap-y-5 sm:grid-cols-10">
              {EQ_BANDS.map((hz, idx) => {
                const value = eqBands[idx] ?? 0;
                const label = formatEqFrequency(hz);
                return (
                  <div key={hz} className="flex flex-col items-center gap-2">
                    <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
                      {formatDb(value)}
                    </span>
                    <div className="flex h-40 items-center justify-center">
                      <Slider
                        orientation="vertical"
                        aria-label={`${label} Hz equalizer band`}
                        value={[value]}
                        min={-12}
                        max={12}
                        step={0.5}
                        disabled={!eqEnabled}
                        onValueChange={([v]) => setEqBand(idx, v)}
                        className="h-40"
                      />
                    </div>
                    <span className="font-mono text-[10px] font-medium text-foreground tabular-nums">
                      {label}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          {customEqPresets.length > 0 && (
            <div className="space-y-2 border-t border-border pt-4">
              <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                Saved Custom Presets ({customEqPresets.length})
              </p>
              <div className="flex flex-wrap gap-2">
                {customEqPresets.map((preset) => {
                  const selected = eqPresetId === preset.id;
                  return (
                    <div
                      key={preset.id}
                      className={cn(
                        'inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs transition-colors',
                        selected
                          ? 'border-brand bg-accent/60 text-foreground'
                          : 'border-border bg-background/50 text-foreground',
                      )}
                    >
                      <button
                        type="button"
                        disabled={!eqEnabled}
                        onClick={() => applyEqPreset(preset.id)}
                        className="cursor-pointer font-medium disabled:cursor-not-allowed"
                      >
                        {preset.name}
                      </button>
                      <button
                        type="button"
                        disabled={!eqEnabled}
                        aria-label={`Delete EQ preset ${preset.name}`}
                        onClick={() => setPresetToDelete(preset)}
                        className="ml-0.5 cursor-pointer rounded p-0.5 text-muted-foreground transition-colors hover:text-danger disabled:cursor-not-allowed"
                      >
                        <Trash2 className="size-3" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Crossfade & Transitions */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-1.5 text-sm">
            <Layers className="size-3.5 text-brand" />
            Crossfade & Transitions
          </CardTitle>
          <CardDescription className="text-xs">
            Smoothly blend between tracks using dual-deck Web Audio gain envelopes
          </CardDescription>
        </CardHeader>
        <CardContent>
          <FieldGroup>
            <Field className="max-w-xs">
              <div className="flex items-center justify-between">
                <FieldLabel>Crossfade Duration</FieldLabel>
                <span className="font-mono text-xs text-muted-foreground tabular-nums">
                  {crossfadeSeconds === 0 ? 'Off' : `${crossfadeSeconds}s`}
                </span>
              </div>
              <Slider
                value={[crossfadeSeconds]}
                min={0}
                max={12}
                step={0.5}
                onValueChange={([v]) => setCrossfadeSeconds(v)}
              />
              <FieldDescription className="text-[11px]">
                Set to 0s for gapless playback with lean metadata-only track preloading.
              </FieldDescription>
            </Field>

            <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-background/50 p-3">
              <div className="space-y-0.5">
                <Label htmlFor="smart-album-crossfade" className="cursor-pointer text-xs font-medium">
                  Smart Album-Aware Crossfade
                </Label>
                <p className="text-[11px] text-muted-foreground">
                  Skip crossfading between consecutive tracks from the same album to preserve intentional transitions.
                </p>
              </div>
              <Switch
                id="smart-album-crossfade"
                checked={smartAlbumCrossfade}
                onCheckedChange={setSmartAlbumCrossfade}
              />
            </div>
          </FieldGroup>
        </CardContent>
      </Card>

      {/* Playback Speed & A-B Loop */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-1.5 text-sm">
            <Gauge className="size-3.5 text-brand" />
            Playback Speed & A–B Loop
          </CardTitle>
          <CardDescription className="text-xs">
            Adjust tempo with pitch preservation or repeat a section of the current track
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="space-y-3">
            <Field className="max-w-xs">
              <div className="flex items-center justify-between">
                <FieldLabel>Playback Speed</FieldLabel>
                <span className="font-mono text-xs text-muted-foreground tabular-nums">
                  {playbackRate.toFixed(2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1')}x
                </span>
              </div>
              <Slider
                value={[playbackRate]}
                min={0.5}
                max={2}
                step={0.05}
                onValueChange={([v]) => setPlaybackRate(Number(v.toFixed(2)))}
              />
            </Field>
            <div className="flex flex-wrap gap-1.5">
              {SPEED_PRESETS.map((rate) => {
                const active = Math.abs(playbackRate - rate) < 0.001;
                return (
                  <Button
                    key={rate}
                    type="button"
                    size="sm"
                    variant={active ? 'default' : 'outline'}
                    className={cn(
                      'h-7 font-mono text-xs tabular-nums',
                      active && 'bg-brand text-brand-foreground hover:bg-brand/90',
                    )}
                    onClick={() => setPlaybackRate(rate)}
                  >
                    {rate}x
                  </Button>
                );
              })}
            </div>
          </div>

          <div className="space-y-3 border-t border-border pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <p className="text-xs font-medium text-foreground">A–B Loop</p>
                <p className="text-[11px] text-muted-foreground">
                  {canLoopTrack
                    ? 'Mark start and end positions at the current playhead time.'
                    : 'Play a library track to set A–B loop points.'}
                </p>
              </div>
              <div className="flex items-center gap-2 font-mono text-xs tabular-nums">
                <Badge variant="outline">
                  A: {abLoop.a !== null ? formatDuration(abLoop.a) : '—'}
                </Badge>
                <Badge variant="outline">
                  B: {abLoop.b !== null ? formatDuration(abLoop.b) : '—'}
                </Badge>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!canLoopTrack}
                onClick={() => setAbLoopA(currentTime)}
              >
                Set A
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!canSetB}
                onClick={() => setAbLoopB(currentTime)}
              >
                Set B
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={!hasAnyLoopPoint}
                className="text-muted-foreground hover:text-foreground"
                onClick={clearAbLoop}
              >
                Clear Loop
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Sleep Timer */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-1.5 text-sm">
                <Timer className="size-3.5 text-brand" />
                Sleep Timer
              </CardTitle>
              <CardDescription className="text-xs">
                Automatically pause playback with a smooth 10-second fade-out for timed listening
              </CardDescription>
            </div>
            <Badge
              variant="outline"
              className={cn(
                'font-mono text-xs tabular-nums',
                sleepTimer.mode !== 'off' && 'border-brand/60 bg-brand/10 text-foreground',
              )}
            >
              {sleepBadgeLabel}
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant={sleepTimer.mode === 'off' ? 'default' : 'outline'}
            className={cn(
              'h-7 text-xs',
              sleepTimer.mode === 'off' && 'bg-brand text-brand-foreground hover:bg-brand/90',
            )}
            onClick={() => handleSleepMode('off')}
          >
            Off
          </Button>
          {SLEEP_DURATIONS.map((mins) => {
            const active = sleepTimer.mode === 'duration' && activeDurationMin === mins;
            return (
              <Button
                key={mins}
                type="button"
                size="sm"
                variant={active ? 'default' : 'outline'}
                className={cn(
                  'h-7 font-mono text-xs tabular-nums',
                  active && 'bg-brand text-brand-foreground hover:bg-brand/90',
                )}
                onClick={() => handleSleepMode('duration', mins)}
              >
                {mins}m
              </Button>
            );
          })}
          <Button
            type="button"
            size="sm"
            variant={sleepTimer.mode === 'endOfTrack' ? 'default' : 'outline'}
            className={cn(
              'h-7 text-xs',
              sleepTimer.mode === 'endOfTrack' &&
                'bg-brand text-brand-foreground hover:bg-brand/90',
            )}
            onClick={() => handleSleepMode('endOfTrack')}
          >
            End of Track
          </Button>
          <Button
            type="button"
            size="sm"
            variant={sleepTimer.mode === 'endOfAlbum' ? 'default' : 'outline'}
            className={cn(
              'h-7 text-xs',
              sleepTimer.mode === 'endOfAlbum' &&
                'bg-brand text-brand-foreground hover:bg-brand/90',
            )}
            onClick={() => handleSleepMode('endOfAlbum')}
          >
            End of Album
          </Button>
        </CardContent>
      </Card>

      {/* Waveform Scrubber */}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between gap-4">
            <div className="space-y-1">
              <CardTitle className="flex items-center gap-1.5 text-sm">
                <Activity className="size-3.5 text-brand" />
                Waveform Scrubber
              </CardTitle>
              <CardDescription className="text-xs">
                Show interactive audio waveform peaks inside the player progress bar when available
              </CardDescription>
            </div>
            <Switch
              id="waveform-scrubber-switch"
              aria-label="Enable waveform scrubber"
              checked={waveformScrubberEnabled}
              onCheckedChange={setWaveformScrubberEnabled}
            />
          </div>
        </CardHeader>
      </Card>

      {/* Save Custom EQ Preset Dialog */}
      <Dialog open={saveDialogOpen} onOpenChange={setSaveDialogOpen}>
        <DialogContent className="max-w-sm">
          <form onSubmit={handleSavePresetSubmit} className="space-y-4">
            <DialogHeader>
              <DialogTitle>Save Custom EQ Preset</DialogTitle>
              <DialogDescription className="text-xs">
                Save your current 10-band curve and pre-amp setting for quick recall.
              </DialogDescription>
            </DialogHeader>
            <Field>
              <FieldLabel htmlFor="eq-preset-name">Preset Name</FieldLabel>
              <Input
                id="eq-preset-name"
                value={presetNameDraft}
                onChange={(e) => setPresetNameDraft(e.target.value)}
                placeholder="e.g. Late Night Desk"
                maxLength={60}
                autoFocus
              />
            </Field>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setSaveDialogOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={!presetNameDraft.trim()}
                className="bg-brand text-brand-foreground hover:bg-brand/90"
              >
                Save Preset
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete Custom EQ Preset Confirmation */}
      <AlertDialog
        open={presetToDelete !== null}
        onOpenChange={(open) => {
          if (!open) setPresetToDelete(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete custom EQ preset?</AlertDialogTitle>
            <AlertDialogDescription className="text-xs">
              This will permanently remove{' '}
              <span className="font-medium text-foreground">{presetToDelete?.name}</span> from
              your saved equalizer presets.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={handleConfirmDeletePreset}>
              Delete Preset
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
