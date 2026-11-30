import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';

export type NoticeTone = 'success' | 'error' | 'info';

interface ToastNoticeProps {
  tone: NoticeTone;
  message: string;
  onDismiss?: () => void;
}

const toneStyles: Record<NoticeTone, string> = {
  success: 'bg-status-ok-bg border-[#bbf7d0] text-status-ok',
  error: 'bg-status-danger-bg border-[#fecaca] text-status-danger',
  info: 'bg-highlight border-[#f2d675] text-highlight-ink',
};

export function ToastNotice({ tone, message, onDismiss }: ToastNoticeProps) {
  const Icon = tone === 'success' ? CheckCircle2 : tone === 'error' ? AlertCircle : Info;
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={`flex items-center justify-between gap-3 px-4 py-3 rounded-[12px] border text-sm ${toneStyles[tone]}`}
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
    </div>
  );
}
