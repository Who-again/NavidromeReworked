import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  AlertTriangle,
  Ban,
  Clock,
  Database,
  Disc3,
  Download,
  FolderCheck,
  FolderX,
  Gauge,
  HardDrive,
  ImageOff,
  KeyRound,
  ListMusic,
  RefreshCw,
  Save,
  Search,
  Sliders,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { ApiError, apiRequest, resolveApiUrl } from '@/lib/api/client';
import {
  downloadArchiveExport,
  useClearMaintenanceCookiesMutation,
  useMaintenanceCookiesQuery,
  useSaveMaintenanceCookiesMutation,
} from '@/lib/api/features';
import { useScanStatusQuery, useStartScanMutation } from '@/lib/subsonic/queries';
import { getSubsonicAuthHeaders, useAuthStore } from '@/stores/authStore';
import { cn } from '@/lib/utils';
import {
  ConfirmActionDialog,
  ModuleEmptyState,
  SectionCard,
} from '@/components/shared/ModulePrimitives';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Progress } from '@/components/ui/progress';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Slider } from '@/components/ui/slider';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';

// ---------------------------------------------------------------------------
// Backend contract types matching server/src/maintenance.rs exactly
// ---------------------------------------------------------------------------

interface DiskSpaceStats {
  freeBytes: number;
  totalBytes: number;
}

interface ConcurrencyStats {
  active: number;
  limit: number;
}

interface JobQueueStats {
  active: number;
  queued: number;
}

interface CacheDirStats {
  files: number;
  bytes: number;
}

interface ArtistCacheStats {
  portraits: number;
  misses: number;
  totalBytes: number;
}

interface DbMaintenanceStats {
  dbBytes: number;
  walBytes: number;
  songs: number;
  albums: number;
  artists: number;
  users: number;
  playlists: number;
  shares: number;
  smartPlaylists: number;
  playHistory: number;
}

interface RuntimeSettings {
  maxConcurrentDownloads: number;
  maxConcurrentTranscodes: number;
  scanIntervalSecs: number;
  artistArtExternalLookup: boolean;
}

interface MaintenanceDiagnostics {
  uptimeSecs: number;
  ytdlpAvailable: boolean;
  ytdlpVersion: string | null;
  ffmpegAvailable: boolean;
  ffmpegVersion: string | null;
  dataDirWritable: boolean;
  musicLibraryWritable: boolean;
  dataDirDisk: DiskSpaceStats | null;
  musicLibraryDisk: DiskSpaceStats | null;
  downloadConcurrency: ConcurrencyStats;
  transcodeConcurrency: ConcurrencyStats;
  jobs: JobQueueStats;
  coverCache: CacheDirStats;
  artistCache: ArtistCacheStats;
  db: DbMaintenanceStats;
  runtimeSettings: RuntimeSettings;
}

interface ArchiveListResponse {
  total: number;
  entries: string[];
}

const WORKER_LIMIT_OPTIONS = [1, 2, 3, 4, 5, 6, 7, 8] as const;

const SCAN_INTERVAL_OPTIONS = [
  { value: 0, label: 'Off (manual only)' },
  { value: 900, label: 'Every 15 minutes' },
  { value: 3600, label: 'Every 1 hour' },
  { value: 21600, label: 'Every 6 hours' },
  { value: 86400, label: 'Every 24 hours' },
] as const;

const ALLOWED_SCAN_INTERVAL_SET = new Set<number>(SCAN_INTERVAL_OPTIONS.map((o) => o.value));

type ConfirmActionKind =
  | 'clear-archive'
  | 'clear-cookies'
  | 'cancel-all-jobs'
  | 'purge-cover-cache'
  | 'purge-artist-cache'
  | null;

// ---------------------------------------------------------------------------
// Formatting & download helpers
// ---------------------------------------------------------------------------

