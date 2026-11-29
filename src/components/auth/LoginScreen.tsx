import { useState } from 'react';
import { Disc3, Globe, Loader2, ShieldAlert, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useAuthStore } from '@/stores/authStore';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';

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
  const showMixedContentWarning = isHttpsOrigin && serverUrl.trim().toLowerCase().startsWith('http://');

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
    <div className="relative flex min-h-screen w-full items-center justify-center bg-background p-4">
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_0%,color-mix(in_oklab,var(--nr-brand)_9%,transparent),transparent_55%)]" />

      <div className="relative z-10 w-full max-w-md space-y-4">
        <div className="flex items-center justify-between px-1">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-md border border-border bg-zinc-900">
              <Disc3 className="h-4 w-4 text-zinc-100" />
            </div>
            <div>
              <h1 className="text-sm font-semibold tracking-tight text-zinc-100">NavidromeReworked</h1>
              <p className="text-[11px] text-muted-foreground">OpenSubsonic + yt-dlp Studio</p>
            </div>
          </div>
          <Badge variant="outline" className="font-mono text-[10px]">
            v1.16.1
          </Badge>
        </div>

        <Card className="border-border bg-card shadow-2xl">
          <CardHeader className="space-y-1">
            <CardTitle className="text-lg">Connect to Navidrome</CardTitle>
            <CardDescription className="text-xs">
              Authenticate directly via Subsonic salt + MD5 token. Passwords are never stored.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label htmlFor="serverUrl">Navidrome Server URL</Label>
                  {typeof window !== 'undefined' && (
                    <button
                      type="button"
                      onClick={() => setServerUrl(window.location.origin)}
                      className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-100 transition-colors cursor-pointer"
                    >
                      <Globe className="h-3 w-3" />
                      Use current origin
                    </button>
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
                {showMixedContentWarning && (
                  <div className="flex items-start gap-2 rounded-md border border-warning-border bg-warning-surface p-2.5 text-[11px] text-warning-text">
                    <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
                    <span>
                      This page is loaded over HTTPS. Browsers block plain <code>http://</code> API requests
                      (Mixed Content). Use your HTTPS Caddy URL or same-origin proxy path.
                    </span>
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="serverName">Profile Label (optional)</Label>
                <Input
                  id="serverName"
                  placeholder="Home Server"
                  value={serverName}
                  onChange={(e) => setServerName(e.target.value)}
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="username">Username</Label>
                  <Input
                    id="username"
                    autoComplete="username"
                    placeholder="admin"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="password">Password</Label>
                  <Input
                    id="password"
                    type="password"
                    autoComplete="current-password"
                    placeholder="••••••••"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                  />
                </div>
              </div>

              <Button type="submit" className="w-full" disabled={loading}>
                {loading ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Testing Subsonic Ping...
                  </>
                ) : (
                  'Sign In'
                )}
              </Button>
            </form>

            {sessions.length > 0 && (
              <div className="mt-5 border-t border-border pt-4">
                <p className="mb-2 text-[11px] font-medium text-muted-foreground">Saved Server Profiles</p>
                <div className="space-y-1.5">
                  {sessions.map((s) => (
                    <div
                      key={s.id}
                      className="flex items-center justify-between rounded-md border border-border bg-zinc-950/60 px-3 py-2 text-xs"
                    >
                      <button
                        type="button"
                        onClick={() => switchSession(s.id)}
                        className="flex flex-1 flex-col items-start text-left hover:text-white cursor-pointer"
                      >
                        <span className="font-medium text-zinc-100">{s.name}</span>
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {s.username} @ {s.serverUrl}
                        </span>
                      </button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 text-muted-foreground hover:text-danger"
                        onClick={() => removeSession(s.id)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
