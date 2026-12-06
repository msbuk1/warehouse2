import { cn } from "@/lib/utils";

export interface PaginationProps {
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
  className?: string;
  unit?: string;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

export function Pagination({
  page,
  pageSize,
  total,
  onPageChange,
  className,
  unit = "RECORDS",
}: PaginationProps) {
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(Math.max(page, 1), pageCount);
  const from = total === 0 ? 0 : (current - 1) * pageSize + 1;
  const to = Math.min(current * pageSize, total);

  return (
    <div className={cn("table-foot", className)}>
      <span>
        SHOWING {pad(from)}–{pad(to)} OF {pad(total)} {unit}
      </span>
      <div className="pagination" aria-label="Pagination">
        <button
          type="button"
          className="btn btn-sm"
          disabled={current <= 1}
          onClick={() => onPageChange(current - 1)}
        >
          [ &lt; PREV ]
        </button>
        <span className="page-label">
          PAGE {pad(current)} / {pad(pageCount)}
        </span>
        <button
          type="button"
          className="btn btn-sm"
          disabled={current >= pageCount}
          onClick={() => onPageChange(current + 1)}
        >
          [ NEXT &gt; ]
        </button>
      </div>
    </div>
  );
}
