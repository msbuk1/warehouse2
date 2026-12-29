import { useMemo, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId } from "react";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
import { customersQueryOptions, suppliersQueryOptions } from "@/features/partners/queries";
import { t } from "@/lib/labels";
import {
  activateTemplate,
  apiErrorMessage,
  createTemplate,
  deactivateTemplate,
  setDefaultTemplate,
} from "./api";
import {
  DOCUMENT_TYPE_LABELS,
  DOCUMENT_TYPES,
} from "./constants";
import { invalidateDocumentQueries, templatesQueryOptions } from "./queries";
import {
  pageDefaultsFor,
  seedLayoutFor,
  type DocumentType,
  type TemplateOut,
} from "./schemas";

function formatStamp(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toISOString().replace("T", " ").slice(0, 16);
}

interface PartyNameMaps {
  supplierNames: Map<string, string>;
  customerNames: Map<string, string>;
}

function scopeLabel(template: TemplateOut, names: PartyNameMaps): string {
  if (template.supplier_id) {
    const name = names.supplierNames.get(template.supplier_id);
    return t("documents.supplier-name", "Supplier: {name}", { name: name ?? template.supplier_id });
  }
  if (template.customer_id) {
    const name = names.customerNames.get(template.customer_id);
    return t("documents.customer-name", "Customer: {name}", { name: name ?? template.customer_id });
  }
  return t("documents.global", "Global");
}

function defaultBadge(template: TemplateOut): string {
  if (!template.is_default) {
    return "—";
  }
  return template.supplier_id || template.customer_id ? t("documents.party-default", "Party default") : t("documents.template-default", "Default");
}

const isCustomerDocument = (type: DocumentType) =>
  type === "sales_order_acknowledgement" || type === "sales_invoice";

