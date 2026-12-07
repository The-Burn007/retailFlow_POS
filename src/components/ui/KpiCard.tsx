import type { ReactNode } from 'react';
import { motion } from 'motion/react';
import { ArrowRight } from 'lucide-react';
import { RF_EASE } from './MotionPrimitives.tsx';

export type KpiTone = 'brand' | 'accent' | 'highlight' | 'neutral' | 'warn';

interface KpiCardProps {
  label: string;
  value: string;
  meta?: string;
  icon: ReactNode;
  tone?: KpiTone;
  actionLabel?: string;
  onAction?: () => void;
  selected?: boolean;
}

const cardToneClasses: Record<KpiTone, string> = {
  brand: 'bg-surface border-brand/20 hover:border-brand/40',
  accent: 'bg-surface border-line/90 hover:border-brand/30',
  highlight: 'bg-highlight-soft/85 border-highlight-border hover:border-brand/35',
  neutral: 'bg-surface border-line/90 hover:border-line-strong',
  warn: 'bg-surface border-status-warn-border/90 hover:border-status-warn/45',
};

const labelToneClasses: Record<KpiTone, string> = {
  brand: 'text-brand',
  accent: 'text-ink-muted',
  highlight: 'text-brand',
  neutral: 'text-ink-muted',
  warn: 'text-status-warn',
};

const iconToneClasses: Record<KpiTone, string> = {
  brand: 'bg-brand text-highlight shadow-[0_2px_8px_rgba(107,53,42,0.22)]',
  accent: 'bg-highlight text-brand border border-highlight-border/70',
  highlight: 'bg-highlight text-brand border border-highlight-border',
  neutral: 'bg-surface-subtle text-brand border border-line',
  warn: 'bg-status-warn-bg text-status-warn border border-status-warn-border',
};

const actionToneClasses: Record<KpiTone, string> = {
  brand: 'text-brand hover:text-brand-hover',
  accent: 'text-brand hover:text-brand-hover',
  highlight: 'text-brand hover:text-brand-deep',
  neutral: 'text-ink-muted hover:text-brand',
  warn: 'text-status-warn hover:text-ink',
};

export function KpiCard({
  label,
  value,
  meta,
  icon,
  tone = 'neutral',
  actionLabel,
  onAction,
  selected = false,
}: KpiCardProps) {
  return (
    <motion.div
      whileHover={{ y: -2 }}
      transition={{ duration: 0.18, ease: RF_EASE }}
      className={`group rounded-[14px] border rf-card-shadow hover:rf-card-shadow-hover p-5 flex flex-col justify-between gap-4 min-w-0 transition-colors duration-180 ${
        selected
          ? 'bg-highlight/55 border-brand ring-1 ring-brand/20'
          : cardToneClasses[tone]
      }`}
    >
      <div className="space-y-3 min-w-0">
        <div className="flex items-start justify-between gap-3 min-w-0">
          <p className={`text-[13px] font-semibold leading-snug ${labelToneClasses[tone]}`}>
            {label}
          </p>
          <div
            className={`w-10 h-10 rounded-[10px] flex items-center justify-center shrink-0 transition-transform duration-200 group-hover:scale-105 ${iconToneClasses[tone]}`}
            aria-hidden="true"
          >
            {icon}
          </div>
        </div>

        <div className="min-w-0">
          <motion.p
            key={value}
            initial={{ opacity: 0.65, y: 3 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.22, ease: RF_EASE }}
            className="font-heading text-[26px] sm:text-[30px] font-bold text-ink tracking-tight leading-none rf-tabular"
          >
            {value}
          </motion.p>
          {meta ? (
            <p className="mt-2 text-[13px] text-ink-muted leading-snug">{meta}</p>
          ) : null}
        </div>
      </div>

      {actionLabel && onAction ? (
        <div className="pt-3 border-t border-line/70">
          <button
            type="button"
            onClick={onAction}
            className={`w-full inline-flex items-center justify-between gap-2 text-[13px] font-semibold rounded-[8px] py-1 px-1 -mx-1 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${actionToneClasses[tone]}`}
          >
            <span>{actionLabel}</span>
            <ArrowRight
              className="w-4 h-4 shrink-0 transition-transform duration-150 group-hover:translate-x-0.5"
              aria-hidden="true"
            />
          </button>
        </div>
      ) : null}
    </motion.div>
  );
}
