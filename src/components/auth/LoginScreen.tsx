import { useEffect, useState } from 'react';
import {
  Disc3,
  Globe,
  KeyRound,
  LogIn,
  Radio,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UserPlus,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  fetchAuthStatus,
  registerAccount,
  setupInitialAdmin,
  type AuthStatusResponse,
} from '@/lib/api/client';
import { normalizeServerUrl } from '@/lib/subsonic/auth';
import { useAuthStore } from '@/stores/authStore';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from '@/components/ui/field';
import { GradientBackground } from '@/components/ui/gradient-background';
import { Input } from '@/components/ui/input';
import { Separator } from '@/components/ui/separator';
import { Spinner } from '@/components/ui/spinner';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

function getInitialInviteFromUrl(): string {
  if (typeof window === 'undefined') return '';
  const params = new URLSearchParams(window.location.search);
  return params.get('invite')?.trim() ?? '';
}

function getDefaultServerUrl(): string {
  if (typeof window !== 'undefined' && window.location.origin) {
    return window.location.origin;
  }
  return 'http://localhost:3000';
}

function isValidHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(normalizeServerUrl(raw));
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function LoginScreen() {
  const { sessions, login, switchSession, removeSession } = useAuthStore();
  const [initialInvite] = useState<string>(() => getInitialInviteFromUrl());
  const [serverUrl, setServerUrl] = useState<string>(() => getDefaultServerUrl());
  const [serverName, setServerName] = useState('');

  // Status detection for NavidromeReworked native server
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [authTab, setAuthTab] = useState<'signin' | 'signup'>(() =>
    initialInvite ? 'signup' : 'signin',
  );

  // Sign-In state
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');

  // Setup & Sign-Up state
  const [email, setEmail] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [inviteCode, setInviteCode] = useState(initialInvite);

  const [loading, setLoading] = useState(false);

  const isHttpsOrigin = typeof window !== 'undefined' && window.location.protocol === 'https:';
  const showMixedContentWarning =
    isHttpsOrigin && serverUrl.trim().toLowerCase().startsWith('http://');

  useEffect(() => {
    if (!isValidHttpUrl(serverUrl)) {
      setAuthStatus(null);
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const status = await fetchAuthStatus(serverUrl, controller.signal);
        if (!controller.signal.aborted) {
          setAuthStatus(status);
        }
      } catch {
        if (!controller.signal.aborted) {
          setAuthStatus(null);
        }
      }
    }, 300);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [serverUrl]);

  const isSetupMode = authStatus !== null && !authStatus.initialized;
  const canSignUp =
    authStatus !== null &&
    authStatus.initialized &&
    (authStatus.allowPublicSignup || authStatus.hasActiveInvites || Boolean(initialInvite));

  const effectiveTab = canSignUp ? authTab : 'signin';

  const handleSignInSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!serverUrl.trim() || !username.trim() || !password) {
      toast.error('Please fill in server URL, username, and password');
      return;
    }
    setLoading(true);
    try {
      const session = await login({
        name: serverName,
        serverUrl,
        username,
        password,
      });
      toast.success(`Connected to ${session.name}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to connect to Navidrome server');
    } finally {
      setLoading(false);
    }
  };

  const handleSetupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!serverUrl.trim() || !username.trim() || !password) {
      toast.error('Please fill in server URL, admin username, and password');
      return;
    }
    if (password !== confirmPassword) {
      toast.error('Passwords do not match');
      return;
    }
    setLoading(true);
    try {
      await setupInitialAdmin(serverUrl, {
        username: username.trim(),
        password,
        email: email.trim() || undefined,
      });
      const session = await login({
        name: serverName,
        serverUrl,
        username: username.trim(),
        password,
      });
      toast.success(`Admin account initialized — connected to ${session.name}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to initialize admin account');
    } finally {
      setLoading(false);
    }
  };

  const handleSignUpSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!serverUrl.trim() || !username.trim() || !password) {
      toast.error('Please fill in server URL, username, and password');
      return;
    }
    if (password !== confirmPassword) {
      toast.error('Passwords do not match');
      return;
    }
    if (authStatus && !authStatus.allowPublicSignup && !inviteCode.trim()) {
      toast.error('An invite code is required to register on this server');
      return;
    }
    setLoading(true);
    try {
      await registerAccount(serverUrl, {
        username: username.trim(),
        password,
        email: email.trim() || undefined,
        inviteCode: inviteCode.trim() || undefined,
      });
      if (initialInvite && typeof window !== 'undefined') {
        window.history.replaceState(null, '', window.location.pathname);
      }
      const session = await login({
        name: serverName,
        serverUrl,
        username: username.trim(),
        password,
      });
      toast.success(`Welcome, ${session.username}! Connected to ${session.name}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Registration failed');
    } finally {
      setLoading(false);
    }
  };

  const renderServerFields = () => (
    <>
      <Field>
        <div className="flex items-center justify-between gap-2">
          <FieldLabel htmlFor="serverUrl">Server URL</FieldLabel>
          {typeof window !== 'undefined' && (
            <Button
              type="button"
              variant="link"
              size="xs"
              className="h-auto p-0 text-[11px] text-muted-foreground hover:text-foreground"
              onClick={() => setServerUrl(window.location.origin)}
            >
              <Globe className="size-3" />
              Use current origin
            </Button>
          )}
        </div>
        <Input
          id="serverUrl"
          type="url"
          placeholder="https://music.yourdomain.com"
          value={serverUrl}
          onChange={(e) => setServerUrl(e.target.value)}
          required
        />
        <FieldDescription className="text-[11px]">
          Passwords are never stored in plain text.
        </FieldDescription>
      </Field>

      {showMixedContentWarning && (
        <Alert variant="warning">
          <ShieldAlert className="size-4" />
          <AlertTitle className="text-xs">Mixed Content Blocked</AlertTitle>
          <AlertDescription className="text-[11px]">
            This page is loaded over HTTPS. Use your HTTPS proxy URL or same-origin path instead
            of plain <code>http://</code>.
          </AlertDescription>
        </Alert>
      )}

      <Field>
        <FieldLabel htmlFor="serverName">Profile Label (optional)</FieldLabel>
        <Input
          id="serverName"
          placeholder="Home Server"
          value={serverName}
          onChange={(e) => setServerName(e.target.value)}
        />
      </Field>
    </>
  );

  return (
    <div className="flex min-h-svh flex-col items-center justify-center bg-frame p-4 md:p-8">
      <div className="w-full max-w-sm md:max-w-4xl">
        <Card className="overflow-hidden border-border/80 bg-card p-0 shadow-2xl">
          <CardContent className="grid p-0 md:grid-cols-2">
            {/* Left Column: Setup / Sign-In / Sign-Up */}
            <div className="p-6 md:p-8 space-y-5">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div className="flex size-9 items-center justify-center rounded-lg border border-border bg-secondary text-brand">
                    {isSetupMode ? <ShieldCheck className="size-4" /> : <Disc3 className="size-4" />}
                  </div>
                  <div>
                    <h1 className="text-base font-semibold tracking-tight text-foreground">
                      {isSetupMode ? 'Initial Admin Setup' : 'NavidromeReworked'}
                    </h1>
                    <p className="text-xs text-muted-foreground">
                      {isSetupMode
                        ? 'Create the first administrator account for this server'
                        : 'Connect via Subsonic salt + MD5 token'}
                    </p>
                  </div>
                </div>
                <Badge variant="outline" className="font-mono text-[10px]">
                  {isSetupMode ? 'First Boot' : 'v1.16.1'}
                </Badge>
              </div>

              {isSetupMode ? (
                <form onSubmit={handleSetupSubmit}>
                  <FieldGroup>
                    {renderServerFields()}

                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <Field>
                        <FieldLabel htmlFor="setup-username">Admin Username</FieldLabel>
                        <Input
                          id="setup-username"
                          autoComplete="username"
                          placeholder="admin"
                          value={username}
                          onChange={(e) => setUsername(e.target.value)}
                          required
                        />
                      </Field>
                      <Field>
                        <FieldLabel htmlFor="setup-email">Email (optional)</FieldLabel>
                        <Input
                          id="setup-email"
                          type="email"
                          autoComplete="email"
                          placeholder="admin@example.com"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                        />
                      </Field>
                    </div>

                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <Field>
                        <FieldLabel htmlFor="setup-password">Password</FieldLabel>
                        <Input
                          id="setup-password"
                          type="password"
                          autoComplete="new-password"
                          placeholder="••••••••"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          required
                        />
                      </Field>
                      <Field>
                        <FieldLabel htmlFor="setup-confirm">Confirm Password</FieldLabel>
                        <Input
                          id="setup-confirm"
                          type="password"
                          autoComplete="new-password"
                          placeholder="••••••••"
                          value={confirmPassword}
                          onChange={(e) => setConfirmPassword(e.target.value)}
                          required
                        />
                      </Field>
                    </div>

                    <Field>
                      <Button
                        type="submit"
                        className="w-full bg-brand text-brand-foreground hover:bg-brand/90 font-semibold"
                        disabled={loading}
                      >
                        {loading ? (
                          <>
                            <Spinner />
                            Initializing Server...
                          </>
                        ) : (
                          <>
                            <ShieldCheck className="size-4" />
                            Create Admin Account
                          </>
                        )}
                      </Button>
                    </Field>
                  </FieldGroup>
                </form>
              ) : (
                <Tabs
                  value={effectiveTab}
                  onValueChange={(v) => setAuthTab(v as 'signin' | 'signup')}
                  className="space-y-4"
                >
                  {canSignUp && (
                    <TabsList className="grid w-full grid-cols-2">
                      <TabsTrigger value="signin" className="gap-1.5 text-xs">
                        <LogIn className="size-3.5" /> Sign In
                      </TabsTrigger>
                      <TabsTrigger value="signup" className="gap-1.5 text-xs">
                        <UserPlus className="size-3.5" /> Sign Up
                      </TabsTrigger>
                    </TabsList>
                  )}

                  <TabsContent value="signin" className="mt-0">
                    <form onSubmit={handleSignInSubmit}>
                      <FieldGroup>
                        {renderServerFields()}

                        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                          <Field>
                            <FieldLabel htmlFor="username">Username</FieldLabel>
                            <Input
                              id="username"
                              autoComplete="username"
                              placeholder="admin"
                              value={username}
                              onChange={(e) => setUsername(e.target.value)}
                              required
                            />
                          </Field>
                          <Field>
                            <FieldLabel htmlFor="password">Password</FieldLabel>
                            <Input
                              id="password"
                              type="password"
                              autoComplete="current-password"
                              placeholder="••••••••"
                              value={password}
                              onChange={(e) => setPassword(e.target.value)}
                              required
                            />
                          </Field>
                        </div>

                        <Field>
                          <Button
                            type="submit"
                            className="w-full bg-brand text-brand-foreground hover:bg-brand/90 font-semibold"
                            disabled={loading}
                          >
                            {loading ? (
                              <>
                                <Spinner />
                                Testing Subsonic Ping...
                              </>
                            ) : (
                              'Sign In'
                            )}
                          </Button>
                        </Field>
                      </FieldGroup>
                    </form>
                  </TabsContent>

                  {canSignUp && (
                    <TabsContent value="signup" className="mt-0">
                      <form onSubmit={handleSignUpSubmit}>
                        <FieldGroup>
                          {renderServerFields()}

                          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                            <Field>
                              <FieldLabel htmlFor="signup-username">Username</FieldLabel>
                              <Input
                                id="signup-username"
                                autoComplete="username"
                                placeholder="listener"
                                value={username}
                                onChange={(e) => setUsername(e.target.value)}
                                required
                              />
                            </Field>
                            <Field>
                              <FieldLabel htmlFor="signup-email">Email (optional)</FieldLabel>
                              <Input
                                id="signup-email"
                                type="email"
                                autoComplete="email"
                                placeholder="you@example.com"
                                value={email}
                                onChange={(e) => setEmail(e.target.value)}
                              />
                            </Field>
                          </div>

                          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                            <Field>
                              <FieldLabel htmlFor="signup-password">Password</FieldLabel>
                              <Input
                                id="signup-password"
                                type="password"
                                autoComplete="new-password"
                                placeholder="••••••••"
                                value={password}
                                onChange={(e) => setPassword(e.target.value)}
                                required
                              />
                            </Field>
                            <Field>
                              <FieldLabel htmlFor="signup-confirm">Confirm Password</FieldLabel>
                              <Input
                                id="signup-confirm"
                                type="password"
                                autoComplete="new-password"
                                placeholder="••••••••"
                                value={confirmPassword}
                                onChange={(e) => setConfirmPassword(e.target.value)}
                                required
                              />
                            </Field>
                          </div>

                          <Field>
                            <div className="flex items-center justify-between gap-2">
                              <FieldLabel htmlFor="signup-invite" className="gap-1.5">
                                <KeyRound className="size-3.5 text-muted-foreground" />
                                Invite Code
                              </FieldLabel>
                              <span className="text-[11px] text-muted-foreground">
                                {authStatus?.allowPublicSignup ? 'Optional' : 'Required'}
                              </span>
                            </div>
                            <Input
                              id="signup-invite"
                              placeholder="NR-XXXX-XXXX-XXXX"
                              value={inviteCode}
                              onChange={(e) => setInviteCode(e.target.value)}
                              className="font-mono"
                              required={!authStatus?.allowPublicSignup}
                            />
                            <FieldDescription className="text-[11px]">
                              {authStatus?.allowPublicSignup
                                ? 'Public sign-up is open, or enter an invite code if you received one.'
                                : 'Ask your server administrator for an active invite code.'}
                            </FieldDescription>
                          </Field>

                          <Field>
                            <Button
                              type="submit"
                              className="w-full bg-brand text-brand-foreground hover:bg-brand/90 font-semibold"
                              disabled={loading}
                            >
                              {loading ? (
                                <>
                                  <Spinner />
                                  Creating Account...
                                </>
                              ) : (
                                <>
                                  <UserPlus className="size-4" />
                                  Create Account &amp; Sign In
                                </>
                              )}
                            </Button>
                          </Field>
                        </FieldGroup>
                      </form>
                    </TabsContent>
                  )}
                </Tabs>
              )}

              {sessions.length > 0 && (
                <div className="space-y-3">
                  <Separator />
                  <p className="text-[11px] font-medium text-muted-foreground">
                    Saved Server Profiles
                  </p>
                  <div className="space-y-1.5">
                    {sessions.map((s) => (
                      <div
                        key={s.id}
                        className="flex items-center justify-between rounded-lg border border-border bg-background/60 px-3 py-2 text-xs"
                      >
                        <button
                          type="button"
                          onClick={() => switchSession(s.id)}
                          className="flex flex-1 flex-col items-start text-left hover:text-brand transition-colors cursor-pointer"
                        >
                          <span className="font-medium text-foreground">{s.name}</span>
                          <span className="font-mono text-[11px] text-muted-foreground">
                            {s.username} @ {s.serverUrl}
                          </span>
                        </button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          className="text-muted-foreground hover:text-danger"
                          onClick={() => removeSession(s.id)}
                          aria-label={`Remove ${s.name}`}
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Right Column: Theme-Reactive Studio Aurora Cover */}
            <div className="relative hidden border-l border-border md:block">
              <GradientBackground className="flex h-full min-h-[480px] flex-col justify-between p-8">
                <div className="flex items-center justify-between">
                  <Badge
                    variant="outline"
                    className="bg-background/60 backdrop-blur-sm font-mono text-[10px]"
                  >
                    OpenSubsonic Studio
                  </Badge>
                </div>

                <div className="space-y-4">
                  <div className="flex size-12 items-center justify-center rounded-xl border border-border/80 bg-background/70 backdrop-blur-md">
                    <Radio className="size-5 text-brand" />
                  </div>
                  <div className="space-y-1.5">
                    <h2 className="text-xl font-semibold tracking-tight text-foreground">
                      Your Music, Reimagined
                    </h2>
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      Multi-user Subsonic accounts, lossless &amp; Opus streaming, ReplayGain
                      normalization, click-to-seek synced lyrics, integrated{' '}
                      <code className="font-mono">yt-dlp</code> imports, and live OKLCH theme
                      customization.
                    </p>
                  </div>
                </div>
              </GradientBackground>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
