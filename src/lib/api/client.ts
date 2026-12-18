import { normalizeServerUrl } from '@/lib/subsonic/auth';
import { getSubsonicAuthHeaders, useAuthStore } from '@/stores/authStore';

export class ApiError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export function resolveApiUrl(path: string, explicitServerUrl?: string): string {
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  const rawServerUrl = explicitServerUrl ?? useAuthStore.getState().getActiveSession()?.serverUrl;
  if (!rawServerUrl?.trim()) {
    return cleanPath;
  }
  const normalized = normalizeServerUrl(rawServerUrl);
  if (!normalized || normalized === '/') {
    return cleanPath;
  }
  if (
    typeof window !== 'undefined' &&
    normalized === normalizeServerUrl(window.location.origin)
  ) {
    return cleanPath;
  }
  return `${normalized}${cleanPath}`;
}

export async function apiRequest<T>(
  path: string,
  init: RequestInit & { serverUrl?: string; auth?: boolean } = {},
): Promise<T> {
  const { serverUrl, auth = true, headers: extraHeaders, ...rest } = init;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(auth ? getSubsonicAuthHeaders() : {}),
  };

  if (extraHeaders) {
    const incoming = new Headers(extraHeaders);
    incoming.forEach((value, key) => {
      headers[key] = value;
    });
  }

  const res = await fetch(resolveApiUrl(path, serverUrl), {
    ...rest,
    headers,
  });

  if (!res.ok) {
    const errData = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(res.status, errData.error || `Request failed (${res.status})`);
  }
  if (res.status === 204) {
    return undefined as T;
  }
  try {
    return (await res.json()) as T;
  } catch {
    throw new ApiError(res.status, 'Invalid JSON response from server');
  }
}

export interface AuthStatusResponse {
  initialized: boolean;
  userCount: number;
  allowPublicSignup: boolean;
  hasActiveInvites: boolean;
}

export interface UserAccount {
  id: string;
  username: string;
  email: string | null;
  isAdmin: boolean;
  isRemote?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface InviteCode {
  id: string;
  code: string;
  label: string | null;
  createdBy: string;
  createdByUsername: string | null;
  maxUses: number | null;
  useCount: number;
  expiresAt: string | null;
  createdAt: string;
}

export interface AdminSettings {
  allowPublicSignup: boolean;
}

export interface PluginInfo {
  id: string;
  name: string;
  version: string;
  description: string;
  kind: 'builtin' | 'external' | string;
  enabled: boolean;
  events: string[];
  capabilities: string[];
  lastTriggeredAt: string | null;
  lastError: string | null;
  errorCount: number;
}

export function fetchAuthStatus(
  serverUrl: string,
  signal?: AbortSignal,
): Promise<AuthStatusResponse> {
  return apiRequest('/api/auth/status', { serverUrl, auth: false, signal });
}

export function setupInitialAdmin(
  serverUrl: string,
  payload: { username: string; password: string; email?: string },
): Promise<{ user: UserAccount }> {
  return apiRequest('/api/auth/setup', {
    serverUrl,
    auth: false,
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function registerAccount(
  serverUrl: string,
  payload: { username: string; password: string; email?: string; inviteCode?: string },
): Promise<{ user: UserAccount }> {
  return apiRequest('/api/auth/register', {
    serverUrl,
    auth: false,
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function fetchCurrentUser(): Promise<{ user: UserAccount }> {
  return apiRequest('/api/auth/me');
}

export function updateCurrentUser(payload: {
  email?: string;
  currentPassword?: string;
  newPassword?: string;
}): Promise<{ user: UserAccount }> {
  return apiRequest('/api/auth/me', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export function fetchPlugins(): Promise<{ plugins: PluginInfo[] }> {
  return apiRequest('/api/plugins');
}

export function reloadPlugins(): Promise<{
  reloaded: boolean;
  externalCount: number;
  plugins: PluginInfo[];
}> {
  return apiRequest('/api/plugins/reload', { method: 'POST' });
}

export function togglePlugin(
  id: string,
  enabled?: boolean,
): Promise<{ id: string; enabled: boolean }> {
  return apiRequest(`/api/plugins/${encodeURIComponent(id)}/toggle`, {
    method: 'POST',
    body: JSON.stringify(enabled === undefined ? {} : { enabled }),
  });
}

export function fetchAdminUsers(): Promise<{ users: UserAccount[] }> {
  return apiRequest('/api/admin/users');
}

export function createAdminUser(payload: {
  username: string;
  password: string;
  email?: string;
  isAdmin: boolean;
}): Promise<{ user: UserAccount }> {
  return apiRequest('/api/admin/users', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updateAdminUser(
  id: string,
  payload: {
    password?: string;
    email?: string;
    isAdmin?: boolean;
  },
): Promise<{ user: UserAccount }> {
  return apiRequest(`/api/admin/users/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export function deleteAdminUser(id: string): Promise<{ ok: boolean }> {
  return apiRequest(`/api/admin/users/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export function fetchAdminSettings(): Promise<AdminSettings> {
  return apiRequest('/api/admin/settings');
}

export function updateAdminSettings(payload: {
  allowPublicSignup: boolean;
}): Promise<AdminSettings> {
  return apiRequest('/api/admin/settings', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export function fetchAdminInvites(): Promise<{ invites: InviteCode[] }> {
  return apiRequest('/api/admin/invites');
}

export function createAdminInvite(payload: {
  label?: string;
  maxUses?: number;
  expiresInHours?: number;
  code?: string;
}): Promise<{ invite: InviteCode }> {
  return apiRequest('/api/admin/invites', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function deleteAdminInvite(id: string): Promise<{ ok: boolean }> {
  return apiRequest(`/api/admin/invites/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}
