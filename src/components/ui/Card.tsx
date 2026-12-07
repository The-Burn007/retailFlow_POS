import type { ReactNode } from 'react';

interface CardProps {
  title?: string;
  subtitle?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  padded?: boolean;
  tone?: 'default' | 'butter';
}

export function Card({
  title,
  subtitle,
  action,
  children,
  className = '',
  padded = true,
  tone = 'default',
}: CardProps) {
  const surfaceClass =
    tone === 'butter'
      ? 'bg-highlight-soft border border-highlight-border/90'
      : 'bg-surface border border-line/90';

  return (
    <section
      className={`${surfaceClass} rounded-[14px] rf-card-shadow transition-shadow duration-200 ${
        padded ? 'p-5 sm:p-6' : ''
      } ${className}`}
    >
      {(title || action) && (
        <div
          className={`flex flex-wrap items-start justify-between gap-4 ${
            padded ? 'mb-5' : 'px-5 pt-5 pb-4 sm:px-6 sm:pt-6 border-b border-line/80'
          }`}
        >
          <div className="min-w-0">
            {title && (
              <h2 className="text-[17px] sm:text-lg font-semibold text-ink tracking-tight leading-snug">
                {title}
              </h2>
            )}
            {subtitle && (
              <p className="mt-1 text-[13px] text-ink-muted leading-relaxed">{subtitle}</p>
            )}
          </div>
          {action ? <div className="shrink-0">{action}</div> : null}
        </div>
      )}
      {children}
    </section>
  );
}
