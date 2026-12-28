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
    return `Supplier: ${name ?? template.supplier_id}`;
  }
  if (template.customer_id) {
    const name = names.customerNames.get(template.customer_id);
    return `Customer: ${name ?? template.customer_id}`;
  }
  return "Global";
}

function defaultBadge(template: TemplateOut): string {
  if (!template.is_default) {
    return "—";
  }
  return template.supplier_id || template.customer_id ? "Party default" : "Default";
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
      showToast("Template activated.");
      invalidateDocumentQueries(queryClient);
    },
    onError: (error) =>
      showToast(apiErrorMessage(error, "The template could not be activated.")),
  });

  const deactivate = useMutation({
    mutationFn: (templateId: string) => deactivateTemplate(templateId),
    onSuccess: () => {
      showToast("Template deactivated.");
      setDeactivateTarget(null);
      setConfirmError(null);
      invalidateDocumentQueries(queryClient);
    },
    onError: (error) =>
      setConfirmError(apiErrorMessage(error, "The template could not be deactivated.")),
  });

  const setDefault = useMutation({
    mutationFn: (templateId: string) => setDefaultTemplate(templateId),
    onSuccess: () => {
      showToast("Template default updated.");
      invalidateDocumentQueries(queryClient);
    },
    onError: (error) =>
      showToast(apiErrorMessage(error, "The template default could not be set.")),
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
      showToast("Template created.");
      void navigate({
        to: "/system/document-designer/$templateId",
        params: { templateId: result.data.id },
      });
    },
    onError: (error) =>
      setCreateError(apiErrorMessage(error, "The template could not be created.")),
  });

  const onCreate = () => {
    setCreateError(null);
    if (!newName.trim()) {
      setCreateError("A template name is required.");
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
        title="Document designer"
        subtitle="Print templates per document type"
        breadcrumbs={[{ label: "System" }, { label: "Document designer" }]}
        actions={
          <Button variant="primary" onClick={() => setCreateOpen(true)}>
            New template
          </Button>
        }
      />

      {templatesQuery.isPending ? (
        <div className="empty-state">
          <strong>Loading templates</strong>
          Reading the document templates.
        </div>
      ) : templatesQuery.isError ? (
        <Panel aria-labelledby="templates-error">
          <PanelHead title="Document templates" id="templates-error" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(templatesQuery.error, "The templates could not be loaded.")}
            </div>
            <div className="form-actions">
              <Button onClick={() => void templatesQuery.refetch()}>Retry</Button>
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
                  <p className="cell-sub">No templates for this type.</p>
                ) : (
                  <div className="table-scroll">
                    <table className="data-table">
                      <caption className="sr-only">
                        {DOCUMENT_TYPE_LABELS[documentType]} templates
                      </caption>
                      <thead>
                        <tr>
                          <th scope="col">Name</th>
                          <th scope="col">Scope</th>
                          <th scope="col">Default</th>
                          <th scope="col">Active</th>
                          <th scope="col" className="num">Version</th>
                          <th scope="col">Updated</th>
                          <th scope="col" className="col-actions">Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((template) => (
                          <tr key={template.id}>
                            <td>{template.name}</td>
                            <td>{scopeLabel(template, names)}</td>
                            <td>{defaultBadge(template)}</td>
                            <td>{template.is_active ? "Active" : "Inactive"}</td>
                            <td className="num">{template.version}</td>
                            <td>{formatStamp(template.updated_at)}</td>
                            <td className="col-actions">
                              <span className="row-actions">
                                <Link
                                  className="btn btn-sm"
                                  to="/system/document-designer/$templateId"
                                  params={{ templateId: template.id }}
                                  aria-label={`Design ${template.name}`}
                                >
                                  Design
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
                                    Deactivate
                                  </Button>
                                ) : (
                                  <Button
                                    size="sm"
                                    disabled={activate.isPending}
                                    onClick={() => activate.mutate(template.id)}
                                  >
                                    Activate
                                  </Button>
                                )}
                                <Button
                                  size="sm"
                                  disabled={template.is_default || setDefault.isPending}
                                  onClick={() => setDefault.mutate(template.id)}
                                >
                                  Set default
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
            <span className="dialog-eyebrow">New</span>
            <h2 id={titleId} className="dialog-title">New template</h2>
            <p className="dialog-sub">
              Party assignment is fixed at creation. Leave it empty for a global template.
            </p>
          </div>
          <Button
            size="sm"
            disabled={create.isPending}
            onClick={() => setCreateOpen(false)}
            aria-label="Close new template dialog"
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
            <Field label="Name" htmlFor="new-template-name" required>
              <Input
                id="new-template-name"
                aria-label="Template name"
                autoComplete="off"
                maxLength={100}
                value={newName}
                onChange={(event) => setNewName(event.target.value)}
              />
            </Field>
            <Field label="Document type" htmlFor="new-template-type" required>
              <Select
                id="new-template-type"
                aria-label="Document type"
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
                label="Supplier assignment"
                htmlFor="new-template-party"
                hint="Empty means global, for all suppliers"
              >
                <Select
                  id="new-template-party"
                  aria-label="Supplier assignment"
                  value={newPartyId}
                  onChange={(event) => setNewPartyId(event.target.value)}
                >
                  <option value="">Global — no supplier</option>
                  {partyOptions.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.code} · {row.name}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : isCustomerDocument(newType) ? (
              <Field
                label="Customer assignment"
                htmlFor="new-template-party"
                hint="Empty means global, for all customers"
              >
                <Select
                  id="new-template-party"
                  aria-label="Customer assignment"
                  value={newPartyId}
                  onChange={(event) => setNewPartyId(event.target.value)}
                >
                  <option value="">Global — no customer</option>
                  {partyOptions.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.code} · {row.name}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : (
              <p className="cell-sub">Label templates are never party-scoped.</p>
            )}
          </div>
        </div>
        <div className="dialog-foot">
          <Button disabled={create.isPending} onClick={() => setCreateOpen(false)}>
            Cancel
          </Button>
          <Button variant="primary" disabled={create.isPending} onClick={onCreate}>
            {create.isPending ? "Creating…" : "Create"}
          </Button>
        </div>
      </Dialog>

      <ConfirmDialog
        open={deactivateTarget !== null}
        title="Deactivate template"
        description={
          deactivateTarget
            ? `${deactivateTarget.name}. Deactivated templates cannot be used for printing or PDFs.`
            : undefined
        }
        confirmLabel="Deactivate"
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
