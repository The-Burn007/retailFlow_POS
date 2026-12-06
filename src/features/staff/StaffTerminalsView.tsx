import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Activity,
  Check,
  Copy,
  KeyRound,
  Minus,
  Monitor,
  Plus,
  RefreshCw,
  Search,
  Shield,
  ShieldCheck,
  UserCheck,
  UserPlus,
  UserX,
  Users,
} from 'lucide-react';
import { useI18n } from '../../lib/i18n/I18nContext.tsx';
import { useAuth } from '../../lib/auth/AuthContext.tsx';
import { ROLE_PERMISSIONS, type Permission } from '../../shared/permissions.ts';
import { apiClient, type IssuedResetTokenResponse } from '../../lib/api.ts';
import { formatUserError } from '../../lib/errors.ts';
import type {
  ActivityLogRecord,
  StaffMember,
  StaffRole,
  SupportedLocale,
  TerminalRecord,
} from '../../shared/types.ts';
import { Card } from '../../components/ui/Card.tsx';
import { KpiCard } from '../../components/ui/KpiCard.tsx';
import { Button } from '../../components/ui/Button.tsx';
import { SelectField, TextField } from '../../components/ui/Input.tsx';
import { EmptyState } from '../../components/ui/EmptyState.tsx';
import { Modal } from '../../components/ui/Modal.tsx';
import { ToastNotice, type NoticeTone } from '../../components/ui/Toast.tsx';
import { PermissionDeniedState } from '../../components/ui/PermissionDeniedState.tsx';

interface StaffTerminalsViewProps {
  staffList: StaffMember[];
  terminals: TerminalRecord[];
  onRefresh: () => Promise<void>;
  onOpenLoginScreen: () => void;
  onReturnToPos: () => void;
}

type StaffTab = 'team' | 'permissions' | 'activity';

const ALL_PERMISSION_ROWS: Array<{ key: Permission; es: string; en: string }> = [
  { key: 'pos:operate', es: 'Operar Punto de Venta (TPV)', en: 'Operate Point of Sale (POS)' },
  { key: 'sales:create_own', es: 'Registrar ventas propias', en: 'Create own sales' },
  { key: 'shifts:own', es: 'Abrir / cerrar turno propio de caja', en: 'Open / close own cash shift' },
  { key: 'products:read', es: 'Consultar catálogo de productos', en: 'View product catalogue' },
  { key: 'dashboard:view', es: 'Ver panel principal y KPIs', en: 'View dashboard & KPIs' },
  { key: 'products:write', es: 'Crear y editar productos / categorías', en: 'Create & edit products / categories' },
  { key: 'inventory:manage', es: 'Gestionar stock, mermas y recuentos', en: 'Manage stock, damage & counts' },
  { key: 'sales:view', es: 'Consultar historial completo de ventas', en: 'View full store sales history' },
  { key: 'sales:refund', es: 'Autorizar devoluciones totales y parciales', en: 'Authorize full & partial refunds' },
  { key: 'cash:manage', es: 'Gestionar todos los turnos de caja y cajón', en: 'Manage all cash shifts & drawer' },
  { key: 'reports:view', es: 'Ver informes operativos y exportar CSV', en: 'View operational reports & CSV export' },
  { key: 'staff:view', es: 'Consultar equipo y roles', en: 'View staff directory & roles' },
  { key: 'staff:manage', es: 'Crear, cambiar rol y desactivar personal', en: 'Create, update role & deactivate staff' },
  { key: 'terminals:register', es: 'Registrar y configurar terminales', en: 'Register & configure terminals' },
  { key: 'activity:view_all', es: 'Auditar actividad de toda la tienda', en: 'Audit full-shop activity logs' },
  { key: 'shop:update', es: 'Editar perfil de tienda y configuración', en: 'Edit shop profile & settings' },
];

