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

  const title = detail?.document_number ?? "ALLOCATIONS";
  const subtitle = detail
    ? [
        "SALES ORDER",
        statusLabel(detail.status),
        detail.warehouse_code ?? undefined,
        detail.customer_name ?? undefined,
      ]
        .filter(Boolean)
        .join(" · ")
    : "LOADING SALES ORDER";

  return (
    <>
      <PageHeader
        title={title}
        subtitle={subtitle}
        breadcrumbs={[
          { label: "SALES" },
          { label: "ALLOCATIONS", to: "/sales/allocations" },
          { label: detail?.document_number ?? "ALLOCATIONS" },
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
              [ BACK ]
            </Link>
            {detail ? (
              <Link
                className="btn"
                to="/sales/sales-orders/$salesOrderId"
                params={{ salesOrderId: detail.id }}
              >
                [ OPEN ORDER ]
              </Link>
            ) : null}
          </>
        }
      />

      {detailQuery.isPending && !detail ? (
        <div className="empty-state">
          <strong>LOADING ALLOCATIONS</strong>
          READING THE SALES ORDER.
        </div>
      ) : detailQuery.isError && !detail ? (
        <Panel aria-labelledby="allocation-load-error-title">
          <PanelHead
            title="ALLOCATIONS"
            id="allocation-load-error-title"
            meta="[!]"
          />
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                detailQuery.error,
                "THE SALES ORDER COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void detailQuery.refetch()}>
                [ RETRY ]
              </Button>
              {isUnauthenticated(detailQuery.error) ? (
                <Link className="btn" to="/login">
                  [ SIGN IN ]
                </Link>
              ) : null}
              <Link className="btn" to="/sales/allocations">
                [ BACK TO ALLOCATIONS ]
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
