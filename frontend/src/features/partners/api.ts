import {
  apiMutation,
  apiMutationWithMeta,
  apiRequest,
  apiRequestWithMeta,
  type ApiResult,
} from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import { t } from "@/lib/labels";

/**
 * Hand-written client for feature 05 (supplier and customer master). The
 * generated schema is stale for these endpoints until the coordinator
 * regenerates it, so the fixed contract for this feature is modelled here
 * instead of imported from schema.d.ts, mirroring the approach used by
 * feature 27 (attachments) and feature 06 (ledger). Money (credit limit)
 * crosses the API boundary as decimal strings end to end.
 */

/** Amendment (feature 05): structured postal address block (X-33). */
export interface PostalAddressFields {
  address_line1: string | null;
  address_line2: string | null;
  city: string | null;
  county: string | null;
  postcode: string | null;
  country_code: string | null;
}

/** One rule of the delivery terms list (SIT-06): code and version identify it. */
export type IncotermOut = components["schemas"]["IncotermOut"];

/** The three values any record stores for its delivery terms. */
export interface IncotermValues {
  incoterm_code: string | null;
  incoterm_version: string | null;
  incoterm_location: string | null;
}

export interface SupplierOut extends PostalAddressFields, Partial<IncotermValues> {
  id: string;
  code: string;
  name: string;
  is_active: boolean;
  /** Feature 13: default COMPANY bank account (not the supplier's own bank details). */
  default_bank_account_id?: string | null;
  payment_term_id: string | null;
  vat_registration_number: string | null;
  tax_status: string | null;
  vat_code_id: string | null;
  currency: string;
  email: string | null;
  phone: string | null;
  lead_time_days: number | null;
  has_bank_details: boolean;
  account_number_masked: string | null;
  created_at: string;
  updated_at: string;
}

export function maskedBankLabel(
  holder: Pick<SupplierOut, "has_bank_details" | "account_number_masked">,
): string {
  if (!holder.has_bank_details) {
    return t("partners.no-bank-details-on-file", "No bank details on file");
  }
  return holder.account_number_masked ?? t("partners.no-bank-details-on-file", "No bank details on file");
}

export interface SupplierCreateInput extends Partial<IncotermValues> {
  code: string;
  name: string;
  is_active?: boolean;
  /** Feature 13: default company bank account id for supplier payments. */
  default_bank_account_id?: string | null;
  payment_term_id?: string | null;
  vat_registration_number?: string | null;
  tax_status?: string | null;
  vat_code_id?: string | null;
  currency?: string;
  email?: string | null;
  phone?: string | null;
  lead_time_days?: number | null;
  address_line1?: string | null;
  address_line2?: string | null;
  city?: string | null;
  county?: string | null;
  postcode?: string | null;
  country_code?: string | null;
}

export interface SupplierUpdateInput extends Partial<IncotermValues> {
  name?: string;
  is_active?: boolean;
  /** Feature 13: explicit null clears; omitted leaves unchanged (backend UNSET). */
  default_bank_account_id?: string | null;
  payment_term_id?: string | null;
  vat_registration_number?: string | null;
  tax_status?: string | null;
  vat_code_id?: string | null;
  currency?: string;
  email?: string | null;
  phone?: string | null;
  lead_time_days?: number | null;
  address_line1?: string | null;
  address_line2?: string | null;
  city?: string | null;
  county?: string | null;
  postcode?: string | null;
  country_code?: string | null;
}

export interface CustomerOut extends PostalAddressFields {
  id: string;
  code: string;
  name: string;
  is_active: boolean;
  /** Feature 13: default COMPANY bank account (not the customer's own bank details). */
  default_bank_account_id?: string | null;
  payment_term_id: string | null;
  credit_limit: string;
  currency: string;
  vat_registration_number: string | null;
  tax_status: string | null;
  vat_code_id: string | null;
  customer_group_id: string | null;
  fulfilment_method_id?: string | null;
  credit_hold: boolean;
  /** Feature 15: over-limit breaches warn instead of blocking (O2C-17). */
  credit_warn_only?: boolean;
  email: string | null;
  phone: string | null;
  has_bank_details: boolean;
  account_number_masked: string | null;
  created_at: string;
  updated_at: string;
}

