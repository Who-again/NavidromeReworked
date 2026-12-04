import { Copy, ExternalLink, Share2, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { copyTextToClipboard } from '@/lib/utils';
import { useShareMutations, useSharesQuery } from '@/lib/subsonic/queries';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';

export function SharesView() {
  const { data: shares = [], isLoading } = useSharesQuery();
  const { remove } = useShareMutations();

  const copyLink = async (url: string) => {
    const ok = await copyTextToClipboard(url);
    if (ok) {
      toast.success('Copied share URL');
    } else {
      toast.error('Failed to copy share URL');
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Shared Links</h1>
        <p className="text-xs text-muted-foreground">
          Public Navidrome share links. Right-click any song or album to create a new share.
        </p>
      </div>

      {isLoading ? (
        <div className="text-xs text-muted-foreground">Loading shares...</div>
      ) : shares.length === 0 ? (
        <Empty className="border border-dashed border-border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Share2 />
            </EmptyMedia>
            <EmptyTitle>No active shares</EmptyTitle>
            <EmptyDescription>Right-click any song or album to generate a public share link.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="space-y-2">
          {shares.map((share) => (
            <div
              key={share.id}
              className="flex flex-col gap-3 rounded-lg border border-border bg-card/50 p-4 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-2">
                  <p className="truncate text-sm font-medium text-zinc-100">
                    {share.description || `Share #${share.id}`}
                  </p>
                  <Badge variant="outline" className="font-mono text-[10px]">
                    {share.visitCount} visits
                  </Badge>
                </div>
                <p className="truncate font-mono text-xs text-muted-foreground">{share.url}</p>
                <p className="text-[11px] text-zinc-500">
                  Created {new Date(share.created).toLocaleDateString()}
                  {share.expires ? ` · Expires ${new Date(share.expires).toLocaleDateString()}` : ' · Never expires'}
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <Button size="sm" variant="outline" onClick={() => copyLink(share.url)}>
                  <Copy className="h-3.5 w-3.5" /> Copy
                </Button>
                <Button size="icon" variant="ghost" asChild>
                  <a href={share.url} target="_blank" rel="noreferrer" title="Open link">
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  className="text-zinc-500 hover:text-danger"
                  onClick={() => remove.mutate(share.id)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
