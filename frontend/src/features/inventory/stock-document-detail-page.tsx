import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import {
  locationsQueryOptions,
  productsQueryOptions,
  warehousesQueryOptions,
} from "@/features/master-data/queries";
import { formatDate, formatMoneyGBP } from "@/features/ledger/format";
import type { StockDimensionOut, StockDocumentLineOut } from "./api";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { formatQuantity, formatTimestamp, lotDisplayNumber } from "./format";
import {
  lotQueryOptions,
  reverseStockDocumentAndInvalidate,
  stockDocumentQueryOptions,
} from "./queries";

export interface StockDocumentDetailPageProps {
  documentId: string;
  canReverse: boolean;
}

function dimensionChips(
  dimensions: StockDocumentLineOut["dimensions"] | null | undefined,
): Array<{ label: string; title: string }> {
  if (!Array.isArray(dimensions)) {
    return [];
  }
  return dimensions.flatMap((entry: StockDimensionOut) => {
    if (!entry || typeof entry !== "object") {
      return [];
    }
    const dimensionCode =
      typeof entry.dimension_code === "string" ? entry.dimension_code.trim() : "";
    const valueCode =
      typeof entry.value_code === "string" ? entry.value_code.trim() : "";
    const dimensionName =
      typeof entry.dimension_name === "string" ? entry.dimension_name.trim() : "";
    const valueName =
      typeof entry.value_name === "string" ? entry.value_name.trim() : "";
    const dimensionText = dimensionCode || dimensionName;
    const valueText = valueCode || valueName;
    if (!dimensionText || !valueText) {
      return [];
    }
    const label = `${dimensionText}=${valueText}`;
    const title =
      dimensionName && valueName
        ? `${dimensionName}: ${valueName}`
        : label;
    return [{ label, title }];
  });
}

