import { useState } from "react";
import { Copy, Lock } from "lucide-react";

import { EmptyState } from "@/components/ui/empty-state";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";

import type { InspectorField } from "./api";
import { shownText } from "./format";
import { LinkedValue } from "./linked-value";

const KIND_LABELS: Record<InspectorField["kind"], string> = {
  id: "ID",
  text: "Text",
  integer: "Whole number",
  money: "Amount",
  quantity: "Quantity",
  measurement: "Measurement",
  rate: "Exchange rate",
  boolean: "Yes or no",
  date: "Date",
  timestamp: "Date and time",
  status: "Status",
};

const ACCESS_LABELS = { hidden: "Hidden", no_permission: "No permission" };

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
      showToast(`${field.label} copied.`);
    } catch {
      showToast("The value could not be copied. Select the text and copy it instead.");
    }
  };

  return (
    <>
      <div className="inspector-filter">
        <Input
          type="search"
          aria-label="Search fields and values"
          placeholder="Search fields and values"
          value={find}
          onChange={(event) => setFind(event.target.value)}
        />
        <label className="check-row">
          <input
            type="checkbox"
            checked={hideEmpty}
            onChange={(event) => setHideEmpty(event.target.checked)}
          />
          <span>Hide empty fields</span>
        </label>
        <span role="status">
          {shown.length === fields.length
            ? `${fields.length} fields`
            : `${shown.length} of ${fields.length} fields`}
        </span>
      </div>
      <div className="inspector-body" tabIndex={0} role="region" aria-label="Fields">
        {shown.length === 0 ? (
          <div className="inspector-message">
            <EmptyState title="No fields match">Change the search to see more.</EmptyState>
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
                      label={`Copy ${field.label}`}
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
