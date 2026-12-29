import { useQuery } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { formatQuantity } from "@/features/inventory/format";
import { formatMoneyGBP } from "@/features/ledger/format";
import { t } from "@/lib/labels";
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
        <PanelHead title={t("purchasing.supplier-performance", "Supplier performance")} id="supplier-performance-title" meta="09" />
        <PanelBody>
          <p className="doc-summary-note" data-testid="performance-hidden-note">
            {t(
              "purchasing.performance-metrics-need-purchasing-performance-view-the",
              "Performance metrics need purchasing:performance:view. The panel is hidden without it.",
            )}
          </p>
        </PanelBody>
      </Panel>
    );
  }

  const perf = query.data ?? null;

  return (
    <Panel aria-labelledby="supplier-performance-title">
      <PanelHead
        title={t("purchasing.supplier-performance", "Supplier performance")}
        id="supplier-performance-title"
        meta={query.isPending ? t("common.loading", "Loading") : t("purchasing.derived-read-only", "Derived · Read only")}
      />
      {query.isPending ? (
        <PanelBody>
          <p className="doc-summary-note">{t(
            "purchasing.deriving-performance-from-posted-records",
            "Deriving performance from posted records…",
          )}</p>
        </PanelBody>
      ) : query.isError ? (
        <PanelBody>
          <div className="error-state" role="alert">
            {apiErrorMessage(query.error, t(
              "purchasing.supplier-performance-could-not-be-loaded",
              "Supplier performance could not be loaded.",
            ))}
          </div>
          <div className="form-actions">
            <Button onClick={() => void query.refetch()}>{t("common.action-retry", "Retry")}</Button>
          </div>
        </PanelBody>
      ) : perf ? (
        <PanelBody>
          <dl>
            <div className="kv">
              <dt>{t("purchasing.fill-rate", "Fill rate")}</dt>
              <dd data-testid="performance-fill-rate">{formatRatePercent(perf.fill_rate)}</dd>
            </div>
            <div className="kv">
              <dt>{t("purchasing.on-time-rate", "On-time rate")}</dt>
              <dd data-testid="performance-on-time-rate">
                {formatRatePercent(perf.on_time_rate)}
                <span className="cell-sub">
                  {" "}
                  {t(
                    "purchasing.on-time-receipt-lines-of-receipt-lines-with-expected-date-da",
                    "{onTimeReceiptLines} of {receiptLinesWithExpectedDate} dated lines",
                    { onTimeReceiptLines: perf.on_time_receipt_lines, receiptLinesWithExpectedDate: perf.receipt_lines_with_expected_date },
                  )}
                </span>
              </dd>
            </div>
            <div className="kv">
              <dt>{t("purchasing.price-variance", "Price variance")}</dt>
              <dd data-testid="performance-price-variance">
                {formatMoneyGBP(perf.price_variance_amount)}
                <span className="cell-sub">
                  {" "}
                  {t(
                    "purchasing.price-variance-lines-variance-line-s",
                    "{priceVarianceLines} variance line(s)",
                    { priceVarianceLines: perf.price_variance_lines },
                  )}
                </span>
              </dd>
            </div>
            <div className="kv">
              <dt>{t("purchasing.return-rate", "Return rate")}</dt>
              <dd data-testid="performance-return-rate">
                {formatRatePercent(perf.return_rate)}
              </dd>
            </div>
            <div className="kv">
              <dt>{t("purchasing.received-ordered", "Received / ordered")}</dt>
              <dd data-testid="performance-quantities">
                {formatQuantity(perf.received_quantity)} /{" "}
                {formatQuantity(perf.ordered_quantity)}
                <span className="cell-sub">
                  {" "}
                  · {t(
                    "purchasing.returned-returned-quantity-invoiced-invoiced-quantity",
                    "Returned {returnedQuantity} · Invoiced {invoicedQuantity}",
                    { returnedQuantity: formatQuantity(perf.returned_quantity), invoicedQuantity: formatQuantity(perf.invoiced_quantity) },
                  )}
                </span>
              </dd>
            </div>
            <div className="kv">
              <dt>{t("purchasing.credit-on-account", "Credit on account")}</dt>
              <dd data-testid="performance-credit">
                {formatMoneyGBP(perf.credit_on_account)}
              </dd>
            </div>
          </dl>
          <p className="doc-summary-note">
            {t(
              "purchasing.derived-from-posted-goods-receipts-purchase-invoices",
              "Derived from posted goods receipts, purchase invoices and returns ({ordinal}). Nothing here is editable.",
              { ordinal },
            )}
          </p>
        </PanelBody>
      ) : null}
    </Panel>
  );
}
