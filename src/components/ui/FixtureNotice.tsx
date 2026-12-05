import { motion } from 'motion/react';
import { Info } from 'lucide-react';
import type { ReactNode } from 'react';
import { RF_EASE } from './MotionPrimitives.tsx';

interface FixtureNoticeProps {
  label: string;
  description: string;
  action?: ReactNode;
}

export function FixtureNotice({ label, description, action }: FixtureNoticeProps) {
  return (
    <motion.div
      initial={{ opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.22, ease: RF_EASE }}
      role="note"
      className="rounded-[12px] bg-highlight-soft border border-highlight-border px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 rf-card-shadow"
    >
      <div className="flex items-center gap-3 min-w-0 flex-1">
        <span
          className="w-7 h-7 rounded-[8px] bg-highlight text-brand border border-highlight-border flex items-center justify-center shrink-0"
          aria-hidden="true"
        >
          <Info className="w-3.5 h-3.5" />
        </span>
        <p className="text-[13px] text-highlight-ink/90 leading-relaxed">
          <strong className="font-semibold text-brand">{label}:</strong> {description}
        </p>
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </motion.div>
  );
}