function formatActivityAction(action: string, locale: SupportedLocale): string {
  const map: Record<string, { es: string; en: string }> = {
    'auth.login': { es: 'Inicio de sesión', en: 'Signed in' },
    'auth.logout': { es: 'Cierre de sesión', en: 'Signed out' },
    'auth.password_changed': { es: 'Cambio de contraseña', en: 'Password changed' },
    'auth.password_reset': { es: 'Restablecimiento de contraseña', en: 'Password reset' },
    'staff.created': { es: 'Empleado creado', en: 'Staff member created' },
    'staff.role_updated': { es: 'Rol actualizado', en: 'Role updated' },
    'staff.status_updated': { es: 'Estado de empleado cambiado', en: 'Staff status updated' },
    'staff.reset_issued': { es: 'Código de restablecimiento generado', en: 'Reset code generated' },
    'terminal.created': { es: 'Caja registrada', en: 'Terminal registered' },
    'terminal.status_updated': { es: 'Estado de caja cambiado', en: 'Terminal status updated' },
    'shop.updated': { es: 'Datos de la tienda actualizados', en: 'Shop profile updated' },
    'product.created': { es: 'Producto creado', en: 'Product created' },
    'product.updated': { es: 'Producto actualizado', en: 'Product updated' },
    'product.deleted': { es: 'Producto eliminado', en: 'Product deleted' },
    'sale.completed': { es: 'Venta completada', en: 'Sale completed' },
    'sale.cancelled': { es: 'Venta cancelada', en: 'Sale cancelled' },
    'sale.refunded': { es: 'Devolución registrada', en: 'Refund recorded' },
    'cash_shift.opened': { es: 'Turno de caja abierto', en: 'Cash shift opened' },
    'cash_shift.closed': { es: 'Turno de caja cerrado', en: 'Cash shift closed' },
    'cash_shift.movement': { es: 'Movimiento de caja registrado', en: 'Cash movement recorded' },
    'cash_drawer.opened': { es: 'Cajón portamonedas abierto', en: 'Cash drawer opened' },
    'inventory.movement': { es: 'Movimiento de stock registrado', en: 'Stock movement recorded' },
    'inventory.count': { es: 'Recuento de inventario guardado', en: 'Stock count saved' },
  };
  if (map[action]) return map[action][locale];
  return action.replace(/[._]/g, ' ');
}

function formatActivityTarget(targetType: string, targetId: string, locale: SupportedLocale): string {
  const labels: Record<string, { es: string; en: string }> = {
    staff: { es: 'Empleado', en: 'Staff' },
    staff_user: { es: 'Empleado', en: 'Staff' },
    terminal: { es: 'Caja', en: 'Terminal' },
    shop: { es: 'Tienda', en: 'Shop' },
    product: { es: 'Producto', en: 'Product' },
    category: { es: 'Categoría', en: 'Category' },
    sale: { es: 'Venta', en: 'Sale' },
    refund: { es: 'Devolución', en: 'Refund' },
    cash_shift: { es: 'Turno de caja', en: 'Cash shift' },
    hardware: { es: 'Dispositivo', en: 'Device' },
  };
  const label = labels[targetType]?.[locale] ?? targetType.replace(/_/g, ' ');
  return targetId ? `${label} #${targetId}` : label;
}

