import { STATUS_LABELS as PURCHASE_ORDER_STATUSES } from "@/features/purchasing/constants";
import { STATUS_LABELS as SALES_ORDER_STATUSES } from "@/features/sales/constants";
import { t } from "@/lib/labels";
import { sentenceCase } from "@/lib/wording";

import type { InspectorColumn, InspectorRecord, InspectorValue } from "./api";

/** Tables that store the status as a number. The same number can mean different things. */
const STATUS_NUMBERS: Record<string, Record<number, string>> = {
  goods_receipt: { 30: t("common.posted", "Posted"), 99: t("common.reversed", "Reversed") },
  purchase_order: PURCHASE_ORDER_STATUSES,
  sales_order: SALES_ORDER_STATUSES,
};

/**
 * Show a stored value as text, or null when the field is empty. Amounts keep
 * every stored digit, because the point is to see what is really held.
 */
function valueText(
  { kind }: InspectorColumn,
  { value }: InspectorValue,
  table?: string,
): string | null {
  if (value === null || value === "") {
    return null;
  }
  if (typeof value === "boolean") {
    return value ? t("common.yes", "Yes") : t("common.no", "No");
  }
  if (kind === "timestamp") {
    return t(
      "inspector.value-utc",
      "{value} UTC",
      { value: new Date(value).toISOString().slice(0, 19).replace("T", " ") },
    );
  }
  if (kind === "status") {
    const label = STATUS_NUMBERS[table ?? ""]?.[Number(value)];
    return label ?? sentenceCase(String(value));
  }
  return String(value);
}

/** The code and name of a linked record, such as "NET30 · Net 30 days". */
function linkText({ link }: InspectorValue): string | null {
  return link ? [link.code, link.name].filter(Boolean).join(" · ") || null : null;
}

/** The record's own code and name, whatever its type calls them. */
export function recordHeading(record: InspectorRecord): { code: string; name: string } {
  const read = (...keys: string[]) => {
    const field = record.fields.find((item) => keys.includes(item.key));
    return String(field?.content?.value ?? "");
  };
  return {
    code: read("code", "sku", "document_number"),
    name: read("name", "description", "customer_name", "supplier_name"),
  };
}

/** The text the panel shows for a value, or null when the field is empty. */
export function shownText(
  column: InspectorColumn,
  value: InspectorValue,
  table?: string,
): string | null {
  return linkText(value) ?? valueText(column, value, table);
}
