import { useEffect, useState } from 'react';
import { KeyRound, Mail, Server, Shield } from 'lucide-react';
import { toast } from 'sonner';
import { useCurrentUserQuery, useUpdateCurrentUserMutation } from '@/lib/api/queries';
import { useExtensionsQuery } from '@/lib/subsonic/queries';
import { useAuthStore } from '@/stores/authStore';
import { SectionCard } from '@/components/shared/ModulePrimitives';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Separator } from '@/components/ui/separator';

export function ServerSettingsSection() {
  const { getActiveSession, refreshActiveSessionPassword, logout } = useAuthStore();
  const session = getActiveSession();
  const { data: extensions = [] } = useExtensionsQuery();
  const { data: userState } = useCurrentUserQuery();
  const updateMe = useUpdateCurrentUserMutation();

  const currentUser = userState?.user ?? null;
  const isNativeApi = userState?.isNativeApi ?? false;
  const canEditAccount = Boolean(isNativeApi && currentUser && !currentUser.isRemote);

  const [email, setEmail] = useState(currentUser?.email ?? '');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');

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
    </div>
  );
}
