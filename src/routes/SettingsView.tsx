import { useAuthStore } from '@/stores/authStore';
import { usePlayerStore } from '@/stores/playerStore';
import { STREAM_QUALITY_PRESETS, type StreamQualityId } from '@/lib/audio/playerEngine';
import type { ReplayGainMode } from '@/lib/audio/replayGain';
import { useExtensionsQuery } from '@/lib/subsonic/queries';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Slider } from '@/components/ui/slider';

export function SettingsView() {
  const { getActiveSession, logout } = useAuthStore();
  const session = getActiveSession();
  const {
    streamQuality,
    replayGainMode,
    replayGainPreAmp,
    setStreamQuality,
    setReplayGainMode,
    setReplayGainPreAmp,
  } = usePlayerStore();
  const { data: extensions = [] } = useExtensionsQuery();

  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Settings</h1>
        <p className="text-xs text-muted-foreground">Playback, ReplayGain DSP, and Subsonic connection settings</p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Audio Playback & Transcoding</CardTitle>
          <CardDescription className="text-xs">
            Choose raw lossless streaming or server-side transcoding for lower bandwidth
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="space-y-1.5">
            <Label>Streaming Quality</Label>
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
          </div>

          <div className="space-y-1.5">
            <Label>ReplayGain Mode</Label>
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
          </div>

          <div className="space-y-2 max-w-xs">
            <div className="flex items-center justify-between">
              <Label>ReplayGain Pre-Amp</Label>
              <span className="font-mono text-xs text-muted-foreground">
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
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Active Server Session</CardTitle>
          <CardDescription className="text-xs">Connected via Subsonic v1.16.1 + OpenSubsonic</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4 text-xs">
          <div className="grid grid-cols-2 gap-3 rounded-md border border-border bg-zinc-950/60 p-3 font-mono">
            <div>
              <p className="text-[10px] text-muted-foreground">SERVER URL</p>
              <p className="truncate text-zinc-200">{session?.serverUrl}</p>
            </div>
            <div>
              <p className="text-[10px] text-muted-foreground">USERNAME</p>
              <p className="truncate text-zinc-200">{session?.username}</p>
            </div>
          </div>

          {extensions.length > 0 && (
            <div className="space-y-2">
              <p className="text-[11px] font-medium text-muted-foreground">OpenSubsonic Extensions Detected</p>
              <div className="flex flex-wrap gap-1.5">
                {extensions.map((ext) => (
                  <Badge key={ext.name} variant="outline" className="font-mono text-[10px]">
                    {ext.name} v{ext.versions.join(',')}
                  </Badge>
                ))}
              </div>
            </div>
          )}

          <Button variant="destructive" size="sm" onClick={logout}>
            Sign Out of Server
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
