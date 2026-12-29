import { useQuery } from "@tanstack/react-query";

import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { t } from "@/lib/labels";
import type { IncotermOut, IncotermValues } from "./api";
import { NO_INCOTERM } from "./incoterm";
import { incotermsQueryOptions } from "./queries";

function optionKey(code: string | null, version: string | null): string {
  return code && version ? `${code}-${version}` : "";
}

export interface IncotermFieldsProps {
  idPrefix: string;
  value: IncotermValues;
  onChange: (value: IncotermValues) => void;
  /** partners:supplier:view — needed to read the list. */
  canView?: boolean;
  disabled: boolean;
  hint?: string;
}

/** Delivery terms: a rule picked from the master list, and its named place (SIT-06). */
export function IncotermFields({
  idPrefix,
  value,
  onChange,
  canView = true,
  disabled,
  hint,
}: IncotermFieldsProps) {
  const query = useQuery({ ...incotermsQueryOptions(), enabled: canView });
  const rules = query.data ?? [];
  const locked = disabled || !canView;
  const selectedKey = optionKey(value.incoterm_code, value.incoterm_version);
  const keyOf = (rule: IncotermOut) => optionKey(rule.code, rule.version);
  const selected = rules.find((rule) => keyOf(rule) === selectedKey);
  // A record keeps a rule that has since been deactivated.
  const offered = rules.filter((rule) => rule.is_active || rule === selected);
  const groups = [
    { mode: "ANY", label: t("partners.any-transport", "Any transport") },
    { mode: "SEA", label: t("partners.sea-and-inland-waterway-only", "Sea and inland waterway only") },
  ];

  return (
    <>
      <Field
        label={t("partners.delivery-terms", "Delivery terms")}
        htmlFor={`${idPrefix}-incoterm`}
        hint={canView ? hint : t(
          "partners.choosing-delivery-terms-requires-partners-supplier-view",
          "Choosing delivery terms requires partners:supplier:view.",
        )}
        error={query.isError ? t("partners.the-delivery-terms-could-not-be-loaded", "The delivery terms could not be loaded.") : undefined}
      >
        <Select
          id={`${idPrefix}-incoterm`}
          disabled={locked}
          value={selectedKey}
          onChange={(event) => {
            const rule = rules.find((candidate) => keyOf(candidate) === event.target.value);
            onChange(
              rule
                ? { ...value, incoterm_code: rule.code, incoterm_version: rule.version }
                : NO_INCOTERM,
            );
          }}
        >
          <option value="">—</option>
          {selectedKey && !selected ? (
            <option value={selectedKey}>
              {value.incoterm_code} {value.incoterm_version}
            </option>
          ) : null}
          {groups.map((group) => (
            <optgroup key={group.mode} label={group.label}>
              {offered
                .filter((rule) => rule.transport_mode === group.mode)
                .map((rule) => (
                  <option key={keyOf(rule)} value={keyOf(rule)}>
                    {rule.code} {rule.version} · {rule.name}
                  </option>
                ))}
            </optgroup>
          ))}
        </Select>
      </Field>
      <Field
        label={t("partners.named-place", "Named place")}
        htmlFor={`${idPrefix}-incoterm-location`}
        hint={
          selected?.requires_named_place && !value.incoterm_location?.trim()
            ? t("partners.these-delivery-terms-need-a-place", "These delivery terms need a place")
            : undefined
        }
      >
        <Input
          id={`${idPrefix}-incoterm-location`}
          autoComplete="off"
          maxLength={100}
          disabled={locked || !selectedKey}
          value={value.incoterm_location ?? ""}
          placeholder={t("partners.e-g-port-of-felixstowe", "e.g. Port of Felixstowe")}
          onChange={(event) => onChange({ ...value, incoterm_location: event.target.value })}
        />
      </Field>
    </>
  );
}