export function TemplateListPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const titleId = useId();

  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newType, setNewType] = useState<DocumentType>("purchase_order");
  const [newPartyId, setNewPartyId] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [deactivateTarget, setDeactivateTarget] = useState<TemplateOut | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  const templatesQuery = useQuery(templatesQueryOptions({}));
  const suppliersQuery = useQuery(suppliersQueryOptions({ pageSize: 100 }));
  const customersQuery = useQuery(customersQueryOptions({ pageSize: 100 }));

  const names = useMemo<PartyNameMaps>(
    () => ({
      supplierNames: new Map(
        (suppliersQuery.data?.data ?? []).map((row) => [row.id, `${row.code} · ${row.name}`]),
      ),
      customerNames: new Map(
        (customersQuery.data?.data ?? []).map((row) => [row.id, `${row.code} · ${row.name}`]),
      ),
    }),
    [customersQuery.data, suppliersQuery.data],
  );

  const grouped = useMemo(() => {
    const map = new Map<DocumentType, TemplateOut[]>();
    for (const type of DOCUMENT_TYPES) {
      map.set(type, []);
    }
    for (const template of templatesQuery.data ?? []) {
      map.get(template.document_type)?.push(template);
    }
    return map;
  }, [templatesQuery.data]);

  const activate = useMutation({
    mutationFn: (templateId: string) => activateTemplate(templateId),
    onSuccess: () => {
      showToast(t("documents.template-activated", "Template activated."));
      invalidateDocumentQueries(queryClient);
    },
    onError: (error) =>
      showToast(apiErrorMessage(error, t("documents.the-template-could-not-be-activated", "The template could not be activated."))),
  });

  const deactivate = useMutation({
    mutationFn: (templateId: string) => deactivateTemplate(templateId),
    onSuccess: () => {
      showToast(t("documents.template-deactivated", "Template deactivated."));
      setDeactivateTarget(null);
      setConfirmError(null);
      invalidateDocumentQueries(queryClient);
    },
    onError: (error) =>
      setConfirmError(apiErrorMessage(error, t("documents.the-template-could-not-be-deactivated", "The template could not be deactivated."))),
  });

  const setDefault = useMutation({
    mutationFn: (templateId: string) => setDefaultTemplate(templateId),
    onSuccess: () => {
      showToast(t("documents.template-default-updated", "Template default updated."));
      invalidateDocumentQueries(queryClient);
    },
    onError: (error) =>
      showToast(apiErrorMessage(error, t("documents.the-template-default-could-not-be-set", "The template default could not be set."))),
  });

  const create = useMutation({
    mutationFn: () => {
      const page = pageDefaultsFor(newType);
      return createTemplate({
        document_type: newType,
        name: newName.trim(),
        supplier_id: newType === "purchase_order" && newPartyId ? newPartyId : null,
        customer_id:
          isCustomerDocument(newType) && newPartyId ? newPartyId : null,
        page_width_mm: page.widthMm,
        page_height_mm: page.heightMm,
        margin_mm: page.marginMm,
        layout: seedLayoutFor(newType),
        is_active: true,
      });
    },
    onSuccess: (result) => {
      invalidateDocumentQueries(queryClient, result.data.id);
      setCreateOpen(false);
      setCreateError(null);
      setNewName("");
      setNewPartyId("");
      showToast(t("common.template-created", "Template created."));
      void navigate({
        to: "/system/document-designer/$templateId",
        params: { templateId: result.data.id },
      });
    },
    onError: (error) =>
      setCreateError(apiErrorMessage(error, t("documents.the-template-could-not-be-created", "The template could not be created."))),
  });

  const onCreate = () => {
    setCreateError(null);
    if (!newName.trim()) {
      setCreateError(t("documents.a-template-name-is-required", "A template name is required."));
      return;
    }
    create.mutate();
  };

  const partyOptions =
    newType === "purchase_order"
      ? (suppliersQuery.data?.data ?? []).filter((row) => row.is_active)
      : isCustomerDocument(newType)
        ? (customersQuery.data?.data ?? []).filter((row) => row.is_active)
        : [];

  return (
    <>
      <PageHeader
        title={t("documents.document-designer", "Document designer")}
        subtitle={t("documents.print-templates-per-document-type", "Print templates per document type")}
        breadcrumbs={[{ label: t("common.system", "System") }, { label: t("documents.document-designer", "Document designer") }]}
        actions={
          <Button variant="primary" onClick={() => setCreateOpen(true)}>
            {t("common.new-template", "New template")}
          </Button>
        }
      />

      {templatesQuery.isPending ? (
        <div className="empty-state">
          <strong>{t("documents.loading-templates", "Loading templates")}</strong>
          {t("documents.reading-the-document-templates", "Reading the document templates.")}
        </div>
      ) : templatesQuery.isError ? (
        <Panel aria-labelledby="templates-error">
          <PanelHead title={t("documents.document-templates", "Document templates")} id="templates-error" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(templatesQuery.error, t("documents.the-templates-could-not-be-loaded", "The templates could not be loaded."))}
            </div>
            <div className="form-actions">
              <Button onClick={() => void templatesQuery.refetch()}>{t("common.action-retry", "Retry")}</Button>
            </div>
          </PanelBody>
        </Panel>
      ) : (
        DOCUMENT_TYPES.map((documentType) => {
          const rows = grouped.get(documentType) ?? [];
          return (
            <Panel key={documentType} aria-labelledby={`templates-${documentType}`}>
              <PanelHead
                title={DOCUMENT_TYPE_LABELS[documentType]}
                id={`templates-${documentType}`}
                meta={`${String(rows.length).padStart(2, "0")}`}
              />
              <PanelBody>
                {rows.length === 0 ? (
                  <p className="cell-sub">{t("documents.no-templates-for-this-type", "No templates for this type.")}</p>
                ) : (
                  <div className="table-scroll">
                    <table className="data-table">
                      <caption className="sr-only">
                        {t(
                          "documents.document-type-templates",
                          "{documentType} templates",
                          { documentType: DOCUMENT_TYPE_LABELS[documentType] },
                        )}
                      </caption>
                      <thead>
                        <tr>
                          <th scope="col">{t("common.name", "Name")}</th>
                          <th scope="col">{t("common.scope", "Scope")}</th>
                          <th scope="col">{t("common.default", "Default")}</th>
                          <th scope="col">{t("common.active", "Active")}</th>
                          <th scope="col" className="num">{t("common.version", "Version")}</th>
                          <th scope="col">{t("common.updated", "Updated")}</th>
                          <th scope="col" className="col-actions">{t("common.actions", "Actions")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((template) => (
                          <tr key={template.id}>
                            <td>{template.name}</td>
                            <td>{scopeLabel(template, names)}</td>
                            <td>{defaultBadge(template)}</td>
                            <td>{template.is_active ? t("common.active", "Active") : t("common.inactive", "Inactive")}</td>
                            <td className="num">{template.version}</td>
                            <td>{formatStamp(template.updated_at)}</td>
                            <td className="col-actions">
                              <span className="row-actions">
                                <Link
                                  className="btn btn-sm"
                                  to="/system/document-designer/$templateId"
                                  params={{ templateId: template.id }}
                                  aria-label={t("documents.design-template", "Design {template}", { template: template.name })}
                                >
                                  {t("documents.design", "Design")}
                                </Link>
                                {template.is_active ? (
                                  <Button
                                    size="sm"
                                    disabled={deactivate.isPending}
                                    onClick={() => {
                                      setConfirmError(null);
                                      setDeactivateTarget(template);
                                    }}
                                  >
                                    {t("common.action-deactivate", "Deactivate")}
                                  </Button>
                                ) : (
                                  <Button
                                    size="sm"
                                    disabled={activate.isPending}
                                    onClick={() => activate.mutate(template.id)}
                                  >
                                    {t("common.action-activate", "Activate")}
                                  </Button>
                                )}
                                <Button
                                  size="sm"
                                  disabled={template.is_default || setDefault.isPending}
                                  onClick={() => setDefault.mutate(template.id)}
                                >
                                  {t("documents.set-default", "Set default")}
                                </Button>
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </PanelBody>
            </Panel>
          );
        })
      )}

      <Dialog
        open={createOpen}
        onClose={() => {
          if (!create.isPending) {
            setCreateOpen(false);
            setCreateError(null);
          }
        }}
        aria-labelledby={titleId}
      >
        <div className="dialog-head">
          <div className="dialog-head-main">
            <span className="dialog-eyebrow">{t("common.new", "New")}</span>
            <h2 id={titleId} className="dialog-title">{t("common.new-template", "New template")}</h2>
            <p className="dialog-sub">
              {t(
                "documents.party-assignment-is-fixed-at-creation-leave",
                "Party assignment is fixed at creation. Leave it empty for a global template.",
              )}
            </p>
          </div>
          <Button
            size="sm"
            disabled={create.isPending}
            onClick={() => setCreateOpen(false)}
            aria-label={t("documents.close-new-template-dialog", "Close new template dialog")}
          >
            ×
          </Button>
        </div>
        <div className="dialog-body">
          {createError ? (
            <div className="error-state" role="alert">
              {createError}
            </div>
          ) : null}
          <div className="form-grid">
            <Field label={t("common.name", "Name")} htmlFor="new-template-name" required>
              <Input
                id="new-template-name"
                aria-label={t("documents.template-name", "Template name")}
                autoComplete="off"
                maxLength={100}
                value={newName}
                onChange={(event) => setNewName(event.target.value)}
              />
            </Field>
            <Field label={t("documents.document-type", "Document type")} htmlFor="new-template-type" required>
              <Select
                id="new-template-type"
                aria-label={t("documents.document-type", "Document type")}
                value={newType}
                onChange={(event) => {
                  setNewType(event.target.value as DocumentType);
                  setNewPartyId("");
                }}
              >
                {DOCUMENT_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {DOCUMENT_TYPE_LABELS[type]}
                  </option>
                ))}
              </Select>
            </Field>
            {newType === "purchase_order" ? (
              <Field
                label={t("documents.supplier-assignment", "Supplier assignment")}
                htmlFor="new-template-party"
                hint={t("documents.empty-means-global-for-all-suppliers", "Empty means global, for all suppliers")}
              >
                <Select
                  id="new-template-party"
                  aria-label={t("documents.supplier-assignment", "Supplier assignment")}
                  value={newPartyId}
                  onChange={(event) => setNewPartyId(event.target.value)}
                >
                  <option value="">{t("documents.global-no-supplier", "Global — no supplier")}</option>
                  {partyOptions.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.code} · {row.name}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : isCustomerDocument(newType) ? (
              <Field
                label={t("documents.customer-assignment", "Customer assignment")}
                htmlFor="new-template-party"
                hint={t("documents.empty-means-global-for-all-customers", "Empty means global, for all customers")}
              >
                <Select
                  id="new-template-party"
                  aria-label={t("documents.customer-assignment", "Customer assignment")}
                  value={newPartyId}
                  onChange={(event) => setNewPartyId(event.target.value)}
                >
                  <option value="">{t("documents.global-no-customer", "Global — no customer")}</option>
                  {partyOptions.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.code} · {row.name}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : (
              <p className="cell-sub">{t("documents.label-templates-are-never-party-scoped", "Label templates are never party-scoped.")}</p>
            )}
          </div>
        </div>
        <div className="dialog-foot">
          <Button disabled={create.isPending} onClick={() => setCreateOpen(false)}>
            {t("common.action-cancel", "Cancel")}
          </Button>
          <Button variant="primary" disabled={create.isPending} onClick={onCreate}>
            {create.isPending ? t("common.action-creating", "Creating…") : t("documents.action-create", "Create")}
          </Button>
        </div>
      </Dialog>

      <ConfirmDialog
        open={deactivateTarget !== null}
        title={t("documents.deactivate-template", "Deactivate template")}
        description={
          deactivateTarget
            ? t("documents.confirm-deactivate-template", "{name}. Deactivated templates cannot be used for printing or PDFs.", { name: deactivateTarget.name })
            : undefined
        }
        confirmLabel={t("common.action-deactivate", "Deactivate")}
        busy={deactivate.isPending}
        error={confirmError}
        onConfirm={() => {
          if (deactivateTarget) {
            deactivate.mutate(deactivateTarget.id);
          }
        }}
        onClose={() => {
          if (!deactivate.isPending) {
            setDeactivateTarget(null);
            setConfirmError(null);
          }
        }}
      />
    </>
  );
}