export function StaffTerminalsView({
  staffList,
  terminals,
  onRefresh,
  onOpenLoginScreen,
  onReturnToPos,
}: StaffTerminalsViewProps) {
  const { locale, t } = useI18n();
  const { isAuthenticated, staff, can, getToken, handleApiAuthError } = useAuth();

  const [activeTab, setActiveTab] = useState<StaffTab>('team');
  const [notice, setNotice] = useState<{ tone: NoticeTone; message: string } | null>(null);

  // Terminal registration modal
  const [terminalModalOpen, setTerminalModalOpen] = useState(false);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [barcodeInputMode, setBarcodeInputMode] = useState<'keyboard_wedge' | 'manual'>(
    'keyboard_wedge'
  );
  const [receiptPrinterProfile, setReceiptPrinterProfile] = useState<
    'escpos_80mm_unconfigured' | 'browser_print_preview'
  >('escpos_80mm_unconfigured');
  const [savingTerminal, setSavingTerminal] = useState(false);

  // Staff creation modal
  const [staffModalOpen, setStaffModalOpen] = useState(false);
  const [newStaffName, setNewStaffName] = useState('');
  const [newStaffEmail, setNewStaffEmail] = useState('');
  const [newStaffRole, setNewStaffRole] = useState<StaffRole>('cashier');
  const [newStaffLocale, setNewStaffLocale] = useState<SupportedLocale>(locale);
  const [newStaffTempPassword, setNewStaffTempPassword] = useState('');
  const [savingStaff, setSavingStaff] = useState(false);

  // One-time reset token display modal
  const [issuedReset, setIssuedReset] = useState<IssuedResetTokenResponse | null>(null);
  const [copiedReset, setCopiedReset] = useState(false);

  // Activity logs
  const [activityLogs, setActivityLogs] = useState<ActivityLogRecord[]>([]);
  const [activityScope, setActivityScope] = useState<'all' | 'self'>('self');
  const [activitySearch, setActivitySearch] = useState('');
  const [loadingLogs, setLoadingLogs] = useState(false);

  const staffStats = useMemo(() => {
    const active = staffList.filter((m) => m.isActive);
    return {
      activeCount: active.length,
      totalCount: staffList.length,
      owners: active.filter((m) => m.role === 'owner').length,
      managers: active.filter((m) => m.role === 'manager').length,
      cashiers: active.filter((m) => m.role === 'cashier').length,
    };
  }, [staffList]);

  const filteredLogs = useMemo(() => {
    const q = activitySearch.trim().toLowerCase();
    if (!q) return activityLogs;
    return activityLogs.filter(
      (log) =>
        log.actorEmail.toLowerCase().includes(q) ||
        log.action.toLowerCase().includes(q) ||
        log.targetType.toLowerCase().includes(q) ||
        log.targetId.toLowerCase().includes(q)
    );
  }, [activityLogs, activitySearch]);

  const canViewStaff = !isAuthenticated || can('staff:view');
  const canManageStaff = isAuthenticated && can('staff:manage');
  const canRegisterTerminals = isAuthenticated && can('terminals:register');
  const canManageTerminals = isAuthenticated && can('terminals:manage');

  const roleLabels: Record<StaffRole, string> = {
    owner: t.auth.roleOwner,
    manager: t.auth.roleManager,
    cashier: t.auth.roleCashier,
  };

  const loadActivityLogs = useCallback(async () => {
    if (!isAuthenticated) return;
    const token = await getToken();
    if (!token) return;
    setLoadingLogs(true);
    try {
      const res = await apiClient.listActivityLogs(token, 60);
      setActivityLogs(res.items);
      setActivityScope(res.scope);
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setNotice({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: 'No se pudo cargar el registro de actividad.',
            en: 'Could not load the activity log.',
          }),
        });
      }
    } finally {
      setLoadingLogs(false);
    }
  }, [getToken, handleApiAuthError, isAuthenticated, locale]);

  useEffect(() => {
    if (isAuthenticated && activeTab === 'activity') {
      void loadActivityLogs();
    }
  }, [activeTab, isAuthenticated, loadActivityLogs]);

  // Enforce explicit permission-denied UI when signed in as Cashier
  if (isAuthenticated && !canViewStaff) {
    return (
      <PermissionDeniedState
        sectionTitle={t.staff.title}
        currentRole={staff?.role}
        requiredSummary={t.permissionDenied.defaultRequiredSummary}
        onReturnToAllowed={onReturnToPos}
        returnLabel={t.permissionDenied.returnToPos}
      />
    );
  }

  const handleCreateStaff = async (event: FormEvent) => {
    event.preventDefault();
    const token = await getToken();
    if (!token) return;
    setSavingStaff(true);
    setNotice(null);
    try {
      await apiClient.createStaff(token, {
        displayName: newStaffName.trim(),
        email: newStaffEmail.trim(),
        role: newStaffRole,
        preferredLocale: newStaffLocale,
        temporaryPassword: newStaffTempPassword,
      });
      await onRefresh();
      setStaffModalOpen(false);
      setNewStaffName('');
      setNewStaffEmail('');
      setNewStaffRole('cashier');
      setNewStaffTempPassword('');
      setNotice({ tone: 'success', message: t.staff.staffCreated });
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setNotice({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: 'No se pudo crear la cuenta del empleado.',
            en: 'Could not create the staff account.',
          }),
        });
      }
    } finally {
      setSavingStaff(false);
    }
  };

  const handleRoleChange = async (memberId: number, role: StaffRole) => {
    const token = await getToken();
    if (!token) return;
    try {
      await apiClient.updateStaffRole(token, memberId, role);
      await onRefresh();
      setNotice({ tone: 'success', message: t.staff.roleUpdated });
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setNotice({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: 'No se pudo cambiar el rol.',
            en: 'Could not update the role.',
          }),
        });
      }
    }
  };

  const handleToggleStaffStatus = async (member: StaffMember) => {
    const token = await getToken();
    if (!token) return;
    const nextActive = !member.isActive;
    try {
      await apiClient.updateStaffStatus(token, member.id, nextActive);
      await onRefresh();
      setNotice({
        tone: 'success',
        message: nextActive ? t.staff.staffReactivated : t.staff.staffDeactivated,
      });
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setNotice({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: 'No se pudo actualizar el estado del empleado.',
            en: 'Could not update staff status.',
          }),
        });
      }
    }
  };

  const handleIssueResetCode = async (member: StaffMember) => {
    const token = await getToken();
    if (!token) return;
    try {
      const res = await apiClient.issueStaffResetToken(token, member.id);
      setIssuedReset(res);
      setCopiedReset(false);
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setNotice({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: 'No se pudo generar el código de restablecimiento.',
            en: 'Could not generate a reset code.',
          }),
        });
      }
    }
  };

  const handleCopyResetCode = async () => {
    if (!issuedReset) return;
    try {
      await navigator.clipboard.writeText(issuedReset.resetToken);
      setCopiedReset(true);
    } catch {
      // Clipboard API may be blocked in restricted iframes
    }
  };

  const handleCreateTerminal = async (event: FormEvent) => {
    event.preventDefault();
    const token = await getToken();
    if (!token) return;
    setSavingTerminal(true);
    try {
      await apiClient.createTerminal(token, {
        code,
        name,
        barcodeInputMode,
        receiptPrinterProfile,
      });
      await onRefresh();
      setTerminalModalOpen(false);
      setCode('');
      setName('');
      setNotice({ tone: 'success', message: t.staff.terminalSaved });
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setNotice({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: 'No se pudo registrar la caja.',
            en: 'Could not register the terminal.',
          }),
        });
      }
    } finally {
      setSavingTerminal(false);
    }
  };

  const handleToggleTerminal = async (terminal: TerminalRecord) => {
    const token = await getToken();
    if (!token) return;
    const nextStatus = terminal.status === 'active' ? 'inactive' : 'active';
    try {
      await apiClient.updateTerminalStatus(token, terminal.id, nextStatus);
      await onRefresh();
    } catch (error) {
      if (!handleApiAuthError(error)) {
        setNotice({
          tone: 'error',
          message: formatUserError(error, locale, {
            es: 'No se pudo actualizar la caja.',
            en: 'Could not update the terminal.',
          }),
        });
      }
    }
  };

  const formatTimestamp = (iso: string) => {
    try {
      return new Intl.DateTimeFormat(locale === 'es' ? 'es-ES' : 'en-GB', {
        dateStyle: 'short',
        timeStyle: 'medium',
      }).format(new Date(iso));
    } catch {
      return iso;
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-[26px] font-bold text-brand tracking-tight leading-tight">
            {t.staff.title}
          </h1>
          <p className="mt-1 text-sm text-ink-muted">{t.staff.subtitle}</p>
        </div>

        <div
          role="tablist"
          aria-label={t.staff.title}
          className="inline-flex items-center p-1 rounded-[10px] bg-surface border border-line rf-card-shadow"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'team'}
            onClick={() => setActiveTab('team')}
            className={`min-h-10 px-3.5 rounded-[8px] text-xs font-semibold inline-flex items-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
              activeTab === 'team'
                ? 'bg-brand text-highlight font-bold rf-brand-shadow'
                : 'text-ink-muted hover:text-brand hover:bg-highlight-soft'
            }`}
          >
            <Users className="w-4 h-4" aria-hidden="true" />
            <span>{t.staff.tabTeamTerminals}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'permissions'}
            onClick={() => setActiveTab('permissions')}
            className={`min-h-10 px-3.5 rounded-[8px] text-xs font-semibold inline-flex items-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
              activeTab === 'permissions'
                ? 'bg-brand text-highlight font-bold rf-brand-shadow'
                : 'text-ink-muted hover:text-brand hover:bg-highlight-soft'
            }`}
          >
            <Shield className="w-4 h-4" aria-hidden="true" />
            <span>{t.staff.tabPermissions}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'activity'}
            onClick={() => setActiveTab('activity')}
            className={`min-h-10 px-3.5 rounded-[8px] text-xs font-semibold inline-flex items-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
              activeTab === 'activity'
                ? 'bg-brand text-highlight font-bold rf-brand-shadow'
                : 'text-ink-muted hover:text-brand hover:bg-highlight-soft'
            }`}
          >
            <Activity className="w-4 h-4" aria-hidden="true" />
            <span>{t.staff.tabActivityLogs}</span>
          </button>
        </div>
      </div>

      {/* Staff Overview KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard
          label={t.staff.kpiActiveStaff}
          value={`${staffStats.activeCount} / ${staffStats.totalCount}`}
          icon={<Users className="w-5 h-5" />}
          tone="brand"
        />
        <KpiCard
          label={t.staff.kpiOwners}
          value={String(staffStats.owners)}
          icon={<ShieldCheck className="w-5 h-5" />}
          tone="accent"
        />
        <KpiCard
          label={t.staff.kpiManagers}
          value={String(staffStats.managers)}
          icon={<UserCheck className="w-5 h-5" />}
          tone="highlight"
        />
        <KpiCard
          label={t.staff.kpiCashiers}
          value={String(staffStats.cashiers)}
          icon={<Monitor className="w-5 h-5" />}
          tone="neutral"
        />
      </div>

      {notice ? (
        <ToastNotice
          tone={notice.tone}
          message={notice.message}
          onDismiss={() => setNotice(null)}
        />
      ) : null}

      {isAuthenticated && !canManageStaff ? (
        <div className="rounded-[12px] bg-highlight-soft border border-highlight-border px-4 py-3 text-xs text-highlight-ink">
          {t.staff.managerReadOnlyNote}
        </div>
      ) : null}

      {activeTab === 'team' ? (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* Staff Directory */}
          <div className="xl:col-span-7">
            <Card
              title={t.staff.staffSectionTitle}
              subtitle={t.staff.staffLimitNote}
              action={
                canManageStaff ? (
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => setStaffModalOpen(true)}
                    icon={<UserPlus className="w-4 h-4" />}
                  >
                    {t.staff.addStaff}
                  </Button>
                ) : null
              }
            >
              {!isAuthenticated ? (
                <EmptyState
                  icon={<Users className="w-5 h-5" />}
                  title={t.staff.staffEmptyTitle}
                  description={t.staff.staffEmptyBody}
                  action={
                    <Button variant="primary" onClick={onOpenLoginScreen}>
                      {t.topbar.signIn}
                    </Button>
                  }
                />
              ) : (
                <div className="divide-y divide-line">
                  {staffList.map((member) => {
                    const isSelf = member.id === staff?.id;
                    return (
                      <div
                        key={member.id}
                        className="py-4 first:pt-0 last:pb-0 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="text-sm font-semibold text-ink truncate">
                              {member.displayName}
                            </p>
                            {isSelf ? (
                              <span className="text-[11px] font-semibold text-brand">
                                ({t.staff.youTag})
                              </span>
                            ) : null}
                            <span
                              className={`text-[11px] font-semibold ${
                                member.isActive ? 'text-status-ok' : 'text-status-danger'
                              }`}
                            >
                              · {member.isActive ? t.staff.accountActive : t.staff.accountInactive}
                            </span>
                          </div>
                          <p className="text-xs text-ink-muted truncate">
                            {member.email} · {roleLabels[member.role]}
                            {member.mustChangePassword ? ` · ${t.staff.mustChangeTag}` : ''}
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          {canManageStaff && !isSelf ? (
                            <>
                              <select
                                aria-label={`Role for ${member.displayName}`}
                                value={member.role}
                                onChange={(e) =>
                                  void handleRoleChange(member.id, e.target.value as StaffRole)
                                }
                                className="min-h-11 rounded-[10px] border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                              >
                                <option value="owner">{t.auth.roleOwner}</option>
                                <option value="manager">{t.auth.roleManager}</option>
                                <option value="cashier">{t.auth.roleCashier}</option>
                              </select>

                              {member.isActive ? (
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  onClick={() => void handleIssueResetCode(member)}
                                  icon={<KeyRound className="w-3.5 h-3.5" />}
                                >
                                  {t.staff.issueResetCode}
                                </Button>
                              ) : null}

                              <Button
                                variant={member.isActive ? 'ghost' : 'secondary'}
                                size="sm"
                                onClick={() => void handleToggleStaffStatus(member)}
                                icon={
                                  member.isActive ? (
                                    <UserX className="w-3.5 h-3.5 text-status-danger" />
                                  ) : (
                                    <UserCheck className="w-3.5 h-3.5 text-status-ok" />
                                  )
                                }
                              >
                                {member.isActive
                                  ? t.staff.deactivateStaff
                                  : t.staff.reactivateStaff}
                              </Button>
                            </>
                          ) : (
                            <span className="text-xs font-medium text-ink-muted">
                              {roleLabels[member.role]}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </Card>
          </div>

          {/* Checkout Terminals */}
          <div className="xl:col-span-5">
            <Card
              title={t.staff.terminalsSectionTitle}
              action={
                canRegisterTerminals ? (
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => setTerminalModalOpen(true)}
                    icon={<Plus className="w-4 h-4" />}
                  >
                    {t.staff.addTerminal}
                  </Button>
                ) : null
              }
            >
              {!isAuthenticated ? (
                <EmptyState
                  icon={<Monitor className="w-5 h-5" />}
                  title={t.staff.staffEmptyTitle}
                  description={t.staff.staffEmptyBody}
                />
              ) : (
                <div className="divide-y divide-line">
                  {terminals.map((term) => (
                    <div
                      key={term.id}
                      className="py-3.5 first:pt-0 last:pb-0 flex flex-wrap items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-ink">
                          {term.name}{' '}
                          <span className="font-mono text-xs font-normal text-ink-muted">
                            · {term.code}
                          </span>
                        </p>
                        <p className="text-xs text-ink-muted mt-0.5">
                          <span
                            className={
                              term.status === 'active' ? 'text-status-ok font-medium' : 'text-ink-muted'
                            }
                          >
                            {term.status === 'active'
                              ? t.staff.statusActive
                              : t.staff.statusInactive}
                          </span>{' '}
                          ·{' '}
                          {term.barcodeInputMode === 'keyboard_wedge'
                            ? t.staff.modeKeyboardWedge
                            : t.staff.modeManual}
                        </p>
                      </div>
                      {canManageTerminals ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => void handleToggleTerminal(term)}
                        >
                          {t.staff.toggleStatus}
                        </Button>
                      ) : null}
                    </div>
                  ))}
                </div>
              )}
            </Card>
          </div>
        </div>
      ) : activeTab === 'permissions' ? (
        <Card title={t.staff.permissionsTitle} subtitle={t.staff.permissionsSubtitle}>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-line bg-surface-subtle text-xs text-ink-muted">
                  <th className="py-2.5 px-3 font-semibold">{t.staff.permissionsColCapability}</th>
                  <th className="py-2.5 px-4 font-semibold text-center">{t.auth.roleOwner}</th>
                  <th className="py-2.5 px-4 font-semibold text-center">{t.auth.roleManager}</th>
                  <th className="py-2.5 px-4 font-semibold text-center">{t.auth.roleCashier}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {ALL_PERMISSION_ROWS.map((row) => {
                  const roles: StaffRole[] = ['owner', 'manager', 'cashier'];
                  return (
                    <tr key={row.key} className="hover:bg-surface-subtle/60">
                      <td className="py-2.5 pr-4">
                        <p className="text-sm font-medium text-ink">
                          {locale === 'es' ? row.es : row.en}
                        </p>
                      </td>
                      {roles.map((r) => {
                        const granted = ROLE_PERMISSIONS[r].has(row.key);
                        return (
                          <td key={r} className="py-2.5 px-4 text-center">
                            {granted ? (
                              <span
                                className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-status-ok/10 text-status-ok"
                                aria-label="Allowed"
                              >
                                <Check className="w-3.5 h-3.5" />
                              </span>
                            ) : (
                              <span
                                className="inline-flex items-center justify-center w-6 h-6 text-ink-muted/40"
                                aria-label="Not allowed"
                              >
                                <Minus className="w-3.5 h-3.5" />
                              </span>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      ) : (
        /* Audited User Activity Logs Tab */
        <Card
          title={t.staff.activityTitle}
          subtitle={
            activityScope === 'all' ? t.staff.activityScopeAll : t.staff.activityScopeSelf
          }
          action={
            isAuthenticated ? (
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search
                    className="w-3.5 h-3.5 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    value={activitySearch}
                    onChange={(e) => setActivitySearch(e.target.value)}
                    placeholder={t.staff.activitySearchPlaceholder}
                    aria-label={t.staff.activitySearchPlaceholder}
                    className="min-h-9 pl-8 pr-3 py-1 rounded-[10px] border border-line bg-surface text-xs text-ink placeholder:text-ink-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                  />
                </div>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={loadingLogs}
                  onClick={() => void loadActivityLogs()}
                  icon={<RefreshCw className={`w-4 h-4 ${loadingLogs ? 'animate-spin' : ''}`} />}
                >
                  {t.staff.activityRefresh}
                </Button>
              </div>
            ) : null
          }
        >
          {!isAuthenticated ? (
            <EmptyState
              icon={<Activity className="w-5 h-5" />}
              title={t.staff.staffEmptyTitle}
              description={t.staff.staffEmptyBody}
              action={
                <Button variant="primary" onClick={onOpenLoginScreen}>
                  {t.topbar.signIn}
                </Button>
              }
            />
          ) : filteredLogs.length === 0 ? (
            <EmptyState
              icon={<Activity className="w-5 h-5" />}
              title={t.staff.activityEmptyTitle}
              description={t.staff.activityEmptyBody}
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-line-strong bg-surface-subtle text-xs text-brand">
                    <th className="py-2.5 px-3 font-bold">{t.staff.activityColTime}</th>
                    <th className="py-2.5 px-3 font-bold">{t.staff.activityColActor}</th>
                    <th className="py-2.5 px-3 font-bold">{t.staff.activityColAction}</th>
                    <th className="py-2.5 px-3 font-bold">{t.staff.activityColTarget}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {filteredLogs.map((log) => (
                    <tr key={log.id} className="hover:bg-surface-subtle/60">
                      <td className="py-3 pr-4 font-mono text-xs text-ink-muted whitespace-nowrap rf-tabular">
                        {formatTimestamp(log.createdAt)}
                      </td>
                      <td className="py-3 pr-4 text-xs text-ink whitespace-nowrap">
                        <span className="font-medium">{log.actorEmail || '—'}</span>
                        {log.actorRole ? (
                          <span className="text-ink-muted">
                            {' '}
                            · {roleLabels[log.actorRole as StaffRole] ?? log.actorRole}
                          </span>
                        ) : null}
                      </td>
                      <td className="py-3 pr-4 text-xs font-medium text-ink whitespace-nowrap">
                        {formatActivityAction(log.action, locale)}
                      </td>
                      <td className="py-3 text-xs text-ink-muted whitespace-nowrap">
                        {formatActivityTarget(log.targetType, log.targetId, locale)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {/* Add Staff Modal */}
      <Modal
        open={staffModalOpen}
        title={t.staff.addStaff}
        onClose={() => setStaffModalOpen(false)}
        closeLabel={t.staff.cancel}
      >
        <form onSubmit={(e) => void handleCreateStaff(e)} className="space-y-4">
          <TextField
            id="rf-staff-name"
            label={t.staff.staffNameLabel}
            value={newStaffName}
            onChange={(e) => setNewStaffName(e.target.value)}
            required
          />
          <TextField
            id="rf-staff-email"
            label={t.staff.staffEmailLabel}
            type="email"
            value={newStaffEmail}
            onChange={(e) => setNewStaffEmail(e.target.value)}
            required
          />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <SelectField
              id="rf-staff-role"
              label={t.staff.staffRoleLabel}
              value={newStaffRole}
              onChange={(e) => setNewStaffRole(e.target.value as StaffRole)}
              options={[
                { value: 'cashier', label: t.auth.roleCashier },
                { value: 'manager', label: t.auth.roleManager },
                { value: 'owner', label: t.auth.roleOwner },
              ]}
            />
            <SelectField
              id="rf-staff-locale"
              label={t.staff.staffLocaleLabel}
              value={newStaffLocale}
              onChange={(e) => setNewStaffLocale(e.target.value as SupportedLocale)}
              options={[
                { value: 'es', label: t.settings.localeSpanish },
                { value: 'en', label: t.settings.localeEnglish },
              ]}
            />
          </div>
          <TextField
            id="rf-staff-temp-password"
            label={t.staff.staffTempPasswordLabel}
            type="password"
            value={newStaffTempPassword}
            onChange={(e) => setNewStaffTempPassword(e.target.value)}
            hint={t.login.passwordHint}
            autoComplete="new-password"
            required
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setStaffModalOpen(false)}>
              {t.staff.cancel}
            </Button>
            <Button type="submit" variant="primary" disabled={savingStaff}>
              {t.staff.saveStaff}
            </Button>
          </div>
        </form>
      </Modal>

      {/* One-Time Password Reset Code Modal */}
      <Modal
        open={Boolean(issuedReset)}
        title={t.staff.resetCodeModalTitle}
        onClose={() => setIssuedReset(null)}
        closeLabel={t.designSystem.close}
      >
        {issuedReset ? (
          <div className="space-y-4">
            <p className="text-sm text-ink-muted leading-relaxed">
              {t.staff.resetCodeModalWarning}
            </p>
            <div className="rounded-[12px] bg-highlight border border-highlight-border p-4 space-y-2">
              <p className="text-xs text-highlight-ink font-medium">{issuedReset.email}</p>
              <p className="font-mono text-base font-semibold text-ink break-all select-all">
                {issuedReset.resetToken}
              </p>
              <p className="text-xs text-highlight-ink rf-tabular">
                {t.staff.resetCodeExpiresLabel}: {formatTimestamp(issuedReset.expiresAt)}
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <Button
                variant="secondary"
                onClick={() => void handleCopyResetCode()}
                icon={copiedReset ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
              >
                {copiedReset ? t.staff.codeCopied : t.staff.copyCode}
              </Button>
              <Button variant="primary" onClick={() => setIssuedReset(null)}>
                {t.designSystem.close}
              </Button>
            </div>
          </div>
        ) : null}
      </Modal>

      {/* Register Terminal Modal */}
      <Modal
        open={terminalModalOpen}
        title={t.staff.addTerminal}
        onClose={() => setTerminalModalOpen(false)}
        closeLabel={t.staff.cancel}
      >
        <form onSubmit={(e) => void handleCreateTerminal(e)} className="space-y-4">
          <TextField
            id="rf-terminal-code"
            label={t.staff.terminalCode}
            placeholder="TERM-02"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            required
          />
          <TextField
            id="rf-terminal-name"
            label={t.staff.terminalName}
            placeholder={locale === 'es' ? 'Caja 02' : 'Checkout 02'}
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
          />
          <SelectField
            id="rf-terminal-barcode"
            label={t.staff.barcodeMode}
            value={barcodeInputMode}
            onChange={(e) =>
              setBarcodeInputMode(e.target.value as 'keyboard_wedge' | 'manual')
            }
            options={[
              { value: 'keyboard_wedge', label: t.staff.modeKeyboardWedge },
              { value: 'manual', label: t.staff.modeManual },
            ]}
          />
          <SelectField
            id="rf-terminal-printer"
            label={t.staff.printerProfile}
            value={receiptPrinterProfile}
            onChange={(e) =>
              setReceiptPrinterProfile(
                e.target.value as 'escpos_80mm_unconfigured' | 'browser_print_preview'
              )
            }
            options={[
              { value: 'escpos_80mm_unconfigured', label: t.staff.printerEscPos },
              { value: 'browser_print_preview', label: t.staff.printerBrowser },
            ]}
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setTerminalModalOpen(false)}>
              {t.staff.cancel}
            </Button>
            <Button type="submit" variant="primary" disabled={savingTerminal}>
              {t.staff.saveTerminal}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
