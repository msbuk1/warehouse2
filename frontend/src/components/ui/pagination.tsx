import { t } from "@/lib/labels";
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
  unit = t("common.records", "Records"),
}: PaginationProps) {
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(Math.max(page, 1), pageCount);
  const from = total === 0 ? 0 : (current - 1) * pageSize + 1;
  const to = Math.min(current * pageSize, total);

  return (
    <div className={cn("table-foot", className)}>
      <span>
        {t(
          "common.showing-from-to-of-total-unit",
          "Showing {from}–{to} of {total} {unit}",
          { from: pad(from), to: pad(to), total: pad(total), unit },
        )}
      </span>
      <div className="pagination" aria-label={t("common.pagination", "Pagination")}>
        <button
          type="button"
          className="btn btn-sm"
          disabled={current <= 1}
          onClick={() => onPageChange(current - 1)}
        >
          {t("common.action-previous", "Previous")}
        </button>
        <span className="page-label">
          {t(
            "common.page-current-page-count",
            "Page {current} / {pageCount}",
            { current: pad(current), pageCount: pad(pageCount) },
          )}
        </span>
        <button
          type="button"
          className="btn btn-sm"
          disabled={current >= pageCount}
          onClick={() => onPageChange(current + 1)}
        >
          {t("common.action-next", "Next")}
        </button>
      </div>
    </div>
  );
}
