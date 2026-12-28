import { useQuery } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { formatQuantity } from "@/features/inventory/format";
import { formatMoneyGBP } from "@/features/ledger/format";
import { apiErrorMessage } from "./errors";
import { formatRatePercent } from "./payment-constants";
import { supplierPerformanceQueryOptions } from "./purchase-return-queries";

export interface SupplierPerformancePanelProps {
  supplierId?: string;
  /** `purchasing:performance:view` — without it the panel stays hidden. */
  canView: boolean;
  ordinal?: string;
}

/**
 * Supplier performance panel (feature 12, P2P-24): derived read-only
 * metrics from posted receipts, invoices and returns. Rates are Decimal
 * fractions or null — nulls render "—", never a fake zero. Hidden
 * entirely without `purchasing:performance:view`; a plain note says why.
 */
export function SupplierPerformancePanel({
  supplierId,
  canView,
  ordinal = "09",
}: SupplierPerformancePanelProps) {
  const query = useQuery(supplierPerformanceQueryOptions(supplierId ?? "", canView));

  if (!supplierId) return null;

  if (!canView) {
    return (
      <Panel aria-labelledby="supplier-performance-title">
        <PanelHead title="Supplier performance" id="supplier-performance-title" meta="09" />
        <PanelBody>
          <p className="doc-summary-note" data-testid="performance-hidden-note">
            Performance metrics need purchasing:performance:view. The panel
            is hidden without it.
          </p>
        </PanelBody>
      </Panel>
    );
  }

  const perf = query.data ?? null;

  return (
    <Panel aria-labelledby="supplier-performance-title">
      <PanelHead
        title="Supplier performance"
        id="supplier-performance-title"
        meta={query.isPending ? "Loading" : "Derived · Read only"}
      />
      {query.isPending ? (
        <PanelBody>
          <p className="doc-summary-note">Deriving performance from posted records…</p>
        </PanelBody>
      ) : query.isError ? (
        <PanelBody>
          <div className="error-state" role="alert">
            {apiErrorMessage(query.error, "Supplier performance could not be loaded.")}
          </div>
          <div className="form-actions">
            <Button onClick={() => void query.refetch()}>Retry</Button>
          </div>
        </PanelBody>
      ) : perf ? (
        <PanelBody>
          <dl>
            <div className="kv">
              <dt>Fill rate</dt>
              <dd data-testid="performance-fill-rate">{formatRatePercent(perf.fill_rate)}</dd>
            </div>
            <div className="kv">
              <dt>On-time rate</dt>
              <dd data-testid="performance-on-time-rate">
                {formatRatePercent(perf.on_time_rate)}
                <span className="cell-sub">
                  {" "}
                  {perf.on_time_receipt_lines} of{" "}
                  {perf.receipt_lines_with_expected_date} dated lines
                </span>
              </dd>
            </div>
            <div className="kv">
              <dt>Price variance</dt>
              <dd data-testid="performance-price-variance">
                {formatMoneyGBP(perf.price_variance_amount)}
                <span className="cell-sub">
                  {" "}
                  {perf.price_variance_lines} variance line(s)
                </span>
              </dd>
            </div>
            <div className="kv">
              <dt>Return rate</dt>
              <dd data-testid="performance-return-rate">
                {formatRatePercent(perf.return_rate)}
              </dd>
            </div>
            <div className="kv">
              <dt>Received / ordered</dt>
              <dd data-testid="performance-quantities">
                {formatQuantity(perf.received_quantity)} /{" "}
                {formatQuantity(perf.ordered_quantity)}
                <span className="cell-sub">
                  {" "}
                  · Returned {formatQuantity(perf.returned_quantity)} · Invoiced{" "}
                  {formatQuantity(perf.invoiced_quantity)}
                </span>
              </dd>
            </div>
            <div className="kv">
              <dt>Credit on account</dt>
              <dd data-testid="performance-credit">
                {formatMoneyGBP(perf.credit_on_account)}
              </dd>
            </div>
          </dl>
          <p className="doc-summary-note">
            Derived from posted goods receipts, purchase invoices and
            returns ({ordinal}). Nothing here is editable.
          </p>
        </PanelBody>
      ) : null}
    </Panel>
  );
}
