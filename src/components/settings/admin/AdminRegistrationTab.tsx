import { useState } from 'react';
import { Copy, KeyRound, Link2, Plus, Trash2, UserCheck } from 'lucide-react';
import { toast } from 'sonner';
import { copyTextToClipboard } from '@/lib/utils';
import type { InviteCode } from '@/lib/api/client';
import {
  useAdminInvitesQuery,
  useAdminSettingsQuery,
  useCreateAdminInviteMutation,
  useDeleteAdminInviteMutation,
  useUpdateAdminSettingsMutation,
} from '@/lib/api/queries';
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
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';

function getInviteStatus(invite: InviteCode): {
  label: string;
  variant: 'default' | 'secondary' | 'destructive' | 'outline';
  active: boolean;
} {
  if (invite.expiresAt && new Date(invite.expiresAt).getTime() <= Date.now()) {
    return { label: 'Expired', variant: 'destructive', active: false };
  }
  if (invite.maxUses !== null && invite.useCount >= invite.maxUses) {
    return { label: 'Exhausted', variant: 'secondary', active: false };
  }
  return { label: 'Active', variant: 'default', active: true };
}

export function AdminRegistrationTab() {
  const { data: settings, isPending: settingsPending } = useAdminSettingsQuery();
  const updateSettings = useUpdateAdminSettingsMutation();
  const { data: invites = [], isPending: invitesPending } = useAdminInvitesQuery();
  const createInvite = useCreateAdminInviteMutation();
  const deleteInvite = useDeleteAdminInviteMutation();

  const [createOpen, setCreateOpen] = useState(false);
  const [label, setLabel] = useState('');
  const [maxUses, setMaxUses] = useState('1');
  const [expiryHours, setExpiryHours] = useState('never');
  const [customCode, setCustomCode] = useState('');
  const [revokeTarget, setRevokeTarget] = useState<InviteCode | null>(null);

  const handleTogglePublicSignup = async (checked: boolean) => {
    try {
      await updateSettings.mutateAsync({ allowPublicSignup: checked });
      toast.success(checked ? 'Public sign-up enabled' : 'Public sign-up disabled (invite-only)');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update registration policy');
    }
  };

  const openCreateInvite = () => {
    setLabel('');
    setMaxUses('1');
    setExpiryHours('never');
    setCustomCode('');
    setCreateOpen(true);
  };

  const handleCreateInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsedMax = maxUses.trim() ? Number(maxUses.trim()) : undefined;
    if (parsedMax !== undefined && (!Number.isInteger(parsedMax) || parsedMax < 1)) {
      toast.error('Max uses must be a whole number of at least 1, or leave blank for unlimited');
      return;
    }
    const parsedHours = expiryHours === 'never' ? undefined : Number(expiryHours);

    try {
      const res = await createInvite.mutateAsync({
        label: label.trim() || undefined,
        maxUses: parsedMax,
        expiresInHours: parsedHours,
        code: customCode.trim() || undefined,
      });
      toast.success(`Created invite code ${res.invite.code}`);
      setCreateOpen(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to create invite code');
    }
  };

  const handleCopyCode = async (code: string) => {
    if (await copyTextToClipboard(code)) {
      toast.success(`Copied ${code}`);
    } else {
      toast.error('Clipboard copy unavailable');
    }
  };

  const handleCopyLink = async (code: string) => {
    const url = `${window.location.origin}/?invite=${encodeURIComponent(code)}`;
    if (await copyTextToClipboard(url)) {
      toast.success('Copied invite link');
    } else {
      toast.error('Clipboard copy unavailable');
    }
  };

  const handleConfirmRevoke = async () => {
    if (!revokeTarget) return;
    try {
      await deleteInvite.mutateAsync(revokeTarget.id);
      toast.success(`Revoked invite ${revokeTarget.code}`);
      setRevokeTarget(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to revoke invite code');
    }
  };

  return (
    <div className="space-y-4">
      <SectionCard
        title="Registration Policy"
        description="Control whether new listeners can self-register without an invite code."
        icon={UserCheck}
      >
        <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-background/50 p-3.5">
          <div className="space-y-1">
            <p className="text-xs font-medium text-foreground">Allow Public Sign-Up</p>
            <p className="text-[11px] text-muted-foreground">
              When off, anyone signing up from the login page must provide an active admin invite code.
              New self-registered accounts always start as standard Members.
            </p>
          </div>
          {settingsPending ? (
            <Spinner />
          ) : (
            <Switch
              aria-label="Allow public sign-up"
              checked={Boolean(settings?.allowPublicSignup)}
              disabled={updateSettings.isPending}
              onCheckedChange={handleTogglePublicSignup}
            />
          )}
        </div>
      </SectionCard>

      <SectionCard
        title="Invite Codes"
        description="Generate single-use or multi-use codes so family or friends can create their own accounts."
        icon={KeyRound}
        action={
          <Button type="button" size="sm" className="h-8 text-xs" onClick={openCreateInvite}>
            <Plus className="size-3.5" /> Create Invite
          </Button>
        }
      >
        {invitesPending ? (
          <div className="flex items-center gap-2 py-6 text-muted-foreground">
            <Spinner /> Loading invite codes...
          </div>
        ) : invites.length === 0 ? (
          <ModuleEmptyState
            icon={KeyRound}
            title="No invite codes yet"
            description="Create an invite code to share with someone so they can register a Member account."
            action={
              <Button type="button" size="sm" variant="outline" onClick={openCreateInvite}>
                <Plus className="size-3.5" /> Generate First Invite
              </Button>
            }
          />
        ) : (
          <div className="divide-y divide-border rounded-lg border border-border bg-background/50">
            {invites.map((inv) => {
              const status = getInviteStatus(inv);
              return (
                <div
                  key={inv.id}
                  className="flex flex-col gap-3 px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <code className="rounded bg-secondary px-1.5 py-0.5 font-mono text-xs font-semibold text-foreground">
                        {inv.code}
                      </code>
                      <Badge
                        variant={status.variant}
                        className={
                          status.active
                            ? 'bg-brand text-brand-foreground font-mono text-[10px]'
                            : 'font-mono text-[10px]'
                        }
                      >
                        {status.label}
                      </Badge>
                      {inv.label && (
                        <span className="text-xs font-medium text-foreground">{inv.label}</span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground font-mono">
                      <span>
                        Uses: {inv.useCount} / {inv.maxUses ?? '∞'}
                      </span>
                      <span>
                        {inv.expiresAt
                          ? `Expires ${new Date(inv.expiresAt).toLocaleString()}`
                          : 'No expiration'}
                      </span>
                      {inv.createdByUsername && <span>By {inv.createdByUsername}</span>}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => handleCopyCode(inv.code)}
                      title="Copy invite code"
                    >
                      <Copy className="size-3" /> Code
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => handleCopyLink(inv.code)}
                      title="Copy direct invite sign-up URL"
                    >
                      <Link2 className="size-3" /> Link
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      className="text-muted-foreground hover:text-danger"
                      aria-label={`Revoke invite ${inv.code}`}
                      onClick={() => setRevokeTarget(inv)}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </SectionCard>

      {/* Create Invite Dialog */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Create Invite Code</DialogTitle>
            <DialogDescription>
              Share the generated code or link to allow someone to register a Member account.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateInvite} className="space-y-4">
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="invite-label">Label (optional)</FieldLabel>
                <Input
                  id="invite-label"
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder="Family, Alex's phone..."
                />
              </Field>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="invite-max-uses">Max Uses</FieldLabel>
                  <Input
                    id="invite-max-uses"
                    type="number"
                    min={1}
                    value={maxUses}
                    onChange={(e) => setMaxUses(e.target.value)}
                    placeholder="Unlimited"
                  />
                  <FieldDescription className="text-[11px]">Leave blank for unlimited.</FieldDescription>
                </Field>
                <Field>
                  <FieldLabel htmlFor="invite-expiry">Expires In</FieldLabel>
                  <Select value={expiryHours} onValueChange={setExpiryHours}>
                    <SelectTrigger id="invite-expiry">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="never">Never</SelectItem>
                      <SelectItem value="24">24 hours</SelectItem>
                      <SelectItem value="168">7 days</SelectItem>
                      <SelectItem value="720">30 days</SelectItem>
                    </SelectContent>
                  </Select>
                </Field>
              </div>
              <Field>
                <FieldLabel htmlFor="invite-custom-code">Custom Code (optional)</FieldLabel>
                <Input
                  id="invite-custom-code"
                  value={customCode}
                  onChange={(e) => setCustomCode(e.target.value)}
                  placeholder="Auto-generated if blank (e.g. FAMILY-2026)"
                  className="font-mono"
                />
              </Field>
            </FieldGroup>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setCreateOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={createInvite.isPending}>
                {createInvite.isPending ? 'Generating...' : 'Generate Invite'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <ConfirmActionDialog
        open={Boolean(revokeTarget)}
        onOpenChange={(open) => {
          if (!open) setRevokeTarget(null);
        }}
        title={`Revoke invite "${revokeTarget?.code ?? ''}"?`}
        description="Anyone who has not yet redeemed this invite code will no longer be able to use it to sign up."
        confirmLabel="Revoke Invite"
        pending={deleteInvite.isPending}
        onConfirm={handleConfirmRevoke}
      />
    </div>
  );
}
