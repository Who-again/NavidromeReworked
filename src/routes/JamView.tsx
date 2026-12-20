import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Check,
  Copy,
  Disc3,
  Headphones,
  ListMusic,
  Loader2,
  LogOut,
  Pause,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Search,
  SkipBack,
  SkipForward,
  Trash2,
  Users,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiRequest } from '@/lib/api/client';
import { jamApi } from '@/lib/api/features';
import { useCurrentUserQuery } from '@/lib/api/queries';
import { playerEngine } from '@/lib/audio/playerEngine';
import type { SubsonicSong } from '@/lib/subsonic/types';
import { cn, copyTextToClipboard, formatDuration } from '@/lib/utils';
import { useAuthStore } from '@/stores/authStore';
import { usePlayerStore } from '@/stores/playerStore';
import { Artwork } from '@/components/shared/Artwork';
import {
  ConfirmActionDialog,
  ModuleEmptyState,
  SectionCard,
} from '@/components/shared/ModulePrimitives';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Separator } from '@/components/ui/separator';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';

interface NormalizedJamMember {
  userId: string;
  username: string;
  joinedAtMs: number;
  isHost: boolean;
}

interface NormalizedJamRoom {
  id: string;
  code: string;
  name: string;
  hostUserId: string;
  hostUsername: string;
  members: NormalizedJamMember[];
  queue: SubsonicSong[];
  currentIndex: number;
  isPlaying: boolean;
  positionSecs: number;
  updatedAtMs: number;
}

type BackendJamControlPayload = {
  action:
    | 'play'
    | 'pause'
    | 'seek'
    | 'next'
    | 'previous'
    | 'jump'
    | 'addQueue'
    | 'removeQueue';
  positionSecs?: number;
  index?: number;
  songId?: string;
};

const DRIFT_THRESHOLD_SECS = 3;
const SEEK_COOLDOWN_MS = 2500;
const ROOM_CODE_LENGTH = 6;

function normalizeJamRoom(raw: unknown): NormalizedJamRoom | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== 'string' || !obj.id) return null;

  const hostUserId = typeof obj.hostUserId === 'string' ? obj.hostUserId : '';
  const hostUsername = typeof obj.hostUsername === 'string' ? obj.hostUsername : 'Host';

  const members: NormalizedJamMember[] = Array.isArray(obj.members)
    ? obj.members
        .map((m): NormalizedJamMember | null => {
          if (!m || typeof m !== 'object') return null;
          const member = m as Record<string, unknown>;
          const userId =
            typeof member.userId === 'string'
              ? member.userId
              : typeof member.id === 'string'
                ? member.id
                : '';
          const username = typeof member.username === 'string' ? member.username : 'Listener';
          let joinedAtMs = 0;
          if (typeof member.joinedAtMs === 'number' && Number.isFinite(member.joinedAtMs)) {
            joinedAtMs = member.joinedAtMs;
          } else if (typeof member.joinedAt === 'string') {
            const parsed = Date.parse(member.joinedAt);
            if (Number.isFinite(parsed)) joinedAtMs = parsed;
          }
          const isHost =
            typeof member.isHost === 'boolean'
              ? member.isHost
              : Boolean(hostUserId && userId === hostUserId);
          return { userId: userId || username, username, joinedAtMs, isHost };
        })
        .filter((m): m is NormalizedJamMember => m !== null)
    : [];

  const queue: SubsonicSong[] = Array.isArray(obj.queue)
    ? obj.queue.filter(
        (song): song is SubsonicSong =>
          Boolean(song && typeof song === 'object' && typeof (song as SubsonicSong).id === 'string'),
      )
    : [];

  const rawIndex =
    typeof obj.currentIndex === 'number' && Number.isFinite(obj.currentIndex)
      ? Math.floor(obj.currentIndex)
      : 0;
  const currentIndex = queue.length > 0 ? Math.max(0, Math.min(rawIndex, queue.length - 1)) : 0;

  const positionSecs =
    typeof obj.positionSecs === 'number' && Number.isFinite(obj.positionSecs)
      ? Math.max(0, obj.positionSecs)
      : typeof obj.positionSeconds === 'number' && Number.isFinite(obj.positionSeconds)
        ? Math.max(0, obj.positionSeconds)
        : 0;

  let updatedAtMs = Date.now();
  if (typeof obj.updatedAtMs === 'number' && Number.isFinite(obj.updatedAtMs)) {
    updatedAtMs = obj.updatedAtMs;
  } else if (typeof obj.updatedAt === 'string') {
    const parsed = Date.parse(obj.updatedAt);
    if (Number.isFinite(parsed)) updatedAtMs = parsed;
  }

  return {
    id: obj.id,
    code: typeof obj.code === 'string' && obj.code.trim() ? obj.code.trim().toUpperCase() : obj.id.slice(0, ROOM_CODE_LENGTH).toUpperCase(),
    name: typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : 'Jam Room',
    hostUserId,
    hostUsername,
    members,
    queue,
    currentIndex,
    isPlaying: Boolean(obj.isPlaying),
    positionSecs,
    updatedAtMs,
  };
}

