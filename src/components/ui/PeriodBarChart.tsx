import { useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { SalesTimeSeriesBucket, SupportedLocale } from '../../shared/types.ts';
import { formatEurCents } from '../../shared/format.ts';
import { RF_EASE } from './MotionPrimitives.tsx';

interface PeriodBarChartProps {
  buckets: SalesTimeSeriesBucket[];
  locale: SupportedLocale;
}

function formatCompactEur(cents: number, locale: SupportedLocale): string {
  const euros = cents / 100;
  if (euros >= 1000) {
    return `${(euros / 1000).toFixed(euros >= 10000 ? 0 : 1)}k €`;
  }
  return new Intl.NumberFormat(locale === 'es' ? 'es-ES' : 'en-IE', {
    style: 'currency',
    currency: 'EUR',
    maximumFractionDigits: 0,
  }).format(euros);
}

export function PeriodBarChart({ buckets, locale }: PeriodBarChartProps) {
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  const chart = useMemo(() => {
    const width = 640;
    const height = 250;
    const padTop = 26;
    const padRight = 18;
    const padBottom = 36;
    const padLeft = 64;
    const plotW = width - padLeft - padRight;
    const plotH = height - padTop - padBottom;
    const baselineY = padTop + plotH;

    const rawMax = Math.max(
      ...buckets.map((b) => Math.max(b.netSalesCents, b.grossSalesCents)),
      100
    );
    const niceMax = Math.ceil(rawMax / 5000) * 5000 || rawMax;

    const slotW = plotW / Math.max(buckets.length, 1);
    const barW = Math.min(36, Math.max(14, slotW * 0.52));

    const bars = buckets.map((bucket, idx) => {
      const ratio = Math.max(0, Math.min(1, bucket.netSalesCents / niceMax));
      const barH = Math.max(ratio > 0 ? 6 : 2, ratio * plotH);
      const cx = padLeft + slotW * idx + slotW / 2;
      const x = cx - barW / 2;
      const y = baselineY - barH;
      return {
        ...bucket,
        cx,
        x,
        y,
        barW,
        barH,
        shortLabel: bucket.periodKey.slice(-5),
      };
    });

    const yTicks = [0, 0.33, 0.66, 1].map((ratio) => ({
      y: padTop + plotH - ratio * plotH,
      valueCents: Math.round(niceMax * ratio),
    }));

    return { width, height, padLeft, padRight, padTop, baselineY, slotW, bars, yTicks };
  }, [buckets]);

  const activeBar = activeIndex !== null ? chart.bars[activeIndex] : null;
  const ticketsWord = locale === 'es' ? 'tickets' : 'tickets';

  return (
    <div className="relative w-full select-none">
      <svg
        viewBox={`0 0 ${chart.width} ${chart.height}`}
        className="w-full h-[232px] sm:h-[254px] overflow-visible"
        role="img"
        aria-label={
          locale === 'es'
            ? 'Gráfico de barras de rendimiento por periodo'
            : 'Period performance bar chart'
        }
        onMouseLeave={() => setActiveIndex(null)}
      >
        {chart.yTicks.map((tick, idx) => (
          <g key={idx}>
            <line
              x1={chart.padLeft}
              y1={tick.y}
              x2={chart.width - chart.padRight}
              y2={tick.y}
              stroke="#E8DFD3"
              strokeWidth={1}
              strokeDasharray={idx === 0 ? undefined : '4 4'}
            />
            <text
              x={chart.padLeft - 10}
              y={tick.y + 4}
              textAnchor="end"
              fill="#6D564E"
              fontSize="11"
              className="rf-tabular"
            >
              {formatCompactEur(tick.valueCents, locale)}
            </text>
          </g>
        ))}

        {chart.bars.map((bar, idx) => {
          const isLatest = idx === chart.bars.length - 1;
          const isActive = activeIndex === idx;
          const fillColor = isActive || isLatest ? '#6B352A' : '#F3DF89';
          const strokeColor = isActive || isLatest ? '#452019' : '#DFC76B';

          return (
            <g
              key={bar.periodKey}
              tabIndex={0}
              role="button"
              aria-label={`${bar.periodKey}: ${formatEurCents(bar.netSalesCents, locale)}, ${bar.salesCount} ${ticketsWord}`}
              className="cursor-pointer focus:outline-none"
              onMouseEnter={() => setActiveIndex(idx)}
              onFocus={() => setActiveIndex(idx)}
              onBlur={() => setActiveIndex(null)}
            >
              {/* Soft Butter hover column backdrop */}
              <rect
                x={bar.cx - chart.slotW / 2 + 2}
                y={chart.padTop}
                width={Math.max(chart.slotW - 4, 16)}
                height={chart.baselineY - chart.padTop}
                rx={8}
                fill="#FFF1A6"
                fillOpacity={isActive ? 0.45 : 0}
              />

              {/* Animated rising rounded bar */}
              <motion.rect
                x={bar.x}
                y={bar.y}
                width={bar.barW}
                height={bar.barH}
                rx={Math.min(8, bar.barW / 2)}
                fill={fillColor}
                stroke={strokeColor}
                strokeWidth={1}
                initial={{ scaleY: 0, opacity: 0.4 }}
                animate={{ scaleY: 1, opacity: 1 }}
                transition={{
                  duration: 0.55,
                  delay: Math.min(idx * 0.035, 0.32),
                  ease: RF_EASE,
                }}
                style={{ transformOrigin: `${bar.cx}px ${chart.baselineY}px` }}
              />

              {/* X-axis label */}
              <text
                x={bar.cx}
                y={chart.baselineY + 22}
                textAnchor="middle"
                fill={isActive || isLatest ? '#2C1A16' : '#6D564E'}
                fontSize="11"
                fontWeight={isActive || isLatest ? 700 : 500}
                className="rf-tabular"
              >
                {bar.shortLabel}
              </text>
            </g>
          );
        })}
      </svg>

      <AnimatePresence>
        {activeBar ? (
          <motion.div
            key={activeBar.periodKey}
            initial={{ opacity: 0, y: 4, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 2, scale: 0.96 }}
            transition={{ duration: 0.14, ease: RF_EASE }}
            className="pointer-events-none absolute top-1 z-10 rounded-[10px] bg-brand border border-highlight/30 text-highlight rf-popover-shadow px-3.5 py-2.5 text-xs"
            style={{
              left: `clamp(12px, ${(activeBar.cx / chart.width) * 100}%, calc(100% - 160px))`,
              transform:
                activeBar.cx / chart.width > 0.72
                  ? 'translateX(-85%)'
                  : activeBar.cx / chart.width < 0.25
                    ? 'translateX(-10%)'
                    : 'translateX(-50%)',
            }}
          >
            <p className="font-medium text-highlight/80 rf-tabular">{activeBar.periodKey}</p>
            <p className="mt-0.5 text-sm font-bold text-highlight rf-tabular">
              {formatEurCents(activeBar.netSalesCents, locale)}
            </p>
            <p className="text-[11px] text-highlight/75 rf-tabular">
              {activeBar.salesCount} {ticketsWord}
              {activeBar.refundsCents > 0
                ? ` · −${formatEurCents(activeBar.refundsCents, locale)}`
                : ''}
            </p>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
