import { FlaskConical } from 'lucide-react';
import type { ReactNode } from 'react';

interface FixtureNoticeProps {
  label: string;
  description: string;
  action?: ReactNode;
}

export function FixtureNotice({ label, description, action }: FixtureNoticeProps) {
  return (
    <div
      role="note"
      className="rounded-[12px] bg-highlight border border-highlight-border px-4 py-3 flex flex-wrap items-center justify-between gap-3"
    >
      <div className="flex items-start gap-2.5 min-w-0 flex-1">
        <FlaskConical
          className="w-4 h-4 text-highlight-ink shrink-0 mt-0.5"
          aria-hidden="true"
        />
        <p className="text-xs text-highlight-ink leading-relaxed">
          <strong className="font-semibold">{label}:</strong> {description}
        </p>
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}
