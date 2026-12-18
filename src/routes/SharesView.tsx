import { useState } from 'react';
import { Copy, ExternalLink, Share2, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type { SubsonicShare } from '@/lib/subsonic/types';
import { copyTextToClipboard, safeExternalUrl } from '@/lib/utils';
import { useShareMutations, useSharesQuery } from '@/lib/subsonic/queries';
import { ConfirmActionDialog } from '@/components/shared/ModulePrimitives';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';

function getSafeShareHref(url?: string | null): string | null {
  const external = safeExternalUrl(url);
  if (external) return external;
  const trimmed = url?.trim();
  if (trimmed && trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed;
  }
  return null;
}

export function SharesView() {
  const { data: shares = [], isLoading } = useSharesQuery();
  const { remove } = useShareMutations();
  const [deleteTarget, setDeleteTarget] = useState<SubsonicShare | null>(null);

  const copyLink = async (url: string) => {
    const ok = await copyTextToClipboard(url);
    if (ok) {
      toast.success('Copied share URL');
    } else {
      toast.error('Failed to copy share URL');
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || remove.isPending) return;
    try {
      await remove.mutateAsync(deleteTarget.id);
      setDeleteTarget(null);
    } catch {
      // Error toast is handled by useShareMutations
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
          {shares.map((share) => {
            const label = share.description || `Share #${share.id}`;
            const safeHref = getSafeShareHref(share.url);
            return (
            <div
              key={share.id}
              className="flex flex-col gap-3 rounded-lg border border-border bg-card/50 p-4 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-2">
                  <p className="truncate text-sm font-medium text-foreground">
                    {label}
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
                {safeHref ? (
                  <Button size="icon" variant="ghost" asChild>
                    <a
                      href={safeHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      title="Open link"
                      aria-label={`Open ${label}`}
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  </Button>
                ) : (
                  <Button size="icon" variant="ghost" disabled title="Invalid link" aria-label={`Open ${label}`}>
                    <ExternalLink className="h-3.5 w-3.5" />
                  </Button>
                )}
                <Button
                  size="icon"
                  variant="ghost"
                  className="text-zinc-500 hover:text-danger"
                  onClick={() => setDeleteTarget(share)}
                  disabled={remove.isPending}
                  title="Delete share"
                  aria-label={`Delete ${label}`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
            );
          })}
        </div>
      )}

      <ConfirmActionDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(next) => {
          if (!next) setDeleteTarget(null);
        }}
        title={`Delete "${deleteTarget?.description || (deleteTarget ? `Share #${deleteTarget.id}` : '')}"?`}
        description="Anyone with this link will no longer be able to open or stream the shared tracks."
        confirmLabel={remove.isPending ? 'Deleting...' : 'Delete Share'}
        pending={remove.isPending}
        onConfirm={handleConfirmDelete}
      />
    </div>
  );
}
