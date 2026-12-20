import { KeyRound, Plug, Users, Wrench } from 'lucide-react';
import { AdminMaintenanceTab } from '@/components/settings/admin/AdminMaintenanceTab';
import { AdminPluginsTab } from '@/components/settings/admin/AdminPluginsTab';
import { AdminRegistrationTab } from '@/components/settings/admin/AdminRegistrationTab';
import { AdminUsersTab } from '@/components/settings/admin/AdminUsersTab';
import {
  isVisibleInContext,
  type AdminTabDefinition,
  type ModuleContext,
} from './types';

export const ADMIN_TABS: readonly AdminTabDefinition[] = [
  {
    id: 'users',
    label: 'Users',
    description: 'Create, edit, promote, or remove local user accounts',
    icon: Users,
    order: 10,
    requiresAdmin: true,
    requiresNativeApi: true,
    component: AdminUsersTab,
  },
  {
    id: 'registration',
    label: 'Registration & Invites',
    description: 'Configure self-registration policy and invite codes',
    icon: KeyRound,
    order: 20,
    requiresAdmin: true,
    requiresNativeApi: true,
    component: AdminRegistrationTab,
  },
  {
    id: 'plugins',
    label: 'Plugins',
    description: 'Enable, disable, and reload built-in and external plugins',
    icon: Plug,
    order: 30,
    requiresAdmin: true,
    requiresNativeApi: true,
    component: AdminPluginsTab,
  },
  {
    id: 'maintenance',
    label: 'Maintenance & System',
    description: 'Tune runtime limits, manage archive & caches, and inspect system health',
    icon: Wrench,
    order: 40,
    requiresAdmin: true,
    requiresNativeApi: true,
    component: AdminMaintenanceTab,
  },
] as const;

export function filterAdminTabs(ctx: ModuleContext): AdminTabDefinition[] {
  return [...ADMIN_TABS]
    .filter((tab) => isVisibleInContext(tab, ctx))
    .sort((a, b) => a.order - b.order);
}
