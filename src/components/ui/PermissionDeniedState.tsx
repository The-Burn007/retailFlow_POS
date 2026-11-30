import { ArrowLeft, ShieldAlert } from 'lucide-react';
import { useI18n } from '../../lib/i18n/I18nContext.tsx';
import type { StaffRole } from '../../shared/types.ts';
import { Button } from './Button.tsx';

interface PermissionDeniedStateProps {
  sectionTitle: string;
  currentRole?: StaffRole | null;
  requiredSummary?: string;
  onReturnToAllowed?: () => void;
  returnLabel?: string;
}

export function PermissionDeniedState({
  sectionTitle,
  currentRole,
  requiredSummary,
  onReturnToAllowed,
  returnLabel,
}: PermissionDeniedStateProps) {
  const { t } = useI18n();

  const roleLabels: Record<StaffRole, string> = {
    owner: t.auth.roleOwner,
    manager: t.auth.roleManager,
    cashier: t.auth.roleCashier,
  };

  return (
    <section
      role="alert"
      aria-labelledby="rf-permission-denied-heading"
      className="bg-surface border border-line rounded-[14px] rf-card-shadow p-6 sm:p-10 max-w-2xl mx-auto my-4"
    >
      <div className="flex flex-col sm:flex-row items-start gap-4">
        <div className="w-12 h-12 rounded-[12px] bg-highlight border border-highlight-border flex items-center justify-center text-highlight-ink shrink-0">
          <ShieldAlert className="w-6 h-6" aria-hidden="true" />
        </div>

        <div className="space-y-3 flex-1 min-w-0">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-brand">
              {t.permissionDenied.codeLabel}
            </p>
            <h1
              id="rf-permission-denied-heading"
              className="mt-1 font-heading text-xl font-semibold text-ink tracking-tight"
            >
              {t.permissionDenied.title}
            </h1>
          </div>

          <p className="text-sm text-ink-muted leading-relaxed">
            {t.permissionDenied.description} ({sectionTitle}).
          </p>

          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1 text-xs">
            {currentRole ? (
              <div className="rounded-[10px] bg-surface-subtle border border-line px-3.5 py-2.5">
                <dt className="text-ink-muted">{t.permissionDenied.currentRoleLabel}</dt>
                <dd className="mt-0.5 font-semibold text-ink">{roleLabels[currentRole]}</dd>
              </div>
            ) : null}
            <div className="rounded-[10px] bg-surface-subtle border border-line px-3.5 py-2.5">
              <dt className="text-ink-muted">{t.permissionDenied.requiredAccessLabel}</dt>
              <dd className="mt-0.5 font-semibold text-ink">
                {requiredSummary ?? t.permissionDenied.defaultRequiredSummary}
              </dd>
            </div>
          </dl>

          <p className="text-xs text-ink-muted">{t.permissionDenied.backendNote}</p>

          {onReturnToAllowed ? (
            <div className="pt-2">
              <Button
                variant="primary"
                size="md"
                onClick={onReturnToAllowed}
                icon={<ArrowLeft className="w-4 h-4" />}
              >
                {returnLabel ?? t.permissionDenied.returnToPos}
              </Button>
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
