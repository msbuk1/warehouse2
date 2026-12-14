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
        <PanelHead title="SUPPLIER PERFORMANCE" id="supplier-performance-title" meta="09" />
        <PanelBody>
          <p className="doc-summary-note" data-testid="performance-hidden-note">
            PERFORMANCE METRICS NEED purchasing:performance:view. THE PANEL
            IS HIDDEN WITHOUT IT.
          </p>
        </PanelBody>
      </Panel>
    );
  }

  const perf = query.data ?? null;

  return (
    <Panel aria-labelledby="supplier-performance-title">
      <PanelHead
        title="SUPPLIER PERFORMANCE"
        id="supplier-performance-title"
        meta={query.isPending ? "LOADING" : "DERIVED · READ ONLY"}
      />
      {query.isPending ? (
        <PanelBody>
          <p className="doc-summary-note">DERIVING PERFORMANCE FROM POSTED RECORDS ...</p>
        </PanelBody>
      ) : query.isError ? (
        <PanelBody>
          <div className="error-state" role="alert">
            [!] {apiErrorMessage(query.error, "SUPPLIER PERFORMANCE COULD NOT BE LOADED.")}
          </div>
          <div className="form-actions">
            <Button onClick={() => void query.refetch()}>[ RETRY ]</Button>
          </div>
        </PanelBody>
      ) : perf ? (
        <PanelBody>
          <dl>
            <div className="kv">
              <dt>FILL RATE</dt>
              <dd data-testid="performance-fill-rate">{formatRatePercent(perf.fill_rate)}</dd>
            </div>
            <div className="kv">
              <dt>ON-TIME RATE</dt>
              <dd data-testid="performance-on-time-rate">
                {formatRatePercent(perf.on_time_rate)}
                <span className="cell-sub">
                  {" "}
                  {perf.on_time_receipt_lines} OF{" "}
                  {perf.receipt_lines_with_expected_date} DATED LINES
                </span>
              </dd>
            </div>
            <div className="kv">
              <dt>PRICE VARIANCE</dt>
              <dd data-testid="performance-price-variance">
                {formatMoneyGBP(perf.price_variance_amount)}
                <span className="cell-sub">
                  {" "}
                  {perf.price_variance_lines} VARIANCE LINE(S)
                </span>
              </dd>
            </div>
            <div className="kv">
              <dt>RETURN RATE</dt>
              <dd data-testid="performance-return-rate">
                {formatRatePercent(perf.return_rate)}
              </dd>
            </div>
            <div className="kv">
              <dt>RECEIVED / ORDERED</dt>
              <dd data-testid="performance-quantities">
                {formatQuantity(perf.received_quantity)} /{" "}
                {formatQuantity(perf.ordered_quantity)}
                <span className="cell-sub">
                  {" "}
                  · RETURNED {formatQuantity(perf.returned_quantity)} · INVOICED{" "}
                  {formatQuantity(perf.invoiced_quantity)}
                </span>
              </dd>
            </div>
            <div className="kv">
              <dt>CREDIT ON ACCOUNT</dt>
              <dd data-testid="performance-credit">
                {formatMoneyGBP(perf.credit_on_account)}
              </dd>
            </div>
          </dl>
          <p className="doc-summary-note">
            DERIVED FROM POSTED GOODS RECEIPTS, PURCHASE INVOICES AND
            RETURNS ({ordinal}). NOTHING HERE IS EDITABLE.
          </p>
        </PanelBody>
      ) : null}
    </Panel>
  );
}
