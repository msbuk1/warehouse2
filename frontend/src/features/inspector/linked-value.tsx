import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

import type { InspectorColumn, InspectorValue } from "./api";
import { shownText } from "./format";
import { recordPage } from "./record-links";

import { t } from "@/lib/labels";

/**
 * A link to a record's page, or plain text if it has none. It opens in a new
 * tab while the page has unsaved changes, so following it loses nothing.
 */
export function RecordLink({
  table,
  id,
  relation,
  newTab,
  children,
}: {
  table: string;
  id: string;
  relation?: string;
  newTab: boolean;
  children: ReactNode;
}) {
  const page = recordPage(table, id, relation);
  if (!page) {
    return <>{children}</>;
  }
  return (
    <Link
      {...page}
      target={newTab ? "_blank" : undefined}
      rel={newTab ? "noopener noreferrer" : undefined}
    >
      {children}
      {newTab ? <span className="sr-only"> {t("inspector.opens-in-a-new-tab", "(opens in a new tab)")}</span> : null}
    </Link>
  );
}

/** A value, or the code and name of the record it points to. */
export function LinkedValue({
  column,
  value,
  table,
  relation,
  newTab,
}: {
  column: InspectorColumn;
  value: InspectorValue;
  table?: string;
  /** The related list the value is in, which decides the page of a payment. */
  relation?: string;
  newTab: boolean;
}) {
  const { link } = value;
  const text = shownText(column, value, table);
  if (text === null) {
    return <span className="inspector-empty">{t("inspector.empty", "Empty")}</span>;
  }
  return link?.can_open ? (
    <RecordLink
      table={link.table}
      id={String(value.value)}
      relation={relation}
      newTab={newTab}
    >
      {text}
    </RecordLink>
  ) : (
    <>{text}</>
  );
}
