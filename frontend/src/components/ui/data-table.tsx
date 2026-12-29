import { useEffect, useRef, type ReactNode } from "react";

import { t } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { EmptyState } from "./empty-state";

export interface DataTableColumn<T> {
  key: string;
  header: ReactNode;
  render: (row: T, index: number) => ReactNode;
  numeric?: boolean;
  className?: string;
  headerClassName?: string;
}

export interface DataTableProps<T> {
  columns: DataTableColumn<T>[];
  rows: T[];
  getRowKey: (row: T) => string;
  caption: string;
  emptyTitle?: string;
  emptyMessage?: ReactNode;
  tableClassName?: string;
  rowClassName?: (row: T, index: number) => string | undefined;
  selectable?: boolean;
  selectedKeys?: readonly string[];
  onSelectionChange?: (keys: string[]) => void;
  /**
   * Rows that cannot be selected (default: every row). Non-selectable rows
   * render a disabled checkbox and are excluded from toggle-all and from
   * the all-selected calculation.
   */
  isRowSelectable?: (row: T) => boolean;
  /** Optional `title` hint for a row's checkbox (e.g. why it is disabled). */
  rowSelectionHint?: (row: T) => string | undefined;
  onRowClick?: (row: T) => void;
  footer?: ReactNode;
}

export function DataTable<T>({
  columns,
  rows,
  getRowKey,
  caption,
  emptyTitle = t("common.no-records", "No records"),
  emptyMessage = t("common.no-matches-for-the-current-filters", "No matches for the current filters."),
  tableClassName,
  rowClassName,
  selectable = false,
  selectedKeys = [],
  onSelectionChange,
  isRowSelectable,
  rowSelectionHint,
  onRowClick,
  footer,
}: DataTableProps<T>) {
  const headerCheckbox = useRef<HTMLInputElement>(null);
  const selected = new Set(selectedKeys);
  const rowSelectable = (row: T) => isRowSelectable?.(row) ?? true;
  const selectableRows = rows.filter((row) => rowSelectable(row));
  const allSelected =
    selectableRows.length > 0 &&
    selectableRows.every((row) => selected.has(getRowKey(row)));
  const someSelected = selectableRows.some((row) => selected.has(getRowKey(row)));

  useEffect(() => {
    if (headerCheckbox.current) {
      headerCheckbox.current.indeterminate = someSelected && !allSelected;
    }
  }, [someSelected, allSelected]);

  const toggleAll = () => {
    if (!onSelectionChange) {
      return;
    }
    if (allSelected) {
      onSelectionChange(
        selectedKeys.filter(
          (key) => !selectableRows.some((row) => getRowKey(row) === key),
        ),
      );
      return;
    }
    const next = new Set(selectedKeys);
    selectableRows.forEach((row) => next.add(getRowKey(row)));
    onSelectionChange([...next]);
  };

  const toggleRow = (key: string) => {
    if (!onSelectionChange) {
      return;
    }
    const next = new Set(selectedKeys);
    if (next.has(key)) {
      next.delete(key);
    } else {
      next.add(key);
    }
    onSelectionChange([...next]);
  };

  const columnCount = columns.length + (selectable ? 1 : 0);

  return (
    <div className="table-scroll">
      <table className={cn("data-table", tableClassName)}>
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            {selectable ? (
              <th scope="col" className="col-check">
                <input
                  ref={headerCheckbox}
                  type="checkbox"
                  aria-label={t("common.select-all-rows", "Select all rows")}
                  checked={allSelected}
                  disabled={selectableRows.length === 0}
                  onChange={toggleAll}
                />
              </th>
            ) : null}
            {columns.map((column) => (
              <th
                key={column.key}
                scope="col"
                className={cn(
                  column.numeric && "num",
                  column.key === "actions" && "col-actions",
                  column.headerClassName,
                )}
              >
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr className="empty-row">
              <td colSpan={columnCount}>
                <EmptyState title={emptyTitle}>{emptyMessage}</EmptyState>
              </td>
            </tr>
          ) : (
            rows.map((row, index) => {
              const key = getRowKey(row);
              const isSelected = selected.has(key);
              const selectableRow = rowSelectable(row);
              return (
                <tr
                  key={key}
                  className={cn(
                    isSelected && "is-selected",
                    rowClassName?.(row, index),
                  )}
                  onClick={onRowClick ? () => onRowClick(row) : undefined}
                >
                  {selectable ? (
                    <td className="col-check">
                      <input
                        type="checkbox"
                        aria-label={t("common.select-key", "Select {key}", { key })}
                        checked={isSelected && selectableRow}
                        disabled={!selectableRow}
                        title={rowSelectionHint?.(row)}
                        onChange={() => toggleRow(key)}
                        onClick={(event) => event.stopPropagation()}
                      />
                    </td>
                  ) : null}
                  {columns.map((column) => (
                    <td
                      key={column.key}
                      className={cn(
                        column.numeric && "num",
                        column.key === "actions" && "col-actions",
                        column.className,
                      )}
                    >
                      {column.render(row, index)}
                    </td>
                  ))}
                </tr>
              );
            })
          )}
        </tbody>
        {footer}
      </table>
    </div>
  );
}
