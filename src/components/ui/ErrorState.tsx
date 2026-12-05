import { AlertTriangle, RefreshCw } from 'lucide-react';
import { Button } from './Button.tsx';

interface ErrorStateProps {
  title: string;
  message: string;
  retryLabel?: string;
  onRetry?: () => void;
}

export function ErrorState({ title, message, retryLabel, onRetry }: ErrorStateProps) {
  return (
    <div
      role="alert"
      className="rounded-[12px] bg-status-danger-bg border border-status-danger-border p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
    >
      <div className="flex items-start gap-3 min-w-0">
        <AlertTriangle
          className="w-5 h-5 text-status-danger shrink-0 mt-0.5"
          aria-hidden="true"
        />
        <div className="min-w-0">
          <p className="text-sm font-semibold text-status-danger">{title}</p>
          <p className="mt-0.5 text-xs text-status-danger/90 leading-relaxed">{message}</p>
        </div>
      </div>
      {onRetry && retryLabel ? (
        <Button
          variant="secondary"
          size="sm"
          onClick={onRetry}
          icon={<RefreshCw className="w-4 h-4" />}
        >
          {retryLabel}
        </Button>
      ) : null}
    </div>
  );
}
