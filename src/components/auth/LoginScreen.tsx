import { useState } from 'react';
import { Disc3, Globe, Radio, ShieldAlert, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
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

export function LoginScreen() {
  const { sessions, login, switchSession, removeSession } = useAuthStore();
  const [serverUrl, setServerUrl] = useState(
    typeof window !== 'undefined' && window.location.protocol === 'https:'
      ? window.location.origin
      : 'http://localhost:4533',
  );
  const [serverName, setServerName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);

  const isHttpsOrigin = typeof window !== 'undefined' && window.location.protocol === 'https:';
  const showMixedContentWarning =
    isHttpsOrigin && serverUrl.trim().toLowerCase().startsWith('http://');

  const handleSubmit = async (e: React.FormEvent) => {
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

  return (
    <div className="flex min-h-svh flex-col items-center justify-center bg-frame p-4 md:p-8">
      <div className="w-full max-w-sm md:max-w-4xl">
        <Card className="overflow-hidden border-border/80 bg-card p-0 shadow-2xl">
          <CardContent className="grid p-0 md:grid-cols-2">
            {/* Left Column: Subsonic Connection Form (@shadcn/login-04) */}
            <div className="p-6 md:p-8 space-y-6">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div className="flex size-9 items-center justify-center rounded-lg border border-border bg-secondary text-brand">
                    <Disc3 className="size-4" />
                  </div>
                  <div>
                    <h1 className="text-base font-semibold tracking-tight text-foreground">
                      NavidromeReworked
                    </h1>
                    <p className="text-xs text-muted-foreground">
                      Connect via Subsonic salt + MD5 token
                    </p>
                  </div>
                </div>
                <Badge variant="outline" className="font-mono text-[10px]">
                  v1.16.1
                </Badge>
              </div>

              <form onSubmit={handleSubmit}>
                <FieldGroup>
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
                        This page is loaded over HTTPS. Use your HTTPS proxy URL or same-origin path
                        instead of plain <code>http://</code>.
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

            {/* Right Column: Theme-Reactive Studio Aurora Cover (@shadcn/login-04) */}
            <div className="relative hidden border-l border-border md:block">
              <GradientBackground className="flex h-full min-h-[480px] flex-col justify-between p-8">
                <div className="flex items-center justify-between">
                  <Badge variant="outline" className="bg-background/60 backdrop-blur-sm font-mono text-[10px]">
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
                      Lossless &amp; Opus streaming, ReplayGain normalization, click-to-seek synced
                      lyrics, integrated <code className="font-mono">yt-dlp</code> library imports,
                      and live OKLCH theme customization.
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
