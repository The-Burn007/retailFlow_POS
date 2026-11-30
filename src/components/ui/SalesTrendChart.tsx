import type { SupportedLocale } from '../../shared/types.ts';
import { formatEurCents } from '../../shared/format.ts';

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

export function SalesTrendChart({
  data,
  locale,
  emptyTitle,
  emptyBody,
}: SalesTrendChartProps) {
  if (data.length === 0) {
    return (
      <div className="rounded-[12px] bg-surface-subtle border border-dashed border-line p-6 sm:p-8">
        <div className="grid grid-cols-6 sm:grid-cols-12 items-end gap-2 h-32 mb-5 opacity-45" aria-hidden="true">
          {[22, 34, 28, 44, 36, 52, 38, 46, 30, 42, 34, 26].map((heightPct, idx) => (
            <div key={idx} className="flex flex-col items-center justify-end h-full">
              <div
                className="w-full max-w-[14px] rounded-full bg-line"
                style={{ height: `${heightPct}%` }}
              />
            </div>
          ))}
        </div>
        <div className="text-center max-w-md mx-auto">
          <p className="text-sm font-semibold text-ink">{emptyTitle}</p>
          <p className="mt-1 text-xs text-ink-muted leading-relaxed">{emptyBody}</p>
        </div>
      </div>
    );
  }

  const maxCents = Math.max(...data.map((d) => d.totalCents), 100);

  return (
    <div className="w-full overflow-x-auto">
      <div className="min-w-[320px] grid grid-cols-6 items-end gap-3 sm:gap-4 h-56 pt-4 pb-2 px-2 border-b border-line">
        {data.map((item, idx) => {
          const ratio = Math.max(Math.round((item.totalCents / maxCents) * 100), 8);
          const isLatest = idx === data.length - 1;
          return (
            <div
              key={item.monthKey}
              className="flex flex-col items-center justify-end h-full gap-2 min-w-0"
            >
              <span className="text-[11px] font-mono rf-tabular text-ink-muted truncate max-w-full">
                {formatEurCents(item.totalCents, locale)}
              </span>
              <div className="w-full flex justify-center items-end flex-1">
                <div
                  className={`w-5 sm:w-7 rounded-t-[10px] rounded-b-[4px] transition-opacity duration-150 hover:opacity-90 ${
                    isLatest ? 'bg-brand' : 'bg-[#2a363d]/80'
                  }`}
                  style={{ height: `${ratio}%` }}
                  title={`${item.monthKey}: ${formatEurCents(item.totalCents, locale)}`}
                />
              </div>
              <span className="text-xs font-mono text-ink-muted">{item.monthKey.slice(5)}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
