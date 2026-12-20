import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  Laptop,
  MonitorSpeaker,
  Pause,
  Play,
  RefreshCw,
  SkipBack,
  SkipForward,
  Smartphone,
  Speaker,
  Tv,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Slider } from '@/components/ui/slider';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import {
  connectApi,
  type ConnectCommandType,
  type ConnectDevice,
} from '@/lib/api/features';
import { cn, formatDuration } from '@/lib/utils';
import { useAuthStore } from '@/stores/authStore';
import { usePlayerStore } from '@/stores/playerStore';

const LOCAL_DEVICE_ID_KEY = 'nr-connect-device-id';
const ONLINE_WINDOW_MS = 120_000;

function getOrCreateLocalDeviceId(): string {
  if (typeof window === 'undefined') return 'web-ssr';
  try {
    const existing = window.localStorage.getItem(LOCAL_DEVICE_ID_KEY);
    if (existing && existing.trim()) return existing.trim();
    const generated =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? `web-${crypto.randomUUID()}`
        : `web-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    window.localStorage.setItem(LOCAL_DEVICE_ID_KEY, generated);
    return generated;
  } catch {
    return 'web-session';
  }
}

function isDeviceOnline(lastSeenAt?: string): boolean {
  if (!lastSeenAt) return false;
  const ts = Date.parse(lastSeenAt);
  if (!Number.isFinite(ts)) return false;
  return Date.now() - ts <= ONLINE_WINDOW_MS;
}

function DeviceIcon({ kind, className }: { kind?: string; className?: string }) {
  const normalized = (kind ?? '').toLowerCase();
  if (normalized.includes('phone') || normalized.includes('mobile') || normalized.includes('ios') || normalized.includes('android')) {
    return <Smartphone className={className} />;
  }
  if (normalized.includes('tv') || normalized.includes('cast')) {
    return <Tv className={className} />;
  }
  if (normalized.includes('speaker') || normalized.includes('audio')) {
    return <Speaker className={className} />;
  }
  return <Laptop className={className} />;
}

export interface DeviceConnectPopoverProps {
  className?: string;
}

export function DeviceConnectPopover({ className }: DeviceConnectPopoverProps) {
  const sessionId = useAuthStore((s) => s.activeSessionId);
  const playTrack = usePlayerStore((s) => s.playTrack);
  const [localDeviceId] = useState<string>(() => getOrCreateLocalDeviceId());

  const [open, setOpen] = useState(false);
  const [devices, setDevices] = useState<ConnectDevice[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [volumeDrafts, setVolumeDrafts] = useState<Record<string, number>>({});
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setDevices([]);
    setError(null);
    setConnected(false);
    setVolumeDrafts({});
  }, [sessionId]);

  const fetchDevices = useCallback(async () => {
    if (!sessionId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await connectApi.listDevices();
      if (!mountedRef.current) return;
      setDevices(Array.isArray(res?.devices) ? res.devices : []);
    } catch (err) {
      if (!mountedRef.current) return;
      const msg = err instanceof Error ? err.message : 'Unable to load connected devices';
      setError(msg);
    } finally {
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, [sessionId]);

  useEffect(() => {
    if (!open || !sessionId) return;
    void fetchDevices();
    const unsubscribe = connectApi.subscribeEvents({
      onDevices: (nextDevices) => {
        if (!mountedRef.current) return;
        setDevices(nextDevices);
        setError(null);
      },
      onConnectionChange: (isConnected) => {
        if (!mountedRef.current) return;
        setConnected(isConnected);
      },
    });
    return () => {
      unsubscribe();
      if (mountedRef.current) setConnected(false);
    };
  }, [open, sessionId, fetchDevices]);

  const sendRemoteCommand = async (
    device: ConnectDevice,
    type: ConnectCommandType,
    extra: { volume?: number; position?: number } = {},
  ) => {
    const key = `${device.id}:${type}`;
    setPendingKey(key);
    try {
      await connectApi.sendCommand({
        targetDeviceId: device.id,
        fromDeviceId: localDeviceId,
        type,
        ...extra,
      });

      if (type === 'play' || type === 'pause') {
        setDevices((prev) =>
          prev.map((d) => (d.id === device.id ? { ...d, isPlaying: type === 'play' } : d)),
        );
      } else if (type === 'setVolume' && extra.volume !== undefined) {
        const nextVol = Math.max(0, Math.min(1, extra.volume));
        setDevices((prev) =>
          prev.map((d) => (d.id === device.id ? { ...d, volume: nextVol, muted: nextVol === 0 } : d)),
        );
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : `Failed to send ${type} command`);
    } finally {
      if (mountedRef.current) {
        setPendingKey((cur) => (cur === key ? null : cur));
      }
    }
  };

  const handleTransferHere = async (device: ConnectDevice) => {
    const key = `${device.id}:transfer`;
    setPendingKey(key);
    try {
      if (device.isPlaying) {
        await connectApi
          .sendCommand({
            targetDeviceId: device.id,
            fromDeviceId: localDeviceId,
            type: 'pause',
          })
          .catch(() => undefined);
      }

      if (device.currentSong) {
        playTrack(device.currentSong);
        setDevices((prev) =>
          prev.map((d) => (d.id === device.id ? { ...d, isPlaying: false } : d)),
        );
        toast.success(`Transferred playback from ${device.name}`);
      } else {
        toast.info(`Paused ${device.name} (no active track to transfer)`);
      }
      setOpen(false);
    } finally {
      if (mountedRef.current) {
        setPendingKey((cur) => (cur === key ? null : cur));
      }
    }
  };

  const anyRemotePlaying = devices.some(
    (d) => d.id !== localDeviceId && d.isPlaying && isDeviceOnline(d.lastSeenAt),
  );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              disabled={!sessionId}
              aria-label="Connect to a device"
              className={cn(
                'relative',
                anyRemotePlaying
                  ? 'text-brand hover:text-brand'
                  : 'text-muted-foreground hover:text-foreground',
                className,
              )}
            >
              <MonitorSpeaker className="size-4" />
              {anyRemotePlaying && (
                <span
                  aria-hidden="true"
                  className="absolute top-1 right-1 size-1.5 rounded-full bg-brand"
                />
              )}
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>Connect to a device</TooltipContent>
      </Tooltip>

      <PopoverContent align="end" sideOffset={8} className="w-80 gap-0 overflow-hidden p-0 sm:w-96">
        <div className="flex items-center justify-between border-b border-border px-3 py-2.5">
          <div className="flex items-center gap-2">
            <MonitorSpeaker className="size-4 text-brand" />
            <div>
              <h2 className="text-xs font-semibold text-popover-foreground">Connected Devices</h2>
              <p className="text-[11px] text-muted-foreground">
                {connected ? 'Live sync active' : 'LAN Connect control'}
              </p>
            </div>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={() => void fetchDevices()}
            disabled={loading || !sessionId}
            aria-label="Refresh devices"
            title="Refresh devices"
          >
            <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} />
          </Button>
        </div>

        <ScrollArea className="max-h-80">
          <div className="flex flex-col gap-2 p-2.5">
            {error && (
              <div className="rounded-lg border border-danger-border bg-danger-surface px-3 py-2 text-xs text-danger-text">
                <p>{error}</p>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  className="mt-2"
                  onClick={() => void fetchDevices()}
                >
                  Retry
                </Button>
              </div>
            )}

            {loading && devices.length === 0 && !error && (
              <div className="px-2 py-6 text-center text-xs text-muted-foreground">
                Scanning for devices...
              </div>
            )}

            {!loading && !error && devices.length === 0 && (
              <div className="rounded-lg border border-dashed border-border bg-background/50 px-3 py-5 text-center">
                <p className="text-xs font-medium text-foreground">No active devices found</p>
                <p className="mt-1 text-[11px] text-muted-foreground">
                  Open NavidromeReworked on another browser or device with this account to control it remotely.
                </p>
              </div>
            )}

            {devices.map((device) => {
              const isSelf = device.id === localDeviceId;
              const online = isDeviceOnline(device.lastSeenAt);
              const track = device.currentSong;
              const safeDuration = Number.isFinite(device.duration) && device.duration > 0 ? device.duration : 0;
              const safeTime = Number.isFinite(device.currentTime) && device.currentTime > 0 ? device.currentTime : 0;
              const progressPct = safeDuration > 0 ? Math.max(0, Math.min(100, (safeTime / safeDuration) * 100)) : 0;
              const displayVol = volumeDrafts[device.id] ?? Math.round((device.muted ? 0 : device.volume) * 100);
              const busy = pendingKey?.startsWith(`${device.id}:`) ?? false;

              return (
                <div
                  key={device.id}
                  className={cn(
                    'flex flex-col gap-2 rounded-lg border p-2.5 transition-colors',
                    device.isPlaying && online
                      ? 'border-brand/40 bg-card'
                      : 'border-border bg-background/50',
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <div className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-secondary text-foreground">
                        <DeviceIcon kind={device.kind} className="size-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-xs font-medium text-foreground">
                            {device.name}
                          </span>
                          {isSelf && (
                            <Badge variant="outline" className="h-4 px-1.5 text-[10px]">
                              This device
                            </Badge>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                          <span
                            aria-hidden="true"
                            className={cn(
                              'size-1.5 shrink-0 rounded-full',
                              !online
                                ? 'bg-muted-foreground/45'
                                : device.isPlaying
                                  ? 'bg-brand'
                                  : 'bg-success',
                            )}
                          />
                          <span>
                            {!online ? 'Offline' : device.isPlaying ? 'Playing' : 'Online · Idle'}
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>

                  {track ? (
                    <div className="flex flex-col gap-1 rounded-md bg-secondary/60 px-2 py-1.5">
                      <p className="truncate text-xs font-medium text-foreground">{track.title}</p>
                      <p className="truncate text-[11px] text-muted-foreground">
                        {track.displayArtist ?? track.artist ?? 'Unknown Artist'}
                      </p>
                      {safeDuration > 0 && (
                        <div className="mt-0.5 flex items-center gap-2">
                          <div className="h-1 flex-1 overflow-hidden rounded-full bg-muted">
                            <div
                              style={{ width: `${progressPct.toFixed(1)}%` }}
                              className="h-full rounded-full bg-brand"
                            />
                          </div>
                          <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
                            {formatDuration(safeTime)} / {formatDuration(safeDuration)}
                          </span>
                        </div>
                      )}
                    </div>
                  ) : (
                    <p className="px-0.5 text-[11px] text-muted-foreground">No track loaded</p>
                  )}

                  {!isSelf && (
                    <div className="flex flex-col gap-2 pt-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            disabled={!online || busy}
                            onClick={() => void sendRemoteCommand(device, 'previous')}
                            aria-label={`Previous track on ${device.name}`}
                            title="Previous"
                          >
                            <SkipBack className="size-3.5" />
                          </Button>
                          <Button
                            type="button"
                            variant={device.isPlaying ? 'default' : 'secondary'}
                            size="icon-xs"
                            disabled={!online || busy}
                            onClick={() =>
                              void sendRemoteCommand(device, device.isPlaying ? 'pause' : 'play')
                            }
                            aria-label={`${device.isPlaying ? 'Pause' : 'Play'} on ${device.name}`}
                            title={device.isPlaying ? 'Pause' : 'Play'}
                            className={cn(
                              device.isPlaying &&
                                'bg-brand text-brand-foreground hover:bg-brand/90',
                            )}
                          >
                            {device.isPlaying ? (
                              <Pause className="size-3.5" />
                            ) : (
                              <Play className="size-3.5" />
                            )}
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            disabled={!online || busy}
                            onClick={() => void sendRemoteCommand(device, 'next')}
                            aria-label={`Next track on ${device.name}`}
                            title="Next"
                          >
                            <SkipForward className="size-3.5" />
                          </Button>
                        </div>

                        <div className="flex min-w-0 flex-1 items-center gap-1.5 pl-1">
                          {displayVol === 0 ? (
                            <VolumeX className="size-3.5 shrink-0 text-muted-foreground" />
                          ) : (
                            <Volume2 className="size-3.5 shrink-0 text-muted-foreground" />
                          )}
                          <Slider
                            aria-label={`Volume on ${device.name}`}
                            min={0}
                            max={100}
                            step={1}
                            value={[displayVol]}
                            disabled={!online || busy}
                            onValueChange={([v]) =>
                              setVolumeDrafts((prev) => ({ ...prev, [device.id]: v }))
                            }
                            onValueCommit={([v]) => {
                              setVolumeDrafts((prev) => {
                                const next = { ...prev };
                                delete next[device.id];
                                return next;
                              });
                              void sendRemoteCommand(device, 'setVolume', { volume: v / 100 });
                            }}
                            className="flex-1 cursor-pointer"
                          />
                          <span className="w-7 text-right font-mono text-[10px] tabular-nums text-muted-foreground">
                            {displayVol}%
                          </span>
                        </div>
                      </div>

                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        disabled={!online || busy || !track}
                        onClick={() => void handleTransferHere(device)}
                        className="w-full"
                      >
                        <ArrowDownToLine className="size-3" />
                        <span>Transfer Playback Here</span>
                      </Button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </ScrollArea>
      </PopoverContent>
    </Popover>
  );
}