export interface CustomerCreateInput {
  code: string;
  name: string;
  is_active?: boolean;
  /** Feature 13: default company bank account id for customer receipts. */
  default_bank_account_id?: string | null;
  payment_term_id?: string | null;
  credit_limit: string;
  currency?: string;
  vat_registration_number?: string | null;
  tax_status?: string | null;
  vat_code_id?: string | null;
  customer_group_id?: string | null;
  fulfilment_method_id?: string | null;
  credit_warn_only?: boolean;
  email?: string | null;
  phone?: string | null;
  address_line1?: string | null;
  address_line2?: string | null;
  city?: string | null;
  county?: string | null;
  postcode?: string | null;
  country_code?: string | null;
}

export interface CustomerUpdateInput {
  name?: string;
  is_active?: boolean;
  /** Feature 13: explicit null clears; omitted leaves unchanged (backend UNSET). */
  default_bank_account_id?: string | null;
  payment_term_id?: string | null;
  credit_limit?: string;
  currency?: string;
  vat_registration_number?: string | null;
  tax_status?: string | null;
  vat_code_id?: string | null;
  customer_group_id?: string | null;
  fulfilment_method_id?: string | null;
  credit_warn_only?: boolean;
  email?: string | null;
  phone?: string | null;
  address_line1?: string | null;
  address_line2?: string | null;
  city?: string | null;
  county?: string | null;
  postcode?: string | null;
  country_code?: string | null;
}

/** Feature 39: a saved delivery address with its effective values (CDA-03). */
export interface CustomerDeliveryAddressOut extends PostalAddressFields {
  id: string;
  customer_id: string;
  code: string;
  name: string;
  same_as_billing: boolean;
  is_default: boolean;
  is_active: boolean;
  version: number;
}

export interface CustomerDeliveryAddressCreateInput
  extends Partial<PostalAddressFields> {
  code: string;
  name: string;
  same_as_billing: boolean;
  is_default: boolean;
}

/** Omitted fields are unchanged. The code cannot be changed (X-20). */
export interface CustomerDeliveryAddressUpdateInput
  extends Partial<PostalAddressFields> {
  name?: string;
  same_as_billing?: boolean;
  is_default?: boolean;
  is_active?: boolean;
}

export interface CustomerGroupOut {
  id: string;
  code: string;
  name: string;
  is_active: boolean;
  /** Feature 14: default price list for the group (null = none set). */
  default_price_list_id?: string | null;
  created_at: string;
  updated_at: string;
}

export interface CustomerGroupCreateInput {
  code: string;
  name: string;
  is_active?: boolean;
  default_price_list_id?: string | null;
}

export interface CustomerGroupUpdateInput {
  name?: string;
  is_active?: boolean;
  default_price_list_id?: string | null;
}

export interface PaymentTermOut {
  id: string;
  code: string;
  name: string;
  days: number;
  valid_from: string | null;
  valid_to: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface PaymentTermCreateInput {
  code: string;
  name: string;
  days: number;
  valid_from?: string | null;
  valid_to?: string | null;
  is_active?: boolean;
}

export interface PaymentTermUpdateInput {
  name?: string;
  days?: number;
  valid_from?: string | null;
  valid_to?: string | null;
  is_active?: boolean;
}

export interface BankDetailsOut {
  supplier_id?: string;
  customer_id?: string;
  account_name: string | null;
  account_number: string | null;
  sort_code: string | null;
  iban: string | null;
  swift_bic: string | null;
}

/** Amendment (feature 05): payment method master (bank-settled only in v1). */
export interface PaymentMethodOut {
  id: string;
  code: string;
  name: string;
  is_active: boolean;
}

export interface PaymentMethodCreateInput {
  code: string;
  name: string;
  is_active?: boolean;
}

export interface PaymentMethodUpdateInput {
  name?: string;
  is_active?: boolean;
}

export interface BankDetailsInput {
  account_name?: string | null;
  account_number?: string | null;
  sort_code?: string | null;
  iban?: string | null;
  swift_bic?: string | null;
}

export interface PageEnvelope<T> {
  data: T[];
  pagination: {
    page: number;
    page_size: number;
    total: number;
    pages: number;
  };
}

export interface PartnersPageParams {
  page?: number;
  pageSize?: number;
  search?: string;
  isActive?: boolean;
}

export type SupplierListParams = PartnersPageParams;
export type CustomerListParams = PartnersPageParams;
export type CustomerGroupListParams = PartnersPageParams;
export type PaymentTermListParams = PartnersPageParams;
export type PaymentMethodListParams = PartnersPageParams;

const BASE = "/api/v1";

function queryString(
  params: Record<string, string | number | boolean | undefined | null>,
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      search.set(key, String(value));
    }
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}

