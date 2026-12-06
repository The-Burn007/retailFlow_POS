import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from './Button.tsx';

interface PaginationProps {
  page: number;
  totalPages: number;
  totalItems: number;
  pageSize: number;
  onPageChange: (nextPage: number) => void;
  onPageSizeChange?: (nextSize: number) => void;
  prevLabel: string;
  nextLabel: string;
  summaryText: string;
  rowsPerPageLabel: string;
}

export function Pagination({
  page,
  totalPages,
  totalItems,
  pageSize,
  onPageChange,
  onPageSizeChange,
  prevLabel,
  nextLabel,
  summaryText,
  rowsPerPageLabel,
}: PaginationProps) {
  if (totalItems === 0) return null;

  return (
    <nav
      aria-label="Pagination"
      className="pt-4 mt-4 border-t border-line flex flex-col sm:flex-row sm:items-center justify-between gap-3"
    >
      <p className="text-xs font-medium text-ink-muted rf-tabular">{summaryText}</p>

      <div className="flex flex-wrap items-center gap-2">
        {onPageSizeChange ? (
          <label className="inline-flex items-center gap-2 text-xs text-ink-muted">
            <span>{rowsPerPageLabel}</span>
            <select
              value={pageSize}
              onChange={(e) => onPageSizeChange(Number(e.target.value))}
              className="min-h-11 rounded-[10px] border border-line-strong bg-white px-2.5 text-xs font-semibold text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            >
              <option value={10}>10</option>
              <option value={20}>20</option>
              <option value={50}>50</option>
            </select>
          </label>
        ) : null}

        <div className="inline-flex items-center gap-1.5">
          <Button
            variant="secondary"
            size="sm"
            disabled={page <= 1}
            onClick={() => onPageChange(Math.max(1, page - 1))}
            icon={<ChevronLeft className="w-4 h-4" />}
          >
            {prevLabel}
          </Button>
          <span className="px-2.5 text-xs font-bold rf-tabular text-brand">
            {page} / {totalPages}
          </span>
          <Button
            variant="secondary"
            size="sm"
            disabled={page >= totalPages}
            onClick={() => onPageChange(Math.min(totalPages, page + 1))}
          >
            <span>{nextLabel}</span>
            <ChevronRight className="w-4 h-4" aria-hidden="true" />
          </Button>
        </div>
      </div>
    </nav>
  );
}
