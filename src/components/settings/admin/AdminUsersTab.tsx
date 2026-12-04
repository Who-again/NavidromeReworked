import { useState } from 'react';
import { Pencil, Shield, Trash2, UserPlus, Users } from 'lucide-react';
import { toast } from 'sonner';
import type { UserAccount } from '@/lib/api/client';
import { useAuthStore } from '@/stores/authStore';
import {
  useAdminUsersQuery,
  useCreateAdminUserMutation,
  useCurrentUserQuery,
  useDeleteAdminUserMutation,
  useUpdateAdminUserMutation,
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
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';

export function AdminUsersTab() {
  const { data: currentState } = useCurrentUserQuery();
  const currentUser = currentState?.user ?? null;
  const { data: users = [], isPending } = useAdminUsersQuery();
  const createUser = useCreateAdminUserMutation();
  const updateUser = useUpdateAdminUserMutation();
  const deleteUser = useDeleteAdminUserMutation();

  const [createOpen, setCreateOpen] = useState(false);
  const [newUsername, setNewUsername] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newIsAdmin, setNewIsAdmin] = useState(false);

  const [editingUser, setEditingUser] = useState<UserAccount | null>(null);
  const [editEmail, setEditEmail] = useState('');
  const [editPassword, setEditPassword] = useState('');
  const [editIsAdmin, setEditIsAdmin] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<UserAccount | null>(null);

  const adminCount = users.filter((u) => u.isAdmin).length;

  const openCreateDialog = () => {
    setNewUsername('');
    setNewEmail('');
    setNewPassword('');
    setNewIsAdmin(false);
    setCreateOpen(true);
  };

  const openEditDialog = (user: UserAccount) => {
    setEditingUser(user);
    setEditEmail(user.email ?? '');
    setEditPassword('');
    setEditIsAdmin(user.isAdmin);
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newUsername.trim() || !newPassword.trim()) {
      toast.error('Username and password are required');
      return;
    }
    try {
      await createUser.mutateAsync({
        username: newUsername.trim(),
        password: newPassword,
        email: newEmail.trim() || undefined,
        isAdmin: newIsAdmin,
      });
      toast.success(`Created user "${newUsername.trim()}"`);
      setCreateOpen(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to create user');
    }
  };

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingUser) return;
    try {
      await updateUser.mutateAsync({
        id: editingUser.id,
        email: editEmail.trim(),
        password: editPassword ? editPassword : undefined,
        isAdmin: editIsAdmin,
      });
      if (editIsSelf && editPassword) {
        useAuthStore.getState().refreshActiveSessionPassword(editPassword);
      }
      toast.success(`Updated user "${editingUser.username}"`);
      setEditingUser(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update user');
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      await deleteUser.mutateAsync(deleteTarget.id);
      toast.success(`Deleted user "${deleteTarget.username}"`);
      setDeleteTarget(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to delete user');
    }
  };

  const editIsSelf = Boolean(editingUser && currentUser && editingUser.id === currentUser.id);
  const editIsLastAdmin = Boolean(editingUser?.isAdmin && adminCount <= 1);
  const disableRoleToggle = editIsSelf || editIsLastAdmin;

  return (
    <>
      <SectionCard
        title="User Accounts"
        description="Manage family or team accounts stored in library.db."
        icon={Users}
        action={
          <Button type="button" size="sm" className="h-8 text-xs" onClick={openCreateDialog}>
            <UserPlus className="size-3.5" /> Add User
          </Button>
        }
      >
        {isPending ? (
          <div className="flex items-center gap-2 py-6 text-muted-foreground">
            <Spinner /> Loading user accounts...
          </div>
        ) : users.length === 0 ? (
          <ModuleEmptyState
            icon={Users}
            title="No users found"
            description="Create the first member account to grant access to your library."
          />
        ) : (
          <div className="divide-y divide-border rounded-lg border border-border bg-background/50">
            {users.map((user) => {
              const isSelf = currentUser?.id === user.id;
              const isLastAdmin = user.isAdmin && adminCount <= 1;
              const cannotDelete = isSelf || isLastAdmin;

              return (
                <div
                  key={user.id}
                  className="flex flex-col gap-3 px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate font-medium text-foreground">{user.username}</span>
                      <Badge
                        variant={user.isAdmin ? 'default' : 'secondary'}
                        className={
                          user.isAdmin
                            ? 'bg-brand text-brand-foreground font-mono text-[10px]'
                            : 'font-mono text-[10px]'
                        }
                      >
                        {user.isAdmin ? (
                          <span className="inline-flex items-center gap-1">
                            <Shield className="size-2.5" /> Admin
                          </span>
                        ) : (
                          'Member'
                        )}
                      </Badge>
                      {isSelf && (
                        <Badge variant="outline" className="font-mono text-[10px]">
                          You
                        </Badge>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
                      <span>{user.email ?? 'No email set'}</span>
                      {user.createdAt && (
                        <span className="font-mono">
                          Joined {new Date(user.createdAt).toLocaleDateString()}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => openEditDialog(user)}
                    >
                      <Pencil className="size-3" /> Edit
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      className="text-muted-foreground hover:text-danger"
                      disabled={cannotDelete}
                      title={
                        isSelf
                          ? 'You cannot delete your active account'
                          : isLastAdmin
                            ? 'Cannot delete the last admin account'
                            : `Delete ${user.username}`
                      }
                      aria-label={`Delete ${user.username}`}
                      onClick={() => setDeleteTarget(user)}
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

      {/* Add User Dialog */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Add User Account</DialogTitle>
            <DialogDescription>
              Create a new local Subsonic account for this NavidromeReworked server.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateSubmit} className="space-y-4">
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="admin-create-username">Username</FieldLabel>
                <Input
                  id="admin-create-username"
                  value={newUsername}
                  onChange={(e) => setNewUsername(e.target.value)}
                  placeholder="listener"
                  autoComplete="off"
                  required
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="admin-create-email">Email (optional)</FieldLabel>
                <Input
                  id="admin-create-email"
                  type="email"
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  placeholder="listener@example.com"
                  autoComplete="off"
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="admin-create-password">Password</FieldLabel>
                <Input
                  id="admin-create-password"
                  type="password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="••••••••"
                  autoComplete="new-password"
                  required
                />
              </Field>
              <Field orientation="horizontal" className="items-center justify-between rounded-lg border border-border p-3">
                <div className="space-y-0.5">
                  <FieldLabel htmlFor="admin-create-role">Administrator</FieldLabel>
                  <FieldDescription className="text-[11px]">
                    Admins can manage users, invite codes, registration rules, and plugins.
                  </FieldDescription>
                </div>
                <Switch
                  id="admin-create-role"
                  checked={newIsAdmin}
                  onCheckedChange={setNewIsAdmin}
                />
              </Field>
            </FieldGroup>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setCreateOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={createUser.isPending}>
                {createUser.isPending ? 'Creating...' : 'Create User'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Edit User Dialog */}
      <Dialog
        open={Boolean(editingUser)}
        onOpenChange={(open) => {
          if (!open) setEditingUser(null);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Edit User: {editingUser?.username}</DialogTitle>
            <DialogDescription>
              Update contact email, reset password, or change role permissions.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleEditSubmit} className="space-y-4">
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="admin-edit-email">Email</FieldLabel>
                <Input
                  id="admin-edit-email"
                  type="email"
                  value={editEmail}
                  onChange={(e) => setEditEmail(e.target.value)}
                  placeholder="Leave blank to clear"
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="admin-edit-password">Reset Password (optional)</FieldLabel>
                <Input
                  id="admin-edit-password"
                  type="password"
                  value={editPassword}
                  onChange={(e) => setEditPassword(e.target.value)}
                  placeholder="Leave blank to keep unchanged"
                  autoComplete="new-password"
                />
              </Field>
              <Field orientation="horizontal" className="items-center justify-between rounded-lg border border-border p-3">
                <div className="space-y-0.5 pr-3">
                  <FieldLabel htmlFor="admin-edit-role">Administrator</FieldLabel>
                  <FieldDescription className="text-[11px]">
                    {editIsSelf
                      ? 'You cannot change your own admin status here.'
                      : editIsLastAdmin
                        ? 'At least one admin account must remain active.'
                        : 'Grant full server administration access.'}
                  </FieldDescription>
                </div>
                <Switch
                  id="admin-edit-role"
                  checked={editIsAdmin}
                  disabled={disableRoleToggle}
                  onCheckedChange={setEditIsAdmin}
                />
              </Field>
            </FieldGroup>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setEditingUser(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={updateUser.isPending}>
                {updateUser.isPending ? 'Saving...' : 'Save Changes'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <ConfirmActionDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title={`Delete user "${deleteTarget?.username ?? ''}"?`}
        description="This permanently deletes this account along with their stars, ratings, playlists, and shares. Audio files in your library are untouched."
        confirmLabel="Delete User"
        pending={deleteUser.isPending}
        onConfirm={handleConfirmDelete}
      />
    </>
  );
}
