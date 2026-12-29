import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { useToast } from "@/components/ui/toast";
import {
  addDecimalStrings,
  compareDecimalStrings,
} from "@/features/ledger/format";
import type { CustomerOut } from "@/features/partners/api";
import type { ApiResult } from "@/lib/api/client";
import { t } from "@/lib/labels";
import type { SalesOrderOut } from "./api";
import { BILLING_ADDRESS_STATUSES } from "./constants";
import { apiErrorMessage } from "./errors";
import { updateBillingAddressAndInvalidate } from "./queries";

export interface BillingAddressPanelProps {
  order: SalesOrderOut;
  /** The order's customer as it is now, or null while loading. */
  customer: CustomerOut | null;
  canEdit: boolean;
  onUpdated: (result: ApiResult<SalesOrderOut>) => void;
}

function orderAddress(order: SalesOrderOut) {
  return [
    order.customer_address_line1,
    order.customer_address_line2,
    order.customer_city,
    order.customer_county,
    order.customer_postcode,
    order.customer_country_code,
  ];
}

function customerAddress(customer: CustomerOut) {
  return [
    customer.address_line1,
    customer.address_line2,
    customer.city,
    customer.county,
    customer.postcode,
    customer.country_code,
  ];
}

function oneLine(parts: Array<string | null | undefined>): string {
  return parts.filter(Boolean).join(", ") || t("sales.no-address-entered", "No address entered");
}

function isFullyInvoiced(order: SalesOrderOut): boolean {
  return (
    order.lines.length > 0 &&
    order.lines.every(
      (line) =>
        compareDecimalStrings(
          addDecimalStrings(line.quantity_invoiced, line.quantity_closed),
          line.quantity,
        ) >= 0,
    )
  );
}

/**
 * The billing address saved on the order, which its invoices use. When the
 * customer has moved, the order can take the new one until it is fully
 * invoiced (CDA-06).
 */
export function BillingAddressPanel({
  order,
  customer,
  canEdit,
  onUpdated,
}: BillingAddressPanelProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const saved = orderAddress(order);
  const current = customer ? customerAddress(customer) : null;
  const changed =
    current !== null &&
    current.some((value, index) => (value ?? "") !== (saved[index] ?? ""));
  const updatable =
    BILLING_ADDRESS_STATUSES.includes(order.status) && !isFullyInvoiced(order);

  const update = useMutation({
    mutationFn: () => updateBillingAddressAndInvalidate(queryClient, order.id),
    onSuccess: (result) => {
      onUpdated(result);
      setConfirmOpen(false);
      showToast(t("sales.billing-address-updated-on-this-order", "Billing address updated on this order."));
    },
    onError: (failure) => {
      setError(
        apiErrorMessage(failure, t("sales.the-billing-address-could-not-be-updated", "The billing address could not be updated.")),
      );
    },
  });

  return (
    <Panel aria-labelledby="so-billing-address-title">
      <PanelHead
        title={t("sales.billing-address", "Billing address")}
        id="so-billing-address-title"
        meta={t("sales.on-invoices", "On invoices")}
      />
      <PanelBody>
        <p data-testid="so-billing-address">{oneLine(saved)}</p>
        {changed && updatable ? (
          <>
            <p className="cell-sub">
              {t(
                "sales.the-customers-billing-address-has-changed-since",
                "The customer’s billing address has changed since this order was saved.",
              )}
            </p>
            {canEdit ? (
              <div className="form-actions">
                <Button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setConfirmOpen(true);
                  }}
                >
                  {t("sales.update-billing-address", "Update billing address")}
                </Button>
              </div>
            ) : null}
          </>
        ) : null}
      </PanelBody>
      <ConfirmDialog
        open={confirmOpen}
        title={t("sales.update-billing-address", "Update billing address")}
        description={t(
          "sales.new-invoices-for-document-number-will-use-current",
          "New invoices for {documentNumber} will use: {current}. Issued invoices do not change.",
          { documentNumber: order.document_number, current: oneLine(current ?? []) },
        )}
        confirmLabel={t("sales.update-address", "Update address")}
        busyLabel={t("sales.action-updating", "Updating…")}
        busy={update.isPending}
        error={error}
        onConfirm={() => update.mutate()}
        onClose={() => {
          if (!update.isPending) {
            setConfirmOpen(false);
          }
        }}
      />
    </Panel>
  );
}
