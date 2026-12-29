import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";

import { EmptyState } from "@/components/ui/empty-state";
import { Pagination } from "@/components/ui/pagination";
import { formatApiErrorMessage } from "@/lib/api/client";
import { t } from "@/lib/labels";

import {
  RELATED_PAGE_SIZE,
  relatedRecordsQuery,
  type InspectorRecord,
  type RelatedPage,
  type RelatedRow,
} from "./api";
import { LinkedValue, RecordLink } from "./linked-value";
import type { RecordRef } from "./record-types";

export function RelatedRecords({
  record,
  related,
  newTab,
}: {
  record: RecordRef;
  related: InspectorRecord["related"];
  newTab: boolean;
}) {
  const [open, setOpen] = useState<string | null>(null);

  return (
    <div className="inspector-body" tabIndex={0} role="region" aria-label={t("inspector.related-records", "Related records")}>
      {related.length === 0 ? (
        <div className="inspector-message">
          <EmptyState title={t("inspector.no-related-records-to-show", "No related records to show")}>
            {t(
              "inspector.you-do-not-have-permission-to-view",
              "You do not have permission to view any of the related types.",
            )}
          </EmptyState>
        </div>
      ) : null}
      {related.map((relation) => {
        const expanded = open === relation.key;
        return (
          <section key={relation.key} className="inspector-relation">
            <h3>
              <button
                type="button"
                aria-expanded={expanded}
                disabled={relation.count === 0}
                onClick={() => setOpen(expanded ? null : relation.key)}
              >
                <ChevronRight aria-hidden="true" />
                <span>{relation.label}</span>
                <span>{relation.count}</span>
              </button>
            </h3>
            {expanded ? (
              <RelatedList record={record} relation={relation.key} newTab={newTab} />
            ) : null}
          </section>
        );
      })}
    </div>
  );
}

function RelatedList({
  record,
  relation,
  newTab,
}: {
  record: RecordRef;
  relation: string;
  newTab: boolean;
}) {
  const [page, setPage] = useState(1);
  const query = useQuery({
    ...relatedRecordsQuery(record, relation, page),
    placeholderData: keepPreviousData,
  });

  if (query.isError) {
    return (
      <div className="error-state" role="alert">
        {formatApiErrorMessage(query.error, t(
          "inspector.the-related-records-could-not-be-loaded",
          "The related records could not be loaded.",
        ))}
      </div>
    );
  }
  if (!query.data) {
    return (
      <p className="inspector-message" role="status">
        {t("common.loading-2", "Loading…")}
      </p>
    );
  }
  return (
    <>
      <ul className="inspector-rows">
        {query.data.data.map((row) => (
          <RelatedItem key={row.id} page={query.data} row={row} newTab={newTab} />
        ))}
      </ul>
      {query.data.pagination.total > RELATED_PAGE_SIZE ? (
        <Pagination
          page={page}
          pageSize={RELATED_PAGE_SIZE}
          total={query.data.pagination.total}
          onPageChange={setPage}
        />
      ) : null}
    </>
  );
}

/** One related record: its first column as the title, then the rest. */
function RelatedItem({
  page,
  row,
  newTab,
}: {
  page: RelatedPage;
  row: RelatedRow;
  newTab: boolean;
}) {
  // An invoice's type is less use as a title than its number.
  const title =
    page.columns.find((column) => column.key === "document_number") ?? page.columns[0];
  const cell = (column: RelatedPage["columns"][number]) => (
    <LinkedValue
      column={column}
      value={row.values[column.key]}
      table={page.table}
      relation={page.key}
      newTab={newTab}
    />
  );
  return (
    <li>
      <strong>
        {row.values[title.key].link ? (
          cell(title)
        ) : (
          <RecordLink table={page.table} id={row.id} relation={page.key} newTab={newTab}>
            {cell(title)}
          </RecordLink>
        )}
      </strong>
      <dl>
        {page.columns
          .filter((column) => column !== title)
          .map((column) => (
            <div key={column.key}>
              <dt>{column.label}</dt>
              <dd>{cell(column)}</dd>
            </div>
          ))}
      </dl>
    </li>
  );
}
