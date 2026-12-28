import { linkOptions } from "@tanstack/react-router";

/**
 * The record types the inspector covers, in one place: the page's address
 * parameter, the view the Query popup starts on, and the record's own page.
 * The server declares the same types (INS-05).
 */
export const RECORD_TYPES = {
  customer: {
    param: "customerId",
    mainView: "reporting_customers",
    page: (customerId: string) =>
      linkOptions({ to: "/master-data/customers/$customerId", params: { customerId } }),
  },
  supplier: {
    param: "supplierId",
    mainView: "reporting_suppliers",
    page: (supplierId: string) =>
      linkOptions({ to: "/master-data/suppliers/$supplierId", params: { supplierId } }),
  },
  product: {
    param: "productId",
    mainView: "reporting_products",
    page: (productId: string) =>
      linkOptions({ to: "/inventory/products/$productId", params: { productId } }),
  },
  sales_order: {
    param: "salesOrderId",
    mainView: "reporting_sales_order_lines",
    page: (salesOrderId: string) =>
      linkOptions({ to: "/sales/sales-orders/$salesOrderId", params: { salesOrderId } }),
  },
  purchase_order: {
    param: "purchaseOrderId",
    mainView: "reporting_purchase_order_lines",
    page: (purchaseOrderId: string) =>
      linkOptions({
        to: "/purchasing/purchase-orders/$purchaseOrderId",
        params: { purchaseOrderId },
      }),
  },
  sales_invoice: {
    param: "salesInvoiceId",
    mainView: "reporting_sales_invoice_lines",
    page: (salesInvoiceId: string) =>
      linkOptions({ to: "/sales/sales-invoices/$salesInvoiceId", params: { salesInvoiceId } }),
  },
} as const;

export type RecordType = keyof typeof RECORD_TYPES;

/** The record on the page. */
export interface RecordRef {
  type: RecordType;
  id: string;
}
