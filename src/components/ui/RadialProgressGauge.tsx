import { motion } from 'motion/react';
import { RF_EASE } from './MotionPrimitives.tsx';

interface RadialProgressGaugeProps {
  primaryPct: number;
  primaryLabel: string;
  secondaryLabel: string;
  primaryFormatted: string;
  secondaryFormatted: string;
}

export function RadialProgressGauge({
  primaryPct,
  primaryLabel,
  secondaryLabel,
  primaryFormatted,
  secondaryFormatted,
}: RadialProgressGaugeProps) {
  const clamped = Math.max(0, Math.min(100, primaryPct));
  const secondaryPct = 100 - clamped;
  const radius = 74;
  const cx = 100;
  const cy = 94;
  const startX = cx - radius;
  const endX = cx + radius;
  const arcPath = `M ${startX} ${cy} A ${radius} ${radius} 0 0 1 ${endX} ${cy}`;

  return (
    <div className="space-y-4">
      <div className="relative flex flex-col items-center">
        <svg
          viewBox="0 0 200 112"
          className="w-full max-w-[240px] h-auto overflow-visible"
          role="img"
          aria-label={`${primaryLabel} ${clamped}%, ${secondaryLabel} ${secondaryPct}%`}
        >
          {/* Soft Butter full semi-circle track (represents secondary share) */}
          <path
            d={arcPath}
            fill="none"
            stroke="#FFF1A6"
            strokeWidth={18}
            strokeLinecap="round"
          />
          <path
            d={arcPath}
            fill="none"
            stroke="#EDD979"
            strokeWidth={1}
            strokeLinecap="round"
            opacity={0.7}
          />

          {/* Animated Clay Brown primary arc */}
          {clamped > 0 ? (
            <motion.path
              d={arcPath}
              fill="none"
              stroke="#6B352A"
              strokeWidth={18}
              strokeLinecap="round"
              initial={{ pathLength: 0 }}
              animate={{ pathLength: clamped / 100 }}
              transition={{ duration: 0.72, ease: RF_EASE }}
            />
          ) : null}

          {/* Centered tabular metric */}
          <text
            x={cx}
            y={cy - 16}
            textAnchor="middle"
            fill="#231917"
            fontSize="26"
            fontWeight="700"
            className="rf-tabular font-heading"
          >
            {clamped}%
          </text>
          <text
            x={cx}
            y={cy + 2}
            textAnchor="middle"
            fill="#6A5B56"
            fontSize="11"
            fontWeight="500"
          >
            {primaryLabel}
          </text>
        </svg>
      </div>

      {/* Crisp split legend */}
      <div className="grid grid-cols-2 gap-3 pt-1">
        <div className="rounded-[10px] bg-brand-soft/65 border border-brand-border/70 px-3 py-2.5">
          <div className="flex items-center gap-1.5 text-xs font-medium text-brand">
            <span className="w-2.5 h-2.5 rounded-[3px] bg-brand shrink-0" aria-hidden="true" />
            <span className="truncate">{primaryLabel}</span>
          </div>
          <p className="mt-1 text-sm font-bold text-ink rf-tabular">{primaryFormatted}</p>
          <p className="text-[11px] text-ink-muted rf-tabular">{clamped}%</p>
        </div>

        <div className="rounded-[10px] bg-highlight-soft border border-highlight-border px-3 py-2.5">
          <div className="flex items-center gap-1.5 text-xs font-medium text-highlight-ink">
            <span
              className="w-2.5 h-2.5 rounded-[3px] bg-highlight border border-highlight-strong shrink-0"
              aria-hidden="true"
            />
            <span className="truncate">{secondaryLabel}</span>
          </div>
          <p className="mt-1 text-sm font-bold text-ink rf-tabular">{secondaryFormatted}</p>
          <p className="text-[11px] text-ink-muted rf-tabular">{secondaryPct}%</p>
        </div>
      </div>
    </div>
  );
}
