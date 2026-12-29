import { useState } from "react";
import { Copy, Lock } from "lucide-react";

import { EmptyState } from "@/components/ui/empty-state";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { t } from "@/lib/labels";

import type { InspectorField } from "./api";
import { shownText } from "./format";
import { LinkedValue } from "./linked-value";

const KIND_LABELS: Record<InspectorField["kind"], string> = {
  id: "ID",
  text: t("inspector.text", "Text"),
  integer: t("inspector.whole-number", "Whole number"),
  money: t("common.amount", "Amount"),
  quantity: t("common.quantity", "Quantity"),
  measurement: t("inspector.measurement", "Measurement"),
  rate: t("inspector.exchange-rate", "Exchange rate"),
  boolean: t("inspector.yes-or-no", "Yes or no"),
  date: t("common.date", "Date"),
  timestamp: t("inspector.date-and-time", "Date and time"),
  status: "Status",
};

const ACCESS_LABELS = { hidden: t("inspector.hidden", "Hidden"), no_permission: t("inspector.no-permission", "No permission") };

/** What the panel shows in place of a value the user may not see. */
function withheldText(field: InspectorField): string | null {
  return field.access === "visible" ? null : ACCESS_LABELS[field.access];
}

/** Everything the filter searches: the names, and the value as shown and as stored. */
function searchText(field: InspectorField, table: string): string {
  const { content } = field;
  return [
    field.label,
    field.key,
    withheldText(field),
    content ? shownText(field, content, table) : null,
    content?.value,
  ]
    .join(" ")
    .toLowerCase();
}

export function FieldList({
  fields,
  table,
  newTab,
}: {
  fields: InspectorField[];
  /** The record's table, which says what its status numbers mean. */
  table: string;
  newTab: boolean;
}) {
  const { showToast } = useToast();
  const [find, setFind] = useState("");
  const [hideEmpty, setHideEmpty] = useState(false);
  const wanted = find.trim().toLowerCase();
  const shown = fields.filter(
    (field) =>
      (!hideEmpty || !field.content || shownText(field, field.content, table) !== null) &&
      searchText(field, table).includes(wanted),
  );

  const copy = async (field: InspectorField, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      showToast(t("inspector.label-copied", "{label} copied.", { label: field.label }));
    } catch {
      showToast(t(
        "inspector.the-value-could-not-be-copied-select",
        "The value could not be copied. Select the text and copy it instead.",
      ));
    }
  };

  return (
    <>
      <div className="inspector-filter">
        <Input
          type="search"
          aria-label={t("inspector.search-fields-and-values", "Search fields and values")}
          placeholder={t("inspector.search-fields-and-values", "Search fields and values")}
          value={find}
          onChange={(event) => setFind(event.target.value)}
        />
        <label className="check-row">
          <input
            type="checkbox"
            checked={hideEmpty}
            onChange={(event) => setHideEmpty(event.target.checked)}
          />
          <span>{t("inspector.hide-empty-fields", "Hide empty fields")}</span>
        </label>
        <span role="status">
          {shown.length === fields.length
            ? t("inspector.fields-fields", "{fields} fields", { fields: fields.length })
            : t(
              "inspector.shown-of-fields-fields",
              "{shown} of {fields} fields",
              { shown: shown.length, fields: fields.length },
            )}
        </span>
      </div>
      <div className="inspector-body" tabIndex={0} role="region" aria-label={t("common.fields", "Fields")}>
        {shown.length === 0 ? (
          <div className="inspector-message">
            <EmptyState title={t("inspector.no-fields-match", "No fields match")}>{t("inspector.change-the-search-to-see-more", "Change the search to see more.")}</EmptyState>
          </div>
        ) : (
          <ul className="inspector-fields">
            {shown.map((field) => {
              const text = field.content ? shownText(field, field.content, table) : null;
              return (
                <li key={field.key} data-field={field.key}>
                  <div>
                    <strong>{field.label}</strong>
                    <code>{field.key}</code>
                    <span>{KIND_LABELS[field.kind]}</span>
                  </div>
                  <div>
                    {field.access !== "visible" || !field.content ? (
                      <span className="inspector-withheld">
                        <Lock aria-hidden="true" />
                        {withheldText(field)}
                      </span>
                    ) : (
                      <>
                        <LinkedValue
                          column={field}
                          value={field.content}
                          table={table}
                          newTab={newTab}
                        />
                        {field.content.link ? <code>{field.content.value}</code> : null}
                      </>
                    )}
                  </div>
                  {text !== null ? (
                    <IconButton
                      size="sm"
                      label={t("inspector.copy-label", "Copy {label}", { label: field.label })}
                      onClick={() => void copy(field, text)}
                    >
                      <Copy aria-hidden="true" />
                    </IconButton>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </>
  );
}
