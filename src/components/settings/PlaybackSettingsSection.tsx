import { RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import { STREAM_QUALITY_PRESETS, type StreamQualityId } from '@/lib/audio/playerEngine';
import type { ReplayGainMode } from '@/lib/audio/replayGain';
import { usePlayerStore } from '@/stores/playerStore';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Slider } from '@/components/ui/slider';

export function PlaybackSettingsSection() {
  const streamQuality = usePlayerStore((s) => s.streamQuality);
  const replayGainMode = usePlayerStore((s) => s.replayGainMode);
  const replayGainPreAmp = usePlayerStore((s) => s.replayGainPreAmp);
  const setStreamQuality = usePlayerStore((s) => s.setStreamQuality);
  const setReplayGainMode = usePlayerStore((s) => s.setReplayGainMode);
  const setReplayGainPreAmp = usePlayerStore((s) => s.setReplayGainPreAmp);
  const resetPlaybackSettings = usePlayerStore((s) => s.resetPlaybackSettings);

  return (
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
            <Select value={streamQuality} onValueChange={(v) => setStreamQuality(v as StreamQualityId)}>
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
            <Select value={replayGainMode} onValueChange={(v) => setReplayGainMode(v as ReplayGainMode)}>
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
  );
}
