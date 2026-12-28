import { queryOptions } from "@tanstack/react-query";

import { apiRequest } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";

type Schemas = components["schemas"];
export type InspectorRecord = Schemas["InspectorRecordOut"];
export type InspectorField = Schemas["InspectorFieldOut"];
export type InspectorColumn = Schemas["InspectorColumnOut"];
export type InspectorValue = Schemas["InspectorValueOut"];
export type RelatedPage = Schemas["RelatedPageOut"];
export type RelatedRow = Schemas["RelatedRowOut"];

/** The record on the page. The type is one the server declares (INS-05). */
export interface RecordRef {
  type:
    | "customer"
    | "supplier"
    | "product"
    | "sales_order"
    | "purchase_order"
    | "sales_invoice";
  id: string;
}

export const RELATED_PAGE_SIZE = 20;

const inspectorKey = ({ type, id }: RecordRef) => ["inspector", type, id] as const;

const inspectorPath = ({ type, id }: RecordRef) =>
  `/api/v1/inspector/${type}/${encodeURIComponent(id)}`;

export function inspectorRecordQuery(record: RecordRef) {
  return queryOptions({
    queryKey: inspectorKey(record),
    queryFn: ({ signal }) => apiRequest<InspectorRecord>(inspectorPath(record), { signal }),
  });
}

export function relatedRecordsQuery(record: RecordRef, relation: string, page: number) {
  return queryOptions({
    queryKey: [...inspectorKey(record), "related", relation, page] as const,
    queryFn: ({ signal }) =>
      apiRequest<RelatedPage>(
        `${inspectorPath(record)}/related/${relation}?page=${page}&page_size=${RELATED_PAGE_SIZE}`,
        { signal },
      ),
  });
}
