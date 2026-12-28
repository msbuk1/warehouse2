import type { IncotermValues } from "./api";

export const NO_INCOTERM: IncotermValues = {
  incoterm_code: null,
  incoterm_version: null,
  incoterm_location: null,
};

/** The three stored values from any record that carries them. */
export function incotermOf(record: Partial<IncotermValues>): IncotermValues {
  return {
    incoterm_code: record.incoterm_code ?? null,
    incoterm_version: record.incoterm_version ?? null,
    incoterm_location: record.incoterm_location ?? null,
  };
}

/** What to save: the place trimmed, and nothing at all without a term. */
export function cleanIncoterm(value: IncotermValues): IncotermValues {
  return value.incoterm_code
    ? { ...value, incoterm_location: value.incoterm_location?.trim() || null }
    : NO_INCOTERM;
}
