import { motion } from 'motion/react';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import { RF_EASE } from './MotionPrimitives.tsx';

export type NoticeTone = 'success' | 'error' | 'info';

interface ToastNoticeProps {
  tone: NoticeTone;
  message: string;
  onDismiss?: () => void;
}

const toneStyles: Record<NoticeTone, string> = {
  success: 'bg-status-ok-bg border-status-ok-border text-status-ok',
  error: 'bg-status-danger-bg border-status-danger-border text-status-danger',
  info: 'bg-highlight-soft border-highlight-border text-highlight-ink',
};

export function ToastNotice({ tone, message, onDismiss }: ToastNoticeProps) {
  const Icon = tone === 'success' ? CheckCircle2 : tone === 'error' ? AlertCircle : Info;
  return (
    <motion.div
      initial={{ opacity: 0, y: -8, scale: 0.99 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: -6, scale: 0.99 }}
      transition={{ duration: 0.2, ease: RF_EASE }}
      role={tone === 'error' ? 'alert' : 'status'}
      className={`flex items-center justify-between gap-3 px-4 py-3 rounded-[12px] border text-sm rf-card-shadow ${toneStyles[tone]}`}
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
        <p className="text-sm font-medium leading-snug">{message}</p>
      </div>
      {onDismiss ? (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss"
          className="min-w-11 min-h-11 rounded-[10px] flex items-center justify-center hover:bg-black/5 transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
        >
          <X className="w-4 h-4" />
        </button>
      ) : null}
    </motion.div>
  );
}
