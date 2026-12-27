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
    return `SUPPLIER: ${name ?? template.supplier_id}`;
  }
  if (template.customer_id) {
    const name = names.customerNames.get(template.customer_id);
    return `CUSTOMER: ${name ?? template.customer_id}`;
  }
  return "GLOBAL";
}

function defaultBadge(template: TemplateOut): string {
  if (!template.is_default) {
    return "—";
  }
  return template.supplier_id || template.customer_id ? "[ PARTY DEFAULT ]" : "[ DEFAULT ]";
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
      showToast("TEMPLATE ACTIVATED.");
      invalidateDocumentQueries(queryClient);
    },
    onError: (error) =>
      showToast(apiErrorMessage(error, "THE TEMPLATE COULD NOT BE ACTIVATED.")),
  });

  const deactivate = useMutation({
    mutationFn: (templateId: string) => deactivateTemplate(templateId),
    onSuccess: () => {
      showToast("TEMPLATE DEACTIVATED.");
      setDeactivateTarget(null);
      setConfirmError(null);
      invalidateDocumentQueries(queryClient);
    },
    onError: (error) =>
      setConfirmError(apiErrorMessage(error, "THE TEMPLATE COULD NOT BE DEACTIVATED.")),
  });

  const setDefault = useMutation({
    mutationFn: (templateId: string) => setDefaultTemplate(templateId),
    onSuccess: () => {
      showToast("TEMPLATE DEFAULT UPDATED.");
      invalidateDocumentQueries(queryClient);
    },
    onError: (error) =>
      showToast(apiErrorMessage(error, "THE TEMPLATE DEFAULT COULD NOT BE SET.")),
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
      showToast("TEMPLATE CREATED.");
      void navigate({
        to: "/system/document-designer/$templateId",
        params: { templateId: result.data.id },
      });
    },
    onError: (error) =>
      setCreateError(apiErrorMessage(error, "THE TEMPLATE COULD NOT BE CREATED.")),
  });

  const onCreate = () => {
    setCreateError(null);
    if (!newName.trim()) {
      setCreateError("A TEMPLATE NAME IS REQUIRED.");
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
        title="DOCUMENT DESIGNER"
        subtitle="PRINT TEMPLATES PER DOCUMENT TYPE"
        breadcrumbs={[{ label: "SYSTEM" }, { label: "DOCUMENT DESIGNER" }]}
        actions={
          <Button variant="primary" onClick={() => setCreateOpen(true)}>
            [ NEW TEMPLATE ]
          </Button>
        }
      />

      {templatesQuery.isPending ? (
        <div className="empty-state">
          <strong>LOADING TEMPLATES</strong>
          READING THE DOCUMENT TEMPLATES.
        </div>
      ) : templatesQuery.isError ? (
        <Panel aria-labelledby="templates-error">
          <PanelHead title="DOCUMENT TEMPLATES" id="templates-error" meta="[ ! ]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!] {apiErrorMessage(templatesQuery.error, "THE TEMPLATES COULD NOT BE LOADED.")}
            </div>
            <div className="form-actions">
              <Button onClick={() => void templatesQuery.refetch()}>[ RETRY ]</Button>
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
                meta={`[ ${String(rows.length).padStart(2, "0")} ]`}
              />
              <PanelBody>
                {rows.length === 0 ? (
                  <p className="cell-sub">NO TEMPLATES FOR THIS TYPE.</p>
                ) : (
                  <div className="table-scroll">
                    <table className="data-table">
                      <caption className="sr-only">
                        {DOCUMENT_TYPE_LABELS[documentType]} templates
                      </caption>
                      <thead>
                        <tr>
                          <th scope="col">NAME</th>
                          <th scope="col">SCOPE</th>
                          <th scope="col">DEFAULT</th>
                          <th scope="col">ACTIVE</th>
                          <th scope="col" className="num">VERSION</th>
                          <th scope="col">UPDATED</th>
                          <th scope="col" className="col-actions">ACTIONS</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((template) => (
                          <tr key={template.id}>
                            <td>{template.name}</td>
                            <td>{scopeLabel(template, names)}</td>
                            <td>{defaultBadge(template)}</td>
                            <td>{template.is_active ? "[ ACTIVE ]" : "[ INACTIVE ]"}</td>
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
                                  [ DESIGN ]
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
                                    [ DEACTIVATE ]
                                  </Button>
                                ) : (
                                  <Button
                                    size="sm"
                                    disabled={activate.isPending}
                                    onClick={() => activate.mutate(template.id)}
                                  >
                                    [ ACTIVATE ]
                                  </Button>
                                )}
                                <Button
                                  size="sm"
                                  disabled={template.is_default || setDefault.isPending}
                                  onClick={() => setDefault.mutate(template.id)}
                                >
                                  [ SET DEFAULT ]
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
            <span className="dialog-eyebrow">NEW</span>
            <h2 id={titleId} className="dialog-title">NEW TEMPLATE</h2>
            <p className="dialog-sub">
              PARTY ASSIGNMENT IS FIXED AT CREATION. LEAVE IT EMPTY FOR A GLOBAL TEMPLATE.
            </p>
          </div>
          <Button
            size="sm"
            disabled={create.isPending}
            onClick={() => setCreateOpen(false)}
            aria-label="Close new template dialog"
          >
            [ X ]
          </Button>
        </div>
        <div className="dialog-body">
          {createError ? (
            <div className="error-state" role="alert">
              [!] {createError}
            </div>
          ) : null}
          <div className="form-grid">
            <Field label="NAME" htmlFor="new-template-name" required>
              <Input
                id="new-template-name"
                aria-label="Template name"
                autoComplete="off"
                maxLength={100}
                value={newName}
                onChange={(event) => setNewName(event.target.value)}
              />
            </Field>
            <Field label="DOCUMENT TYPE" htmlFor="new-template-type" required>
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
                label="SUPPLIER ASSIGNMENT"
                htmlFor="new-template-party"
                hint="EMPTY MEANS GLOBAL (ALL SUPPLIERS)"
              >
                <Select
                  id="new-template-party"
                  aria-label="Supplier assignment"
                  value={newPartyId}
                  onChange={(event) => setNewPartyId(event.target.value)}
                >
                  <option value="">GLOBAL — NO SUPPLIER</option>
                  {partyOptions.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.code} · {row.name}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : isCustomerDocument(newType) ? (
              <Field
                label="CUSTOMER ASSIGNMENT"
                htmlFor="new-template-party"
                hint="EMPTY MEANS GLOBAL (ALL CUSTOMERS)"
              >
                <Select
                  id="new-template-party"
                  aria-label="Customer assignment"
                  value={newPartyId}
                  onChange={(event) => setNewPartyId(event.target.value)}
                >
                  <option value="">GLOBAL — NO CUSTOMER</option>
                  {partyOptions.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.code} · {row.name}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : (
              <p className="cell-sub">LABEL TEMPLATES ARE NEVER PARTY-SCOPED.</p>
            )}
          </div>
        </div>
        <div className="dialog-foot">
          <Button disabled={create.isPending} onClick={() => setCreateOpen(false)}>
            [ CANCEL ]
          </Button>
          <Button variant="primary" disabled={create.isPending} onClick={onCreate}>
            {create.isPending ? "[ CREATING ... ]" : "[ CREATE ]"}
          </Button>
        </div>
      </Dialog>

      <ConfirmDialog
        open={deactivateTarget !== null}
        title="DEACTIVATE TEMPLATE"
        description={
          deactivateTarget
            ? `${deactivateTarget.name}. DEACTIVATED TEMPLATES CANNOT BE USED FOR PRINTING OR PDFS.`
            : undefined
        }
        confirmLabel="[ DEACTIVATE ]"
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