function listQuery(params: PartnersPageParams): string {
  return queryString({
    page: params.page,
    page_size: params.pageSize,
    search: params.search,
    is_active: params.isActive,
  });
}

// ---------------------------------------------------------------------------
// Suppliers
// ---------------------------------------------------------------------------

export function listSuppliers(
  params: SupplierListParams = {},
  signal?: AbortSignal,
): Promise<PageEnvelope<SupplierOut>> {
  return apiRequest<PageEnvelope<SupplierOut>>(
    `${BASE}/suppliers${listQuery(params)}`,
    { signal },
  );
}

export function getSupplierRecord(
  supplierId: string,
  signal?: AbortSignal,
): Promise<ApiResult<SupplierOut>> {
  return apiRequestWithMeta<SupplierOut>(`${BASE}/suppliers/${supplierId}`, {
    signal,
  });
}

export function createSupplier(
  input: SupplierCreateInput,
): Promise<SupplierOut> {
  return apiMutation<SupplierOut>(`${BASE}/suppliers`, { body: input });
}

export function updateSupplier(
  supplierId: string,
  input: SupplierUpdateInput,
  etag: string,
): Promise<ApiResult<SupplierOut>> {
  return apiMutationWithMeta<SupplierOut>(`${BASE}/suppliers/${supplierId}`, {
    method: "PATCH",
    body: input,
    headers: { "If-Match": etag },
  });
}

export function deactivateSupplier(supplierId: string): Promise<SupplierOut> {
  return apiMutation<SupplierOut>(`${BASE}/suppliers/${supplierId}/deactivate`, {
    body: {},
  });
}

// ---------------------------------------------------------------------------
// Supplier bank details (permissioned; values are audited server-side)
// ---------------------------------------------------------------------------

export function getSupplierBankDetails(
  supplierId: string,
  signal?: AbortSignal,
): Promise<BankDetailsOut> {
  return apiRequest<BankDetailsOut>(
    `${BASE}/suppliers/${supplierId}/bank-details`,
    { signal },
  );
}

export function updateSupplierBankDetails(
  supplierId: string,
  input: BankDetailsInput,
): Promise<BankDetailsOut> {
  return apiMutation<BankDetailsOut>(
    `${BASE}/suppliers/${supplierId}/bank-details`,
    { method: "PATCH", body: input },
  );
}

// ---------------------------------------------------------------------------
// Customer bank details (amendment — same shape/permissions as supplier)
// ---------------------------------------------------------------------------

export function getCustomerBankDetails(
  customerId: string,
  signal?: AbortSignal,
): Promise<BankDetailsOut> {
  return apiRequest<BankDetailsOut>(
    `${BASE}/customers/${customerId}/bank-details`,
    { signal },
  );
}

export function updateCustomerBankDetails(
  customerId: string,
  input: BankDetailsInput,
): Promise<BankDetailsOut> {
  return apiMutation<BankDetailsOut>(
    `${BASE}/customers/${customerId}/bank-details`,
    { method: "PATCH", body: input },
  );
}

// ---------------------------------------------------------------------------
// Customers
// ---------------------------------------------------------------------------

export function listCustomers(
  params: CustomerListParams = {},
  signal?: AbortSignal,
): Promise<PageEnvelope<CustomerOut>> {
  return apiRequest<PageEnvelope<CustomerOut>>(
    `${BASE}/customers${listQuery(params)}`,
    { signal },
  );
}

export function getCustomerRecord(
  customerId: string,
  signal?: AbortSignal,
): Promise<ApiResult<CustomerOut>> {
  return apiRequestWithMeta<CustomerOut>(`${BASE}/customers/${customerId}`, {
    signal,
  });
}

