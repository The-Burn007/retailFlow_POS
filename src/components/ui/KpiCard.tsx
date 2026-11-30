import type { ReactNode } from 'react';

export type KpiTone = 'brand' | 'highlight' | 'neutral' | 'warn';

interface KpiCardProps {
  label: string;
  value: string;
  meta?: string;
  icon: ReactNode;
  tone?: KpiTone;
}

const iconToneClasses: Record<KpiTone, string> = {
  brand: 'bg-brand-soft text-brand',
  highlight: 'bg-highlight text-highlight-ink',
  neutral: 'bg-surface-subtle text-ink',
  warn: 'bg-status-warn-bg text-status-warn',
};

export function KpiCard({
  label,
  value,
  meta,
  icon,
  tone = 'neutral',
}: KpiCardProps) {
  return (
    <div className="bg-surface border border-line rounded-[12px] rf-card-shadow p-4 sm:p-5 flex items-center gap-4 min-w-0">
      <div
        className={`w-12 h-12 rounded-[10px] flex items-center justify-center shrink-0 ${iconToneClasses[tone]}`}
        aria-hidden="true"
      >
        {icon}
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-xs font-medium text-ink-muted truncate">{label}</p>
        <p className="mt-1 text-xl sm:text-2xl font-semibold text-ink tracking-tight rf-tabular font-mono truncate">
          {value}
        </p>
        {meta ? <p className="mt-0.5 text-xs text-ink-muted truncate">{meta}</p> : null}
      </div>
    </div>
  );
}
