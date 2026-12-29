import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { Field } from "@/components/ui/field";
import { Select } from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
import { t } from "@/lib/labels";
import { apiErrorMessage, setDefaultTemplate } from "./api";
import { invalidateDocumentQueries, templatesQueryOptions } from "./queries";

export interface PartyDesignSectionProps {
  partyKind: "supplier" | "customer";
  partyId?: string;
  ordinal?: string;
}

/**
 * Party-scoped purchase-order / acknowledgement design (DOC connection
 * model). Changing the select calls set-default; there is no unset-default
 * on the backend, so the placeholder option (shown when no party design is
 * the default) is deliberately not selectable — picking it is a no-op.
 */
export function PartyDesignSection({ partyKind, partyId, ordinal = "08" }: PartyDesignSectionProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [chosenId, setChosenId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const documentType =
    partyKind === "supplier" ? "purchase_order" : "sales_order_acknowledgement";
  const title = partyKind === "supplier" ? t("documents.purchase-order-design", "Purchase order design") : t("documents.acknowledgement-design", "Acknowledgement design");
  const standardLabel =
    partyKind === "supplier"
      ? t(
        "documents.no-party-design-standard-po-template-is",
        "No party design — standard PO template is used",
      )
      : t(
        "documents.no-party-design-standard-acknowledgement-template-is",
        "No party design — standard acknowledgement template is used",
      );

  const templatesQuery = useQuery({
    ...templatesQueryOptions({
      documentType,
      activeOnly: true,
      ...(partyKind === "supplier" ? { supplierId: partyId } : { customerId: partyId }),
    }),
    enabled: Boolean(partyId),
  });

  const templates = useMemo(
    () => templatesQuery.data ?? [],
    [templatesQuery.data],
  );
  const partyDefaultId = useMemo(
    () =>
      templates.find(
        (row) =>
          row.is_default &&
          (partyKind === "supplier"
            ? row.supplier_id === partyId
            : row.customer_id === partyId),
      )?.id ?? "",
    [partyId, partyKind, templates],
  );
  const selectedId = chosenId ?? partyDefaultId;

  const setDefault = useMutation({
    mutationFn: (templateId: string) => setDefaultTemplate(templateId),
    onSuccess: () => {
      setError(null);
      showToast(t("documents.party-design-default-updated", "Party design default updated."));
      invalidateDocumentQueries(queryClient);
    },
    onError: (err) => {
      setError(apiErrorMessage(err, t(
        "documents.the-party-design-default-could-not-be",
        "The party design default could not be set.",
      )));
    },
  });

  if (!partyId) {
    return null;
  }

  return (
    <section className="form-section" aria-labelledby={`party-design-${partyKind}`}>
      <div className="form-section-head">
        <span className="ordinal">{ordinal}</span>
        <h2 id={`party-design-${partyKind}`}>{title}</h2>
        <span className="panel-meta">{t("documents.document-designer", "Document designer")}</span>
      </div>
      <div className="form-grid">
        <Field
          label={partyKind === "supplier" ? t("documents.po-template", "PO template") : t("documents.acknowledgement-template", "Acknowledgement template")}
          htmlFor={`party-design-${partyKind}-template`}
          hint={
            templates.length === 0
              ? standardLabel
              : t(
                "documents.setting-a-template-makes-it-this-partys",
                "Setting a template makes it this party's default design.",
              )
          }
          error={error ?? undefined}
        >
          <Select
            id={`party-design-${partyKind}-template`}
            aria-label={title}
            value={selectedId}
            disabled={templatesQuery.isPending || setDefault.isPending}
            onChange={(event) => {
              const next = event.target.value;
              if (!next) {
                return;
              }
              setChosenId(next);
              setDefault.mutate(next);
            }}
          >
            <option value="" disabled>
              {standardLabel}
            </option>
            {templates.map((template) => (
              <option key={template.id} value={template.id}>
                {template.name}
                {template.is_default ? ` ${t("documents.default", "default")}` : ""}
              </option>
            ))}
          </Select>
        </Field>
        <div>
          <Link className="btn" to="/system/document-designer">
            {t("documents.open-document-designer", "Open document designer")}
          </Link>
          {templatesQuery.isError ? (
            <p className="field-error" role="alert">
              {apiErrorMessage(templatesQuery.error, t("documents.templates-could-not-be-loaded", "Templates could not be loaded."))}
            </p>
          ) : null}
        </div>
      </div>
    </section>
  );
}
