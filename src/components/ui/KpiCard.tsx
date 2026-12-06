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
  brand: 'bg-brand border-brand-deep text-highlight hover:border-highlight/50',
  highlight: 'bg-highlight border-highlight-border text-ink hover:border-brand/45',
  accent: 'bg-surface border-line text-ink hover:border-brand/35',
  neutral: 'bg-surface border-line text-ink hover:border-brand/35',
  warn: 'bg-surface border-status-warn-border text-ink hover:border-status-warn/70',
};

const labelToneClasses: Record<KpiTone, string> = {
  brand: 'text-highlight/85',
  highlight: 'text-brand',
  accent: 'text-ink-muted',
  neutral: 'text-ink-muted',
  warn: 'text-status-warn',
};

const valueToneClasses: Record<KpiTone, string> = {
  brand: 'text-highlight',
  highlight: 'text-brand',
  accent: 'text-ink',
  neutral: 'text-ink',
  warn: 'text-ink',
};

const metaToneClasses: Record<KpiTone, string> = {
  brand: 'text-highlight/75',
  highlight: 'text-brand/80',
  accent: 'text-ink-muted',
  neutral: 'text-ink-muted',
  warn: 'text-ink-muted',
};

const iconToneClasses: Record<KpiTone, string> = {
  brand: 'bg-highlight text-brand shadow-[0_2px_8px_rgba(35,16,12,0.2)]',
  highlight: 'bg-brand text-highlight shadow-[0_2px_8px_rgba(69,32,25,0.2)]',
  accent: 'bg-highlight text-brand border border-highlight-border',
  neutral: 'bg-brand-soft text-brand',
  warn: 'bg-status-warn-bg text-status-warn border border-status-warn-border',
};

const dividerToneClasses: Record<KpiTone, string> = {
  brand: 'border-highlight/20',
  highlight: 'border-highlight-border/80',
  accent: 'border-line',
  neutral: 'border-line',
  warn: 'border-status-warn-border/75',
};

const actionToneClasses: Record<KpiTone, string> = {
  brand: 'text-highlight hover:text-white focus-visible:ring-highlight',
  highlight: 'text-brand hover:text-brand-deep focus-visible:ring-brand',
  accent: 'text-brand hover:text-brand-hover focus-visible:ring-brand',
  neutral: 'text-brand hover:text-brand-hover focus-visible:ring-brand',
  warn: 'text-status-warn hover:text-ink focus-visible:ring-brand',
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
          ? 'bg-brand border-highlight ring-2 ring-brand/40 text-highlight'
          : cardToneClasses[tone]
      }`}
    >
      <div className="space-y-3 min-w-0">
        <div className="flex items-start justify-between gap-3 min-w-0">
          <p
            className={`text-[13px] font-semibold leading-snug ${
              selected ? 'text-highlight/90' : labelToneClasses[tone]
            }`}
          >
            {label}
          </p>
          <div
            className={`w-10 h-10 rounded-[10px] flex items-center justify-center shrink-0 transition-transform duration-200 group-hover:scale-105 ${
              selected ? 'bg-highlight text-brand' : iconToneClasses[tone]
            }`}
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
            className={`font-heading text-[26px] sm:text-[30px] font-bold tracking-tight leading-none rf-tabular ${
              selected ? 'text-highlight' : valueToneClasses[tone]
            }`}
          >
            {value}
          </motion.p>
          {meta ? (
            <p
              className={`mt-2 text-[13px] leading-snug ${
                selected ? 'text-highlight/80' : metaToneClasses[tone]
              }`}
            >
              {meta}
            </p>
          ) : null}
        </div>
      </div>

      {actionLabel && onAction ? (
        <div className={`pt-3 border-t ${selected ? 'border-highlight/20' : dividerToneClasses[tone]}`}>
          <button
            type="button"
            onClick={onAction}
            className={`w-full inline-flex items-center justify-between gap-2 text-[13px] font-semibold rounded-[8px] py-1 px-1 -mx-1 transition-colors focus-visible:outline-none focus-visible:ring-2 ${
              selected ? 'text-highlight hover:text-white focus-visible:ring-highlight' : actionToneClasses[tone]
            }`}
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
