import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, Share2 } from 'lucide-react';
import { toast } from 'sonner';
import { copyTextToClipboard } from '@/lib/utils';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useShareMutations } from '@/lib/subsonic/queries';

export function CreateShareDialog({
  open,
  onOpenChange,
  itemIds,
  defaultDescription,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  itemIds: string[];
  defaultDescription?: string;
}) {
  const { create } = useShareMutations();
  const [description, setDescription] = useState(defaultDescription ?? '');
  const [expiryDays, setExpiryDays] = useState('7');
  const [createdUrl, setCreatedUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  const clearCopyTimer = useCallback(() => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, []);

  const resetDialogState = useCallback(() => {
    setDescription(defaultDescription ?? '');
    setCreatedUrl(null);
    setCopied(false);
    clearCopyTimer();
  }, [defaultDescription, clearCopyTimer]);

  useEffect(() => {
    resetDialogState();
  }, [open, resetDialogState]);

  useEffect(() => clearCopyTimer, [clearCopyTimer]);

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      resetDialogState();
    }
    onOpenChange(next);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const days = Number(expiryDays);
    const expires = days > 0 ? Date.now() + days * 24 * 60 * 60 * 1000 : undefined;
    try {
      const share = await create.mutateAsync({ ids: itemIds, description: description.trim() || undefined, expires });
      if (share?.url) {
        setCreatedUrl(share.url);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to create share link');
    }
  };

  const handleCopy = async () => {
    if (!createdUrl) return;
    const ok = await copyTextToClipboard(createdUrl);
    if (!ok) {
      toast.error('Failed to copy share URL');
      return;
    }
    setCopied(true);
    toast.success('Share URL copied');
    clearCopyTimer();
    copyTimerRef.current = window.setTimeout(() => {
      setCopied(false);
      copyTimerRef.current = null;
    }, 2000);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Share2 className="h-4 w-4" /> Create Public Share Link
          </DialogTitle>
          <DialogDescription>
            Navidrome generates a public link allowing playback without logging in.
          </DialogDescription>
        </DialogHeader>

        {createdUrl ? (
          <div className="space-y-3">
            <div className="flex gap-2">
              <Input readOnly value={createdUrl} className="font-mono text-xs" />
              <Button type="button" size="sm" onClick={handleCopy}>
                {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copied ? 'Copied' : 'Copy'}
              </Button>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => handleOpenChange(false)}>
                Done
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={handleCreate} className="space-y-4">
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="shareDesc">Description</FieldLabel>
                <Input
                  id="shareDesc"
                  placeholder="Mixtape for friends..."
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel>Expiration</FieldLabel>
                <Select value={expiryDays} onValueChange={setExpiryDays}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="1">24 Hours</SelectItem>
                    <SelectItem value="7">7 Days</SelectItem>
                    <SelectItem value="30">30 Days</SelectItem>
                    <SelectItem value="0">Never Expires</SelectItem>
                  </SelectContent>
                </Select>
              </Field>
            </FieldGroup>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => handleOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={create.isPending}>
                Create Link
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
