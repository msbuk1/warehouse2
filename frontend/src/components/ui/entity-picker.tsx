import { useId, useMemo, useState, type ReactNode } from "react";
import { Search, X } from "lucide-react";

import { t } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { Dialog } from "./dialog";
import { IconButton } from "./icon-button";
import { Input } from "./input";
import { StatusDot } from "./status-dot";

export interface EntityPickerColumn<T> {
  key: string;
  header: string;
  render: (record: T) => ReactNode;
  numeric?: boolean;
  secondary?: boolean;
  className?: string;
}

export interface EntityPickerProps<T> {
  open: boolean;
  title: string;
  searchLabel: string;
  searchPlaceholder: string;
  caption: string;
  records: T[];
  getKey: (record: T) => string;
  getSearchText: (record: T) => string;
  columns: EntityPickerColumn<T>[];
  onSelect: (record: T) => void;
  onClose: () => void;
  emptyMessage?: string;
  loading?: boolean;
  error?: string;
  addedKeys?: readonly string[];
  /**
   * Set when the server does the searching: `records` already holds the
   * matches, so the picker does not filter them again.
   */
  onSearchChange?: (query: string) => void;
  /** Says when the list is capped and how to narrow it (DESIGN.md). */
  capNote?: string;
}

/**
 * The design-system record picker for live API collections. It follows the
 * same dialog, search, keyboard and row contract as the prototype picker.
 */
export function EntityPicker<T>({
  open,
  onClose,
  ...props
}: EntityPickerProps<T>) {
  const titleId = useId();

  return (
    <Dialog
      open={open}
      onClose={onClose}
      className="picker"
      aria-labelledby={titleId}
    >
      {open ? (
        <EntityPickerBody
          {...props}
          titleId={titleId}
          onClose={onClose}
        />
      ) : null}
    </Dialog>
  );
}

interface EntityPickerBodyProps<T> extends Omit<EntityPickerProps<T>, "open"> {
  titleId: string;
}

function EntityPickerBody<T>({
  title,
  searchLabel,
  searchPlaceholder,
  caption,
  records,
  getKey,
  getSearchText,
  columns,
  onSelect,
  onClose,
  emptyMessage = t("common.no-matches", "No matches"),
  loading = false,
  error,
  addedKeys = [],
  onSearchChange,
  capNote,
  titleId,
}: EntityPickerBodyProps<T>) {
  const searchId = useId();
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle || onSearchChange) {
      return records;
    }
    return records.filter((record) =>
      getSearchText(record).toLowerCase().includes(needle),
    );
  }, [getSearchText, onSearchChange, query, records]);

  const activeIndex =
    filtered.length === 0 ? -1 : Math.min(selectedIndex, filtered.length - 1);

  const choose = (record: T | undefined) => {
    if (!record) {
      return;
    }
    onSelect(record);
    onClose();
  };

  const onSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setSelectedIndex((index) =>
        Math.min(index + 1, Math.max(filtered.length - 1, 0)),
      );
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setSelectedIndex((index) => Math.max(index - 1, 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      choose(filtered[activeIndex]);
    }
  };

  const added = new Set(addedKeys);

  return (
    <>
      <div className="picker-head">
        <h2 id={titleId}>{title}</h2>
        <span className="panel-meta">
          {String(filtered.length).padStart(2, "0")}
        </span>
        <IconButton label={t("common.close-picker", "Close picker")} size="sm" onClick={onClose}>
          <X aria-hidden="true" />
        </IconButton>
      </div>
      <div className="picker-search">
        <label className="sr-only" htmlFor={searchId}>
          {searchLabel}
        </label>
        <span className="search-lead" aria-hidden="true">
          <Search />
        </span>
        <Input
          id={searchId}
          type="search"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setSelectedIndex(0);
            onSearchChange?.(event.target.value);
          }}
          onKeyDown={onSearchKeyDown}
          placeholder={searchPlaceholder}
          autoComplete="off"
          autoFocus
        />
      </div>
      <div className="picker-scroll">
        <table className="data-table picker-table">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr>
              {columns.map((column) => (
                <th
                  key={column.key}
                  scope="col"
                  className={cn(
                    column.numeric && "num",
                    column.secondary && "picker-secondary",
                    column.className,
                  )}
                >
                  {column.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 ? (
              <tr className="picker-empty">
                <td colSpan={columns.length} role={error ? "alert" : undefined}>
                  {loading ? t("common.loading-2", "Loading…") : (error ?? emptyMessage)}
                </td>
              </tr>
            ) : (
              filtered.map((record, index) => {
                const key = getKey(record);
                return (
                  <tr
                    key={key}
                    aria-selected={index === activeIndex}
                    className={cn(index === activeIndex && "is-selected")}
                    onMouseEnter={() => setSelectedIndex(index)}
                    onClick={() => choose(record)}
                    onDoubleClick={() => choose(record)}
                  >
                    {columns.map((column, columnIndex) => (
                      <td
                        key={column.key}
                        className={cn(
                          column.numeric && "num",
                          column.secondary && "picker-secondary",
                          column.className,
                        )}
                      >
                        {column.render(record)}
                        {columnIndex === 0 && added.has(key) ? (
                          <span className="picker-added">{t("common.added", "Added")}</span>
                        ) : null}
                      </td>
                    ))}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
      {capNote ? (
        <div className="picker-note" role="status">
          {capNote}
        </div>
      ) : null}
      <div className="picker-note">
        <StatusDot tone="faint" /> {t(
          "common.up-down-moves-enter-selects-esc-closes",
          "Up / down moves · Enter selects · Esc closes · Single select",
        )}
      </div>
    </>
  );
}
