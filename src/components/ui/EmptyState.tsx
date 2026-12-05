import type { ReactNode } from 'react';

interface EmptyStateProps {
  icon: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
}

export function EmptyState({ icon, title, description, action }: EmptyStateProps) {
  return (
    <div className="flex flex-col items-center justify-center text-center py-10 px-6 rounded-[12px] bg-surface-subtle/80 border border-ink/[0.06]">
      <div
        className="w-11 h-11 rounded-[12px] bg-accent-soft text-accent-ink flex items-center justify-center mb-3.5"
        aria-hidden="true"
      >
        {icon}
      </div>
      <h3 className="text-[15px] font-semibold text-ink">{title}</h3>
      <p className="mt-1.5 text-[13px] text-ink-muted max-w-md leading-relaxed">{description}</p>
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}
