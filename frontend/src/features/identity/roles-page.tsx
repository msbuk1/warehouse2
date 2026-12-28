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
        throw new Error("Select a role first.");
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
      showToast("Role saved.");
    },
    onError: (cause) => {
      setError(cause instanceof ApiError ? cause.message : "The role could not be saved.");
    },
  });

  const columns: DataTableColumn<RoleRecord>[] = [
    {
      key: "code",
      header: "Code",
      render: (role) => <span className="sku">{role.code}</span>,
    },
    {
      key: "name",
      header: "Name",
      render: (role) => role.name,
    },
    {
      key: "mfa",
      header: "MFA",
      render: (role) =>
        role.requires_mfa ? (
          <StatusPill tone="warning">Required</StatusPill>
        ) : (
          <StatusPill tone="muted">Optional</StatusPill>
        ),
    },
    {
      key: "count",
      header: "Scopes",
      numeric: true,
      render: (role) => role.permissions.length,
    },
    {
      key: "actions",
      header: "Action",
      render: (role) => (
        <button
          type="button"
          className="row-action"
          onClick={() => {
            selectRole(role);
          }}
        >
          Edit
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
        title="Roles"
        subtitle="Permission bundles · Effective grants are the union"
        breadcrumbs={[{ label: "System" }, { label: "Roles" }]}
        actions={
          canManage ? (
            <Button variant="primary" onClick={startCreate}>
              New role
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
          aria-label="Role save bar"
        >
          <div className="role-save-bar-context">
            <span className="mini-label">Role</span>
            <strong>
              {creating ? "New role" : `Edit ${selectedRole?.code ?? ""}`}
            </strong>
          </div>
          <span
            className="role-save-count"
            data-testid="role-save-count"
            aria-live="polite"
          >
            {editor.permissionCodes.length} scopes selected
          </span>
          <Button
            variant="primary"
            data-testid="role-save-submit"
            disabled={!canManage || save.isPending}
            onClick={() => save.mutate()}
          >
            {save.isPending ? "Saving…" : "Save role"}
          </Button>
        </div>
      ) : null}
      <div className="identity-stack">
        <Panel aria-labelledby="role-list-title" className="identity-role-list">
          <PanelHead
            title="Role bundles"
            id="role-list-title"
            meta={rolesQuery.data ? `${rolesQuery.data.length} roles` : "Loading"}
          />
          {rolesQuery.isPending ? (
            <div className="empty-state">Loading roles…</div>
          ) : rolesQuery.isError ? (
            <div className="panel-body">
              <div className="error-state" role="alert">
                Roles could not be loaded.
              </div>
            </div>
          ) : (
            <DataTable
              columns={columns}
              rows={rolesQuery.data}
              getRowKey={(role) => role.id}
              caption="Roles with code, name, MFA requirement and permission count."
              onRowClick={(role) => {
                selectRole(role);
              }}
            />
          )}
        </Panel>

        <Panel aria-labelledby="role-editor-title" className="identity-role-editor">
          <PanelHead
            title={creating ? "New role" : selectedRole ? `Edit ${selectedRole.code}` : "Role editor"}
            id="role-editor-title"
            meta={creating ? "Create" : selectedRole ? "Edit" : "Select a role"}
          />
          <PanelBody>
            {!creating && !selectedRole ? (
              <div className="empty-state">
                <strong>No role selected</strong>
                Choose a role from the list or create a new one.
              </div>
            ) : (
              <div className="form-section identity-form-section">
                <div className="form-grid identity-form-grid">
                  <Field label="Code" htmlFor="role-code" required>
                    <Input
                      id="role-code"
                      value={editor.code}
                      disabled={!creating}
                      onChange={(event) =>
                        setEditor((current) => ({ ...current, code: event.target.value }))
                      }
                    />
                  </Field>
                  <Field label="Name" htmlFor="role-name" required>
                    <Input
                      id="role-name"
                      value={editor.name}
                      disabled={!canManage}
                      onChange={(event) =>
                        setEditor((current) => ({ ...current, name: event.target.value }))
                      }
                    />
                  </Field>
                  <Field label="Description" htmlFor="role-description" className="field--full">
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
                      <span>Require MFA</span>
                    </label>
                  </div>
                </div>
                {!creating ? (
                  <Field
                    label="SoD override reason"
                    htmlFor="role-sod-override-reason"
                    hint="Required when the bundle gives a holder both create and approve duties"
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
                  <div className="empty-state">Loading permissions…</div>
                ) : permissionsQuery.isError ? (
                  <div className="error-state" role="alert">
                    The permission catalogue could not be loaded.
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
