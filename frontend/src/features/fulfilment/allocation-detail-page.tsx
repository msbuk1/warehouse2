import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { isUnauthenticated } from "@/features/sales/errors";
import {
  statusLabel,
  statusTone,
} from "@/features/sales/constants";
import { salesOrderQueryOptions } from "@/features/sales/queries";
import { t } from "@/lib/labels";
import { AllocationSection } from "./allocation-section";
import { apiErrorMessage } from "./errors";

export interface AllocationDetailPageProps {
  salesOrderId: string;
  canAllocate: boolean;
  canRelease: boolean;
  canCreateShipment: boolean;
  canViewShipments: boolean;
}

/**
 * Per-order allocation screen (feature 16): the sales order's lines
 * with ordered / allocated / fulfilled / outstanding and derived
 * allocation state, stock figures shown separately, the allocation
 * rows, re-running allocation, releasing active rows and creating
 * shipments from the active allocations.
 */
export function AllocationDetailPage({
  salesOrderId,
  canAllocate,
  canRelease,
  canCreateShipment,
  canViewShipments,
}: AllocationDetailPageProps) {
  const detailQuery = useQuery(salesOrderQueryOptions(salesOrderId));
  const detail = detailQuery.data?.data ?? null;

  const title = detail?.document_number ?? t("common.allocations", "Allocations");
  const subtitle = detail
    ? [
        t("common.sales-order", "Sales order"),
        statusLabel(detail.status),
        detail.warehouse_code ?? undefined,
        detail.customer_name ?? undefined,
      ]
        .filter(Boolean)
        .join(" · ")
    : t("fulfilment.loading-sales-order", "Loading sales order");

  return (
    <>
      <PageHeader
        title={title}
        subtitle={subtitle}
        breadcrumbs={[
          { label: t("common.sales", "Sales") },
          { label: t("common.allocations", "Allocations"), to: "/sales/allocations" },
          { label: detail?.document_number ?? t("common.allocations", "Allocations") },
        ]}
        actions={
          <>
            {detail ? (
              <span className="doc-status-line">
                <StatusPill tone={statusTone(detail.status)}>
                  {statusLabel(detail.status)}
                </StatusPill>
              </span>
            ) : null}
            <Link className="btn" to="/sales/allocations">
              {t("common.back", "Back")}
            </Link>
            {detail ? (
              <Link
                className="btn"
                to="/sales/sales-orders/$salesOrderId"
                params={{ salesOrderId: detail.id }}
              >
                {t("fulfilment.open-order", "Open order")}
              </Link>
            ) : null}
          </>
        }
      />

      {detailQuery.isPending && !detail ? (
        <div className="empty-state">
          <strong>{t("fulfilment.loading-allocations", "Loading allocations")}</strong>
          {t("fulfilment.reading-the-sales-order", "Reading the sales order.")}
        </div>
      ) : detailQuery.isError && !detail ? (
        <Panel aria-labelledby="allocation-load-error-title">
          <PanelHead
            title={t("common.allocations", "Allocations")}
            id="allocation-load-error-title"
            meta=""
          />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                detailQuery.error,
                t("common.the-sales-order-could-not-be-loaded", "The sales order could not be loaded."),
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void detailQuery.refetch()}>
                {t("common.action-retry", "Retry")}
              </Button>
              {isUnauthenticated(detailQuery.error) ? (
                <Link className="btn" to="/login">
                  {t("common.sign-in", "Sign in")}
                </Link>
              ) : null}
              <Link className="btn" to="/sales/allocations">
                {t("fulfilment.back-to-allocations", "Back to allocations")}
              </Link>
            </div>
          </PanelBody>
        </Panel>
      ) : detail ? (
        <div className="stack">
          <AllocationSection
            salesOrderId={detail.id}
            status={detail.status}
            lines={detail.lines}
            requiredDate={detail.required_date}
            canViewAllocations
            canAllocate={canAllocate}
            canRelease={canRelease}
            canCreateShipment={canCreateShipment}
            canViewShipments={canViewShipments}
            showStockFigures
          />
        </div>
      ) : null}
    </>
  );
}
