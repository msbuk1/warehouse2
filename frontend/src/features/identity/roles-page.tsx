import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import {
  createRole,
  setRolePermissions,
  updateRole,
  type RoleRecord,
} from "@/lib/api/identity";
import { ApiError } from "@/lib/api/client";
import {
  identityKeys,
  permissionsQueryOptions,
  rolesQueryOptions,
} from "@/features/identity/queries";
import { PermissionPicker } from "@/features/identity/permission-picker";
import { t } from "@/lib/labels";

export interface RolesPageProps {
  canManage: boolean;
}

interface EditorState {
  code: string;
  name: string;
  description: string;
  requiresMfa: boolean;
  permissionCodes: string[];
  sodOverrideReason: string;
}

const EMPTY_EDITOR: EditorState = {
  code: "",
  name: "",
  description: "",
  requiresMfa: false,
  permissionCodes: [],
  sodOverrideReason: "",
};

export function RolesPage({ canManage }: RolesPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const rolesQuery = useQuery(rolesQueryOptions());
  const permissionsQuery = useQuery(permissionsQueryOptions());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [editor, setEditor] = useState<EditorState>(EMPTY_EDITOR);
  const [error, setError] = useState<string | null>(null);

  const selectedRole = useMemo(
    () => rolesQuery.data?.find((role) => role.id === selectedId) ?? null,
    [rolesQuery.data, selectedId],
  );

  const selectRole = (role: RoleRecord) => {
    setCreating(false);
    setSelectedId(role.id);
    setEditor({
      code: role.code,
      name: role.name,
      description: role.description,
      requiresMfa: role.requires_mfa,
      permissionCodes: role.permissions,
      sodOverrideReason: "",
    });
  };

  const save = useMutation({
    mutationFn: async () => {
      if (creating) {
        return createRole({
          code: editor.code,
          name: editor.name,
          description: editor.description,
          requires_mfa: editor.requiresMfa,
          permission_codes: editor.permissionCodes,
        });
      }
      if (!selectedId) {
        throw new Error(t("identity.select-a-role-first", "Select a role first."));
      }
      await updateRole(selectedId, {
        name: editor.name,
        description: editor.description,
        requires_mfa: editor.requiresMfa,
      });
      const sodOverrideReason = editor.sodOverrideReason.trim();
      return setRolePermissions(
        selectedId,
        editor.permissionCodes,
        sodOverrideReason.length >= 3 ? sodOverrideReason : undefined,
      );
    },
    onSuccess: (role) => {
      setError(null);
      setCreating(false);
      setSelectedId(role.id);
      void queryClient.invalidateQueries({ queryKey: identityKeys.roles });
      showToast(t("identity.role-saved", "Role saved."));
    },
    onError: (cause) => {
      setError(cause instanceof ApiError ? cause.message : t("identity.the-role-could-not-be-saved", "The role could not be saved."));
    },
  });

  const columns: DataTableColumn<RoleRecord>[] = [
    {
      key: "code",
      header: t("common.code", "Code"),
      render: (role) => <span className="sku">{role.code}</span>,
    },
    {
      key: "name",
      header: t("common.name", "Name"),
      render: (role) => role.name,
    },
    {
      key: "mfa",
      header: t("identity.mfa", "MFA"),
      render: (role) =>
        role.requires_mfa ? (
          <StatusPill tone="warning">{t("common.required", "Required")}</StatusPill>
        ) : (
          <StatusPill tone="muted">{t("common.optional", "Optional")}</StatusPill>
        ),
    },
    {
      key: "count",
      header: t("identity.scopes", "Scopes"),
      numeric: true,
      render: (role) => role.permissions.length,
    },
    {
      key: "actions",
      header: t("common.action", "Action"),
      render: (role) => (
        <button
          type="button"
          className="row-action"
          onClick={() => {
            selectRole(role);
          }}
        >
          {t("common.action-edit", "Edit")}
        </button>
      ),
    },
  ];

  const startCreate = () => {
    setCreating(true);
    setSelectedId(null);
    setEditor(EMPTY_EDITOR);
  };

  return (
    <>
      <PageHeader
        title={t("identity.roles", "Roles")}
        subtitle={t(
          "identity.permission-bundles-effective-grants-are-the-union",
          "Permission bundles · Effective grants are the union",
        )}
        breadcrumbs={[{ label: t("common.system", "System") }, { label: t("identity.roles", "Roles") }]}
        actions={
          canManage ? (
            <Button variant="primary" onClick={startCreate}>
              {t("identity.new-role", "New role")}
            </Button>
          ) : undefined
        }
      />
      {error ? (
        <div className="error-state" role="alert">
          {error}
        </div>
      ) : null}
      {creating || selectedRole ? (
        <div
          className="role-save-bar"
          data-testid="role-save-bar"
          role="region"
          aria-label={t("identity.role-save-bar", "Role save bar")}
        >
          <div className="role-save-bar-context">
            <span className="mini-label">{t("common.role", "Role")}</span>
            <strong>
              {creating ? t("identity.new-role", "New role") : t(
                "identity.edit-selected-role",
                "Edit {selectedRole}",
                { selectedRole: selectedRole?.code ?? "" },
              )}
            </strong>
          </div>
          <span
            className="role-save-count"
            data-testid="role-save-count"
            aria-live="polite"
          >
            {t(
              "identity.permission-codes-scopes-selected",
              "{permissionCodes} scopes selected",
              { permissionCodes: editor.permissionCodes.length },
            )}
          </span>
          <Button
            variant="primary"
            data-testid="role-save-submit"
            disabled={!canManage || save.isPending}
            onClick={() => save.mutate()}
          >
            {save.isPending ? t("common.action-saving", "Saving…") : t("identity.save-role", "Save role")}
          </Button>
        </div>
      ) : null}
      <div className="identity-stack">
        <Panel aria-labelledby="role-list-title" className="identity-role-list">
          <PanelHead
            title={t("identity.role-bundles", "Role bundles")}
            id="role-list-title"
            meta={rolesQuery.data ? t("identity.count-roles", "{count} roles", { count: rolesQuery.data.length }) : t("common.loading", "Loading")}
          />
          {rolesQuery.isPending ? (
            <div className="empty-state">{t("identity.loading-roles", "Loading roles…")}</div>
          ) : rolesQuery.isError ? (
            <div className="panel-body">
              <div className="error-state" role="alert">
                {t("identity.roles-could-not-be-loaded", "Roles could not be loaded.")}
              </div>
            </div>
          ) : (
            <DataTable
              columns={columns}
              rows={rolesQuery.data}
              getRowKey={(role) => role.id}
              caption={t(
                "identity.roles-with-code-name-mfa-requirement-and",
                "Roles with code, name, MFA requirement and permission count.",
              )}
              onRowClick={(role) => {
                selectRole(role);
              }}
            />
          )}
        </Panel>

        <Panel aria-labelledby="role-editor-title" className="identity-role-editor">
          <PanelHead
            title={creating ? t("identity.new-role", "New role") : selectedRole ? t("identity.edit-selected-role", "Edit {selectedRole}", { selectedRole: selectedRole.code }) : t("identity.role-editor", "Role editor")}
            id="role-editor-title"
            meta={creating ? t("common.create", "Create") : selectedRole ? t("common.edit", "Edit") : t("identity.select-a-role", "Select a role")}
          />
          <PanelBody>
            {!creating && !selectedRole ? (
              <div className="empty-state">
                <strong>{t("identity.no-role-selected", "No role selected")}</strong>
                {t("identity.choose-a-role-from-the-list-or", "Choose a role from the list or create a new one.")}
              </div>
            ) : (
              <div className="form-section identity-form-section">
                <div className="form-grid identity-form-grid">
                  <Field label={t("common.code", "Code")} htmlFor="role-code" required>
                    <Input
                      id="role-code"
                      value={editor.code}
                      disabled={!creating}
                      onChange={(event) =>
                        setEditor((current) => ({ ...current, code: event.target.value }))
                      }
                    />
                  </Field>
                  <Field label={t("common.name", "Name")} htmlFor="role-name" required>
                    <Input
                      id="role-name"
                      value={editor.name}
                      disabled={!canManage}
                      onChange={(event) =>
                        setEditor((current) => ({ ...current, name: event.target.value }))
                      }
                    />
                  </Field>
                  <Field label={t("common.description", "Description")} htmlFor="role-description" className="field--full">
                    <Textarea
                      id="role-description"
                      rows={2}
                      value={editor.description}
                      disabled={!canManage}
                      onChange={(event) =>
                        setEditor((current) => ({
                          ...current,
                          description: event.target.value,
                        }))
                      }
                    />
                  </Field>
                  <div className="field field--full identity-check-field">
                    <label className="check-row">
                      <input
                        type="checkbox"
                        checked={editor.requiresMfa}
                        disabled={!canManage}
                        onChange={(event) =>
                          setEditor((current) => ({
                            ...current,
                            requiresMfa: event.target.checked,
                          }))
                        }
                      />
                      <span>{t("identity.require-mfa", "Require MFA")}</span>
                    </label>
                  </div>
                </div>
                {!creating ? (
                  <Field
                    label={t("identity.so-d-override-reason", "SoD override reason")}
                    htmlFor="role-sod-override-reason"
                    hint={t(
                      "identity.required-when-the-bundle-gives-a-holder",
                      "Required when the bundle gives a holder both create and approve duties",
                    )}
                    className="field--full"
                  >
                    <Input
                      id="role-sod-override-reason"
                      disabled={!canManage}
                      value={editor.sodOverrideReason}
                      onChange={(event) =>
                        setEditor((current) => ({
                          ...current,
                          sodOverrideReason: event.target.value,
                        }))
                      }
                    />
                  </Field>
                ) : null}
                {permissionsQuery.isPending ? (
                  <div className="empty-state">{t("identity.loading-permissions", "Loading permissions…")}</div>
                ) : permissionsQuery.isError ? (
                  <div className="error-state" role="alert">
                    {t(
                      "identity.the-permission-catalogue-could-not-be-loaded",
                      "The permission catalogue could not be loaded.",
                    )}
                  </div>
                ) : (
                  <PermissionPicker
                    key={creating ? "new-role" : selectedId ?? "none"}
                    permissions={permissionsQuery.data ?? []}
                    selectedCodes={editor.permissionCodes}
                    onChange={(permissionCodes) =>
                      setEditor((current) => ({ ...current, permissionCodes }))
                    }
                    disabled={!canManage}
                  />
                )}
              </div>
            )}
          </PanelBody>
        </Panel>
      </div>
    </>
  );
}
