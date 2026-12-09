import { queryOptions, type QueryClient } from "@tanstack/react-query";

import {
  createChargeDefinition,
  deactivateChargeDefinition,
  getChargeDefinition,
  getChargeEffectiveAccount,
  listChargeDefinitions,
  updateChargeDefinition,
  type ChargeDefinitionCreateInput,
  type ChargeDefinitionUpdateInput,
  type ChargeListParams,
} from "./api";

export const chargeKeys = {
  definitions: (params: ChargeListParams = {}) =>
    ["charges", "charge-definitions", params] as const,
  definition: (definitionId: string) =>
    ["charges", "charge-definition", definitionId] as const,
  effectiveAccount: (definitionId: string) =>
    ["charges", "effective-account", definitionId] as const,
};

export function chargeDefinitionsQueryOptions(params: ChargeListParams = {}) {
  return queryOptions({
    queryKey: chargeKeys.definitions(params),
    queryFn: ({ signal }) => listChargeDefinitions(params, signal),
  });
}

export function chargeDefinitionQueryOptions(definitionId: string) {
  return queryOptions({
    queryKey: chargeKeys.definition(definitionId),
    queryFn: ({ signal }) => getChargeDefinition(definitionId, signal),
    enabled: Boolean(definitionId),
  });
}

export function chargeEffectiveAccountQueryOptions(
  definitionId: string,
  enabled = true,
) {
  return queryOptions({
    queryKey: chargeKeys.effectiveAccount(definitionId),
    queryFn: ({ signal }) => getChargeEffectiveAccount(definitionId, null, signal),
    enabled: enabled && Boolean(definitionId),
  });
}

function invalidateCharges(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: ["charges"] });
}

export async function createChargeDefinitionAndInvalidate(
  queryClient: QueryClient,
  input: ChargeDefinitionCreateInput,
) {
  const created = await createChargeDefinition(input);
  invalidateCharges(queryClient);
  return created;
}

export async function updateChargeDefinitionAndInvalidate(
  queryClient: QueryClient,
  definitionId: string,
  input: ChargeDefinitionUpdateInput,
  etag: string | null,
) {
  const updated = await updateChargeDefinition(definitionId, input, etag);
  invalidateCharges(queryClient);
  return updated;
}

export async function deactivateChargeDefinitionAndInvalidate(
  queryClient: QueryClient,
  definitionId: string,
) {
  const updated = await deactivateChargeDefinition(definitionId);
  invalidateCharges(queryClient);
  return updated;
}
