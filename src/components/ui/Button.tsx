import type { ButtonHTMLAttributes, ReactNode } from 'react';

export type ButtonVariant = 'primary' | 'secondary' | 'highlight' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: ReactNode;
}

const variantClasses: Record<ButtonVariant, string> = {
  primary:
    'bg-brand text-white hover:bg-brand-hover border border-transparent focus-visible:ring-brand',
  secondary:
    'bg-surface text-ink border border-line hover:bg-surface-subtle hover:border-line-strong focus-visible:ring-brand',
  highlight:
    'bg-highlight text-highlight-ink border border-highlight-border hover:bg-[#fcecb8] focus-visible:ring-brand',
  ghost:
    'bg-transparent text-ink-muted hover:text-ink hover:bg-surface-subtle border border-transparent focus-visible:ring-brand',
  danger:
    'bg-status-danger text-white hover:bg-[#991b1b] border border-transparent focus-visible:ring-status-danger',
};

const sizeClasses: Record<ButtonSize, string> = {
  sm: 'min-h-11 min-w-11 px-3.5 py-2 text-xs gap-1.5',
  md: 'min-h-11 min-w-11 px-4 py-2 text-sm gap-2',
  lg: 'min-h-12 min-w-12 px-5 py-2.5 text-sm gap-2',
};

export function Button({
  variant = 'primary',
  size = 'md',
  icon,
  className = '',
  children,
  type = 'button',
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      className={`inline-flex items-center justify-center rounded-[10px] font-medium whitespace-nowrap shrink-0 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 disabled:opacity-50 disabled:cursor-not-allowed ${variantClasses[variant]} ${sizeClasses[size]} ${className}`}
      {...rest}
    >
      {icon ? <span className="shrink-0">{icon}</span> : null}
      {children}
    </button>
  );
}