function estimateRoomPosition(room: NormalizedJamRoom, nowMs = Date.now()): number {
  const base = Number.isFinite(room.positionSecs) ? Math.max(0, room.positionSecs) : 0;
  const track = room.queue[room.currentIndex];
  const maxDuration = track?.duration && track.duration > 0 ? track.duration : Number.POSITIVE_INFINITY;
  if (!room.isPlaying || !room.updatedAtMs) {
    return Math.min(maxDuration, base);
  }
  const elapsedSecs = Math.max(0, (nowMs - room.updatedAtMs) / 1000);
  return Math.min(maxDuration, base + elapsedSecs);
}

function sanitizeRoomCodeInput(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, ROOM_CODE_LENGTH);
}

export function JamView() {
  const qc = useQueryClient();
  const sessionId = useAuthStore((s) => s.activeSessionId);
  const client = useAuthStore((s) => s.getClient());
  const localCurrentTrack = usePlayerStore((s) => s.currentTrack);
  const { data: userState } = useCurrentUserQuery();

  const isNativeApi = userState?.isNativeApi ?? false;
  const currentUser = userState?.user ?? null;

  const [activeRoomId, setActiveRoomId] = useState<string | null>(null);
  const [activeRoom, setActiveRoom] = useState<NormalizedJamRoom | null>(null);
  const [sseConnected, setSseConnected] = useState(false);

  const [joinCode, setJoinCode] = useState('');
  const [joining, setJoining] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [confirmCloseOpen, setConfirmCloseOpen] = useState(false);
  const [controlling, setControlling] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [newRoomName, setNewRoomName] = useState('');
  const [seedWithCurrent, setSeedWithCurrent] = useState(false);
  const [creating, setCreating] = useState(false);

  const [displayPos, setDisplayPos] = useState(0);
  const [scrubValue, setScrubValue] = useState<number | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SubsonicSong[]>([]);
  const [searching, setSearching] = useState(false);
  const [addingSongId, setAddingSongId] = useState<string | null>(null);

  const activeRoomRef = useRef<NormalizedJamRoom | null>(null);
  const activeRoomIdRef = useRef<string | null>(null);
  const lastSeekAtRef = useRef(0);
  const lastSyncedTrackIdRef = useRef<string | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    activeRoomRef.current = activeRoom;
  }, [activeRoom]);

  useEffect(() => {
    activeRoomIdRef.current = activeRoomId;
  }, [activeRoomId]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  // Reset active room when switching server session or signing out.
  useEffect(() => {
    setActiveRoomId(null);
    setActiveRoom(null);
    setSseConnected(false);
    setSearchQuery('');
    setSearchResults([]);
    setJoinCode('');
  }, [sessionId]);

  const roomsQuery = useQuery<NormalizedJamRoom[]>({
    queryKey: ['api', sessionId, 'jam', 'rooms'],
    enabled: Boolean(sessionId && isNativeApi && !activeRoomId),
    refetchInterval: activeRoomId ? false : 15_000,
    queryFn: async () => {
      const res = await jamApi.listRooms();
      const rawRooms = Array.isArray(res?.rooms) ? res.rooms : [];
      return rawRooms
        .map(normalizeJamRoom)
        .filter((room): room is NormalizedJamRoom => room !== null);
    },
  });

  const syncLocalPlayback = useCallback((room: NormalizedJamRoom, force = false) => {
    const targetTrack = room.queue[room.currentIndex] ?? null;
    const player = usePlayerStore.getState();

    if (!targetTrack) {
      if (
        lastSyncedTrackIdRef.current &&
        player.currentTrack?.id === lastSyncedTrackIdRef.current &&
        player.isPlaying
      ) {
        playerEngine.pause();
      }
      lastSyncedTrackIdRef.current = null;
      return;
    }

    const targetPos = estimateRoomPosition(room);
    const trackChanged = player.currentTrack?.id !== targetTrack.id;
    lastSyncedTrackIdRef.current = targetTrack.id;

    if (trackChanged) {
      if (room.isPlaying) {
        player.playTracks(room.queue, room.currentIndex);
        if (targetPos > DRIFT_THRESHOLD_SECS) {
          lastSeekAtRef.current = Date.now();
          player.seek(targetPos);
        }
      } else {
        usePlayerStore.setState({
          queue: room.queue.slice(),
          originalQueue: room.queue.slice(),
          currentIndex: room.currentIndex,
          currentTrack: targetTrack,
          radioStation: null,
          currentTime: targetPos,
          duration: targetTrack.duration ?? 0,
          isPlaying: false,
          abLoop: { a: null, b: null },
        });
        void playerEngine.playSong(targetTrack, false);
      }
      return;
    }

    if (room.isPlaying && !player.isPlaying) {
      void playerEngine.play();
    } else if (!room.isPlaying && player.isPlaying) {
      playerEngine.pause();
    }

    const drift = Math.abs(player.currentTime - targetPos);
    const now = Date.now();
    if (
      drift > DRIFT_THRESHOLD_SECS &&
      (force || now - lastSeekAtRef.current >= SEEK_COOLDOWN_MS)
    ) {
      lastSeekAtRef.current = now;
      player.seek(targetPos);
    }
  }, []);

  // Subscribe to SSE room events and cleanly unsubscribe on leave or unmount.
  useEffect(() => {
    if (!activeRoomId || !sessionId || !isNativeApi) {
      setSseConnected(false);
      return;
    }

    const unsubscribe = jamApi.subscribeRoomEvents(activeRoomId, {
      onConnectionChange: (connected) => {
        setSseConnected(connected);
      },
      onRoomUpdate: (incoming) => {
        const normalized = normalizeJamRoom(incoming);
        if (!normalized) return;
        setActiveRoom(normalized);
        setDisplayPos(estimateRoomPosition(normalized));
        syncLocalPlayback(normalized, false);
      },
      onRoomClosed: () => {
        setActiveRoomId(null);
        setActiveRoom(null);
        setSseConnected(false);
        lastSyncedTrackIdRef.current = null;
        toast.info('The Jam room was closed');
        void qc.invalidateQueries({ queryKey: ['api', sessionId, 'jam', 'rooms'] });
      },
    });

    return () => {
      unsubscribe();
      setSseConnected(false);
    };
  }, [activeRoomId, sessionId, isNativeApi, qc, syncLocalPlayback]);

  // Keep UI scrubber position and local playback drift in sync while in a room.
  useEffect(() => {
    if (!activeRoomId) return;

    const timer = setInterval(() => {
      const room = activeRoomRef.current;
      if (!room) return;
      const estimated = estimateRoomPosition(room);
      setDisplayPos(estimated);

      const targetTrack = room.queue[room.currentIndex];
      if (!targetTrack) return;
      const player = usePlayerStore.getState();
      if (player.currentTrack?.id !== targetTrack.id) return;
      if (room.isPlaying && player.isPlaying) {
        const drift = Math.abs(player.currentTime - estimated);
        const now = Date.now();
        if (drift > DRIFT_THRESHOLD_SECS && now - lastSeekAtRef.current >= SEEK_COOLDOWN_MS) {
          lastSeekAtRef.current = now;
          player.seek(estimated);
        }
      }
    }, 500);

    return () => clearInterval(timer);
  }, [activeRoomId]);

  // Debounced Subsonic search3 for adding tracks to the shared queue.
  useEffect(() => {
    if (!activeRoomId || !client) {
      setSearchResults([]);
      setSearching(false);
      return;
    }
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setSearchResults([]);
      setSearching(false);
      return;
    }

    let cancelled = false;
    setSearching(true);
    const timer = setTimeout(() => {
      client
        .search3(trimmed, { artistCount: 0, albumCount: 0, songCount: 15 })
        .then((res) => {
          if (cancelled) return;
          setSearchResults(res.song ?? []);
        })
        .catch(() => {
          if (cancelled) return;
          setSearchResults([]);
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 250);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [activeRoomId, client, searchQuery]);

  const sendControl = useCallback(
    async (
      payload: BackendJamControlPayload,
      options?: { forceSync?: boolean; roomIdOverride?: string; quiet?: boolean },
    ): Promise<NormalizedJamRoom | null> => {
      const targetId = options?.roomIdOverride ?? activeRoomIdRef.current;
      if (!targetId) return null;
      if (!options?.quiet) setControlling(true);
      try {
        const res = await apiRequest<{ room?: unknown }>(
          `/api/jam/rooms/${encodeURIComponent(targetId)}/control`,
          {
            method: 'POST',
            body: JSON.stringify(payload),
          },
        );
        const normalized = normalizeJamRoom(res?.room);
        if (normalized && activeRoomIdRef.current === targetId) {
          setActiveRoom(normalized);
          setDisplayPos(estimateRoomPosition(normalized));
          syncLocalPlayback(normalized, Boolean(options?.forceSync));
        }
        return normalized;
      } catch (err) {
        if (!options?.quiet) {
          toast.error(err instanceof Error ? err.message : 'Room control failed');
        }
        return null;
      } finally {
        if (!options?.quiet) setControlling(false);
      }
    },
    [syncLocalPlayback],
  );

  const handleJoinRoom = async (idOrCode: string) => {
    const clean = idOrCode.trim();
    if (!clean || joining) return;
    setJoining(true);
    try {
      const res = await jamApi.joinRoom(clean);
      const normalized = normalizeJamRoom(res?.room);
      if (!normalized) {
        throw new Error('Server returned an invalid room response');
      }
      setActiveRoom(normalized);
      setActiveRoomId(normalized.id);
      setDisplayPos(estimateRoomPosition(normalized));
      setJoinCode('');
      syncLocalPlayback(normalized, true);
      toast.success(`Joined "${normalized.name}"`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not join room');
    } finally {
      setJoining(false);
    }
  };

  const handleCreateRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = newRoomName.trim();
    if (!trimmedName || creating) return;

    setCreating(true);
    try {
      const res = await jamApi.createRoom({ name: trimmedName });
      const normalized = normalizeJamRoom(res?.room);
      if (!normalized) {
        throw new Error('Server returned an invalid room response');
      }
      setActiveRoom(normalized);
      setActiveRoomId(normalized.id);
      setDisplayPos(estimateRoomPosition(normalized));
      setCreateOpen(false);
      setNewRoomName('');
      const shouldSeed = seedWithCurrent && Boolean(localCurrentTrack?.id);
      const trackToSeed = localCurrentTrack;
      setSeedWithCurrent(false);

      if (shouldSeed && trackToSeed) {
        await sendControl(
          { action: 'addQueue', songId: trackToSeed.id },
          { forceSync: true, roomIdOverride: normalized.id, quiet: true },
        );
      }
      toast.success(`Created "${normalized.name}"`);
      void qc.invalidateQueries({ queryKey: ['api', sessionId, 'jam', 'rooms'] });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to create room');
    } finally {
      setCreating(false);
    }
  };

  const executeLeaveRoom = async () => {
    const targetId = activeRoomIdRef.current;
    if (!targetId || leaving) return;
    setLeaving(true);
    try {
      await jamApi.leaveRoom(targetId);
      setConfirmCloseOpen(false);
      setActiveRoomId(null);
      setActiveRoom(null);
      setSseConnected(false);
      setSearchQuery('');
      setSearchResults([]);
      lastSyncedTrackIdRef.current = null;
      toast.success('Left Jam room');
      void qc.invalidateQueries({ queryKey: ['api', sessionId, 'jam', 'rooms'] });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to leave room');
    } finally {
      setLeaving(false);
    }
  };

  const handleLeaveClick = () => {
    if (!activeRoom) return;
    if (activeRoom.members.length <= 1) {
      setConfirmCloseOpen(true);
      return;
    }
    void executeLeaveRoom();
  };

  const handleCopyCode = async () => {
    if (!activeRoom) return;
    const ok = await copyTextToClipboard(activeRoom.code);
    if (ok) {
      setCopiedCode(true);
      toast.success(`Copied room code ${activeRoom.code}`);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedCode(false), 1800);
    } else {
      toast.error('Failed to copy room code');
    }
  };

  const handleAddTrack = async (song: SubsonicSong) => {
    if (!activeRoomId || addingSongId) return;
    setAddingSongId(song.id);
    const updated = await sendControl({ action: 'addQueue', songId: song.id }, { quiet: false });
    if (updated) {
      toast.success(`Queued "${song.title}"`);
    }
    setAddingSongId(null);
  };

  const activeTrack = activeRoom?.queue[activeRoom.currentIndex] ?? null;
  const activeTrackDuration = activeTrack?.duration && activeTrack.duration > 0 ? activeTrack.duration : 0;
  const shownPosition = scrubValue ?? Math.min(displayPos, activeTrackDuration || displayPos);

  const isLocalUserHost = useMemo(() => {
    if (!activeRoom || !currentUser) return false;
    return activeRoom.hostUserId === currentUser.id;
  }, [activeRoom, currentUser]);

  if (!isNativeApi) {
    return (
      <div className="space-y-5">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight">
            <Headphones className="size-5 text-brand" /> Jam Rooms
          </h1>
          <p className="text-xs text-muted-foreground">
            Collaborative listening rooms synchronized across listeners in real time.
          </p>
        </div>
        <ModuleEmptyState
          icon={Radio}
          title="Native server required"
          description="Jam Rooms require the built-in NavidromeReworked backend server API."
        />
      </div>
    );
  }

  if (activeRoom) {
    return (
      <div className="space-y-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="truncate text-xl font-semibold tracking-tight text-foreground">
                {activeRoom.name}
              </h1>
              {isLocalUserHost && (
                <Badge className="bg-brand text-brand-foreground font-mono text-[10px]">
                  Host
                </Badge>
              )}
              <Badge variant="outline" className="gap-1.5 font-mono text-[10px]">
                <span
                  className={cn(
                    'size-1.5 rounded-full',
                    sseConnected ? 'bg-brand' : 'bg-muted-foreground',
                  )}
                />
                {sseConnected ? 'Live' : 'Reconnecting'}
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground">
              Hosted by <span className="text-foreground font-medium">{activeRoom.hostUsername}</span>
              {' · '}
              <span className="tabular-nums">{activeRoom.members.length}</span>{' '}
              {activeRoom.members.length === 1 ? 'listener' : 'listeners'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1">
              <span className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                Code
              </span>
              <span className="font-mono text-xs font-semibold tracking-widest text-foreground tabular-nums">
                {activeRoom.code}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                onClick={handleCopyCode}
                title="Copy room code"
                aria-label="Copy room code"
              >
                {copiedCode ? (
                  <Check className="size-3.5 text-brand" />
                ) : (
                  <Copy className="size-3.5" />
                )}
              </Button>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleLeaveClick}
              disabled={leaving}
            >
              <LogOut className="size-3.5" />
              {leaving ? 'Leaving...' : 'Leave Room'}
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_280px]">
          <div className="min-w-0 space-y-4">
            <SectionCard
              title="Synced Playback"
              description="Play, pause, skip, or seek stays synchronized with everyone in the room."
              icon={Radio}
              action={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!activeTrack}
                  onClick={() => syncLocalPlayback(activeRoom, true)}
                >
                  <RefreshCw className="size-3.5" /> Sync Now
                </Button>
              }
            >
              {activeTrack ? (
                <div className="space-y-4">
                  <div className="flex items-center gap-4">
                    <Artwork
                      coverArtId={activeTrack.coverArt ?? activeTrack.albumId}
                      alt={activeTrack.album ?? activeTrack.title}
                      size={200}
                      className="size-16 shrink-0 sm:size-20"
                    />
                    <div className="min-w-0 flex-1 space-y-1">
                      <p className="truncate text-base font-semibold text-foreground">
                        {activeTrack.title}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {activeTrack.displayArtist ?? activeTrack.artist ?? 'Unknown Artist'}
                        {activeTrack.album ? ` · ${activeTrack.album}` : ''}
                      </p>
                      <p className="font-mono text-[11px] text-muted-foreground tabular-nums">
                        Track {activeRoom.currentIndex + 1} of {activeRoom.queue.length}
                      </p>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <Slider
                      value={[Math.min(shownPosition, Math.max(activeTrackDuration, 1))]}
                      min={0}
                      max={Math.max(activeTrackDuration, 1)}
                      step={1}
                      disabled={controlling || activeTrackDuration <= 0}
                      aria-label="Room playback position"
                      onValueChange={(vals) => {
                        if (typeof vals[0] === 'number') setScrubValue(vals[0]);
                      }}
                      onValueCommit={(vals) => {
                        const target = vals[0];
                        setScrubValue(null);
                        if (typeof target === 'number') {
                          void sendControl({ action: 'seek', positionSecs: target }, { forceSync: true });
                        }
                      }}
                    />
                    <div className="flex items-center justify-between font-mono text-[11px] text-muted-foreground tabular-nums">
                      <span>{formatDuration(shownPosition)}</span>
                      <span>{formatDuration(activeTrackDuration)}</span>
                    </div>
                  </div>

                  <div className="flex items-center justify-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      disabled={controlling}
                      aria-label="Previous track"
                      onClick={() => void sendControl({ action: 'previous' }, { forceSync: true })}
                    >
                      <SkipBack className="size-4" />
                    </Button>
                    <Button
                      type="button"
                      size="icon-lg"
                      className="bg-brand text-brand-foreground hover:bg-brand/90"
                      disabled={controlling}
                      aria-label={activeRoom.isPlaying ? 'Pause room' : 'Play room'}
                      onClick={() =>
                        void sendControl(
                          {
                            action: activeRoom.isPlaying ? 'pause' : 'play',
                            positionSecs: estimateRoomPosition(activeRoom),
                          },
                          { forceSync: true },
                        )
                      }
                    >
                      {activeRoom.isPlaying ? (
                        <Pause className="size-4" />
                      ) : (
                        <Play className="size-4" />
                      )}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      disabled={controlling}
                      aria-label="Next track"
                      onClick={() => void sendControl({ action: 'next' }, { forceSync: true })}
                    >
                      <SkipForward className="size-4" />
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border bg-background/40 py-8 text-center">
                  <Disc3 className="size-8 text-muted-foreground" />
                  <p className="text-sm font-medium text-foreground">Queue is empty</p>
                  <p className="text-xs text-muted-foreground">
                    Search your library below or add your currently playing track.
                  </p>
                </div>
              )}
            </SectionCard>

            <SectionCard
              title="Shared Queue"
              description="Anyone in the room can add tracks, jump to a song, or remove entries."
              icon={ListMusic}
              action={
                localCurrentTrack ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={Boolean(addingSongId)}
                    onClick={() => void handleAddTrack(localCurrentTrack)}
                  >
                    <Plus className="size-3.5" /> Add Current Track
                  </Button>
                ) : undefined
              }
            >
              <div className="space-y-3">
                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search library songs to add to room queue..."
                    className="pl-8"
                    aria-label="Search library songs"
                  />
                  {searching && (
                    <Loader2 className="absolute top-1/2 right-2.5 size-3.5 -translate-y-1/2 animate-spin text-muted-foreground" />
                  )}
                </div>

                {searchQuery.trim() && (
                  <div className="rounded-md border border-border bg-background/60">
                    {searchResults.length === 0 && !searching ? (
                      <p className="px-3 py-2.5 text-xs text-muted-foreground">
                        No matching tracks found.
                      </p>
                    ) : (
                      <ScrollArea className="max-h-52">
                        <div className="divide-y divide-border">
                          {searchResults.map((song) => (
                            <div
                              key={song.id}
                              className="flex items-center justify-between gap-2 px-3 py-2"
                            >
                              <div className="flex min-w-0 items-center gap-2.5">
                                <Artwork
                                  coverArtId={song.coverArt ?? song.albumId}
                                  alt={song.title}
                                  size={80}
                                  className="size-8 shrink-0"
                                />
                                <div className="min-w-0">
                                  <p className="truncate text-xs font-medium text-foreground">
                                    {song.title}
                                  </p>
                                  <p className="truncate text-[11px] text-muted-foreground">
                                    {song.displayArtist ?? song.artist ?? 'Unknown Artist'}
                                  </p>
                                </div>
                              </div>
                              <div className="flex shrink-0 items-center gap-2">
                                <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
                                  {formatDuration(song.duration)}
                                </span>
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  disabled={addingSongId === song.id}
                                  onClick={() => void handleAddTrack(song)}
                                >
                                  <Plus className="size-3" /> Add
                                </Button>
                              </div>
                            </div>
                          ))}
                        </div>
                      </ScrollArea>
                    )}
                  </div>
                )}

                <Separator />

                {activeRoom.queue.length === 0 ? (
                  <p className="py-4 text-center text-xs text-muted-foreground">
                    No tracks queued yet.
                  </p>
                ) : (
                  <ScrollArea className="max-h-80">
                    <div className="space-y-1">
                      {activeRoom.queue.map((song, idx) => {
                        const isActive = idx === activeRoom.currentIndex;
                        return (
                          <div
                            key={`${song.id}-${idx}`}
                            className={cn(
                              'flex items-center justify-between gap-2 rounded-md border px-2.5 py-2 transition-colors',
                              isActive
                                ? 'border-brand/40 bg-brand/5'
                                : 'border-transparent hover:border-border hover:bg-background/60',
                            )}
                          >
                            <button
                              type="button"
                              className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                              disabled={controlling}
                              onClick={() =>
                                void sendControl({ action: 'jump', index: idx }, { forceSync: true })
                              }
                            >
                              <span
                                className={cn(
                                  'flex w-5 shrink-0 items-center justify-center font-mono text-[11px] tabular-nums',
                                  isActive ? 'text-brand font-semibold' : 'text-muted-foreground',
                                )}
                              >
                                {isActive && activeRoom.isPlaying ? (
                                  <span className="size-2 rounded-full bg-brand" />
                                ) : (
                                  idx + 1
                                )}
                              </span>
                              <Artwork
                                coverArtId={song.coverArt ?? song.albumId}
                                alt={song.title}
                                size={80}
                                className="size-8 shrink-0"
                              />
                              <div className="min-w-0 flex-1">
                                <p
                                  className={cn(
                                    'truncate text-xs font-medium',
                                    isActive ? 'text-brand' : 'text-foreground',
                                  )}
                                >
                                  {song.title}
                                </p>
                                <p className="truncate text-[11px] text-muted-foreground">
                                  {song.displayArtist ?? song.artist ?? 'Unknown Artist'}
                                  {song.album ? ` · ${song.album}` : ''}
                                </p>
                              </div>
                            </button>

                            <div className="flex shrink-0 items-center gap-1.5">
                              <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                                {formatDuration(song.duration)}
                              </span>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                className="text-muted-foreground hover:text-destructive"
                                disabled={controlling}
                                aria-label={`Remove ${song.title} from queue`}
                                onClick={() =>
                                  void sendControl({ action: 'removeQueue', index: idx })
                                }
                              >
                                <Trash2 className="size-3.5" />
                              </Button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </ScrollArea>
                )}
              </div>
            </SectionCard>
          </div>

          <div className="min-w-0">
            <SectionCard
              title="Members"
              description={`${activeRoom.members.length} listening now`}
              icon={Users}
            >
              <div className="space-y-2">
                {activeRoom.members.map((member) => {
                  const isYou = currentUser && member.userId === currentUser.id;
                  const initial = member.username.slice(0, 1).toUpperCase() || '?';
                  return (
                    <div
                      key={member.userId}
                      className="flex items-center justify-between gap-2 rounded-md border border-border bg-background/60 px-2.5 py-2"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <div className="flex size-7 shrink-0 items-center justify-center rounded-full border border-border bg-muted font-mono text-xs font-semibold text-foreground">
                          {initial}
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-xs font-medium text-foreground">
                            {member.username}
                            {isYou ? (
                              <span className="ml-1 text-[10px] font-normal text-muted-foreground">
                                (you)
                              </span>
                            ) : null}
                          </p>
                        </div>
                      </div>
                      {member.isHost && (
                        <Badge className="bg-brand text-brand-foreground font-mono text-[10px]">
                          Host
                        </Badge>
                      )}
                    </div>
                  );
                })}
              </div>
            </SectionCard>
          </div>
        </div>

        <ConfirmActionDialog
          open={confirmCloseOpen}
          onOpenChange={setConfirmCloseOpen}
          title="Leave and close room?"
          description="You are the last listener in this room. Leaving now will close it and clear its queue."
          confirmLabel={leaving ? 'Leaving...' : 'Leave Room'}
          pending={leaving}
          onConfirm={() => void executeLeaveRoom()}
        />
      </div>
    );
  }

  const rooms = roomsQuery.data ?? [];

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight text-foreground">
            <Headphones className="size-5 text-brand" /> Jam Rooms
          </h1>
          <p className="text-xs text-muted-foreground">
            Listen together in real time with a shared queue and synchronized playback.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void roomsQuery.refetch()}
            disabled={roomsQuery.isFetching}
          >
            <RefreshCw className={cn('size-3.5', roomsQuery.isFetching && 'animate-spin')} />
            Refresh
          </Button>
          <Button
            type="button"
            size="sm"
            className="bg-brand text-brand-foreground hover:bg-brand/90"
            onClick={() => setCreateOpen(true)}
          >
            <Plus className="size-3.5" /> Create Room
          </Button>
        </div>
      </div>

      <SectionCard
        title="Join by Room Code"
        description="Enter a 6-character Jam code shared by another listener."
        icon={Radio}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleJoinRoom(joinCode);
          }}
          className="flex flex-col gap-2 sm:flex-row sm:items-center"
        >
          <Input
            value={joinCode}
            onChange={(e) => setJoinCode(sanitizeRoomCodeInput(e.target.value))}
            placeholder="ABC234"
            maxLength={ROOM_CODE_LENGTH}
            className="font-mono uppercase tracking-widest sm:max-w-[200px]"
            aria-label="6-character room code"
          />
          <Button
            type="submit"
            variant="outline"
            size="sm"
            disabled={joining || joinCode.length !== ROOM_CODE_LENGTH}
          >
            {joining ? 'Joining...' : 'Join Room'}
          </Button>
        </form>
      </SectionCard>

      <div className="space-y-3">
        <h2 className="text-sm font-medium text-foreground">Active Rooms</h2>

        {roomsQuery.isLoading ? (
          <div className="text-xs text-muted-foreground">Loading active rooms...</div>
        ) : roomsQuery.isError ? (
          <div className="rounded-lg border border-destructive/40 bg-card p-4 text-xs text-destructive">
            {roomsQuery.error instanceof Error
              ? roomsQuery.error.message
              : 'Failed to load active rooms.'}
          </div>
        ) : rooms.length === 0 ? (
          <ModuleEmptyState
            icon={Headphones}
            title="No active Jam rooms"
            description="Create a room and share its 6-character code to listen together."
            action={
              <Button
                type="button"
                size="sm"
                className="bg-brand text-brand-foreground hover:bg-brand/90"
                onClick={() => setCreateOpen(true)}
              >
                <Plus className="size-3.5" /> Create Room
              </Button>
            }
          />
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {rooms.map((room) => {
              const nowTrack = room.queue[room.currentIndex];
              return (
                <div
                  key={room.id}
                  className="flex flex-col justify-between gap-3 rounded-lg border border-border bg-card p-4"
                >
                  <div className="space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-foreground">
                          {room.name}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          Host: <span className="text-foreground">{room.hostUsername}</span>
                        </p>
                      </div>
                      <Badge variant="outline" className="shrink-0 font-mono text-[10px] tracking-wider">
                        {room.code}
                      </Badge>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                      <span className="inline-flex items-center gap-1 tabular-nums">
                        <Users className="size-3" /> {room.members.length}
                      </span>
                      <span className="inline-flex items-center gap-1 tabular-nums">
                        <ListMusic className="size-3" /> {room.queue.length}
                      </span>
                      <Badge
                        variant={room.isPlaying ? 'default' : 'secondary'}
                        className={cn(
                          'font-mono text-[10px]',
                          room.isPlaying && 'bg-brand text-brand-foreground',
                        )}
                      >
                        {room.isPlaying ? 'Playing' : 'Paused'}
                      </Badge>
                    </div>

                    {nowTrack && (
                      <p className="truncate text-xs text-muted-foreground">
                        Now: <span className="text-foreground">{nowTrack.title}</span> —{' '}
                        {nowTrack.displayArtist ?? nowTrack.artist ?? 'Unknown Artist'}
                      </p>
                    )}
                  </div>

                  <div className="flex justify-end">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={joining}
                      onClick={() => void handleJoinRoom(room.id)}
                    >
                      Join Room
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create Jam Room</DialogTitle>
            <DialogDescription>
              Start a shared listening room and invite others with its 6-character code.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreateRoom} className="space-y-4">
            <Field>
              <FieldLabel htmlFor="jam-room-name">Room Name</FieldLabel>
              <Input
                id="jam-room-name"
                value={newRoomName}
                onChange={(e) => setNewRoomName(e.target.value)}
                placeholder="Late Night Synthwave"
                maxLength={80}
                autoFocus
              />
              <FieldDescription>Up to 80 characters.</FieldDescription>
            </Field>

            {localCurrentTrack && (
              <div className="flex items-center justify-between gap-3 rounded-md border border-border bg-background/60 p-3">
                <div className="min-w-0">
                  <p className="text-xs font-medium text-foreground">
                    Start with current track
                  </p>
                  <p className="truncate text-[11px] text-muted-foreground">
                    {localCurrentTrack.title} —{' '}
                    {localCurrentTrack.displayArtist ?? localCurrentTrack.artist ?? 'Unknown Artist'}
                  </p>
                </div>
                <Switch
                  checked={seedWithCurrent}
                  onCheckedChange={setSeedWithCurrent}
                  aria-label="Start room with current track"
                />
              </div>
            )}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setCreateOpen(false)}
                disabled={creating}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                className="bg-brand text-brand-foreground hover:bg-brand/90"
                disabled={creating || !newRoomName.trim()}
              >
                {creating ? 'Creating...' : 'Create Room'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
