import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuthStore } from '@/stores/authStore';
import {
  ApiError,
  createAdminInvite,
  createAdminUser,
  deleteAdminInvite,
  deleteAdminUser,
  fetchAdminInvites,
  fetchAdminSettings,
  fetchAdminUsers,
  fetchCurrentUser,
  fetchPlugins,
  reloadPlugins,
  togglePlugin,
  updateAdminSettings,
  updateAdminUser,
  updateCurrentUser,
  type AdminSettings,
  type InviteCode,
  type PluginInfo,
  type UserAccount,
} from './client';

export interface CurrentUserState {
  user: UserAccount | null;
  isNativeApi: boolean;
}

export function useCurrentUserQuery() {
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useQuery<CurrentUserState>({
    queryKey: ['api', sessionId, 'me'],
    enabled: Boolean(sessionId),
    retry: (count, err) =>
      !(err instanceof ApiError && (err.status === 401 || err.status === 404 || err.status === 501)) &&
      count < 1,
    staleTime: 60_000,
    queryFn: async () => {
      try {
        const res = await fetchCurrentUser();
        return { user: res.user, isNativeApi: true };
      } catch (err) {
        if (err instanceof ApiError && (err.status === 404 || err.status === 501)) {
          return { user: null, isNativeApi: false };
        }
        throw err;
      }
    },
  });
}

export function usePluginsQuery(enabled = true) {
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useQuery<PluginInfo[]>({
    queryKey: ['api', sessionId, 'plugins'],
    enabled: Boolean(sessionId) && enabled,
    retry: false,
    staleTime: 30_000,
    queryFn: async () => {
      try {
        const res = await fetchPlugins();
        return res.plugins;
      } catch (err) {
        if (err instanceof ApiError && (err.status === 404 || err.status === 501)) {
          return [];
        }
        throw err;
      }
    },
  });
}

export function useUpdateCurrentUserMutation() {
  const qc = useQueryClient();
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useMutation({
    mutationFn: (payload: {
      email?: string;
      currentPassword?: string;
      newPassword?: string;
    }) => updateCurrentUser(payload),
    onSuccess: (res, vars) => {
      if (vars.newPassword) {
        useAuthStore.getState().refreshActiveSessionPassword(vars.newPassword);
      }
      qc.setQueryData<CurrentUserState>(['api', sessionId, 'me'], {
        user: res.user,
        isNativeApi: true,
      });
      void qc.invalidateQueries({ queryKey: ['api', sessionId, 'admin', 'users'] });
    },
  });
}

export function useAdminUsersQuery(enabled = true) {
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useQuery<UserAccount[]>({
    queryKey: ['api', sessionId, 'admin', 'users'],
    enabled: Boolean(sessionId) && enabled,
    queryFn: async () => (await fetchAdminUsers()).users,
  });
}

export function useCreateAdminUserMutation() {
  const qc = useQueryClient();
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useMutation({
    mutationFn: (payload: {
      username: string;
      password: string;
      email?: string;
      isAdmin: boolean;
    }) => createAdminUser(payload),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['api', sessionId, 'admin', 'users'] });
    },
  });
}

export function useUpdateAdminUserMutation() {
  const qc = useQueryClient();
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useMutation({
    mutationFn: ({
      id,
      ...payload
    }: {
      id: string;
      password?: string;
      email?: string;
      isAdmin?: boolean;
    }) => updateAdminUser(id, payload),
    onSuccess: (res, vars) => {
      if (vars.password) {
        const me = qc.getQueryData<CurrentUserState>(['api', sessionId, 'me'])?.user;
        const activeUsername = useAuthStore.getState().getActiveSession()?.username;
        const isSelf =
          (me?.id && res.user?.id === me.id) ||
          (activeUsername &&
            res.user?.username &&
            res.user.username.toLowerCase() === activeUsername.toLowerCase());
        if (isSelf) {
          useAuthStore.getState().refreshActiveSessionPassword(vars.password);
        }
      }
      void qc.invalidateQueries({ queryKey: ['api', sessionId, 'admin', 'users'] });
      void qc.invalidateQueries({ queryKey: ['api', sessionId, 'me'] });
    },
  });
}

export function useDeleteAdminUserMutation() {
  const qc = useQueryClient();
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useMutation({
    mutationFn: (id: string) => deleteAdminUser(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['api', sessionId, 'admin', 'users'] });
    },
  });
}

export function useAdminSettingsQuery(enabled = true) {
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useQuery<AdminSettings>({
    queryKey: ['api', sessionId, 'admin', 'settings'],
    enabled: Boolean(sessionId) && enabled,
    queryFn: fetchAdminSettings,
  });
}

export function useUpdateAdminSettingsMutation() {
  const qc = useQueryClient();
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useMutation({
    mutationFn: (payload: { allowPublicSignup: boolean }) => updateAdminSettings(payload),
    onSuccess: (next) => {
      qc.setQueryData(['api', sessionId, 'admin', 'settings'], next);
    },
  });
}

export function useAdminInvitesQuery(enabled = true) {
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useQuery<InviteCode[]>({
    queryKey: ['api', sessionId, 'admin', 'invites'],
    enabled: Boolean(sessionId) && enabled,
    queryFn: async () => (await fetchAdminInvites()).invites,
  });
}

export function useCreateAdminInviteMutation() {
  const qc = useQueryClient();
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useMutation({
    mutationFn: (payload: {
      label?: string;
      maxUses?: number;
      expiresInHours?: number;
      code?: string;
    }) => createAdminInvite(payload),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['api', sessionId, 'admin', 'invites'] });
    },
  });
}

export function useDeleteAdminInviteMutation() {
  const qc = useQueryClient();
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useMutation({
    mutationFn: (id: string) => deleteAdminInvite(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['api', sessionId, 'admin', 'invites'] });
    },
  });
}

export function useTogglePluginMutation() {
  const qc = useQueryClient();
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled?: boolean }) => togglePlugin(id, enabled),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['api', sessionId, 'plugins'] });
    },
  });
}

export function useReloadPluginsMutation() {
  const qc = useQueryClient();
  const sessionId = useAuthStore((s) => s.activeSessionId);
  return useMutation({
    mutationFn: () => reloadPlugins(),
    onSuccess: (res) => {
      qc.setQueryData(['api', sessionId, 'plugins'], res.plugins);
    },
  });
}
