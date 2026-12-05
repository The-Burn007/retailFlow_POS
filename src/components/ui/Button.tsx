import type { ButtonHTMLAttributes, ReactNode } from 'react';

export type ButtonVariant = 'primary' | 'secondary' | 'accent' | 'highlight' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: ReactNode;
}

const variantClasses: Record<ButtonVariant, string> = {
  primary:
    'bg-brand text-white hover:bg-brand-hover border border-transparent rf-brand-shadow hover:-translate-y-[1px] active:translate-y-0 active:scale-[0.985] focus-visible:ring-brand',
  secondary:
    'bg-surface text-ink border border-line-strong/80 hover:bg-surface-subtle hover:border-brand/35 active:scale-[0.985] rf-card-shadow focus-visible:ring-brand',
  accent:
    'bg-accent text-white hover:bg-accent-hover border border-transparent shadow-[0_2px_8px_rgba(107,53,42,0.18)] hover:-translate-y-[1px] active:translate-y-0 active:scale-[0.985] focus-visible:ring-brand',
  highlight:
    'bg-highlight text-brand border border-highlight-border hover:bg-highlight-hover hover:-translate-y-[1px] active:translate-y-0 active:scale-[0.985] shadow-[0_1px_3px_rgba(67,31,24,0.06)] focus-visible:ring-brand',
  ghost:
    'bg-transparent text-ink-muted hover:text-brand hover:bg-brand-soft/75 border border-transparent active:scale-[0.985] focus-visible:ring-brand',
  danger:
    'bg-status-danger text-white hover:bg-status-danger-hover border border-transparent shadow-[0_1px_3px_rgba(180,35,24,0.2)] active:scale-[0.985] focus-visible:ring-status-danger',
};

const sizeClasses: Record<ButtonSize, string> = {
  sm: 'min-h-11 min-w-11 px-3.5 py-2 text-[13px] gap-1.5',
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
      className={`inline-flex items-center justify-center rounded-[10px] font-semibold whitespace-nowrap shrink-0 transition-all duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas disabled:opacity-50 disabled:cursor-not-allowed disabled:transform-none ${variantClasses[variant]} ${sizeClasses[size]} ${className}`}
      {...rest}
    >
      {icon ? <span className="shrink-0 transition-transform duration-150">{icon}</span> : null}
      {children}
    </button>
  );
}
