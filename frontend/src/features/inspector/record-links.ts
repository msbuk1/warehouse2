import { linkOptions } from "@tanstack/react-router";

/** The page of each kind of record the inspector can link to, by table name. */
const RECORD_PAGES = {
  account: (accountId: string) =>
    linkOptions({ to: "/finance/accounts/$accountId", params: { accountId } }),
  app_user: (userId: string) =>
    linkOptions({ to: "/admin/users/$userId", params: { userId } }),
  bank_account: (bankAccountId: string) =>
    linkOptions({ to: "/finance/bank-accounts/$bankAccountId", params: { bankAccountId } }),
  customer: (customerId: string) =>
    linkOptions({ to: "/master-data/customers/$customerId", params: { customerId } }),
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
  product: (productId: string) =>
    linkOptions({ to: "/inventory/products/$productId", params: { productId } }),
  product_category: (categoryId: string) =>
    linkOptions({ to: "/master-data/product-categories/$categoryId", params: { categoryId } }),
  product_type: (typeId: string) =>
    linkOptions({ to: "/master-data/product-types/$typeId", params: { typeId } }),
  purchase_invoice: (purchaseInvoiceId: string) =>
    linkOptions({
      to: "/purchasing/purchase-invoices/$purchaseInvoiceId",
      params: { purchaseInvoiceId },
    }),
  purchase_order: (purchaseOrderId: string) =>
    linkOptions({
      to: "/purchasing/purchase-orders/$purchaseOrderId",
      params: { purchaseOrderId },
    }),
  purchase_return: (purchaseReturnId: string) =>
    linkOptions({
      to: "/purchasing/purchase-returns/$purchaseReturnId",
      params: { purchaseReturnId },
    }),
  sales_invoice: (salesInvoiceId: string) =>
    linkOptions({ to: "/sales/sales-invoices/$salesInvoiceId", params: { salesInvoiceId } }),
  sales_order: (salesOrderId: string) =>
    linkOptions({ to: "/sales/sales-orders/$salesOrderId", params: { salesOrderId } }),
  sales_return: (salesReturnId: string) =>
    linkOptions({ to: "/sales/sales-returns/$salesReturnId", params: { salesReturnId } }),
  shipment: (shipmentId: string) =>
    linkOptions({ to: "/sales/shipments/$shipmentId", params: { shipmentId } }),
  supplier: (supplierId: string) =>
    linkOptions({ to: "/master-data/suppliers/$supplierId", params: { supplierId } }),
  uom: (uomId: string) => linkOptions({ to: "/master-data/uoms/$uomId", params: { uomId } }),
  vat_code: (vatCodeId: string) =>
    linkOptions({ to: "/finance/vat-codes/$vatCodeId", params: { vatCodeId } }),
  warehouse: (warehouseId: string) =>
    linkOptions({ to: "/master-data/warehouses/$warehouseId", params: { warehouseId } }),
};

/** Receipts and supplier payments share a table but have separate pages. */
const PAYMENT_PAGES = {
  receipts: (paymentId: string) =>
    linkOptions({ to: "/sales/customer-receipts/$paymentId", params: { paymentId } }),
  payments: (paymentId: string) =>
    linkOptions({ to: "/purchasing/supplier-payments/$paymentId", params: { paymentId } }),
};

/** Return the record's page, or null if that kind of record has none. */
export function recordPage(table: string, id: string, relation?: string) {
  if (table === "payment") {
    return PAYMENT_PAGES[relation as keyof typeof PAYMENT_PAGES]?.(id) ?? null;
  }
  return RECORD_PAGES[table as keyof typeof RECORD_PAGES]?.(id) ?? null;
}