export function createCustomer(
  input: CustomerCreateInput,
): Promise<CustomerOut> {
  return apiMutation<CustomerOut>(`${BASE}/customers`, { body: input });
}

export function updateCustomer(
  customerId: string,
  input: CustomerUpdateInput,
  etag: string,
): Promise<ApiResult<CustomerOut>> {
  return apiMutationWithMeta<CustomerOut>(`${BASE}/customers/${customerId}`, {
    method: "PATCH",
    body: input,
    headers: { "If-Match": etag },
  });
}

export function deactivateCustomer(customerId: string): Promise<CustomerOut> {
  return apiMutation<CustomerOut>(`${BASE}/customers/${customerId}/deactivate`, {
    body: {},
  });
}

export function listCustomerDeliveryAddresses(
  customerId: string,
  params: PartnersPageParams = {},
  signal?: AbortSignal,
): Promise<PageEnvelope<CustomerDeliveryAddressOut>> {
  return apiRequest<PageEnvelope<CustomerDeliveryAddressOut>>(
    `${BASE}/customers/${customerId}/delivery-addresses${listQuery(params)}`,
    { signal },
  );
}

export function createCustomerDeliveryAddress(
  customerId: string,
  input: CustomerDeliveryAddressCreateInput,
): Promise<CustomerDeliveryAddressOut> {
  return apiMutation<CustomerDeliveryAddressOut>(
    `${BASE}/customers/${customerId}/delivery-addresses`,
    { body: input },
  );
}

export function updateCustomerDeliveryAddress(
  address: Pick<CustomerDeliveryAddressOut, "id" | "customer_id" | "version">,
  input: CustomerDeliveryAddressUpdateInput,
): Promise<CustomerDeliveryAddressOut> {
  return apiMutation<CustomerDeliveryAddressOut>(
    `${BASE}/customers/${address.customer_id}/delivery-addresses/${address.id}`,
    {
      method: "PATCH",
      body: input,
      headers: { "If-Match": `"${address.version}"` },
    },
  );
}

/**
 * Customer credit hold (O2C-24, `partners:customer:hold`). Holds are
 * changed only through these reasoned commands, never through the
 * customer create/update payloads (feature 25 chunk 3).
 */
export function setCustomerCreditHold(
  customerId: string,
  hold: boolean,
  reason: string,
): Promise<ApiResult<CustomerOut>> {
  const action = hold ? "hold" : "unhold";
  return apiMutationWithMeta<CustomerOut>(
    `${BASE}/customers/${customerId}/${action}`,
    { method: "POST", body: { reason } },
  );
}

// ---------------------------------------------------------------------------
// Customer groups
// ---------------------------------------------------------------------------

export function listCustomerGroups(
  params: CustomerGroupListParams = {},
  signal?: AbortSignal,
): Promise<PageEnvelope<CustomerGroupOut>> {
  return apiRequest<PageEnvelope<CustomerGroupOut>>(
    `${BASE}/customer-groups${listQuery(params)}`,
    { signal },
  );
}

export function getCustomerGroupRecord(
  groupId: string,
  signal?: AbortSignal,
): Promise<ApiResult<CustomerGroupOut>> {
  return apiRequestWithMeta<CustomerGroupOut>(
    `${BASE}/customer-groups/${groupId}`,
    { signal },
  );
}

export function createCustomerGroup(
  input: CustomerGroupCreateInput,
): Promise<CustomerGroupOut> {
  return apiMutation<CustomerGroupOut>(`${BASE}/customer-groups`, {
    body: input,
  });
}

export function updateCustomerGroup(
  groupId: string,
  input: CustomerGroupUpdateInput,
  etag: string,
): Promise<ApiResult<CustomerGroupOut>> {
  return apiMutationWithMeta<CustomerGroupOut>(
    `${BASE}/customer-groups/${groupId}`,
    { method: "PATCH", body: input, headers: { "If-Match": etag } },
  );
}

export function deactivateCustomerGroup(
  groupId: string,
): Promise<CustomerGroupOut> {
  return apiMutation<CustomerGroupOut>(
    `${BASE}/customer-groups/${groupId}/deactivate`,
    { body: {} },
  );
}

// ---------------------------------------------------------------------------
// Payment terms
// ---------------------------------------------------------------------------

