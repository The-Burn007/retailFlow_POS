import { describe, expect, it } from 'vitest';
import { getPermissionsForRole, hasPermission } from '../src/shared/permissions.ts';

describe('RBAC permission matrix (OWNER / MANAGER / CASHIER)', () => {
  it('grants OWNER unrestricted business administration permissions', () => {
    expect(hasPermission('owner', 'staff:manage')).toBe(true);
    expect(hasPermission('owner', 'staff:view')).toBe(true);
    expect(hasPermission('owner', 'terminals:register')).toBe(true);
    expect(hasPermission('owner', 'terminals:manage')).toBe(true);
    expect(hasPermission('owner', 'shop:update')).toBe(true);
    expect(hasPermission('owner', 'activity:view_all')).toBe(true);
    expect(hasPermission('owner', 'settings:manage')).toBe(true);
    expect(hasPermission('owner', 'products:write')).toBe(true);
    expect(hasPermission('owner', 'sales:refund')).toBe(true);
    expect(hasPermission('owner', 'reports:view')).toBe(true);
  });

  it('grants MANAGER operational permissions while blocking owner-only administration', () => {
    expect(hasPermission('manager', 'dashboard:view')).toBe(true);
    expect(hasPermission('manager', 'products:read')).toBe(true);
    expect(hasPermission('manager', 'products:write')).toBe(true);
    expect(hasPermission('manager', 'inventory:manage')).toBe(true);
    expect(hasPermission('manager', 'sales:view')).toBe(true);
    expect(hasPermission('manager', 'sales:refund')).toBe(true);
    expect(hasPermission('manager', 'reports:view')).toBe(true);
    expect(hasPermission('manager', 'shifts:manage')).toBe(true);
    expect(hasPermission('manager', 'staff:view')).toBe(true);
    expect(hasPermission('manager', 'activity:view_self')).toBe(true);

    // Owner-only boundaries denied for Manager
    expect(hasPermission('manager', 'staff:manage')).toBe(false);
    expect(hasPermission('manager', 'terminals:register')).toBe(false);
    expect(hasPermission('manager', 'terminals:manage')).toBe(false);
    expect(hasPermission('manager', 'shop:update')).toBe(false);
    expect(hasPermission('manager', 'activity:view_all')).toBe(false);
    expect(hasPermission('manager', 'settings:manage')).toBe(false);
  });

  it('restricts CASHIER strictly to checkout, own shift, and permitted read operations', () => {
    expect(hasPermission('cashier', 'pos:operate')).toBe(true);
    expect(hasPermission('cashier', 'products:read')).toBe(true);
    expect(hasPermission('cashier', 'sales:create_own')).toBe(true);
    expect(hasPermission('cashier', 'shifts:own')).toBe(true);
    expect(hasPermission('cashier', 'terminals:view')).toBe(true);
    expect(hasPermission('cashier', 'activity:view_self')).toBe(true);

    // Manager & Owner permissions denied for Cashier
    expect(hasPermission('cashier', 'dashboard:view')).toBe(false);
    expect(hasPermission('cashier', 'products:write')).toBe(false);
    expect(hasPermission('cashier', 'inventory:manage')).toBe(false);
    expect(hasPermission('cashier', 'sales:view')).toBe(false);
    expect(hasPermission('cashier', 'sales:refund')).toBe(false);
    expect(hasPermission('cashier', 'reports:view')).toBe(false);
    expect(hasPermission('cashier', 'staff:view')).toBe(false);
    expect(hasPermission('cashier', 'staff:manage')).toBe(false);
    expect(hasPermission('cashier', 'terminals:register')).toBe(false);
    expect(hasPermission('cashier', 'shop:update')).toBe(false);
    expect(hasPermission('cashier', 'activity:view_all')).toBe(false);
  });

  it('denies null/undefined roles and returns strictly increasing permission counts', () => {
    expect(hasPermission(null, 'pos:operate')).toBe(false);
    expect(hasPermission(undefined, 'products:read')).toBe(false);

    const cashierPerms = getPermissionsForRole('cashier');
    const managerPerms = getPermissionsForRole('manager');
    const ownerPerms = getPermissionsForRole('owner');

    expect(cashierPerms.length).toBeLessThan(managerPerms.length);
    expect(managerPerms.length).toBeLessThan(ownerPerms.length);
  });
});
