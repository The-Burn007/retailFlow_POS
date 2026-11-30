import type { ReactNode } from 'react';

interface CardProps {
  title?: string;
  subtitle?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  padded?: boolean;
}

export function Card({
  title,
  subtitle,
  action,
  children,
  className = '',
  padded = true,
}: CardProps) {
  return (
    <section
      className={`bg-surface border border-line rounded-[14px] rf-card-shadow ${
        padded ? 'p-5 sm:p-6' : ''
      } ${className}`}
    >
      {(title || action) && (
        <div
          className={`flex flex-wrap items-start justify-between gap-4 ${
            padded ? 'mb-5' : 'px-5 pt-5 pb-4 sm:px-6 sm:pt-6 border-b border-line'
          }`}
        >
          <div className="min-w-0">
            {title && (
              <h2 className="text-base font-semibold text-ink tracking-tight">{title}</h2>
            )}
            {subtitle && (
              <p className="mt-0.5 text-xs text-ink-muted leading-relaxed">{subtitle}</p>
            )}
          </div>
          {action ? <div className="shrink-0">{action}</div> : null}
        </div>
      )}
      {children}
    </section>
  );
}
