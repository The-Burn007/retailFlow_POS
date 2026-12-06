import type { ReactNode } from 'react';

interface CardProps {
  title?: string;
  subtitle?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  padded?: boolean;
  tone?: 'default' | 'butter' | 'brand';
  headerTone?: 'default' | 'brand' | 'butter';
}

export function Card({
  title,
  subtitle,
  action,
  children,
  className = '',
  padded = true,
  tone = 'default',
  headerTone = 'default',
}: CardProps) {
  const surfaceClass =
    tone === 'brand'
      ? 'bg-brand text-highlight border border-brand-deep'
      : tone === 'butter'
        ? 'bg-highlight-soft text-ink border border-highlight-border'
        : 'bg-surface text-ink border border-line';

  const isBrandCard = tone === 'brand';
  const isBrandHeader = headerTone === 'brand' && !isBrandCard;
  const isButterHeader = headerTone === 'butter' && !isBrandCard;

  return (
    <section
      className={`${surfaceClass} rounded-[14px] rf-card-shadow transition-shadow duration-200 overflow-hidden ${
        padded && !isBrandHeader && !isButterHeader ? 'p-5 sm:p-6' : ''
      } ${className}`}
    >
      {(title || action) && (
        <div
          className={`flex flex-wrap items-start justify-between gap-4 ${
            isBrandHeader
              ? 'px-5 py-4 sm:px-6 bg-brand text-highlight border-b border-brand-deep'
              : isButterHeader
                ? 'px-5 py-4 sm:px-6 bg-highlight-soft text-ink border-b border-highlight-border/80'
                : padded
                  ? 'mb-5 pb-3.5 border-b border-line'
                  : 'px-5 pt-5 pb-4 sm:px-6 sm:pt-6 border-b border-line'
          }`}
        >
          <div className="min-w-0">
            {title && (
              <h2
                className={`text-[17px] sm:text-lg font-bold tracking-tight leading-snug ${
                  isBrandCard || isBrandHeader
                    ? 'text-highlight'
                    : isButterHeader || tone === 'butter'
                      ? 'text-brand'
                      : 'text-ink'
                }`}
              >
                {title}
              </h2>
            )}
            {subtitle && (
              <p
                className={`mt-1 text-[13px] leading-relaxed ${
                  isBrandCard || isBrandHeader ? 'text-highlight/80' : 'text-ink-muted'
                }`}
              >
                {subtitle}
              </p>
            )}
          </div>
          {action ? <div className="shrink-0">{action}</div> : null}
        </div>
      )}
      <div className={padded && (isBrandHeader || isButterHeader) ? 'p-5 sm:p-6' : ''}>
        {children}
      </div>
    </section>
  );
}
