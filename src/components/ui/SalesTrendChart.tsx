import { useId, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { SupportedLocale } from '../../shared/types.ts';
import { formatEurCents } from '../../shared/format.ts';
import { RF_EASE } from './MotionPrimitives.tsx';

interface MonthlyDatum {
  monthKey: string;
  totalCents: number;
  salesCount: number;
}

interface SalesTrendChartProps {
  data: MonthlyDatum[];
  locale: SupportedLocale;
  emptyTitle: string;
  emptyBody: string;
}

function formatMonthLabel(monthKey: string, locale: SupportedLocale): string {
  const parts = monthKey.split('-');
  if (parts.length !== 2) return monthKey;
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) {
    return monthKey;
  }
  const date = new Date(Date.UTC(year, month - 1, 1));
  const raw = new Intl.DateTimeFormat(locale === 'es' ? 'es-ES' : 'en-GB', {
    month: 'short',
    timeZone: 'UTC',
  }).format(date);
  return raw.charAt(0).toUpperCase() + raw.slice(1).replace(/\.$/, '');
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

function buildSmoothPath(points: Array<{ x: number; y: number }>): string {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i === 0 ? i : i - 1];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[i + 2 < points.length ? i + 2 : i + 1];

    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;

    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

export function SalesTrendChart({
  data,
  locale,
  emptyTitle,
  emptyBody,
}: SalesTrendChartProps) {
  const gradientId = useId().replace(/:/g, '');
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  const chart = useMemo(() => {
    const width = 640;
    const height = 250;
    const padTop = 26;
    const padRight = 22;
    const padBottom = 36;
    const padLeft = 64;
    const plotW = width - padLeft - padRight;
    const plotH = height - padTop - padBottom;

    const rawMax = Math.max(...data.map((d) => d.totalCents), 100);
    const niceMax = Math.ceil(rawMax / 5000) * 5000 || rawMax;

    const points = data.map((item, idx) => {
      const x =
        data.length === 1
          ? padLeft + plotW / 2
          : padLeft + (idx / (data.length - 1)) * plotW;
      const clampedRatio = Math.max(0, Math.min(1, item.totalCents / niceMax));
      const y = padTop + plotH - clampedRatio * plotH;
      return {
        ...item,
        x,
        y,
        shortLabel: formatMonthLabel(item.monthKey, locale),
      };
    });

    const linePath = buildSmoothPath(points);
    const baselineY = padTop + plotH;
    const areaPath =
      points.length > 1
        ? `${linePath} L ${points[points.length - 1].x.toFixed(1)} ${baselineY.toFixed(1)} L ${points[0].x.toFixed(1)} ${baselineY.toFixed(1)} Z`
        : '';

    const yTicks = [0, 0.33, 0.66, 1].map((ratio) => ({
      y: padTop + plotH - ratio * plotH,
      valueCents: Math.round(niceMax * ratio),
    }));

    return { width, height, padLeft, padRight, padTop, baselineY, plotW, points, linePath, areaPath, yTicks };
  }, [data, locale]);

  if (data.length === 0) {
    return (
      <div className="rounded-[12px] bg-surface-subtle/80 border border-line p-6 sm:p-8">
        <svg
          viewBox="0 0 600 120"
          className="w-full h-24 mb-4 opacity-55"
          aria-hidden="true"
        >
          <line x1="16" y1="30" x2="584" y2="30" stroke="#EAE2D6" strokeDasharray="4 4" />
          <line x1="16" y1="68" x2="584" y2="68" stroke="#EAE2D6" strokeDasharray="4 4" />
          <line x1="16" y1="106" x2="584" y2="106" stroke="#EAE2D6" />
          <path
            d="M 20 92 C 110 88, 160 54, 240 62 C 330 70, 400 32, 490 48 C 530 55, 560 40, 580 34"
            fill="none"
            stroke="#D6C9B8"
            strokeWidth="2.5"
            strokeLinecap="round"
          />
        </svg>
        <div className="text-center max-w-md mx-auto">
          <p className="text-sm font-semibold text-ink">{emptyTitle}</p>
          <p className="mt-1 text-[13px] text-ink-muted leading-relaxed">{emptyBody}</p>
        </div>
      </div>
    );
  }

  const activePoint = activeIndex !== null ? chart.points[activeIndex] : null;
  const ticketsWord = locale === 'es' ? 'ventas' : 'sales';
  const seriesKey = data.map((d) => `${d.monthKey}:${d.totalCents}`).join('|');

  return (
    <div className="relative w-full select-none">
      <svg
        viewBox={`0 0 ${chart.width} ${chart.height}`}
        className="w-full h-[232px] sm:h-[254px] overflow-visible"
        role="img"
        aria-label={
          locale === 'es'
            ? 'Gráfico de tendencia mensual de ventas'
            : 'Monthly sales trend chart'
        }
        onMouseLeave={() => setActiveIndex(null)}
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#6B352A" stopOpacity="0.2" />
            <stop offset="55%" stopColor="#FFF1A6" stopOpacity="0.45" />
            <stop offset="100%" stopColor="#FFF1A6" stopOpacity="0.04" />
          </linearGradient>
        </defs>

        {/* Horizontal reference gridlines & Y-axis labels */}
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

        {/* Smooth animated area wash */}
        {chart.areaPath ? (
          <motion.path
            key={`area-${seriesKey}`}
            d={chart.areaPath}
            fill={`url(#${gradientId})`}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.65, delay: 0.12, ease: RF_EASE }}
          />
        ) : null}

        {/* Smooth Clay Brown curve stroke drawing animation */}
        {chart.points.length > 1 ? (
          <motion.path
            key={`line-${seriesKey}`}
            d={chart.linePath}
            fill="none"
            stroke="#6B352A"
            strokeWidth={2.75}
            strokeLinecap="round"
            strokeLinejoin="round"
            initial={{ pathLength: 0, opacity: 0.35 }}
            animate={{ pathLength: 1, opacity: 1 }}
            transition={{ duration: 0.75, ease: RF_EASE }}
          />
        ) : null}

        {/* Active vertical crosshair guide */}
        {activePoint ? (
          <line
            x1={activePoint.x}
            y1={chart.padTop}
            x2={activePoint.x}
            y2={chart.baselineY}
            stroke="#6B352A"
            strokeOpacity={0.32}
            strokeWidth={1.5}
            strokeDasharray="3 3"
          />
        ) : null}

        {/* Data points & accessible hit columns */}
        {chart.points.map((pt, idx) => {
          const isLatest = idx === chart.points.length - 1;
          const isActive = activeIndex === idx;
          return (
            <g
              key={pt.monthKey}
              tabIndex={0}
              role="button"
              aria-label={`${pt.shortLabel} (${pt.monthKey}): ${formatEurCents(pt.totalCents, locale)}, ${pt.salesCount} ${ticketsWord}`}
              className="cursor-pointer focus:outline-none"
              onMouseEnter={() => setActiveIndex(idx)}
              onFocus={() => setActiveIndex(idx)}
              onBlur={() => setActiveIndex(null)}
            >
              <rect
                x={pt.x - 26}
                y={chart.padTop}
                width={52}
                height={chart.baselineY - chart.padTop + 26}
                fill="transparent"
              />

              {/* Soft Butter outer halo on active or latest point */}
              {isActive || isLatest ? (
                <circle
                  cx={pt.x}
                  cy={pt.y}
                  r={isActive ? 12 : 9}
                  fill="#FFF1A6"
                  fillOpacity={isActive ? 0.95 : 0.75}
                  stroke="#6B352A"
                  strokeOpacity={isActive ? 0.25 : 0.15}
                  strokeWidth={1}
                />
              ) : null}

              {/* Point marker */}
              <motion.circle
                cx={pt.x}
                cy={pt.y}
                r={isActive ? 5.5 : isLatest ? 4.5 : 3.75}
                fill={isActive || isLatest ? '#6B352A' : '#FFFFFF'}
                stroke="#6B352A"
                strokeWidth={2.25}
                initial={{ scale: 0, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                transition={{ duration: 0.28, delay: 0.18 + idx * 0.04, ease: RF_EASE }}
              />

              {/* X-axis month label */}
              <text
                x={pt.x}
                y={chart.baselineY + 22}
                textAnchor="middle"
                fill={isActive || isLatest ? '#2C1A16' : '#6D564E'}
                fontSize="12"
                fontWeight={isActive || isLatest ? 700 : 500}
              >
                {pt.shortLabel}
              </text>
            </g>
          );
        })}
      </svg>

      {/* Rich floating Clay Brown tooltip with Soft Butter figure */}
      <AnimatePresence>
        {activePoint ? (
          <motion.div
            key={activePoint.monthKey}
            initial={{ opacity: 0, y: 4, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 2, scale: 0.96 }}
            transition={{ duration: 0.14, ease: RF_EASE }}
            className="pointer-events-none absolute top-1 z-10 rounded-[10px] bg-brand border border-highlight/30 text-highlight rf-popover-shadow px-3.5 py-2.5 text-xs"
            style={{
              left: `clamp(12px, ${(activePoint.x / chart.width) * 100}%, calc(100% - 156px))`,
              transform:
                activePoint.x / chart.width > 0.72
                  ? 'translateX(-85%)'
                  : activePoint.x / chart.width < 0.25
                    ? 'translateX(-10%)'
                    : 'translateX(-50%)',
            }}
          >
            <p className="font-medium text-highlight/80">
              {activePoint.shortLabel} · {activePoint.monthKey.slice(0, 4)}
            </p>
            <p className="mt-0.5 text-sm font-bold text-highlight rf-tabular">
              {formatEurCents(activePoint.totalCents, locale)}
            </p>
            <p className="text-[11px] text-highlight/75 rf-tabular">
              {activePoint.salesCount} {ticketsWord}
            </p>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