export function listIncoterms(signal?: AbortSignal): Promise<IncotermOut[]> {
  return apiRequest<IncotermOut[]>(`${BASE}/incoterms`, { signal });
}

export function setIncotermActive(
  rule: IncotermOut,
  isActive: boolean,
): Promise<ApiResult<IncotermOut>> {
  return apiMutationWithMeta<IncotermOut>(
    `${BASE}/incoterms/${rule.code}/${rule.version}`,
    {
      method: "PATCH",
      body: { is_active: isActive },
      headers: { "If-Match": `"${rule.row_version}"` },
    },
  );
}

export function listPaymentTerms(
  params: PaymentTermListParams = {},
  signal?: AbortSignal,
): Promise<PageEnvelope<PaymentTermOut>> {
  return apiRequest<PageEnvelope<PaymentTermOut>>(
    `${BASE}/payment-terms${listQuery(params)}`,
    { signal },
  );
}

export function getPaymentTermRecord(
  paymentTermId: string,
  signal?: AbortSignal,
): Promise<ApiResult<PaymentTermOut>> {
  return apiRequestWithMeta<PaymentTermOut>(
    `${BASE}/payment-terms/${paymentTermId}`,
    { signal },
  );
}

export function createPaymentTerm(
  input: PaymentTermCreateInput,
): Promise<PaymentTermOut> {
  return apiMutation<PaymentTermOut>(`${BASE}/payment-terms`, { body: input });
}

export function updatePaymentTerm(
  paymentTermId: string,
  input: PaymentTermUpdateInput,
  etag: string,
): Promise<ApiResult<PaymentTermOut>> {
  return apiMutationWithMeta<PaymentTermOut>(
    `${BASE}/payment-terms/${paymentTermId}`,
    { method: "PATCH", body: input, headers: { "If-Match": etag } },
  );
}

export function deactivatePaymentTerm(
  paymentTermId: string,
): Promise<PaymentTermOut> {
  return apiMutation<PaymentTermOut>(
    `${BASE}/payment-terms/${paymentTermId}/deactivate`,
    { body: {} },
  );
}

// ---------------------------------------------------------------------------
// Payment methods (amendment — CRUD + deactivate, patterned on payment terms)
// ---------------------------------------------------------------------------

export function listPaymentMethods(
  params: PaymentMethodListParams = {},
  signal?: AbortSignal,
): Promise<PageEnvelope<PaymentMethodOut>> {
  return apiRequest<PageEnvelope<PaymentMethodOut> | PaymentMethodOut[]>(
    `${BASE}/payment-methods${listQuery(params)}`,
    { signal },
  ).then((payload) =>
    Array.isArray(payload)
      ? {
          data: payload,
          pagination: {
            page: 1,
            page_size: payload.length > 0 ? payload.length : 20,
            total: payload.length,
            pages: 1,
          },
        }
      : payload,
  );
}

export function getPaymentMethodRecord(
  paymentMethodId: string,
  signal?: AbortSignal,
): Promise<ApiResult<PaymentMethodOut>> {
  return apiRequestWithMeta<PaymentMethodOut>(
    `${BASE}/payment-methods/${paymentMethodId}`,
    { signal },
  );
}

export function createPaymentMethod(
  input: PaymentMethodCreateInput,
): Promise<PaymentMethodOut> {
  return apiMutation<PaymentMethodOut>(`${BASE}/payment-methods`, {
    body: input,
  });
}

export function updatePaymentMethod(
  paymentMethodId: string,
  input: PaymentMethodUpdateInput,
  etag: string | null,
): Promise<ApiResult<PaymentMethodOut>> {
  if (etag) {
    return apiMutationWithMeta<PaymentMethodOut>(
      `${BASE}/payment-methods/${paymentMethodId}`,
      { method: "PATCH", body: input, headers: { "If-Match": etag } },
    );
  }
  return apiMutationWithMeta<PaymentMethodOut>(
    `${BASE}/payment-methods/${paymentMethodId}`,
    { method: "PATCH", body: input },
  );
}

export function deactivatePaymentMethod(
  paymentMethodId: string,
): Promise<PaymentMethodOut> {
  return apiMutation<PaymentMethodOut>(
    `${BASE}/payment-methods/${paymentMethodId}/deactivate`,
    { body: {} },
  );
}
