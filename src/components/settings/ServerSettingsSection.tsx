import { useCallback, useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, HardDrive, KeyRound, Mail, Server, Shield, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { apiRequest } from '@/lib/api/client';
import { useCurrentUserQuery, useUpdateCurrentUserMutation } from '@/lib/api/queries';
import {
  clearAllOfflineCache,
  getOfflineUsageBytes,
  getPinnedCollections,
  isOfflineCacheSupported,
  unpinCollectionOffline,
  type PinnedCollectionRecord,
} from '@/lib/audio/offlineCache';
import { useExtensionsQuery } from '@/lib/subsonic/queries';
import { cn, formatFileSize } from '@/lib/utils';
import { useAuthStore } from '@/stores/authStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { ConfirmActionDialog, SectionCard } from '@/components/shared/ModulePrimitives';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Progress } from '@/components/ui/progress';
import { Separator } from '@/components/ui/separator';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';

interface ScrobblerConfigResponse {
  listenbrainzEnabled: boolean;
  hasListenbrainzToken: boolean;
  lastfmEnabled: boolean;
  hasLastfmApiKey: boolean;
  hasLastfmApiSecret: boolean;
  hasLastfmSessionKey: boolean;
}

interface ScrobblerConfigUpdatePayload {
  listenbrainzEnabled?: boolean;
  listenbrainzToken?: string;
  lastfmEnabled?: boolean;
  lastfmApiKey?: string;
  lastfmApiSecret?: string;
  lastfmSessionKey?: string;
}

interface ScrobblerTestResponse {
  ok: boolean;
  valid: boolean;
  username?: string;
  error?: string;
}

const MIN_CACHE_BUDGET_MB = 100;
const MAX_CACHE_BUDGET_MB = 5000;

export function ServerSettingsSection() {
  const qc = useQueryClient();
  const { getActiveSession, refreshActiveSessionPassword, logout } = useAuthStore();
  const sessionId = useAuthStore((s) => s.activeSessionId);
  const session = getActiveSession();
  const { data: extensions = [] } = useExtensionsQuery();
  const { data: userState } = useCurrentUserQuery();
  const updateMe = useUpdateCurrentUserMutation();

  const offlineCacheBudgetMb = useSettingsStore((s) => s.offlineCacheBudgetMb);
  const setOfflineCacheBudgetMb = useSettingsStore((s) => s.setOfflineCacheBudgetMb);

  const currentUser = userState?.user ?? null;
  const isNativeApi = userState?.isNativeApi ?? false;
  const canEditAccount = Boolean(isNativeApi && currentUser && !currentUser.isRemote);
  const canConfigureScrobblers = Boolean(isNativeApi && currentUser && !currentUser.isRemote);

  const [email, setEmail] = useState(currentUser?.email ?? '');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');

  // Offline Cache (PWA) state
  const cacheSupported = isOfflineCacheSupported();
  const [pinnedCollections, setPinnedCollections] = useState<PinnedCollectionRecord[]>(() =>
    getPinnedCollections(),
  );
  const [offlineUsageBytes, setOfflineUsageBytes] = useState<number>(() => getOfflineUsageBytes());
  const [unpinningId, setUnpinningId] = useState<string | null>(null);
  const [clearCacheOpen, setClearCacheOpen] = useState(false);
  const [clearingCache, setClearingCache] = useState(false);

  const refreshOfflineStats = useCallback(() => {
    setPinnedCollections(getPinnedCollections());
    setOfflineUsageBytes(getOfflineUsageBytes());
  }, []);

  useEffect(() => {
    refreshOfflineStats();
    window.addEventListener('focus', refreshOfflineStats);
    return () => window.removeEventListener('focus', refreshOfflineStats);
  }, [refreshOfflineStats]);

  // Built-in Scrobblers state (matches server/src/scrobbler.rs directly)
  const scrobblerQuery = useQuery<ScrobblerConfigResponse>({
    queryKey: ['api', sessionId, 'scrobbler', 'config'],
    enabled: Boolean(sessionId && canConfigureScrobblers),
    staleTime: 30_000,
    queryFn: () => apiRequest<ScrobblerConfigResponse>('/api/scrobbler/config'),
  });

  const saveScrobbler = useMutation({
    mutationFn: (payload: ScrobblerConfigUpdatePayload) =>
      apiRequest<ScrobblerConfigResponse>('/api/scrobbler/config', {
        method: 'PUT',
        body: JSON.stringify(payload),
      }),
    onSuccess: (next) => {
      qc.setQueryData(['api', sessionId, 'scrobbler', 'config'], next);
    },
  });

  const testScrobbler = useMutation({
    mutationFn: (listenbrainzToken?: string) =>
      apiRequest<ScrobblerTestResponse>('/api/scrobbler/test', {
        method: 'POST',
        body: JSON.stringify(listenbrainzToken ? { listenbrainzToken } : {}),
      }),
  });

  const scrobblerConfig = scrobblerQuery.data;
  const [lbEnabled, setLbEnabled] = useState(false);
  const [lbToken, setLbToken] = useState('');
  const [clearLbToken, setClearLbToken] = useState(false);
  const [lfmEnabled, setLfmEnabled] = useState(false);
  const [lfmApiKey, setLfmApiKey] = useState('');
  const [clearLfmApiKey, setClearLfmApiKey] = useState(false);
  const [lfmApiSecret, setLfmApiSecret] = useState('');
  const [clearLfmApiSecret, setClearLfmApiSecret] = useState(false);
  const [lfmSessionKey, setLfmSessionKey] = useState('');
  const [clearLfmSessionKey, setClearLfmSessionKey] = useState(false);

  useEffect(() => {
    setLbToken('');
    setClearLbToken(false);
    setLfmApiKey('');
    setClearLfmApiKey(false);
    setLfmApiSecret('');
    setClearLfmApiSecret(false);
    setLfmSessionKey('');
    setClearLfmSessionKey(false);
    setLbEnabled(false);
    setLfmEnabled(false);
  }, [sessionId]);

  useEffect(() => {
    if (!scrobblerConfig) return;
    setLbEnabled(scrobblerConfig.listenbrainzEnabled);
    setLfmEnabled(scrobblerConfig.lastfmEnabled);
  }, [scrobblerConfig?.listenbrainzEnabled, scrobblerConfig?.lastfmEnabled]);

  useEffect(() => {
    setEmail(currentUser?.email ?? '');
  }, [currentUser?.email]);

  const handleSaveEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await updateMe.mutateAsync({ email: email.trim() });
      toast.success('Email updated');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update email');
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentPassword || !newPassword) {
      toast.error('Enter your current password and a new password');
      return;
    }
    if (newPassword !== confirmNewPassword) {
      toast.error('New passwords do not match');
      return;
    }
    try {
      await updateMe.mutateAsync({
        currentPassword,
        newPassword,
      });
      refreshActiveSessionPassword(newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
      toast.success('Password updated and Subsonic session refreshed');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update password');
    }
  };

  const handleUnpin = async (col: PinnedCollectionRecord) => {
    setUnpinningId(col.id);
    try {
      await unpinCollectionOffline(col.id);
      refreshOfflineStats();
      toast.success(`Unpinned "${col.label}"`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to unpin collection');
    } finally {
      setUnpinningId(null);
    }
  };

  const handleConfirmClearCache = async () => {
    setClearingCache(true);
    try {
      await clearAllOfflineCache();
      refreshOfflineStats();
      setClearCacheOpen(false);
      toast.success('Offline cache cleared');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to clear offline cache');
    } finally {
      setClearingCache(false);
    }
  };

  const handleTestListenBrainz = async () => {
    const candidate = lbToken.trim() || undefined;
    try {
      const res = await testScrobbler.mutateAsync(candidate);
      if (res.valid) {
        toast.success(
          res.username
            ? `ListenBrainz token verified (${res.username})`
            : 'ListenBrainz token verified',
        );
      } else {
        toast.error(res.error || 'ListenBrainz token is invalid');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to test ListenBrainz token');
    }
  };

  const handleSaveScrobblers = async (e: React.FormEvent) => {
    e.preventDefault();
    const payload: ScrobblerConfigUpdatePayload = {
      listenbrainzEnabled: lbEnabled,
      lastfmEnabled: lfmEnabled,
    };

    // Only include secret fields when entering a new value or explicitly clearing.
    if (clearLbToken) {
      payload.listenbrainzToken = '';
    } else if (lbToken.trim()) {
      payload.listenbrainzToken = lbToken.trim();
    }

    if (clearLfmApiKey) {
      payload.lastfmApiKey = '';
    } else if (lfmApiKey.trim()) {
      payload.lastfmApiKey = lfmApiKey.trim();
    }

    if (clearLfmApiSecret) {
      payload.lastfmApiSecret = '';
    } else if (lfmApiSecret.trim()) {
      payload.lastfmApiSecret = lfmApiSecret.trim();
    }

    if (clearLfmSessionKey) {
      payload.lastfmSessionKey = '';
    } else if (lfmSessionKey.trim()) {
      payload.lastfmSessionKey = lfmSessionKey.trim();
    }

    try {
      await saveScrobbler.mutateAsync(payload);
      setLbToken('');
      setClearLbToken(false);
      setLfmApiKey('');
      setClearLfmApiKey(false);
      setLfmApiSecret('');
      setClearLfmApiSecret(false);
      setLfmSessionKey('');
      setClearLfmSessionKey(false);
      toast.success('Scrobbler settings saved');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save scrobbler settings');
    }
  };

  const usedMb = offlineUsageBytes / (1024 * 1024);
  const clampedSliderBudget = Math.max(
    MIN_CACHE_BUDGET_MB,
    Math.min(MAX_CACHE_BUDGET_MB, Math.round(offlineCacheBudgetMb || MIN_CACHE_BUDGET_MB)),
  );
  const usagePercent =
    offlineCacheBudgetMb > 0
      ? Math.max(0, Math.min(100, (usedMb / offlineCacheBudgetMb) * 100))
      : 0;

  return (
    <div className="space-y-4">
      <SectionCard
        title="Active Server Session"
        description="Connected via Subsonic v1.16.1 + OpenSubsonic"
        icon={Server}
        action={
          isNativeApi && currentUser ? (
            <Badge
              variant={currentUser.isAdmin ? 'default' : 'secondary'}
              className={
                currentUser.isAdmin
                  ? 'bg-brand text-brand-foreground font-mono text-[10px]'
                  : 'font-mono text-[10px]'
              }
            >
              {currentUser.isAdmin ? (
                <span className="inline-flex items-center gap-1">
                  <Shield className="size-2.5" /> Admin
                </span>
              ) : (
                'Member'
              )}
            </Badge>
          ) : undefined
        }
      >
        <div className="grid grid-cols-1 gap-3 rounded-md border border-border bg-background/60 p-3 font-mono sm:grid-cols-2">
          <div>
            <p className="text-[10px] text-muted-foreground">SERVER URL</p>
            <p className="truncate text-foreground">{session?.serverUrl ?? '—'}</p>
          </div>
          <div>
            <p className="text-[10px] text-muted-foreground">USERNAME</p>
            <p className="truncate text-foreground">{session?.username ?? '—'}</p>
          </div>
        </div>

        {extensions.length > 0 && (
          <div className="space-y-2">
            <p className="text-[11px] font-medium text-muted-foreground">
              OpenSubsonic Extensions Detected
            </p>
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
      </SectionCard>

      {canEditAccount && (
        <SectionCard
          title="Account & Security"
          description="Manage your contact email and Subsonic account password."
          icon={KeyRound}
        >
          <form onSubmit={handleSaveEmail} className="space-y-3">
            <Field>
              <FieldLabel htmlFor="account-email" className="gap-1.5">
                <Mail className="size-3.5 text-muted-foreground" /> Email Address
              </FieldLabel>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input
                  id="account-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="sm:max-w-xs"
                />
                <Button
                  type="submit"
                  variant="outline"
                  size="sm"
                  disabled={updateMe.isPending}
                >
                  Save Email
                </Button>
              </div>
            </Field>
          </form>

          <Separator />

          <form onSubmit={handleChangePassword} className="space-y-3">
            <input
              type="text"
              name="username"
              autoComplete="username"
              value={session?.username ?? ''}
              readOnly
              tabIndex={-1}
              aria-hidden="true"
              className="sr-only"
            />
            <p className="text-xs font-medium text-foreground">Change Password</p>
            <FieldGroup>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <Field>
                  <FieldLabel htmlFor="account-current-pw">Current Password</FieldLabel>
                  <Input
                    id="account-current-pw"
                    type="password"
                    autoComplete="current-password"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    placeholder="••••••••"
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="account-new-pw">New Password</FieldLabel>
                  <Input
                    id="account-new-pw"
                    type="password"
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="••••••••"
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="account-confirm-pw">Confirm Password</FieldLabel>
                  <Input
                    id="account-confirm-pw"
                    type="password"
                    autoComplete="new-password"
                    value={confirmNewPassword}
                    onChange={(e) => setConfirmNewPassword(e.target.value)}
                    placeholder="••••••••"
                  />
                </Field>
              </div>
            </FieldGroup>
            <Button
              type="submit"
              size="sm"
              disabled={
                updateMe.isPending || !currentPassword || !newPassword || !confirmNewPassword
              }
            >
              Update Password
            </Button>
          </form>
        </SectionCard>
      )}

      <SectionCard
        title="Offline Cache (PWA)"
        description="Manage audio and cover art stored locally for offline playback."
        icon={HardDrive}
      >
        {!cacheSupported && (
          <div className="rounded-md border border-border bg-background/60 p-3 text-xs text-muted-foreground">
            Browser Cache Storage is unavailable on this origin. Use HTTPS or localhost to enable
            offline playback caching.
          </div>
        )}

        <div className="space-y-3 rounded-md border border-border bg-background/60 p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-foreground">Cache Usage</span>
            <span className="font-mono text-xs text-muted-foreground tabular-nums">
              {usedMb.toFixed(1)} MB / {offlineCacheBudgetMb} MB
            </span>
          </div>
          <Progress
            value={usagePercent}
            aria-label="Offline cache usage"
            className="h-1.5 [&_[data-slot=progress-indicator]]:bg-brand"
          />
        </div>

        <Field>
          <div className="flex items-center justify-between gap-2">
            <FieldLabel htmlFor="offline-cache-budget">Cache Budget</FieldLabel>
            <span className="font-mono text-xs text-foreground tabular-nums">
              {offlineCacheBudgetMb} MB
            </span>
          </div>
          <Slider
            id="offline-cache-budget"
            min={MIN_CACHE_BUDGET_MB}
            max={MAX_CACHE_BUDGET_MB}
            step={50}
            value={[clampedSliderBudget]}
            onValueChange={(vals) => {
              if (typeof vals[0] === 'number') setOfflineCacheBudgetMb(vals[0]);
            }}
            aria-label="Offline cache budget in megabytes"
          />
          <FieldDescription>
            Limit local offline audio storage between 100 MB and 5000 MB.
          </FieldDescription>
        </Field>

        <Separator />

        <div className="space-y-2">
          <p className="text-xs font-medium text-foreground">Pinned Collections</p>
          {pinnedCollections.length === 0 ? (
            <p className="rounded-md border border-dashed border-border bg-background/40 px-3 py-3 text-xs text-muted-foreground">
              No albums or playlists pinned offline yet.
            </p>
          ) : (
            <div className="space-y-1.5">
              {pinnedCollections.map((col) => (
                <div
                  key={col.id}
                  className="flex items-center justify-between gap-2 rounded-md border border-border bg-background/60 px-3 py-2"
                >
                  <div className="min-w-0">
                    <p className="truncate text-xs font-medium text-foreground">{col.label}</p>
                    <p className="font-mono text-[10px] text-muted-foreground tabular-nums">
                      {col.songCount} {col.songCount === 1 ? 'track' : 'tracks'} ·{' '}
                      {formatFileSize(col.sizeBytes)} ·{' '}
                      {new Date(col.pinnedAt).toLocaleDateString()}
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={unpinningId === col.id || clearingCache}
                    onClick={() => void handleUnpin(col)}
                  >
                    <Trash2 className="size-3.5" />
                    {unpinningId === col.id ? 'Removing...' : 'Unpin'}
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>

        <Button
          type="button"
          variant="destructive"
          size="sm"
          disabled={clearingCache || (pinnedCollections.length === 0 && offlineUsageBytes === 0)}
          onClick={() => setClearCacheOpen(true)}
        >
          Clear Offline Cache
        </Button>

        <ConfirmActionDialog
          open={clearCacheOpen}
          onOpenChange={setClearCacheOpen}
          title="Clear offline cache?"
          description="All pinned offline tracks and cached cover art will be removed from this browser."
          confirmLabel={clearingCache ? 'Clearing...' : 'Clear Cache'}
          pending={clearingCache}
          onConfirm={() => void handleConfirmClearCache()}
        />
      </SectionCard>

      <SectionCard
        title="Built-In Scrobblers (ListenBrainz & Last.fm)"
        description="Automatically submit played tracks from the server using encrypted per-user credentials."
        icon={Activity}
      >
        {!canConfigureScrobblers ? (
          <div className="rounded-md border border-border bg-background/60 p-3 text-xs text-muted-foreground">
            {isNativeApi
              ? 'Remote accounts cannot configure server-side scrobblers.'
              : 'Built-in scrobblers require the native NavidromeReworked server API.'}
          </div>
        ) : (
          <form onSubmit={handleSaveScrobblers} className="space-y-4">
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <FieldLabel htmlFor="scrobbler-lb-enabled" className="text-xs font-medium text-foreground">
                    ListenBrainz
                  </FieldLabel>
                  {scrobblerConfig?.hasListenbrainzToken && !clearLbToken && (
                    <Badge className="bg-brand text-brand-foreground font-mono text-[10px]">
                      Saved
                    </Badge>
                  )}
                  {clearLbToken && (
                    <Badge variant="outline" className="font-mono text-[10px]">
                      Clear on save
                    </Badge>
                  )}
                </div>
                <Switch
                  id="scrobbler-lb-enabled"
                  checked={lbEnabled}
                  onCheckedChange={setLbEnabled}
                  disabled={saveScrobbler.isPending || scrobblerQuery.isLoading}
                />
              </div>

              <div className={cn('space-y-2 transition-opacity', !lbEnabled && 'opacity-55')}>
                <Field>
                  <FieldLabel htmlFor="scrobbler-lb-token">User Token</FieldLabel>
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <Input
                      id="scrobbler-lb-token"
                      type="password"
                      autoComplete="off"
                      value={lbToken}
                      onChange={(e) => {
                        setLbToken(e.target.value);
                        if (clearLbToken) setClearLbToken(false);
                      }}
                      disabled={!lbEnabled || saveScrobbler.isPending}
                      placeholder={
                        scrobblerConfig?.hasListenbrainzToken && !clearLbToken
                          ? 'Leave blank to keep saved token'
                          : 'Enter ListenBrainz user token'
                      }
                      className="sm:flex-1"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={
                        !lbEnabled ||
                        testScrobbler.isPending ||
                        (!lbToken.trim() && (!scrobblerConfig?.hasListenbrainzToken || clearLbToken))
                      }
                      onClick={() => void handleTestListenBrainz()}
                    >
                      {testScrobbler.isPending ? 'Testing...' : 'Test Token'}
                    </Button>
                    {scrobblerConfig?.hasListenbrainzToken && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={!lbEnabled || saveScrobbler.isPending}
                        onClick={() => {
                          setClearLbToken((prev) => !prev);
                          setLbToken('');
                        }}
                      >
                        {clearLbToken ? 'Undo Clear' : 'Clear'}
                      </Button>
                    )}
                  </div>
                </Field>
              </div>
            </div>

            <Separator />

            <div className="space-y-3">
              <div className="flex items-center justify-between gap-3">
                <FieldLabel htmlFor="scrobbler-lfm-enabled" className="text-xs font-medium text-foreground">
                  Last.fm
                </FieldLabel>
                <Switch
                  id="scrobbler-lfm-enabled"
                  checked={lfmEnabled}
                  onCheckedChange={setLfmEnabled}
                  disabled={saveScrobbler.isPending || scrobblerQuery.isLoading}
                />
              </div>

              <div className={cn('space-y-3 transition-opacity', !lfmEnabled && 'opacity-55')}>
                <FieldGroup>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <Field>
                      <div className="flex items-center justify-between gap-1.5">
                        <FieldLabel htmlFor="scrobbler-lfm-api-key">API Key</FieldLabel>
                        {scrobblerConfig?.hasLastfmApiKey && (
                          <div className="flex items-center gap-1">
                            <Badge
                              variant={clearLfmApiKey ? 'outline' : 'default'}
                              className={cn(
                                'font-mono text-[10px]',
                                !clearLfmApiKey && 'bg-brand text-brand-foreground',
                              )}
                            >
                              {clearLfmApiKey ? 'Clear' : 'Saved'}
                            </Badge>
                            <button
                              type="button"
                              disabled={!lfmEnabled || saveScrobbler.isPending}
                              onClick={() => {
                                setClearLfmApiKey((prev) => !prev);
                                setLfmApiKey('');
                              }}
                              className="text-[10px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline disabled:pointer-events-none"
                            >
                              {clearLfmApiKey ? 'Undo' : 'Clear'}
                            </button>
                          </div>
                        )}
                      </div>
                      <Input
                        id="scrobbler-lfm-api-key"
                        type="password"
                        autoComplete="off"
                        value={lfmApiKey}
                        onChange={(e) => {
                          setLfmApiKey(e.target.value);
                          if (clearLfmApiKey) setClearLfmApiKey(false);
                        }}
                        disabled={!lfmEnabled || saveScrobbler.isPending}
                        placeholder={
                          scrobblerConfig?.hasLastfmApiKey && !clearLfmApiKey
                            ? 'Saved (blank keeps)'
                            : 'Last.fm API key'
                        }
                      />
                    </Field>
                    <Field>
                      <div className="flex items-center justify-between gap-1.5">
                        <FieldLabel htmlFor="scrobbler-lfm-api-secret">API Secret</FieldLabel>
                        {scrobblerConfig?.hasLastfmApiSecret && (
                          <div className="flex items-center gap-1">
                            <Badge
                              variant={clearLfmApiSecret ? 'outline' : 'default'}
                              className={cn(
                                'font-mono text-[10px]',
                                !clearLfmApiSecret && 'bg-brand text-brand-foreground',
                              )}
                            >
                              {clearLfmApiSecret ? 'Clear' : 'Saved'}
                            </Badge>
                            <button
                              type="button"
                              disabled={!lfmEnabled || saveScrobbler.isPending}
                              onClick={() => {
                                setClearLfmApiSecret((prev) => !prev);
                                setLfmApiSecret('');
                              }}
                              className="text-[10px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline disabled:pointer-events-none"
                            >
                              {clearLfmApiSecret ? 'Undo' : 'Clear'}
                            </button>
                          </div>
                        )}
                      </div>
                      <Input
                        id="scrobbler-lfm-api-secret"
                        type="password"
                        autoComplete="off"
                        value={lfmApiSecret}
                        onChange={(e) => {
                          setLfmApiSecret(e.target.value);
                          if (clearLfmApiSecret) setClearLfmApiSecret(false);
                        }}
                        disabled={!lfmEnabled || saveScrobbler.isPending}
                        placeholder={
                          scrobblerConfig?.hasLastfmApiSecret && !clearLfmApiSecret
                            ? 'Saved (blank keeps)'
                            : 'Last.fm API secret'
                        }
                      />
                    </Field>
                    <Field>
                      <div className="flex items-center justify-between gap-1.5">
                        <FieldLabel htmlFor="scrobbler-lfm-session-key">Session Key</FieldLabel>
                        {scrobblerConfig?.hasLastfmSessionKey && (
                          <div className="flex items-center gap-1">
                            <Badge
                              variant={clearLfmSessionKey ? 'outline' : 'default'}
                              className={cn(
                                'font-mono text-[10px]',
                                !clearLfmSessionKey && 'bg-brand text-brand-foreground',
                              )}
                            >
                              {clearLfmSessionKey ? 'Clear' : 'Saved'}
                            </Badge>
                            <button
                              type="button"
                              disabled={!lfmEnabled || saveScrobbler.isPending}
                              onClick={() => {
                                setClearLfmSessionKey((prev) => !prev);
                                setLfmSessionKey('');
                              }}
                              className="text-[10px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline disabled:pointer-events-none"
                            >
                              {clearLfmSessionKey ? 'Undo' : 'Clear'}
                            </button>
                          </div>
                        )}
                      </div>
                      <Input
                        id="scrobbler-lfm-session-key"
                        type="password"
                        autoComplete="off"
                        value={lfmSessionKey}
                        onChange={(e) => {
                          setLfmSessionKey(e.target.value);
                          if (clearLfmSessionKey) setClearLfmSessionKey(false);
                        }}
                        disabled={!lfmEnabled || saveScrobbler.isPending}
                        placeholder={
                          scrobblerConfig?.hasLastfmSessionKey && !clearLfmSessionKey
                            ? 'Saved (blank keeps)'
                            : 'Last.fm session key'
                        }
                      />
                    </Field>
                  </div>
                </FieldGroup>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <p className="text-[11px] text-muted-foreground">
                Secrets are encrypted at rest and never sent back to the browser.
              </p>
              <Button
                type="submit"
                size="sm"
                className="bg-brand text-brand-foreground hover:bg-brand/90"
                disabled={saveScrobbler.isPending || scrobblerQuery.isLoading}
              >
                {saveScrobbler.isPending ? 'Saving...' : 'Save Scrobblers'}
              </Button>
            </div>
          </form>
        )}
      </SectionCard>
    </div>
  );
}
