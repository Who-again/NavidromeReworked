import { useAuthStore } from '@/stores/authStore';
import { useExtensionsQuery } from '@/lib/subsonic/queries';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

export function ServerSettingsSection() {
  const { getActiveSession, logout } = useAuthStore();
  const session = getActiveSession();
  const { data: extensions = [] } = useExtensionsQuery();

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm">Active Server Session</CardTitle>
        <CardDescription className="text-xs">Connected via Subsonic v1.16.1 + OpenSubsonic</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-xs">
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
  );
}
