import { queryOptions, type QueryClient } from "@tanstack/react-query";

import {
  getCustomerGroupRecord,
  getCustomerRecord,
  getPaymentMethodRecord,
  getPaymentTermRecord,
  getSupplierRecord,
  listCustomerDeliveryAddresses,
  listCustomerGroups,
  listCustomers,
  listIncoterms,
  listPaymentMethods,
  listPaymentTerms,
  listSuppliers,
  type CustomerDeliveryAddressOut,
  type CustomerGroupListParams,
  type CustomerListParams,
  type PartnersPageParams,
  type PaymentMethodListParams,
  type PaymentTermListParams,
  type SupplierListParams,
} from "./api";

export const partnersKeys = {
  suppliers: (params: SupplierListParams) =>
    ["partners", "suppliers", params] as const,
  supplier: (supplierId: string) =>
    ["partners", "supplier", supplierId] as const,
  customers: (params: CustomerListParams) =>
    ["partners", "customers", params] as const,
  customer: (customerId: string) =>
    ["partners", "customer", customerId] as const,
  deliveryAddresses: (customerId: string, params: PartnersPageParams) =>
    ["partners", "delivery-addresses", customerId, params] as const,
  customerGroups: (params: CustomerGroupListParams) =>
    ["partners", "customer-groups", params] as const,
  customerGroup: (groupId: string) =>
    ["partners", "customer-group", groupId] as const,
  incoterms: ["partners", "incoterms"] as const,
  paymentTerms: (params: PaymentTermListParams) =>
    ["partners", "payment-terms", params] as const,
  paymentTerm: (paymentTermId: string) =>
    ["partners", "payment-term", paymentTermId] as const,
  paymentMethods: (params: PaymentMethodListParams) =>
    ["partners", "payment-methods", params] as const,
  paymentMethod: (paymentMethodId: string) =>
    ["partners", "payment-method", paymentMethodId] as const,
};

export function suppliersQueryOptions(params: SupplierListParams = {}) {
  return queryOptions({
    queryKey: partnersKeys.suppliers(params),
    queryFn: ({ signal }) => listSuppliers(params, signal),
  });
}

export function supplierQueryOptions(supplierId: string) {
  return queryOptions({
    queryKey: partnersKeys.supplier(supplierId),
    queryFn: ({ signal }) => getSupplierRecord(supplierId, signal),
    enabled: Boolean(supplierId),
  });
}

export function customersQueryOptions(params: CustomerListParams = {}) {
  return queryOptions({
    queryKey: partnersKeys.customers(params),
    queryFn: ({ signal }) => listCustomers(params, signal),
  });
}

export function customerQueryOptions(customerId: string) {
  return queryOptions({
    queryKey: partnersKeys.customer(customerId),
    queryFn: ({ signal }) => getCustomerRecord(customerId, signal),
    enabled: Boolean(customerId),
  });
}

/** A customer's saved delivery addresses, the default first (CDA-02). */
export function customerDeliveryAddressesQueryOptions(
  customerId: string,
  params: PartnersPageParams = {},
) {
  return queryOptions({
    queryKey: partnersKeys.deliveryAddresses(customerId, params),
    queryFn: ({ signal }) =>
      listCustomerDeliveryAddresses(customerId, params, signal),
    enabled: Boolean(customerId),
  });
}

/** The address a new sales order starts with: the default is listed first. */
export async function fetchDefaultDeliveryAddress(
  queryClient: QueryClient,
  customerId: string,
): Promise<CustomerDeliveryAddressOut | null> {
  const page = await queryClient.fetchQuery(
    customerDeliveryAddressesQueryOptions(customerId, {
      isActive: true,
      pageSize: 1,
    }),
  );
  return page.data.find((address) => address.is_default) ?? null;
}

export function customerGroupsQueryOptions(
  params: CustomerGroupListParams = {},
) {
  return queryOptions({
    queryKey: partnersKeys.customerGroups(params),
    queryFn: ({ signal }) => listCustomerGroups(params, signal),
  });
}

export function customerGroupQueryOptions(groupId: string) {
  return queryOptions({
    queryKey: partnersKeys.customerGroup(groupId),
    queryFn: ({ signal }) => getCustomerGroupRecord(groupId, signal),
    enabled: Boolean(groupId),
  });
}

/** The whole delivery terms list: a short, fixed set, so it is not paged. */
export function incotermsQueryOptions() {
  return queryOptions({
    queryKey: partnersKeys.incoterms,
    queryFn: ({ signal }) => listIncoterms(signal),
  });
}

export function paymentTermsQueryOptions(
  params: PaymentTermListParams = {},
) {
  return queryOptions({
    queryKey: partnersKeys.paymentTerms(params),
    queryFn: ({ signal }) => listPaymentTerms(params, signal),
  });
}

export function paymentMethodsQueryOptions(
  params: PaymentMethodListParams = {},
) {
  return queryOptions({
    queryKey: partnersKeys.paymentMethods(params),
    queryFn: ({ signal }) => listPaymentMethods(params, signal),
  });
}

export function paymentMethodQueryOptions(paymentMethodId: string) {
  return queryOptions({
    queryKey: partnersKeys.paymentMethod(paymentMethodId),
    queryFn: ({ signal }) => getPaymentMethodRecord(paymentMethodId, signal),
    enabled: Boolean(paymentMethodId),
  });
}

export function paymentTermQueryOptions(paymentTermId: string) {
  return queryOptions({
    queryKey: partnersKeys.paymentTerm(paymentTermId),
    queryFn: ({ signal }) => getPaymentTermRecord(paymentTermId, signal),
    enabled: Boolean(paymentTermId),
  });
}