function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let value = bytes;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value.toFixed(idx === 0 ? 0 : value >= 100 ? 0 : 1)} ${units[idx]}`;
}

function formatUptime(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return '—';
  }
  const total = Math.floor(seconds);
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

function settingsEqual(a: RuntimeSettings, b: RuntimeSettings): boolean {
  return (
    a.maxConcurrentDownloads === b.maxConcurrentDownloads &&
    a.maxConcurrentTranscodes === b.maxConcurrentTranscodes &&
    a.scanIntervalSecs === b.scanIntervalSecs &&
    a.artistArtExternalLookup === b.artistArtExternalLookup
  );
}

function sanitizeDownloadFilename(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const utf8Match = header.match(/filename\*=UTF-8''([^;\r\n]+)/i);
  const rawMatch = utf8Match ?? header.match(/filename="?([^";\r\n]+)"?/i);
  if (!rawMatch?.[1]) return fallback;
  let candidate = rawMatch[1].trim();
  if (utf8Match) {
    try {
      candidate = decodeURIComponent(candidate);
    } catch {
      return fallback;
    }
  }
  const cleaned = candidate
    .replace(/^.*[\\/]/, '')
    .replace(/[\0-\x1f\x7f<>:"/\\|?*]+/g, '_')
    .trim();
  return cleaned || fallback;
}

async function downloadAuthenticatedFile(
  path: string,
  fallbackFilename: string,
): Promise<{ filename: string; size: number }> {
  const res = await fetch(resolveApiUrl(path), {
    method: 'GET',
    headers: getSubsonicAuthHeaders(),
  });
  if (!res.ok) {
    const errData = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(res.status, errData.error || `Download failed (${res.status})`);
  }
  const blob = await res.blob();
  const filename = sanitizeDownloadFilename(res.headers.get('content-disposition'), fallbackFilename);
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = filename;
    link.rel = 'noopener noreferrer';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }
  return { filename, size: blob.size };
}

function DiskSpaceBar({ label, pathHint, disk }: { label: string; pathHint: string; disk: DiskSpaceStats | null }) {
  if (!disk || disk.totalBytes <= 0) {
    return (
      <div className="space-y-2 rounded-lg border border-border bg-background/50 p-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <HardDrive className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate font-mono text-[11px] font-medium text-foreground">{label}</span>
          </div>
          <span className="font-mono text-[10px] text-muted-foreground">Unavailable</span>
        </div>
        <p className="text-[11px] text-muted-foreground">
          Disk usage probe is unavailable for {pathHint} on this host.
        </p>
      </div>
    );
  }

  const usedBytes = Math.max(0, disk.totalBytes - disk.freeBytes);
  const usedPct = Math.min(100, Math.max(0, (usedBytes / disk.totalBytes) * 100));
  const indicatorClass =
    usedPct >= 90
      ? '[&>[data-slot=progress-indicator]]:bg-danger'
      : usedPct >= 80
        ? '[&>[data-slot=progress-indicator]]:bg-warning'
        : '[&>[data-slot=progress-indicator]]:bg-brand';

  return (
    <div className="space-y-2 rounded-lg border border-border bg-background/50 p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <HardDrive className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate font-mono text-[11px] font-medium text-foreground">{label}</span>
        </div>
        <span
          className={cn(
            'font-mono text-[11px] font-medium tabular-nums',
            usedPct >= 90
              ? 'text-danger'
              : usedPct >= 80
                ? 'text-warning'
                : 'text-foreground',
          )}
        >
          {usedPct.toFixed(1)}% used
        </span>
      </div>
      <Progress value={usedPct} className={cn('h-1.5', indicatorClass)} />
      <div className="flex flex-wrap items-center justify-between gap-1 font-mono text-[10px] text-muted-foreground tabular-nums">
        <span>{formatBytes(disk.freeBytes)} free</span>
        <span>{formatBytes(disk.totalBytes)} total</span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

export function AdminMaintenanceTab() {
  const qc = useQueryClient();
  const sessionId = useAuthStore((s) => s.activeSessionId);
  const diagnosticsKey = ['api', sessionId, 'maintenance', 'diagnostics'] as const;
  const archiveKeyPrefix = ['api', sessionId, 'maintenance', 'archive'] as const;

  const [draft, setDraft] = useState<RuntimeSettings | null>(null);
  const [archiveSearch, setArchiveSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [unfilteredArchiveTotal, setUnfilteredArchiveTotal] = useState<number | null>(null);
  const [deletingEntry, setDeletingEntry] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<ConfirmActionKind>(null);
  const [exportingArchive, setExportingArchive] = useState(false);
  const [downloadingBackup, setDownloadingBackup] = useState(false);
  const [cookiesInput, setCookiesInput] = useState('');

  const cookiesQuery = useMaintenanceCookiesQuery(Boolean(sessionId));
  const saveCookies = useSaveMaintenanceCookiesMutation();
  const clearCookies = useClearMaintenanceCookiesMutation();

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(archiveSearch.trim());
    }, 200);
    return () => clearTimeout(timer);
  }, [archiveSearch]);

  const scanStatusQuery = useScanStatusQuery();
  const startScan = useStartScanMutation();
  const isScanning = Boolean(scanStatusQuery.data?.scanning);

  const diagnosticsQuery = useQuery<MaintenanceDiagnostics>({
    queryKey: diagnosticsKey,
    enabled: Boolean(sessionId),
    staleTime: 5_000,
    refetchInterval: (query) => {
      const data = query.state.data;
      if (!data) return false;
      const busy = data.jobs.active > 0 || data.jobs.queued > 0 || isScanning;
      return busy ? 3_000 : 15_000;
    },
    queryFn: () => apiRequest<MaintenanceDiagnostics>('/api/admin/maintenance/diagnostics'),
  });

  const archiveQuery = useQuery<ArchiveListResponse>({
    queryKey: [...archiveKeyPrefix, debouncedSearch],
    enabled: Boolean(sessionId),
    staleTime: 10_000,
    queryFn: () => {
      const qs = debouncedSearch ? `?q=${encodeURIComponent(debouncedSearch)}` : '';
      return apiRequest<ArchiveListResponse>(`/api/admin/maintenance/archive${qs}`);
    },
  });

  useEffect(() => {
    if (!debouncedSearch && archiveQuery.data) {
      setUnfilteredArchiveTotal(archiveQuery.data.total);
    }
  }, [debouncedSearch, archiveQuery.data]);

  const saveRuntimeSettings = useMutation({
    mutationFn: (payload: RuntimeSettings) =>
      apiRequest<RuntimeSettings>('/api/admin/maintenance/runtime-settings', {
        method: 'PUT',
        body: JSON.stringify(payload),
      }),
    onSuccess: (updated) => {
      qc.setQueryData<MaintenanceDiagnostics>(diagnosticsKey, (prev) =>
        prev
          ? {
              ...prev,
              runtimeSettings: updated,
              downloadConcurrency: {
                ...prev.downloadConcurrency,
                limit: updated.maxConcurrentDownloads,
              },
              transcodeConcurrency: {
                ...prev.transcodeConcurrency,
                limit: updated.maxConcurrentTranscodes,
              },
            }
          : prev,
      );
      setDraft(null);
      void qc.invalidateQueries({ queryKey: diagnosticsKey });
      toast.success('Runtime settings saved and applied');
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Failed to save runtime settings');
    },
  });

  const deleteArchiveEntry = useMutation({
    mutationFn: (entry: string) =>
      apiRequest<{ removed: number }>(
        `/api/admin/maintenance/archive?entry=${encodeURIComponent(entry)}`,
        { method: 'DELETE' },
      ),
    onMutate: (entry) => {
      setDeletingEntry(entry);
    },
    onSuccess: (_res, entry) => {
      toast.success(`Removed "${entry}" from archive`);
      if (debouncedSearch) {
        setUnfilteredArchiveTotal((prev) => (prev !== null ? Math.max(0, prev - 1) : prev));
      }
      void qc.invalidateQueries({ queryKey: archiveKeyPrefix });
      void qc.invalidateQueries({ queryKey: diagnosticsKey });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Failed to remove archive entry');
    },
    onSettled: () => {
      setDeletingEntry(null);
    },
  });

  const clearArchive = useMutation({
    mutationFn: () =>
      apiRequest<{ removed: number }>('/api/admin/maintenance/archive', {
        method: 'DELETE',
      }),
    onSuccess: (res) => {
      setUnfilteredArchiveTotal(0);
      toast.success(`Cleared ${res.removed.toLocaleString()} archive ${res.removed === 1 ? 'entry' : 'entries'}`);
      setConfirmAction(null);
      void qc.invalidateQueries({ queryKey: archiveKeyPrefix });
      void qc.invalidateQueries({ queryKey: diagnosticsKey });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Failed to clear download archive');
    },
  });

  const cleanStaging = useMutation({
    mutationFn: () =>
      apiRequest<{ removedCount: number; freedBytes: number }>(
        '/api/admin/maintenance/clean-staging',
        { method: 'POST' },
      ),
    onSuccess: (res) => {
      if (res.removedCount === 0) {
        toast.success('No orphaned staging directories found');
      } else {
        toast.success(
          `Removed ${res.removedCount.toLocaleString()} staging ${res.removedCount === 1 ? 'folder' : 'folders'} (${formatBytes(res.freedBytes)} freed)`,
        );
      }
      void qc.invalidateQueries({ queryKey: diagnosticsKey });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Failed to clean staging directories');
    },
  });

  const cancelAllJobs = useMutation({
    mutationFn: () =>
      apiRequest<{ cancelled: number }>('/api/admin/maintenance/cancel-all-jobs', {
        method: 'POST',
      }),
    onSuccess: (res) => {
      toast.success(`Cancelled ${res.cancelled.toLocaleString()} import ${res.cancelled === 1 ? 'job' : 'jobs'}`);
      setConfirmAction(null);
      void qc.invalidateQueries({ queryKey: diagnosticsKey });
      void qc.invalidateQueries({ queryKey: ['ytdlp'] });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Failed to cancel active jobs');
    },
  });

  const forceRescan = useMutation({
    mutationFn: () =>
      apiRequest<{ started: boolean }>('/api/admin/maintenance/force-rescan', {
        method: 'POST',
      }),
    onSuccess: (res) => {
      if (res.started) {
        toast.success('Force full library re-scan started');
      } else {
        toast.info('A library scan is already running');
      }
      void qc.invalidateQueries({ queryKey: ['scanStatus'] });
      void qc.invalidateQueries({ queryKey: diagnosticsKey });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Failed to start force re-scan');
    },
  });

  const purgeCoverCache = useMutation({
    mutationFn: () =>
      apiRequest<{ removedFiles: number; freedBytes: number }>(
        '/api/admin/maintenance/purge-cover-cache',
        { method: 'POST' },
      ),
    onSuccess: (res) => {
      toast.success(
        `Purged ${res.removedFiles.toLocaleString()} cached cover ${res.removedFiles === 1 ? 'file' : 'files'} (${formatBytes(res.freedBytes)} freed)`,
      );
      setConfirmAction(null);
      void qc.invalidateQueries({ queryKey: diagnosticsKey });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Failed to purge cover cache');
    },
  });

  const clearArtistMisses = useMutation({
    mutationFn: () =>
      apiRequest<{ removed: number }>('/api/admin/maintenance/clear-artist-misses', {
        method: 'POST',
      }),
    onSuccess: (res) => {
      toast.success(
        `Cleared ${res.removed.toLocaleString()} failed lookup ${res.removed === 1 ? 'marker' : 'markers'}`,
      );
      void qc.invalidateQueries({ queryKey: diagnosticsKey });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Failed to clear artist miss markers');
    },
  });

  const purgeArtistCache = useMutation({
    mutationFn: () =>
      apiRequest<{ removed: number }>('/api/admin/maintenance/purge-artist-cache', {
        method: 'POST',
      }),
    onSuccess: (res) => {
      toast.success(`Purged ${res.removed.toLocaleString()} artist cache ${res.removed === 1 ? 'file' : 'files'}`);
      setConfirmAction(null);
      void qc.invalidateQueries({ queryKey: diagnosticsKey });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Failed to purge artist portrait cache');
    },
  });

  const optimizeDb = useMutation({
    mutationFn: () =>
      apiRequest<DbMaintenanceStats>('/api/admin/maintenance/optimize-db', {
        method: 'POST',
      }),
    onSuccess: (stats) => {
      qc.setQueryData<MaintenanceDiagnostics>(diagnosticsKey, (prev) =>
        prev ? { ...prev, db: stats } : prev,
      );
      toast.success(
        `Database optimized (${formatBytes(stats.dbBytes)} DB · ${formatBytes(stats.walBytes)} WAL)`,
      );
      void qc.invalidateQueries({ queryKey: diagnosticsKey });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Failed to optimize database');
    },
  });

  const diag = diagnosticsQuery.data;
  const serverSettings = diag?.runtimeSettings ?? null;
  const form = draft ?? serverSettings;
  const isDirty = Boolean(draft && serverSettings && !settingsEqual(draft, serverSettings));
  const rawScanInterval = serverSettings?.scanIntervalSecs;
  const hasCustomScanInterval =
    rawScanInterval !== undefined && !ALLOWED_SCAN_INTERVAL_SET.has(rawScanInterval);
  const selectScanIntervalValue =
    form && ALLOWED_SCAN_INTERVAL_SET.has(form.scanIntervalSecs)
      ? String(form.scanIntervalSecs)
      : '';

  const updateDraft = (patch: Partial<RuntimeSettings>) => {
    if (!form) return;
    setDraft({ ...form, ...patch });
  };

  const handleSaveRuntime = () => {
    if (!form || !isDirty) return;
    if (!ALLOWED_SCAN_INTERVAL_SET.has(form.scanIntervalSecs)) {
      toast.error('Select a supported periodic scan interval before saving');
      return;
    }
    saveRuntimeSettings.mutate(form);
  };

  const handleExportArchive = async () => {
    setExportingArchive(true);
    try {
      const res = await downloadArchiveExport();
      toast.success(`Exported ${res.filename} (${formatBytes(res.size)})`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to export archive');
    } finally {
      setExportingArchive(false);
    }
  };

  const handleDownloadBackup = async () => {
    setDownloadingBackup(true);
    try {
      const res = await downloadAuthenticatedFile(
        '/api/admin/maintenance/backup-db',
        'navidrome-reworked-backup.db',
      );
      toast.success(`Downloaded ${res.filename} (${formatBytes(res.size)})`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to download database backup');
    } finally {
      setDownloadingBackup(false);
    }
  };

  const handleRefreshAll = () => {
    void diagnosticsQuery.refetch();
    void archiveQuery.refetch();
    void scanStatusQuery.refetch();
    void cookiesQuery.refetch();
  };

  const handleCookiesFileSelect = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      toast.error('Cookies file must be 2 MB or smaller');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result : '';
      setCookiesInput(text);
    };
    reader.onerror = () => toast.error('Failed to read cookies file');
    reader.readAsText(file);
  };

  const handleSaveCookies = () => {
    if (!cookiesInput.trim()) return;
    saveCookies.mutate(cookiesInput, {
      onSuccess: (status) => {
        setCookiesInput('');
        toast.success(`Saved ${status.cookieLines.toLocaleString()} YouTube cookies`);
      },
      onError: (err) => {
        toast.error(err instanceof Error ? err.message : 'Failed to save cookies');
      },
    });
  };

  const isRefreshing =
    diagnosticsQuery.isFetching || archiveQuery.isFetching || scanStatusQuery.isFetching;
  const totalArchiveBadge =
    !debouncedSearch && archiveQuery.data
      ? archiveQuery.data.total
      : (unfilteredArchiveTotal ?? archiveQuery.data?.total ?? 0);
  const archiveEntries = archiveQuery.data?.entries ?? [];
  const totalQueuedOrActive = (diag?.jobs.active ?? 0) + (diag?.jobs.queued ?? 0);

  const confirmDialogConfig = (() => {
    switch (confirmAction) {
      case 'clear-archive':
        return {
          title: 'Clear entire download archive?',
          description:
            'All entries in ytdlp-archive.txt will be permanently removed. Previously imported URLs will no longer be skipped by duplicate detection.',
          confirmLabel: 'Clear Archive',
          pending: clearArchive.isPending,
          onConfirm: () => clearArchive.mutate(),
        };
      case 'clear-cookies':
        return {
          title: 'Remove uploaded YouTube cookies?',
          description:
            'Securely wipes and deletes the encrypted ytdlp-cookies.enc file from the server. High-concurrency YouTube imports may require re-uploading cookies if YouTube asks to verify you are not a bot.',
          confirmLabel: 'Clear Cookies',
          pending: clearCookies.isPending,
          onConfirm: () =>
            clearCookies.mutate(undefined, {
              onSuccess: () => {
                setConfirmAction(null);
                toast.success('Uploaded YouTube cookies removed');
              },
              onError: (err) => {
                toast.error(err instanceof Error ? err.message : 'Failed to remove cookies');
              },
            }),
        };
      case 'cancel-all-jobs':
        return {
          title: `Cancel all active import jobs (${totalQueuedOrActive})?`,
          description:
            'All queued, downloading, and processing jobs across all users will be cancelled immediately and active subprocesses terminated.',
          confirmLabel: 'Cancel All Active',
          pending: cancelAllJobs.isPending,
          onConfirm: () => cancelAllJobs.mutate(),
        };
      case 'purge-cover-cache':
        return {
          title: 'Purge cover art cache?',
          description:
            'All cached cover art files will be deleted from disk. Artwork will be regenerated automatically as clients browse your library.',
          confirmLabel: 'Purge Cover Cache',
          pending: purgeCoverCache.isPending,
          onConfirm: () => purgeCoverCache.mutate(),
        };
      case 'purge-artist-cache':
        return {
          title: 'Purge all artist portraits?',
          description:
            'All cached artist portraits and negative lookup markers will be deleted from disk and re-fetched when artists are viewed.',
          confirmLabel: 'Purge All Portraits',
          pending: purgeArtistCache.isPending,
          onConfirm: () => purgeArtistCache.mutate(),
        };
      default:
        return null;
    }
  })();

  const dbRowCounts = diag
    ? [
        { label: 'Songs', value: diag.db.songs },
        { label: 'Albums', value: diag.db.albums },
        { label: 'Artists', value: diag.db.artists },
        { label: 'Users', value: diag.db.users },
        { label: 'Playlists', value: diag.db.playlists },
        { label: 'Shares', value: diag.db.shares },
        { label: 'Smart Playlists', value: diag.db.smartPlaylists },
        { label: 'Play History', value: diag.db.playHistory },
      ]
    : [];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>Live server controls, cache tools, and SQLite diagnostics.</span>
          {isScanning && (
            <Badge variant="outline" className="border-brand/60 font-mono text-[10px] text-foreground">
              <RefreshCw className="size-3 animate-spin" />
              Scan running
              {typeof scanStatusQuery.data?.count === 'number'
                ? ` (${scanStatusQuery.data.count.toLocaleString()})`
                : ''}
            </Badge>
          )}
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 text-xs"
          disabled={isRefreshing}
          onClick={handleRefreshAll}
        >
          <RefreshCw className={cn('size-3.5', isRefreshing && 'animate-spin')} />
          Refresh
        </Button>
      </div>

      {diagnosticsQuery.isError && (
        <Alert variant="destructive">
          <AlertTriangle className="size-4" />
          <AlertTitle>Failed to load maintenance diagnostics</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>
              {diagnosticsQuery.error instanceof Error
                ? diagnosticsQuery.error.message
                : 'Unable to reach /api/admin/maintenance/diagnostics.'}
            </span>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => void diagnosticsQuery.refetch()}
            >
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {/* 1. Concurrency & Runtime Controls */}
      <SectionCard
        title="Concurrency & Runtime Controls"
        description="Adjust worker limits, periodic library scanning, and external artist lookups live without restarting."
        icon={Sliders}
        action={
          isDirty ? (
            <Badge className="bg-brand font-mono text-[10px] text-brand-foreground">
              Unsaved changes
            </Badge>
          ) : null
        }
      >
        {!diag || !form ? (
          <div className="flex items-center gap-2 py-6 text-muted-foreground">
            <Spinner /> Loading runtime controls...
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="space-y-2.5 rounded-lg border border-border bg-background/50 p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <FieldLabel htmlFor="runtime-max-downloads" className="text-xs font-medium">
                    Max Concurrent Downloads
                  </FieldLabel>
                  <Badge
                    variant={diag.downloadConcurrency.active > 0 ? 'default' : 'outline'}
                    className={cn(
                      'font-mono text-[10px] tabular-nums',
                      diag.downloadConcurrency.active > 0 && 'bg-brand text-brand-foreground',
                    )}
                  >
                    {diag.downloadConcurrency.active} / {diag.downloadConcurrency.limit} active
                  </Badge>
                </div>
                <div className="flex items-center gap-3">
                  <Slider
                    min={1}
                    max={8}
                    step={1}
                    aria-label="Max concurrent downloads slider"
                    value={[form.maxConcurrentDownloads]}
                    disabled={saveRuntimeSettings.isPending}
                    onValueChange={([value]) => {
                      if (value !== undefined) updateDraft({ maxConcurrentDownloads: value });
                    }}
                    className="flex-1"
                  />
                  <Select
                    value={String(form.maxConcurrentDownloads)}
                    disabled={saveRuntimeSettings.isPending}
                    onValueChange={(value) =>
                      updateDraft({ maxConcurrentDownloads: Number(value) })
                    }
                  >
                    <SelectTrigger id="runtime-max-downloads" size="sm" className="w-16 font-mono tabular-nums">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {WORKER_LIMIT_OPTIONS.map((n) => (
                        <SelectItem key={n} value={String(n)} className="font-mono tabular-nums">
                          {n}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  Upper limit on simultaneous yt-dlp import workers (1–8). 2–4 is safest without YouTube cookies; 5–8 works best with <code className="rounded bg-secondary px-1 py-0.5 font-mono text-[10px] text-secondary-foreground">cookies.txt</code> configured below.
                </p>
              </div>

              <div className="space-y-2.5 rounded-lg border border-border bg-background/50 p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <FieldLabel htmlFor="runtime-max-transcodes" className="text-xs font-medium">
                    Max Concurrent Transcodes
                  </FieldLabel>
                  <Badge
                    variant={diag.transcodeConcurrency.active > 0 ? 'default' : 'outline'}
                    className={cn(
                      'font-mono text-[10px] tabular-nums',
                      diag.transcodeConcurrency.active > 0 && 'bg-brand text-brand-foreground',
                    )}
                  >
                    {diag.transcodeConcurrency.active} / {diag.transcodeConcurrency.limit} active
                  </Badge>
                </div>
                <div className="flex items-center gap-3">
                  <Slider
                    min={1}
                    max={8}
                    step={1}
                    aria-label="Max concurrent transcodes slider"
                    value={[form.maxConcurrentTranscodes]}
                    disabled={saveRuntimeSettings.isPending}
                    onValueChange={([value]) => {
                      if (value !== undefined) updateDraft({ maxConcurrentTranscodes: value });
                    }}
                    className="flex-1"
                  />
                  <Select
                    value={String(form.maxConcurrentTranscodes)}
                    disabled={saveRuntimeSettings.isPending}
                    onValueChange={(value) =>
                      updateDraft({ maxConcurrentTranscodes: Number(value) })
                    }
                  >
                    <SelectTrigger id="runtime-max-transcodes" size="sm" className="w-16 font-mono tabular-nums">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {WORKER_LIMIT_OPTIONS.map((n) => (
                        <SelectItem key={n} value={String(n)} className="font-mono tabular-nums">
                          {n}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  Upper limit on simultaneous ffmpeg stream transcodes (1–8).
                </p>
              </div>

              <div className="space-y-2 rounded-lg border border-border bg-background/50 p-3.5">
                <Field>
                  <FieldLabel htmlFor="runtime-scan-interval" className="text-xs font-medium">
                    Periodic Library Scan Interval
                  </FieldLabel>
                  <Select
                    value={selectScanIntervalValue}
                    disabled={saveRuntimeSettings.isPending}
                    onValueChange={(value) => updateDraft({ scanIntervalSecs: Number(value) })}
                  >
                    <SelectTrigger id="runtime-scan-interval" className="w-full">
                      <SelectValue
                        placeholder={
                          hasCustomScanInterval
                            ? `${rawScanInterval}s (custom)`
                            : 'Select interval'
                        }
                      />
                    </SelectTrigger>
                    <SelectContent>
                      {SCAN_INTERVAL_OPTIONS.map((option) => (
                        <SelectItem key={option.value} value={String(option.value)}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FieldDescription className="text-[11px]">
                    {hasCustomScanInterval
                      ? `Current server value is ${rawScanInterval}s. Saving switches to the selected preset.`
                      : 'Choose Off to pause automatic background scans (manual scans stay available).'}
                  </FieldDescription>
                </Field>
              </div>

              <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-background/50 p-3.5">
                <div className="space-y-1">
                  <FieldLabel htmlFor="runtime-artist-art" className="text-xs font-medium">
                    External Artist Art Lookup
                  </FieldLabel>
                  <p className="text-[11px] text-muted-foreground">
                    Fetch missing artist portraits from external sources when browsing artists.
                  </p>
                </div>
                <Switch
                  id="runtime-artist-art"
                  aria-label="External artist art lookup"
                  checked={form.artistArtExternalLookup}
                  disabled={saveRuntimeSettings.isPending}
                  onCheckedChange={(checked) =>
                    updateDraft({ artistArtExternalLookup: checked })
                  }
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
              <span className="text-[11px] text-muted-foreground">
                {isDirty
                  ? 'Changes take effect immediately and persist across restarts.'
                  : 'All controls match active server configuration.'}
              </span>
              <div className="flex items-center gap-2">
                {isDirty && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={saveRuntimeSettings.isPending}
                    onClick={() => setDraft(null)}
                  >
                    Discard
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  disabled={!isDirty || saveRuntimeSettings.isPending}
                  className={cn(
                    isDirty && 'bg-brand text-brand-foreground hover:bg-brand/90',
                  )}
                  onClick={handleSaveRuntime}
                >
                  {saveRuntimeSettings.isPending ? (
                    <Spinner className="size-3.5" />
                  ) : (
                    <Save className="size-3.5" />
                  )}
                  Save Runtime Settings
                </Button>
              </div>
            </div>
          </div>
        )}
      </SectionCard>

      {/* 1.5. YouTube Authentication (cookies.txt) */}
      <SectionCard
        title="YouTube Authentication (cookies.txt)"
        description="Supply a Netscape cookies.txt file so yt-dlp can authenticate when YouTube prompts to confirm you're not a bot."
        icon={KeyRound}
        action={
          cookiesQuery.data?.configured ? (
            <Badge className="bg-brand font-mono text-[10px] text-brand-foreground tabular-nums">
              Configured ({cookiesQuery.data.source} · {cookiesQuery.data.encrypted ? 'AES-256-GCM' : 'plaintext'}) · {cookiesQuery.data.cookieLines.toLocaleString()} cookies
            </Badge>
          ) : (
            <Badge variant="outline" className="font-mono text-[10px]">
              Not configured
            </Badge>
          )
        }
      >
        <div className="space-y-3">
          <p className="text-[11px] text-muted-foreground">
            Export cookies from a signed-in browser tab in Netscape format (e.g. via <span className="font-medium text-foreground">Get cookies.txt LOCALLY</span>), then upload or paste below. Encrypted at rest with <span className="font-medium text-foreground">AES-256-GCM</span> (<code className="rounded bg-secondary px-1 py-0.5 font-mono text-[10px] text-secondary-foreground">ytdlp-cookies.enc</code>, <code className="rounded bg-secondary px-1 py-0.5 font-mono text-[10px] text-secondary-foreground">0600</code>), write-only via API, and decrypted only into a per-job ephemeral file (RAM-backed <code className="rounded bg-secondary px-1 py-0.5 font-mono text-[10px] text-secondary-foreground">/dev/shm</code> on Linux) that is zero-wiped immediately when <code className="rounded bg-secondary px-1 py-0.5 font-mono text-[10px] text-secondary-foreground">yt-dlp</code> exits.
          </p>

          <Textarea
            value={cookiesInput}
            onChange={(e) => setCookiesInput(e.target.value)}
            placeholder="# Netscape HTTP Cookie File&#10;.youtube.com	TRUE	/	TRUE	..."
            rows={4}
            className="font-mono text-[11px]"
            aria-label="Netscape cookies.txt content"
          />

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent">
                <Upload className="size-3.5" />
                Load cookies.txt
                <input
                  type="file"
                  accept=".txt,text/plain"
                  onChange={handleCookiesFileSelect}
                  className="sr-only"
                />
              </label>
              {cookiesQuery.data?.configured && (
                <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
                  {formatBytes(cookiesQuery.data.sizeBytes)}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {cookiesQuery.data?.source === 'uploaded' && (
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  disabled={clearCookies.isPending}
                  onClick={() => setConfirmAction('clear-cookies')}
                >
                  <Trash2 className="size-3.5" />
                  Clear Cookies
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                disabled={!cookiesInput.trim() || saveCookies.isPending}
                className={cn(
                  cookiesInput.trim() && 'bg-brand text-brand-foreground hover:bg-brand/90',
                )}
                onClick={handleSaveCookies}
              >
                {saveCookies.isPending ? <Spinner className="size-3.5" /> : <Save className="size-3.5" />}
                Save Cookies
              </Button>
            </div>
          </div>
        </div>
      </SectionCard>

      {/* 2. Importer & Archive Maintenance */}
      <SectionCard
        title="Importer & Archive Maintenance"
        description="Inspect or prune ytdlp-archive.txt entries, remove orphaned staging folders, and manage the global import queue."
        icon={ListMusic}
        action={
          <Badge variant="secondary" className="font-mono text-[10px] tabular-nums">
            {totalArchiveBadge.toLocaleString()} archived
          </Badge>
        }
      >
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div className="flex flex-col justify-between gap-3 rounded-lg border border-border bg-background/50 p-3.5">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-medium text-foreground">Global Import Queue</p>
                <div className="flex items-center gap-1.5">
                  <Badge
                    variant={(diag?.jobs.active ?? 0) > 0 ? 'default' : 'outline'}
                    className={cn(
                      'font-mono text-[10px] tabular-nums',
                      (diag?.jobs.active ?? 0) > 0 && 'bg-brand text-brand-foreground',
                    )}
                  >
                    {(diag?.jobs.active ?? 0).toLocaleString()} active
                  </Badge>
                  <Badge variant="secondary" className="font-mono text-[10px] tabular-nums">
                    {(diag?.jobs.queued ?? 0).toLocaleString()} queued
                  </Badge>
                </div>
              </div>
              <p className="text-[11px] text-muted-foreground">
                Stop every queued, downloading, and processing import job across all accounts.
              </p>
            </div>
            <div>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                disabled={totalQueuedOrActive === 0 || cancelAllJobs.isPending}
                onClick={() => setConfirmAction('cancel-all-jobs')}
              >
                <Ban className="size-3.5" />
                Cancel All Active
              </Button>
            </div>
          </div>

          <div className="flex flex-col justify-between gap-3 rounded-lg border border-border bg-background/50 p-3.5">
            <div className="space-y-1">
              <p className="text-xs font-medium text-foreground">Orphaned Staging Folders</p>
              <p className="text-[11px] text-muted-foreground">
                Remove leftover <code className="rounded bg-secondary px-1 py-0.5 font-mono text-[10px] text-secondary-foreground">.nr-tmp-*</code> directories from interrupted imports. Active jobs are untouched.
              </p>
            </div>
            <div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={cleanStaging.isPending}
                onClick={() => cleanStaging.mutate()}
              >
                {cleanStaging.isPending ? (
                  <Spinner className="size-3.5" />
                ) : (
                  <Trash2 className="size-3.5" />
                )}
                Clean Orphaned Staging
              </Button>
            </div>
          </div>
        </div>

        <div className="space-y-3 rounded-lg border border-border bg-background/50 p-3.5">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                id="archive-search"
                aria-label="Filter archive entries"
                value={archiveSearch}
                onChange={(e) => setArchiveSearch(e.target.value)}
                placeholder="Filter ytdlp-archive.txt entries..."
                className="pr-8 pl-8 font-mono text-xs"
              />
              {archiveSearch && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Clear archive filter"
                  className="absolute top-1/2 right-1.5 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  onClick={() => setArchiveSearch('')}
                >
                  <X className="size-3" />
                </Button>
              )}
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={exportingArchive}
                onClick={handleExportArchive}
              >
                {exportingArchive ? (
                  <Spinner className="size-3.5" />
                ) : (
                  <Download className="size-3.5" />
                )}
                Export Archive
              </Button>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                disabled={
                  clearArchive.isPending ||
                  (totalArchiveBadge === 0 && archiveEntries.length === 0)
                }
                onClick={() => setConfirmAction('clear-archive')}
              >
                <Trash2 className="size-3.5" />
                Clear Archive
              </Button>
            </div>
          </div>

          {archiveQuery.isPending ? (
            <div className="flex items-center gap-2 py-6 text-muted-foreground">
              <Spinner /> Loading archive entries...
            </div>
          ) : archiveQuery.isError ? (
            <Alert variant="destructive">
              <AlertTriangle className="size-4" />
              <AlertTitle>Failed to load download archive</AlertTitle>
              <AlertDescription>
                {archiveQuery.error instanceof Error
                  ? archiveQuery.error.message
                  : 'Unable to read ytdlp-archive.txt.'}
              </AlertDescription>
            </Alert>
          ) : archiveEntries.length === 0 ? (
            <ModuleEmptyState
              icon={ListMusic}
              title={debouncedSearch ? 'No matching archive entries' : 'Download archive is empty'}
              description={
                debouncedSearch
                  ? `No lines in ytdlp-archive.txt matched "${debouncedSearch}".`
                  : 'Completed yt-dlp imports are recorded here to prevent duplicate downloads.'
              }
            />
          ) : (
            <div className="space-y-2">
              <ScrollArea className="h-56 rounded-lg border border-border bg-card">
                <div className="divide-y divide-border">
                  {archiveEntries.map((entry, idx) => {
                    const isDeleting = deletingEntry === entry;
                    return (
                      <div
                        key={`${idx}-${entry}`}
                        className="flex items-center justify-between gap-2 px-3 py-2 transition-colors hover:bg-muted/40"
                      >
                        <code className="min-w-0 flex-1 truncate font-mono text-[11px] text-foreground">
                          {entry}
                        </code>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          aria-label={`Remove archive entry ${entry}`}
                          disabled={isDeleting || deleteArchiveEntry.isPending}
                          className="shrink-0 text-muted-foreground hover:text-danger"
                          onClick={() => deleteArchiveEntry.mutate(entry)}
                        >
                          {isDeleting ? (
                            <Spinner className="size-3" />
                          ) : (
                            <Trash2 className="size-3.5" />
                          )}
                        </Button>
                      </div>
                    );
                  })}
                </div>
              </ScrollArea>
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                <span>
                  {debouncedSearch
                    ? `${(archiveQuery.data?.total ?? 0).toLocaleString()} matching ${archiveQuery.data?.total === 1 ? 'entry' : 'entries'}`
                    : `${archiveEntries.length.toLocaleString()} shown`}
                </span>
                {(archiveQuery.data?.total ?? 0) > archiveEntries.length && (
                  <span>
                    Showing first {archiveEntries.length.toLocaleString()} of{' '}
                    {archiveQuery.data!.total.toLocaleString()} entries — refine filter or export to view all.
                  </span>
                )}
              </div>
            </div>
          )}
        </div>
      </SectionCard>

      {/* 3. Library & Cache Tools */}
      <SectionCard
        title="Library & Cache Tools"
        description="Trigger incremental or full metadata rescans and manage cached artwork directories."
        icon={Disc3}
      >
        <div className="flex flex-col gap-3 rounded-lg border border-border bg-background/50 p-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-xs font-medium text-foreground">Library Scanner</p>
              <Badge
                variant={isScanning ? 'default' : 'outline'}
                className={cn(
                  'font-mono text-[10px]',
                  isScanning && 'bg-brand text-brand-foreground',
                )}
              >
                {isScanning ? 'Scanning' : 'Idle'}
              </Badge>
            </div>
            <p className="text-[11px] text-muted-foreground">
              Incremental scans detect added or changed files; force full re-scan re-reads metadata for every track.
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isScanning || startScan.isPending || forceRescan.isPending}
              onClick={() => startScan.mutate()}
            >
              <RefreshCw className={cn('size-3.5', startScan.isPending && 'animate-spin')} />
              Incremental Scan
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={isScanning || forceRescan.isPending || startScan.isPending}
              onClick={() => forceRescan.mutate()}
            >
              <Disc3 className={cn('size-3.5', forceRescan.isPending && 'animate-spin')} />
              Force Full Re-Scan
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div className="flex flex-col justify-between gap-3 rounded-lg border border-border bg-background/50 p-3.5">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-medium text-foreground">Cover Art Cache</p>
                <Badge variant="secondary" className="font-mono text-[10px] tabular-nums">
                  {diag ? `${diag.coverCache.files.toLocaleString()} files · ${formatBytes(diag.coverCache.bytes)}` : '—'}
                </Badge>
              </div>
              <p className="text-[11px] text-muted-foreground">
                Resized album and track covers cached on disk. Purging regenerates artwork on demand.
              </p>
            </div>
            <div>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                disabled={purgeCoverCache.isPending || (diag?.coverCache.files ?? 0) === 0}
                onClick={() => setConfirmAction('purge-cover-cache')}
              >
                <ImageOff className="size-3.5" />
                Purge Cover Cache
              </Button>
            </div>
          </div>

          <div className="flex flex-col justify-between gap-3 rounded-lg border border-border bg-background/50 p-3.5">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-medium text-foreground">Artist Portrait Cache</p>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="secondary" className="font-mono text-[10px] tabular-nums">
                    {diag ? `${diag.artistCache.portraits.toLocaleString()} portraits` : '—'}
                  </Badge>
                  <Badge
                    variant="outline"
                    className={cn(
                      'font-mono text-[10px] tabular-nums',
                      (diag?.artistCache.misses ?? 0) > 0 && 'border-warning-border text-warning',
                    )}
                  >
                    {diag ? `${diag.artistCache.misses.toLocaleString()} .miss` : '—'}
                  </Badge>
                  <Badge variant="outline" className="font-mono text-[10px] tabular-nums">
                    {diag ? formatBytes(diag.artistCache.totalBytes) : '—'}
                  </Badge>
                </div>
              </div>
              <p className="text-[11px] text-muted-foreground">
                Clear <code className="rounded bg-secondary px-1 py-0.5 font-mono text-[10px] text-secondary-foreground">.miss</code> markers to retry failed lookups, or purge all portraits to re-fetch fresh art.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={clearArtistMisses.isPending || (diag?.artistCache.misses ?? 0) === 0}
                onClick={() => clearArtistMisses.mutate()}
              >
                {clearArtistMisses.isPending ? (
                  <Spinner className="size-3.5" />
                ) : (
                  <RefreshCw className="size-3.5" />
                )}
                Retry Failed Artist Lookups
              </Button>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                disabled={
                  purgeArtistCache.isPending ||
                  ((diag?.artistCache.portraits ?? 0) === 0 &&
                    (diag?.artistCache.misses ?? 0) === 0)
                }
                onClick={() => setConfirmAction('purge-artist-cache')}
              >
                <Trash2 className="size-3.5" />
                Purge All Portraits
              </Button>
            </div>
          </div>
        </div>
      </SectionCard>

      {/* 4. Database & System Health */}
      <SectionCard
        title="Database & System Health"
        description="Server uptime, tool versions, writable path checks, disk headroom, and SQLite storage stats."
        icon={Activity}
        action={
          diag ? (
            <Badge variant="outline" className="font-mono text-[10px] tabular-nums">
              <Clock className="size-3" />
              Up {formatUptime(diag.uptimeSecs)}
            </Badge>
          ) : null
        }
      >
        {!diag ? (
          <div className="flex items-center gap-2 py-6 text-muted-foreground">
            <Spinner /> Loading system diagnostics...
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="space-y-1.5 rounded-lg border border-border bg-background/50 p-3">
                <span className="flex items-center gap-1.5 text-[10px] font-medium tracking-wider text-muted-foreground uppercase">
                  <Clock className="size-3" /> Server Uptime
                </span>
                <p className="font-mono text-sm font-semibold text-foreground tabular-nums">
                  {formatUptime(diag.uptimeSecs)}
                </p>
              </div>

              <div className="space-y-1.5 rounded-lg border border-border bg-background/50 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-medium tracking-wider text-muted-foreground uppercase">
                    yt-dlp
                  </span>
                  <Badge
                    variant={diag.ytdlpAvailable ? 'success' : 'destructive'}
                    className="font-mono text-[10px]"
                  >
                    {diag.ytdlpAvailable ? 'Ready' : 'Missing'}
                  </Badge>
                </div>
                <p
                  className="truncate font-mono text-xs text-foreground"
                  title={diag.ytdlpVersion ?? 'Not detected'}
                >
                  {diag.ytdlpVersion ?? 'Not detected'}
                </p>
              </div>

              <div className="space-y-1.5 rounded-lg border border-border bg-background/50 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-medium tracking-wider text-muted-foreground uppercase">
                    ffmpeg
                  </span>
                  <Badge
                    variant={diag.ffmpegAvailable ? 'success' : 'destructive'}
                    className="font-mono text-[10px]"
                  >
                    {diag.ffmpegAvailable ? 'Ready' : 'Missing'}
                  </Badge>
                </div>
                <p
                  className="truncate font-mono text-xs text-foreground"
                  title={diag.ffmpegVersion ?? 'Not detected'}
                >
                  {diag.ffmpegVersion ?? 'Not detected'}
                </p>
              </div>

              <div className="space-y-1.5 rounded-lg border border-border bg-background/50 p-3">
                <span className="text-[10px] font-medium tracking-wider text-muted-foreground uppercase">
                  Writable Paths
                </span>
                <div className="flex flex-col gap-1">
                  <div className="flex items-center justify-between gap-1.5 text-[11px]">
                    <span className="flex items-center gap-1 font-mono text-muted-foreground">
                      {diag.musicLibraryWritable ? (
                        <FolderCheck className="size-3 text-success" />
                      ) : (
                        <FolderX className="size-3 text-danger" />
                      )}
                      MUSIC
                    </span>
                    <span
                      className={cn(
                        'font-mono text-[10px]',
                        diag.musicLibraryWritable ? 'text-success' : 'text-danger',
                      )}
                    >
                      {diag.musicLibraryWritable ? 'Writable' : 'Read-only'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-1.5 text-[11px]">
                    <span className="flex items-center gap-1 font-mono text-muted-foreground">
                      {diag.dataDirWritable ? (
                        <FolderCheck className="size-3 text-success" />
                      ) : (
                        <FolderX className="size-3 text-danger" />
                      )}
                      DATA
                    </span>
                    <span
                      className={cn(
                        'font-mono text-[10px]',
                        diag.dataDirWritable ? 'text-success' : 'text-danger',
                      )}
                    >
                      {diag.dataDirWritable ? 'Writable' : 'Read-only'}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <DiskSpaceBar
                label="MUSIC_LIBRARY_PATH"
                pathHint="MUSIC_LIBRARY_PATH"
                disk={diag.musicLibraryDisk}
              />
              <DiskSpaceBar
                label="DATA_DIR"
                pathHint="DATA_DIR"
                disk={diag.dataDirDisk}
              />
            </div>

            <div className="space-y-3 rounded-lg border border-border bg-background/50 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Database className="size-4 text-muted-foreground" />
                  <span className="text-xs font-medium text-foreground">SQLite Storage</span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="secondary" className="font-mono text-[10px] tabular-nums">
                    library.db: {formatBytes(diag.db.dbBytes)}
                  </Badge>
                  <Badge variant="outline" className="font-mono text-[10px] tabular-nums">
                    WAL: {formatBytes(diag.db.walBytes)}
                  </Badge>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {dbRowCounts.map((item) => (
                  <div
                    key={item.label}
                    className="rounded-lg border border-border bg-card px-3 py-2"
                  >
                    <p className="text-[10px] tracking-wider text-muted-foreground uppercase">
                      {item.label}
                    </p>
                    <p className="font-mono text-base font-semibold text-foreground tabular-nums">
                      {item.value.toLocaleString()}
                    </p>
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
                <p className="text-[11px] text-muted-foreground">
                  Online backups run via <code className="rounded bg-secondary px-1 py-0.5 font-mono text-[10px] text-secondary-foreground">VACUUM INTO</code> without blocking playback.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={optimizeDb.isPending}
                    onClick={() => optimizeDb.mutate()}
                  >
                    {optimizeDb.isPending ? (
                      <Spinner className="size-3.5" />
                    ) : (
                      <Gauge className="size-3.5" />
                    )}
                    Optimize &amp; Compact DB
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={downloadingBackup}
                    onClick={handleDownloadBackup}
                  >
                    {downloadingBackup ? (
                      <Spinner className="size-3.5" />
                    ) : (
                      <Download className="size-3.5" />
                    )}
                    Download Online Backup (.db)
                  </Button>
                </div>
              </div>
            </div>
          </div>
        )}
      </SectionCard>

      {confirmDialogConfig && (
        <ConfirmActionDialog
          open={Boolean(confirmAction)}
          onOpenChange={(open) => {
            if (!open) setConfirmAction(null);
          }}
          title={confirmDialogConfig.title}
          description={confirmDialogConfig.description}
          confirmLabel={confirmDialogConfig.confirmLabel}
          pending={confirmDialogConfig.pending}
          onConfirm={confirmDialogConfig.onConfirm}
        />
      )}
    </div>
  );
}
