import type { StaffRole } from './types.ts';

export type Permission =
  | 'dashboard:view'
  | 'pos:operate'
  | 'products:read'
  | 'products:write'
  | 'inventory:manage'
  | 'sales:view'
  | 'sales:create_own'
  | 'sales:refund'
  | 'reports:view'
  | 'shifts:own'
  | 'shifts:manage'
  | 'cash:manage'
  | 'customers:view'
  | 'suppliers:view'
  | 'terminals:view'
  | 'terminals:register'
  | 'terminals:manage'
  | 'staff:view'
  | 'staff:manage'
  | 'activity:view_all'
  | 'activity:view_self'
  | 'shop:update'
  | 'settings:manage'
  | 'tax:manage'
  | 'tax:reports'
  | 'invoices:manage'
  | 'supplier_purchases:manage';

const CASHIER_PERMISSIONS: readonly Permission[] = [
  'pos:operate',
  'products:read',
  'sales:create_own',
  'shifts:own',
  'terminals:view',
  'activity:view_self',
];

const MANAGER_PERMISSIONS: readonly Permission[] = [
  ...CASHIER_PERMISSIONS,
  'dashboard:view',
  'products:write',
  'inventory:manage',
  'sales:view',
  'sales:refund',
  'reports:view',
  'shifts:manage',
  'cash:manage',
  'customers:view',
  'suppliers:view',
  'staff:view',
];

const OWNER_PERMISSIONS: readonly Permission[] = [
  ...MANAGER_PERMISSIONS,
  'terminals:register',
  'terminals:manage',
  'staff:manage',
  'activity:view_all',
  'shop:update',
  'settings:manage',
  'tax:manage',
  'tax:reports',
  'invoices:manage',
  'supplier_purchases:manage',
];

export const ROLE_PERMISSIONS: Record<StaffRole, ReadonlySet<Permission>> = {
  cashier: new Set(CASHIER_PERMISSIONS),
  manager: new Set(MANAGER_PERMISSIONS),
  owner: new Set(OWNER_PERMISSIONS),
};

export function hasPermission(role: StaffRole | null | undefined, permission: Permission): boolean {
  if (!role) return false;
  return ROLE_PERMISSIONS[role]?.has(permission) ?? false;
}

export function getPermissionsForRole(role: StaffRole): Permission[] {
  return Array.from(ROLE_PERMISSIONS[role]);
}
