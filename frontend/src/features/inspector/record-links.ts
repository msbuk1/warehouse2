import { linkOptions } from "@tanstack/react-router";

import { RECORD_TYPES, type RecordType } from "./record-types";

/** The pages of other records the inspector can link to, by table name. */
const RECORD_PAGES = {
  account: (accountId: string) =>
    linkOptions({ to: "/finance/accounts/$accountId", params: { accountId } }),
  app_user: (userId: string) =>
    linkOptions({ to: "/admin/users/$userId", params: { userId } }),
  bank_account: (bankAccountId: string) =>
    linkOptions({ to: "/finance/bank-accounts/$bankAccountId", params: { bankAccountId } }),
  customer_group: (customerGroupId: string) =>
    linkOptions({
      to: "/master-data/customer-groups/$customerGroupId",
      params: { customerGroupId },
    }),
  fulfilment_method: (fulfilmentMethodId: string) =>
    linkOptions({
      to: "/master-data/fulfilment-methods/$fulfilmentMethodId",
      params: { fulfilmentMethodId },
    }),
  goods_receipt: (goodsReceiptId: string) =>
    linkOptions({ to: "/purchasing/goods-receipts/$goodsReceiptId", params: { goodsReceiptId } }),
  inventory_lot: (lotId: string) =>
    linkOptions({ to: "/inventory/lots/$lotId", params: { lotId } }),
  journal_entry: (journalId: string) =>
    linkOptions({ to: "/finance/journals/$journalId", params: { journalId } }),
  location: (locationId: string) =>
    linkOptions({ to: "/master-data/locations/$locationId", params: { locationId } }),
  payment_term: (paymentTermId: string) =>
    linkOptions({ to: "/master-data/payment-terms/$paymentTermId", params: { paymentTermId } }),
  planned_purchase_order: (plannedPoId: string) =>
    linkOptions({ to: "/planning/planned-pos/$plannedPoId", params: { plannedPoId } }),
  price_list: (priceListId: string) =>
    linkOptions({ to: "/sales/price-lists/$priceListId", params: { priceListId } }),
  product_category: (categoryCode: string) =>
    linkOptions({ to: "/master-data/product-categories/$categoryCode", params: { categoryCode } }),
  product_type: (typeCode: string) =>
    linkOptions({ to: "/master-data/product-types/$typeCode", params: { typeCode } }),
  purchase_invoice: (purchaseInvoiceId: string) =>
    linkOptions({
      to: "/purchasing/purchase-invoices/$purchaseInvoiceId",
      params: { purchaseInvoiceId },
    }),
  purchase_return: (purchaseReturnId: string) =>
    linkOptions({
      to: "/purchasing/purchase-returns/$purchaseReturnId",
      params: { purchaseReturnId },
    }),
  sales_return: (salesReturnId: string) =>
    linkOptions({ to: "/sales/sales-returns/$salesReturnId", params: { salesReturnId } }),
  shipment: (shipmentId: string) =>
    linkOptions({ to: "/sales/shipments/$shipmentId", params: { shipmentId } }),
  uom: (uomId: string) => linkOptions({ to: "/master-data/uoms/$uomId", params: { uomId } }),
  vat_code: (vatCodeId: string) =>
    linkOptions({ to: "/finance/vat-codes/$vatCodeId", params: { vatCodeId } }),
  warehouse: (warehouseId: string) =>
    linkOptions({ to: "/master-data/warehouses/$warehouseId", params: { warehouseId } }),
};

const receiptPage = (paymentId: string) =>
  linkOptions({ to: "/sales/customer-receipts/$paymentId", params: { paymentId } });

/** Receipts and supplier payments share a table; the related list tells them apart. */
const PAYMENT_PAGES = {
  receipts: receiptPage,
  receipt_allocations: receiptPage,
  payments: (paymentId: string) =>
    linkOptions({ to: "/purchasing/supplier-payments/$paymentId", params: { paymentId } }),
};

/** Return the record's page, or null if that kind of record has none. */
export function recordPage(table: string, id: string, relation?: string) {
  if (table === "payment") {
    return PAYMENT_PAGES[relation as keyof typeof PAYMENT_PAGES]?.(id) ?? null;
  }
  if (table in RECORD_TYPES) {
    return RECORD_TYPES[table as RecordType].page(id);
  }
  return RECORD_PAGES[table as keyof typeof RECORD_PAGES]?.(id) ?? null;
}