export function StockDocumentDetailPage({
  documentId,
  canReverse,
}: StockDocumentDetailPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [reverseOpen, setReverseOpen] = useState(false);
  const [reverseError, setReverseError] = useState<string | null>(null);

  const query = useQuery(stockDocumentQueryOptions(documentId));
  const document = query.data;

  const warehousesQuery = useQuery(warehousesQueryOptions({ pageSize: 100 }));
  const warehouseById = useMemo(
    () =>
      new Map(
        (warehousesQuery.data?.data ?? []).map((row) => [
          row.id,
          `${row.code} · ${row.name}`,
        ]),
      ),
    [warehousesQuery.data?.data],
  );
  const productsQuery = useQuery(productsQueryOptions({ pageSize: 100 }));
  const productById = useMemo(
    () => new Map((productsQuery.data?.data ?? []).map((row) => [row.id, row])),
    [productsQuery.data?.data],
  );
  const locationsQuery = useQuery(locationsQueryOptions({ pageSize: 100 }));
  const locationById = useMemo(
    () => new Map((locationsQuery.data?.data ?? []).map((row) => [row.id, row])),
    [locationsQuery.data?.data],
  );

  // The backend surfaces only reversed_by_id; fetch that document so the
  // rail can show its number when it resolves.
  const reversedByQuery = useQuery(
    stockDocumentQueryOptions(document?.reversed_by_id ?? ""),
  );

  // Feature 08: lines pin a lot by id; resolve each distinct lot so the
  // table can show its lot/serial number instead of the GUID.
  const lotIds = useMemo(
    () =>
      [
        ...new Set(
          (document?.lines ?? [])
            .map((line) => line.lot_id)
            .filter((lotId): lotId is string => Boolean(lotId)),
        ),
      ],
    [document?.lines],
  );
  const lotQueries = useQueries({
    queries: lotIds.map((lotId) => lotQueryOptions(lotId)),
  });
  const lotById = useMemo(() => {
    const map = new Map<string, { lot_number: string | null; serial_number: string | null }>();
    lotIds.forEach((lotId, index) => {
      const data = lotQueries[index]?.data?.data;
      if (data) {
        map.set(lotId, data);
      }
    });
    return map;
  }, [lotIds, lotQueries]);

  const reverse = useMutation({
    mutationFn: () => reverseStockDocumentAndInvalidate(queryClient, documentId),
    onSuccess: () => {
      showToast("STOCK DOCUMENT REVERSED.");
      setReverseOpen(false);
      setReverseError(null);
    },
    onError: (error) => {
      setReverseError(
        apiErrorMessage(error, "THE STOCK DOCUMENT COULD NOT BE REVERSED."),
      );
    },
  });

  const locationLabel = (locationId: string | null): string => {
    if (!locationId) {
      return "—";
    }
    const location = locationById.get(locationId);
    return location
      ? `${location.code}${location.name ? ` · ${location.name}` : ""}`
      : locationsQuery.isPending
        ? "…"
        : "—";
  };

  const lineLocation = (line: StockDocumentLineOut): string => {
    if (line.source_location_id && line.destination_location_id) {
      return `${locationLabel(line.source_location_id)} → ${locationLabel(line.destination_location_id)}`;
    }
    return locationLabel(
      line.destination_location_id ?? line.source_location_id,
    );
  };

  if (query.isPending) {
    return (
      <>
        <PageHeader
          title="STOCK DOCUMENT"
          subtitle="LOADING STOCK DOCUMENT"
          breadcrumbs={[
            { label: "INVENTORY" },
            { label: "MOVEMENTS", to: "/inventory/movements" },
            { label: "DOCUMENT" },
          ]}
        />
        <div className="empty-state">
          <strong>LOADING STOCK DOCUMENT</strong>
          READING THE POSTED STOCK DOCUMENT.
        </div>
      </>
    );
  }

  if (query.isError || !document) {
    return (
      <>
        <PageHeader
          title="STOCK DOCUMENT"
          subtitle="THE STOCK DOCUMENT COULD NOT BE LOADED"
          breadcrumbs={[
            { label: "INVENTORY" },
            { label: "MOVEMENTS", to: "/inventory/movements" },
            { label: "DOCUMENT" },
          ]}
        />
        <Panel aria-labelledby="stock-document-load-error">
          <PanelHead title="STOCK DOCUMENT" id="stock-document-load-error" meta="[!]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                query.error,
                "THE STOCK DOCUMENT COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>[ RETRY ]</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  [ SIGN IN ]
                </Link>
              ) : null}
              <Link className="btn" to="/inventory/movements">
                [ BACK TO MOVEMENTS ]
              </Link>
            </div>
          </PanelBody>
        </Panel>
      </>
    );
  }

  const isAdjust = document.document_type === "ADJUST";
  const canReverseThis = canReverse && document.status === "POSTED";
  const reversedByLabel =
    document.status === "REVERSED"
      ? (reversedByQuery.data?.document_number ?? null)
      : null;

  const metaCells: { label: string; value: string }[] = [
    { label: "DOCUMENT", value: document.document_number },
    { label: "TYPE", value: document.document_type },
    { label: "STATUS", value: document.status },
    {
      label: "WAREHOUSE",
      value:
        warehouseById.get(document.warehouse_id) ??
        (warehousesQuery.isPending ? "…" : "—"),
    },
    {
      label: "SOURCE",
      value: document.source_type
        ? `${document.source_type}${document.source_document_number ? ` · ${document.source_document_number}` : ""}`
        : "—",
    },
    { label: "CREATED", value: formatTimestamp(document.created_at) },
    { label: "CREATED BY", value: document.created_by },
  ];
  if (document.reason) {
    metaCells.push({ label: "REASON", value: document.reason });
  }

  return (
    <>
      <PageHeader
        documentRail
        title={document.document_number}
        subtitle={`${document.document_type} · POSTED ON ENTRY · CORRECTIONS BY REVERSAL`}
        breadcrumbs={[
          { label: "INVENTORY" },
          { label: "MOVEMENTS", to: "/inventory/movements" },
          { label: document.document_number },
        ]}
        actions={
          <span className="doc-status-line">
            <StatusPill
              tone={document.status === "POSTED" ? "success" : "muted"}
              done={document.status === "POSTED"}
            >
              {document.status}
            </StatusPill>
          </span>
        }
      />
      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="stock-document-meta-title">
            <PanelHead
              title="DOCUMENT"
              id="stock-document-meta-title"
              meta={document.document_type}
            />
            <div className="doc-meta-grid">
              {metaCells.map((cell) => (
                <div className="doc-meta-cell" key={cell.label}>
                  <span className="doc-meta-label">{cell.label}</span>
                  <span className="doc-meta-value">{cell.value}</span>
                </div>
              ))}
              {document.journal_entry_id ? (
                <div className="doc-meta-cell">
                  <span className="doc-meta-label">JOURNAL</span>
                  <span className="doc-meta-value">
                    <Link
                      className="row-link"
                      to="/finance/journals/$journalId"
                      params={{ journalId: document.journal_entry_id }}
                    >
                      VIEW JOURNAL
                    </Link>
                  </span>
                </div>
              ) : null}
            </div>
          </Panel>

          <Panel aria-labelledby="stock-document-lines-title">
            <PanelHead
              title="LINES"
              id="stock-document-lines-title"
              meta={`${String(document.lines.length).padStart(2, "0")} LINES`}
            />
            <div className="table-scroll">
              <table className="data-table doc-table doc-table-auto">
                <caption className="sr-only">
                  Stock document lines with product, locations, quantity,
                  unit cost and dimensions.
                </caption>
                <thead>
                  <tr>
                    <th scope="col">PRODUCT</th>
                    <th scope="col">LOT</th>
                    <th scope="col">LOCATION</th>
                    <th scope="col" className="num">
                      {isAdjust ? "COUNTED QTY" : "QUANTITY"}
                    </th>
                    <th scope="col" className="num">
                      UNIT COST
                    </th>
                    <th scope="col">DIMENSIONS</th>
                  </tr>
                </thead>
                <tbody>
                  {document.lines.map((line) => {
                    const product = productById.get(line.product_id);
                    const chips = dimensionChips(line.dimensions);
                    const lineLot = line.lot_id
                      ? lotById.get(line.lot_id)
                      : undefined;
                    return (
                      <tr key={line.id}>
                        <td>
                          {product
                            ? `${product.sku} · ${product.description}`
                            : productsQuery.isPending
                              ? "…"
                              : "—"}
                        </td>
                        <td>
                          {line.lot_id ? (
                            lineLot ? (
                              <Link
                                className="row-link"
                                to="/inventory/lots/$lotId"
                                params={{ lotId: line.lot_id }}
                              >
                                {lotDisplayNumber(lineLot)}
                              </Link>
                            ) : (
                              "…"
                            )
                          ) : (
                            "—"
                          )}
                        </td>
                        <td>{lineLocation(line)}</td>
                        <td className="num">
                          {formatQuantity(
                            isAdjust
                              ? (line.counted_quantity ?? line.quantity)
                              : line.quantity,
                          )}
                        </td>
                        <td className="num">
                          {line.unit_cost ? formatMoneyGBP(line.unit_cost) : "—"}
                        </td>
                        <td>
                          {chips.length > 0 ? (
                            <span className="dimension-list">
                              {chips.map((chip, index) => (
                                <span
                                  key={`${chip.label}-${index}`}
                                  className="cell-sub"
                                  title={chip.title}
                                >
                                  {chip.label}
                                </span>
                              ))}
                            </span>
                          ) : (
                            "—"
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="doc-summary">
              <div className="doc-summary-left">
                <p className="doc-summary-note">
                  <strong>
                    {String(document.lines.length).padStart(2, "0")}
                  </strong>{" "}
                  LINES · POSTED ON ENTRY · CORRECTIONS BY REVERSAL
                </p>
              </div>
            </div>
          </Panel>
        </div>

        <aside className="rail" aria-label="Stock document status">
          <Panel aria-labelledby="stock-document-status-title">
            <PanelHead title="STATUS" id="stock-document-status-title" meta="STOCK" />
            <PanelBody>
              <p className="rail-status">
                <StatusPill
                  tone={document.status === "POSTED" ? "success" : "muted"}
                  done={document.status === "POSTED"}
                >
                  {document.status}
                </StatusPill>
              </p>
              <dl>
                <div className="kv">
                  <dt>POSTED</dt>
                  <dd>{formatDate(document.created_at)}</dd>
                </div>
                {document.reverses_id ? (
                  <div className="kv">
                    <dt>REVERSES</dt>
                    <dd>
                      <Link
                        className="row-link"
                        to="/inventory/documents/$documentId"
                        params={{ documentId: document.reverses_id }}
                      >
                        VIEW ORIGINAL DOCUMENT
                      </Link>
                    </dd>
                  </div>
                ) : null}
                {document.status === "REVERSED" ? (
                  <div className="kv">
                    <dt>REVERSED BY</dt>
                    <dd>
                      {document.reversed_by_id ? (
                        <Link
                          className="row-link"
                          to="/inventory/documents/$documentId"
                          params={{ documentId: document.reversed_by_id }}
                        >
                          {reversedByLabel ?? "VIEW REVERSAL DOCUMENT"}
                        </Link>
                      ) : (
                        "—"
                      )}
                    </dd>
                  </div>
                ) : null}
                {document.journal_entry_id ? (
                  <div className="kv">
                    <dt>JOURNAL</dt>
                    <dd>
                      <Link
                        className="row-link"
                        to="/finance/journals/$journalId"
                        params={{ journalId: document.journal_entry_id }}
                      >
                        VIEW JOURNAL
                      </Link>
                    </dd>
                  </div>
                ) : null}
              </dl>
              {canReverseThis ? (
                <Button
                  variant="danger"
                  className="btn-block"
                  onClick={() => {
                    setReverseError(null);
                    setReverseOpen(true);
                  }}
                >
                  [ REVERSE ]
                </Button>
              ) : null}
            </PanelBody>
          </Panel>
        </aside>
      </div>

      <ConfirmDialog
        open={reverseOpen}
        title="REVERSE STOCK DOCUMENT"
        description={`${document.document_number}. A LINKED REVERSING DOCUMENT IS POSTED AND THIS DOCUMENT BECOMES REVERSED. IT CANNOT BE REVERSED AGAIN.`}
        confirmLabel="[ REVERSE ]"
        busy={reverse.isPending}
        error={reverseError}
        onConfirm={() => reverse.mutate()}
        onClose={() => {
          if (!reverse.isPending) {
            setReverseOpen(false);
            setReverseError(null);
          }
        }}
      />
    </>
  );
}
