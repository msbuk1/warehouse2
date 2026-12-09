import {
  apiMutation,
  apiMutationWithMeta,
  apiRequest,
  apiRequestWithMeta,
  type ApiResult,
} from "@/lib/api/client";
import type {
  DeterminationTraceEntry,
  EffectiveAccountOut,
  PageEnvelope,
} from "@/features/ledger/api";
import type {
  ChargeAccountRole,
  ChargeAppliesPer,
  ChargeBasis,
  ChargeSide,
} from "./constants";

/**
 * Hand-written client for feature 06C (document charges, X-28). Field names
 * mirror `backend/app/domains/charges/schemas.py` exactly: the description
 * field is `description`, `rate` is a decimal string (NUMERIC(18,4) server
 * side), and writes follow the ledger pattern — `apiMutation` sends an
 * Idempotency-Key, PATCH sends the loaded ETag as If-Match when present.
 * The calculate endpoint is the fixed contract for the follow-up backend
 * route; calculation is server-authoritative, amounts arrive as decimal
 * strings and are never recomputed here.
 */

export type { ChargeAccountRole, ChargeAppliesPer, ChargeBasis, ChargeSide };

export interface ChargeDefinitionOut {
  id: string;
  code: string;
  description: string | null;
  side: string;
  basis: string;
  applies_per: string;
  rate: string;
  vat_code_id: string | null;
  account_role: string;
  valid_from: string | null;
  valid_to: string | null;
  is_active: boolean;
  version: number;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
}

export interface ChargeDefinitionCreateInput {
  code: string;
  description?: string | null;
  side: ChargeSide;
  basis: ChargeBasis;
  applies_per: ChargeAppliesPer;
  rate: string;
  vat_code_id?: string | null;
  account_role: ChargeAccountRole;
  valid_from?: string | null;
  valid_to?: string | null;
  is_active?: boolean;
}

export interface ChargeDefinitionUpdateInput {
  code?: string;
  description?: string | null;
  side?: ChargeSide;
  basis?: ChargeBasis;
  applies_per?: ChargeAppliesPer;
  rate?: string;
  vat_code_id?: string | null;
  account_role?: ChargeAccountRole;
  valid_from?: string | null;
  valid_to?: string | null;
  is_active?: boolean;
}

export interface ChargeListParams {
  page?: number;
  pageSize?: number;
  search?: string;
  isActive?: boolean;
  side?: string;
  basis?: string;
  appliesPer?: string;
  accountRole?: string;
}

/** One entered-document line fed to the calculation service (stock qty). */
export interface ChargeCalculateLineInput {
  product_id: string;
  quantity_stock: string;
  is_stock?: boolean;
}

export interface ChargeCalculateInput {
  definition_id: string;
  document_date?: string;
  lines: ChargeCalculateLineInput[];
  /** Fulfilled-quantity overrides keyed by zero-based line index. */
  fulfilled_quantities?: Record<string, string>;
}

export interface ChargeCalculateOut {
  definition_id: string;
  basis_quantity: string;
  amount: string;
  vat_code_id: string | null;
  vat_rate_pct: string | null;
  account_id: string | null;
  account_code: string | null;
  account_name: string | null;
  account_role: string;
  source: string;
  rule_id: string | null;
  trace: DeterminationTraceEntry[];
}

/**
 * One document charge snapshot as the shared panel carries it: definition
 * fields snapshotted at entry time (mirroring `DocumentChargeMixin` in the
 * backend), the server-calculated basis quantity and amount, the VAT and
 * resolved-account outcome of the calculate call, and any override.
 */
export interface DocumentChargeSnapshot {
  charge_definition_id: string;
  definition_code: string;
  definition_name: string | null;
  side: string;
  basis: string;
  applies_per: string;
  rate: string;
  basis_quantity: string;
  amount: string;
  vat_code_id: string | null;
  vat_rate_pct: string | null;
  account_role: string;
  account_id: string | null;
  account_code?: string | null;
  account_name?: string | null;
  override_amount: string | null;
  override_reason: string | null;
  is_overridden: boolean;
}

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

/** Tolerates either the paginated envelope or a plain array payload. */
function normalizePage<T>(payload: PageEnvelope<T> | T[]): PageEnvelope<T> {
  if (Array.isArray(payload)) {
    return {
      data: payload,
      pagination: {
        page: 1,
        page_size: payload.length > 0 ? payload.length : 20,
        total: payload.length,
        pages: 1,
      },
    };
  }
  return payload;
}

export function listChargeDefinitions(
  params: ChargeListParams = {},
  signal?: AbortSignal,
): Promise<PageEnvelope<ChargeDefinitionOut>> {
  const query = queryString({
    page: params.page,
    page_size: params.pageSize,
    search: params.search,
    is_active: params.isActive,
    side: params.side || undefined,
    basis: params.basis || undefined,
    applies_per: params.appliesPer || undefined,
    account_role: params.accountRole || undefined,
  });
  return apiRequest<PageEnvelope<ChargeDefinitionOut> | ChargeDefinitionOut[]>(
    `${BASE}/charge-definitions${query}`,
    { signal },
  ).then(normalizePage);
}

export function getChargeDefinition(
  definitionId: string,
  signal?: AbortSignal,
): Promise<ApiResult<ChargeDefinitionOut>> {
  return apiRequestWithMeta<ChargeDefinitionOut>(
    `${BASE}/charge-definitions/${definitionId}`,
    { signal },
  );
}

export function createChargeDefinition(
  input: ChargeDefinitionCreateInput,
): Promise<ChargeDefinitionOut> {
  return apiMutation<ChargeDefinitionOut>(`${BASE}/charge-definitions`, {
    body: input,
  });
}

export async function updateChargeDefinition(
  definitionId: string,
  input: ChargeDefinitionUpdateInput,
  etag: string | null,
): Promise<ChargeDefinitionOut> {
  if (etag) {
    const result = await apiMutationWithMeta<ChargeDefinitionOut>(
      `${BASE}/charge-definitions/${definitionId}`,
      { method: "PATCH", body: input, headers: { "If-Match": etag } },
    );
    return result.data;
  }
  return apiMutation<ChargeDefinitionOut>(
    `${BASE}/charge-definitions/${definitionId}`,
    { method: "PATCH", body: input },
  );
}

export function deactivateChargeDefinition(
  definitionId: string,
): Promise<ChargeDefinitionOut> {
  return apiMutation<ChargeDefinitionOut>(
    `${BASE}/charge-definitions/${definitionId}/deactivate`,
    { body: {} },
  );
}

/**
 * The effective posting account for one definition (06A resolution with the
 * charge_definition dimension); an UNRESOLVED payload shows as NOT SET.
 */
export function getChargeEffectiveAccount(
  definitionId: string,
  onDate?: string | null,
  signal?: AbortSignal,
): Promise<EffectiveAccountOut> {
  const query = queryString({ on_date: onDate || undefined });
  return apiRequest<EffectiveAccountOut>(
    `${BASE}/charge-definitions/${definitionId}/effective-account${query}`,
    { signal },
  );
}

/** Server-authoritative calculation for the shared charges panel. */
export function calculateCharge(
  input: ChargeCalculateInput,
): Promise<ChargeCalculateOut> {
  return apiMutation<ChargeCalculateOut>(
    `${BASE}/charge-definitions/calculate`,
    { body: input },
  );
}
