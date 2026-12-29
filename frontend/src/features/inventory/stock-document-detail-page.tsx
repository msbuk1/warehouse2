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
import { t, tx } from "@/lib/labels";
import { sentenceCase } from "@/lib/wording";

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
      showToast(t("inventory.stock-document-reversed", "Stock document reversed."));
      setReverseOpen(false);
      setReverseError(null);
    },
    onError: (error) => {
      setReverseError(
        apiErrorMessage(error, t(
          "inventory.the-stock-document-could-not-be-reversed",
          "The stock document could not be reversed.",
        )),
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
          title={t("inventory.stock-document", "Stock document")}
          subtitle={t("inventory.loading-stock-document", "Loading stock document")}
          breadcrumbs={[
            { label: t("common.inventory", "Inventory") },
            { label: t("inventory.movements", "Movements"), to: "/inventory/movements" },
            { label: t("common.document", "Document") },
          ]}
        />
        <div className="empty-state">
          <strong>{t("inventory.loading-stock-document", "Loading stock document")}</strong>
          {t("inventory.reading-the-posted-stock-document", "Reading the posted stock document.")}
        </div>
      </>
    );
  }

  if (query.isError || !document) {
    return (
      <>
        <PageHeader
          title={t("inventory.stock-document", "Stock document")}
          subtitle={t("inventory.the-stock-document-could-not-be-loaded", "The stock document could not be loaded")}
          breadcrumbs={[
            { label: t("common.inventory", "Inventory") },
            { label: t("inventory.movements", "Movements"), to: "/inventory/movements" },
            { label: t("common.document", "Document") },
          ]}
        />
        <Panel aria-labelledby="stock-document-load-error">
          <PanelHead title={t("inventory.stock-document", "Stock document")} id="stock-document-load-error" meta="" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                t(
                  "inventory.the-stock-document-could-not-be-loaded-2",
                  "The stock document could not be loaded.",
                ),
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>{t("common.action-retry", "Retry")}</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  {t("common.sign-in", "Sign in")}
                </Link>
              ) : null}
              <Link className="btn" to="/inventory/movements">
                {t("inventory.back-to-movements", "Back to movements")}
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
    { label: t("common.document", "Document"), value: document.document_number },
    { label: t("common.type", "Type"), value: sentenceCase(document.document_type) },
    { label: t("common.status", "Status"), value: sentenceCase(document.status) },
    {
      label: t("common.warehouse", "Warehouse"),
      value:
        warehouseById.get(document.warehouse_id) ??
        (warehousesQuery.isPending ? "…" : "—"),
    },
    {
      label: t("common.source", "Source"),
      value: document.source_type
        ? `${sentenceCase(document.source_type)}${document.source_document_number ? ` · ${document.source_document_number}` : ""}`
        : "—",
    },
    { label: t("common.created", "Created"), value: formatTimestamp(document.created_at) },
    { label: t("inventory.created-by", "Created by"), value: document.created_by },
  ];
  if (document.reason) {
    metaCells.push({ label: t("common.reason", "Reason"), value: document.reason });
  }

  return (
    <>
      <PageHeader
        documentRail
        title={document.document_number}
        subtitle={t(
          "inventory.document-type-posted-on-entry-corrections-by-reversal",
          "{documentType} · Posted on entry · Corrections by reversal",
          { documentType: sentenceCase(document.document_type) },
        )}
        breadcrumbs={[
          { label: t("common.inventory", "Inventory") },
          { label: t("inventory.movements", "Movements"), to: "/inventory/movements" },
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
              title={t("common.document", "Document")}
              id="stock-document-meta-title"
              meta={sentenceCase(document.document_type)}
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
                  <span className="doc-meta-label">{t("common.journal", "Journal")}</span>
                  <span className="doc-meta-value">
                    <Link
                      className="row-link"
                      to="/finance/journals/$journalId"
                      params={{ journalId: document.journal_entry_id }}
                    >
                      {t("inventory.view-journal", "View journal")}
                    </Link>
                  </span>
                </div>
              ) : null}
            </div>
          </Panel>

          <Panel aria-labelledby="stock-document-lines-title">
            <PanelHead
              title={t("common.lines", "Lines")}
              id="stock-document-lines-title"
              meta={t(
                "common.count-lines",
                "{count} lines",
                { count: String(document.lines.length).padStart(2, "0") },
              )}
            />
            <div className="table-scroll">
              <table className="data-table doc-table doc-table-auto">
                <caption className="sr-only">
                  {t(
                    "inventory.stock-document-lines-with-product-locations-quantity",
                    "Stock document lines with product, locations, quantity, unit cost and dimensions.",
                  )}
                </caption>
                <thead>
                  <tr>
                    <th scope="col">{t("common.product", "Product")}</th>
                    <th scope="col">{t("common.lot", "Lot")}</th>
                    <th scope="col">{t("common.location", "Location")}</th>
                    <th scope="col" className="num">
                      {isAdjust ? t("inventory.counted-qty", "Counted qty") : t("common.quantity", "Quantity")}
                    </th>
                    <th scope="col" className="num">
                      {t("common.unit-cost", "Unit cost")}
                    </th>
                    <th scope="col">{t("common.dimensions", "Dimensions")}</th>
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
                  {tx("inventory.count-lines-posted-on-entry-corrections-by", "{count} lines · Posted on entry · Corrections by reversal", { count: <strong>
                    {String(document.lines.length).padStart(2, "0")}
                  </strong> })}
                </p>
              </div>
            </div>
          </Panel>
        </div>

        <aside className="rail" aria-label={t("inventory.stock-document-status", "Stock document status")}>
          <Panel aria-labelledby="stock-document-status-title">
            <PanelHead title={t("common.status", "Status")} id="stock-document-status-title" meta={t("inventory.stock", "Stock")} />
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
                  <dt>{t("common.posted", "Posted")}</dt>
                  <dd>{formatDate(document.created_at)}</dd>
                </div>
                {document.reverses_id ? (
                  <div className="kv">
                    <dt>{t("inventory.reverses", "Reverses")}</dt>
                    <dd>
                      <Link
                        className="row-link"
                        to="/inventory/documents/$documentId"
                        params={{ documentId: document.reverses_id }}
                      >
                        {t("inventory.view-original-document", "View original document")}
                      </Link>
                    </dd>
                  </div>
                ) : null}
                {document.status === "REVERSED" ? (
                  <div className="kv">
                    <dt>{t("inventory.reversed-by", "Reversed by")}</dt>
                    <dd>
                      {document.reversed_by_id ? (
                        <Link
                          className="row-link"
                          to="/inventory/documents/$documentId"
                          params={{ documentId: document.reversed_by_id }}
                        >
                          {reversedByLabel ?? t("inventory.view-reversal-document", "View reversal document")}
                        </Link>
                      ) : (
                        "—"
                      )}
                    </dd>
                  </div>
                ) : null}
                {document.journal_entry_id ? (
                  <div className="kv">
                    <dt>{t("common.journal", "Journal")}</dt>
                    <dd>
                      <Link
                        className="row-link"
                        to="/finance/journals/$journalId"
                        params={{ journalId: document.journal_entry_id }}
                      >
                        {t("inventory.view-journal", "View journal")}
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
                  {t("common.action-reverse", "Reverse")}
                </Button>
              ) : null}
            </PanelBody>
          </Panel>
        </aside>
      </div>

      <ConfirmDialog
        open={reverseOpen}
        title={t("inventory.reverse-stock-document", "Reverse stock document")}
        description={t("inventory.confirm-reverse-document", "{document}. A linked reversing document is posted and this document becomes reversed. It cannot be reversed again.", { document: document.document_number })}
        confirmLabel={t("common.action-reverse", "Reverse")}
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
