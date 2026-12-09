import { queryOptions } from "@tanstack/react-query";

import {
  getCustomerPriceRecord,
  getDiscountRecord,
  getPriceListRecord,
  listCustomerPrices,
  listDiscounts,
  listPriceLists,
  type CustomerPriceListParams,
  type DiscountListParams,
  type PriceListListParams,
} from "./api";

export const pricingKeys = {
  priceLists: (params: PriceListListParams) =>
    ["pricing", "price-lists", params] as const,
  priceList: (priceListId: string) =>
    ["pricing", "price-list", priceListId] as const,
  customerPrices: (params: CustomerPriceListParams) =>
    ["pricing", "customer-prices", params] as const,
  customerPrice: (customerPriceId: string) =>
    ["pricing", "customer-price", customerPriceId] as const,
  discounts: (params: DiscountListParams) =>
    ["pricing", "discounts", params] as const,
  discount: (discountId: string) =>
    ["pricing", "discount", discountId] as const,
};

export function priceListsQueryOptions(params: PriceListListParams = {}) {
  return queryOptions({
    queryKey: pricingKeys.priceLists(params),
    queryFn: ({ signal }) => listPriceLists(params, signal),
  });
}

export function priceListQueryOptions(priceListId: string) {
  return queryOptions({
    queryKey: pricingKeys.priceList(priceListId),
    queryFn: ({ signal }) => getPriceListRecord(priceListId, signal),
    enabled: Boolean(priceListId),
  });
}

export function customerPricesQueryOptions(
  params: CustomerPriceListParams = {},
) {
  return queryOptions({
    queryKey: pricingKeys.customerPrices(params),
    queryFn: ({ signal }) => listCustomerPrices(params, signal),
  });
}

export function customerPriceQueryOptions(customerPriceId: string) {
  return queryOptions({
    queryKey: pricingKeys.customerPrice(customerPriceId),
    queryFn: ({ signal }) => getCustomerPriceRecord(customerPriceId, signal),
    enabled: Boolean(customerPriceId),
  });
}

export function discountsQueryOptions(params: DiscountListParams = {}) {
  return queryOptions({
    queryKey: pricingKeys.discounts(params),
    queryFn: ({ signal }) => listDiscounts(params, signal),
  });
}

export function discountQueryOptions(discountId: string) {
  return queryOptions({
    queryKey: pricingKeys.discount(discountId),
    queryFn: ({ signal }) => getDiscountRecord(discountId, signal),
    enabled: Boolean(discountId),
  });
}
