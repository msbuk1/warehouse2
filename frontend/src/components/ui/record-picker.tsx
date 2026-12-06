import { useMemo, useRef, useState } from "react";
import { X } from "lucide-react";

import { formatGBP, PRODUCTS, SUPPLIERS, type PickerRecord } from "@/lib/sample-data";
import { cn } from "@/lib/utils";
import { Dialog } from "./dialog";
import { IconButton } from "./icon-button";
import { Input } from "./input";
import { StatusDot } from "./status-dot";

export type PickerKind = "product" | "supplier";

export interface RecordPickerProps {
  open: boolean;
  onClose: () => void;
  kind: PickerKind;
  selectedKeys?: string[];
  onSelect: (record: PickerRecord) => void;
}

function recordKey(record: PickerRecord): string {
  return record.kind === "product" ? record.sku : record.code;
}

function matches(record: PickerRecord, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return true;
  }
  if (record.kind === "product") {
    return [record.sku, record.name, record.category].some((value) =>
      value.toLowerCase().includes(needle),
    );
  }
  return [record.code, record.name, record.terms, record.location].some((value) =>
    value.toLowerCase().includes(needle),
  );
}

export function RecordPicker({
  open,
  onClose,
  kind,
  selectedKeys = [],
  onSelect,
}: RecordPickerProps) {
  const searchRef = useRef<HTMLInputElement>(null);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      className="picker"
      aria-labelledby="record-picker-title"
      initialFocusRef={searchRef}
    >
      {open ? (
        <PickerContent
          kind={kind}
          selectedKeys={selectedKeys}
          onSelect={onSelect}
          onClose={onClose}
          searchRef={searchRef}
        />
      ) : null}
    </Dialog>
  );
}

interface PickerContentProps {
  kind: PickerKind;
  selectedKeys: string[];
  onSelect: (record: PickerRecord) => void;
  onClose: () => void;
  searchRef: React.RefObject<HTMLInputElement | null>;
}

function PickerContent({
  kind,
  selectedKeys,
  onSelect,
  onClose,
  searchRef,
}: PickerContentProps) {
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);

  const records = useMemo<PickerRecord[]>(
    () => (kind === "product" ? PRODUCTS : SUPPLIERS).filter((record) => matches(record, query)),
    [kind, query],
  );

  const choose = (record: PickerRecord | undefined) => {
    if (!record) {
      return;
    }
    onSelect(record);
    onClose();
  };

  const onSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setSelectedIndex((index) => Math.min(index + 1, Math.max(records.length - 1, 0)));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setSelectedIndex((index) => Math.max(index - 1, 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      choose(records[selectedIndex]);
    }
  };

  const title = kind === "product" ? "SELECT PRODUCT" : "SELECT SUPPLIER";

  return (
    <>
      <div className="picker-head">
        <h2 id="record-picker-title">{title}</h2>
        <span className="panel-meta">[ {String(records.length).padStart(2, "0")} ]</span>
        <IconButton label="Close picker" size="sm" onClick={onClose}>
          <X aria-hidden="true" />
        </IconButton>
      </div>
      <div className="picker-search">
        <label className="sr-only" htmlFor="record-picker-search">
          Search {kind === "product" ? "products" : "suppliers"}
        </label>
        <span className="search-lead" aria-hidden="true">
          ===&gt;
        </span>
        <Input
          ref={searchRef}
          id="record-picker-search"
          type="search"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setSelectedIndex(0);
          }}
          onKeyDown={onSearchKeyDown}
          placeholder={kind === "product" ? "SEARCH SKU / PRODUCT / CATEGORY" : "SEARCH CODE / SUPPLIER"}
          autoComplete="off"
        />
      </div>
      <div className="picker-scroll">
        <table className="data-table picker-table">
          <caption className="sr-only">
            {kind === "product"
              ? "Products with SKU, product, category, unit, weighted average cost and on-hand stock."
              : "Suppliers with code, name, payment terms and location."}
          </caption>
          <thead>
            {kind === "product" ? (
              <tr>
                <th scope="col">SKU</th>
                <th scope="col">PRODUCT</th>
                <th scope="col" className="picker-secondary">CATEGORY</th>
                <th scope="col" className="picker-secondary">UOM</th>
                <th scope="col" className="num picker-secondary">WAC</th>
                <th scope="col" className="num">ON HAND</th>
              </tr>
            ) : (
              <tr>
                <th scope="col">CODE</th>
                <th scope="col">SUPPLIER</th>
                <th scope="col">TERMS</th>
                <th scope="col" className="picker-secondary">LOCATION</th>
              </tr>
            )}
          </thead>
          <tbody>
            {records.length === 0 ? (
              <tr className="picker-empty">
                <td colSpan={kind === "product" ? 6 : 4}>NO MATCHES</td>
              </tr>
            ) : (
              records.map((record, index) => {
                const key = recordKey(record);
                const added = selectedKeys.includes(key);
                return (
                  <tr
                    key={key}
                    data-picker-row
                    aria-selected={index === selectedIndex}
                    className={cn(index === selectedIndex && "is-selected")}
                    onMouseEnter={() => setSelectedIndex(index)}
                    onClick={() => choose(record)}
                    onDoubleClick={() => choose(record)}
                  >
                    {record.kind === "product" ? (
                      <>
                        <td>
                          <span className="sku">{record.sku}</span>
                          {added ? <span className="picker-added">[ ADDED ]</span> : null}
                        </td>
                        <td>{record.name}</td>
                        <td className="picker-secondary">{record.category}</td>
                        <td className="picker-secondary">{record.uom}</td>
                        <td className="num picker-secondary">{formatGBP(record.wac)}</td>
                        <td className="num">{record.onHand}</td>
                      </>
                    ) : (
                      <>
                        <td>
                          <span className="sku">{record.code}</span>
                          {added ? <span className="picker-added">[ ADDED ]</span> : null}
                        </td>
                        <td>{record.name}</td>
                        <td>{record.terms}</td>
                        <td className="picker-secondary">{record.location}</td>
                      </>
                    )}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
      <div className="picker-note">
        <StatusDot tone="faint" /> UP / DOWN MOVES · ENTER SELECTS · ESC CLOSES · SINGLE SELECT
      </div>
    </>
  );
}
