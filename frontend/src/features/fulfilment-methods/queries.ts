import { queryOptions } from "@tanstack/react-query";

import {
  getCompanyDefaultFulfilmentMethod,
  getFulfilmentMethodRecord,
  listFulfilmentMethods,
  type FulfilmentMethodListParams,
} from "./api";

export const fulfilmentMethodKeys = {
  list: (params: FulfilmentMethodListParams) =>
    ["sales", "fulfilment-methods", params] as const,
  detail: (methodId: string) =>
    ["sales", "fulfilment-method", methodId] as const,
  companyDefault: () => ["sales", "fulfilment-method", "company-default"] as const,
};

export function fulfilmentMethodsQueryOptions(
  params: FulfilmentMethodListParams = {},
) {
  return queryOptions({
    queryKey: fulfilmentMethodKeys.list(params),
    queryFn: ({ signal }) => listFulfilmentMethods(params, signal),
  });
}

export function fulfilmentMethodQueryOptions(methodId: string) {
  return queryOptions({
    queryKey: fulfilmentMethodKeys.detail(methodId),
    queryFn: ({ signal }) => getFulfilmentMethodRecord(methodId, signal),
    enabled: Boolean(methodId),
  });
}

export function companyDefaultFulfilmentMethodQueryOptions() {
  return queryOptions({
    queryKey: fulfilmentMethodKeys.companyDefault(),
    queryFn: ({ signal }) => getCompanyDefaultFulfilmentMethod(signal),
  });
}
