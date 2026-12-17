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
      showToast("ROLE SAVED.");
    },
    onError: (cause) => {
      setError(cause instanceof ApiError ? cause.message : "THE ROLE COULD NOT BE SAVED.");
    },
  });

  const columns: DataTableColumn<RoleRecord>[] = [
    {
      key: "code",
      header: "CODE",
      render: (role) => <span className="sku">{role.code}</span>,
    },
    {
      key: "name",
      header: "NAME",
      render: (role) => role.name,
    },
    {
      key: "mfa",
      header: "MFA",
      render: (role) =>
        role.requires_mfa ? (
          <StatusPill tone="warning">REQUIRED</StatusPill>
        ) : (
          <StatusPill tone="muted">OPTIONAL</StatusPill>
        ),
    },
    {
      key: "count",
      header: "SCOPES",
      numeric: true,
      render: (role) => role.permissions.length,
    },
    {
      key: "actions",
      header: "ACTION",
      render: (role) => (
        <button
          type="button"
          className="row-action"
          onClick={() => {
            selectRole(role);
          }}
        >
          [ EDIT ]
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
        title="ROLES"
        subtitle="PERMISSION BUNDLES · EFFECTIVE GRANTS ARE THE UNION"
        breadcrumbs={[{ label: "SYSTEM" }, { label: "ROLES" }]}
        actions={
          canManage ? (
            <Button variant="primary" onClick={startCreate}>
              [ NEW ROLE ]
            </Button>
          ) : undefined
        }
      />
      {error ? (
        <div className="error-state" role="alert">
          [!] {error}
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
            <span className="mini-label">ROLE</span>
            <strong>
              {creating ? "NEW ROLE" : `EDIT ${selectedRole?.code ?? ""}`}
            </strong>
          </div>
          <span
            className="role-save-count"
            data-testid="role-save-count"
            aria-live="polite"
          >
            {editor.permissionCodes.length} SCOPES SELECTED
          </span>
          <Button
            variant="primary"
            data-testid="role-save-submit"
            disabled={!canManage || save.isPending}
            onClick={() => save.mutate()}
          >
            {save.isPending ? "[ SAVING ... ]" : "[ SAVE ROLE ]"}
          </Button>
        </div>
      ) : null}
      <div className="identity-stack">
        <Panel aria-labelledby="role-list-title" className="identity-role-list">
          <PanelHead
            title="ROLE BUNDLES"
            id="role-list-title"
            meta={rolesQuery.data ? `${rolesQuery.data.length} ROLES` : "LOADING"}
          />
          {rolesQuery.isPending ? (
            <div className="empty-state">LOADING ROLES ...</div>
          ) : rolesQuery.isError ? (
            <div className="panel-body">
              <div className="error-state" role="alert">
                [!] ROLES COULD NOT BE LOADED.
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
            title={creating ? "NEW ROLE" : selectedRole ? `EDIT ${selectedRole.code}` : "ROLE EDITOR"}
            id="role-editor-title"
            meta={creating ? "CREATE" : selectedRole ? "EDIT" : "SELECT A ROLE"}
          />
          <PanelBody>
            {!creating && !selectedRole ? (
              <div className="empty-state">
                <strong>NO ROLE SELECTED</strong>
                CHOOSE A ROLE FROM THE LIST OR CREATE A NEW ONE.
              </div>
            ) : (
              <div className="form-section identity-form-section">
                <div className="form-grid identity-form-grid">
                  <Field label="CODE" htmlFor="role-code" required>
                    <Input
                      id="role-code"
                      value={editor.code}
                      disabled={!creating}
                      onChange={(event) =>
                        setEditor((current) => ({ ...current, code: event.target.value }))
                      }
                    />
                  </Field>
                  <Field label="NAME" htmlFor="role-name" required>
                    <Input
                      id="role-name"
                      value={editor.name}
                      disabled={!canManage}
                      onChange={(event) =>
                        setEditor((current) => ({ ...current, name: event.target.value }))
                      }
                    />
                  </Field>
                  <Field label="DESCRIPTION" htmlFor="role-description" className="field--full">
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
                      <span>REQUIRE MFA</span>
                    </label>
                  </div>
                </div>
                {!creating ? (
                  <Field
                    label="SOD OVERRIDE REASON"
                    htmlFor="role-sod-override-reason"
                    hint="REQUIRED WHEN THE BUNDLE GIVES A HOLDER BOTH CREATE AND APPROVE DUTIES"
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
                  <div className="empty-state">LOADING PERMISSIONS ...</div>
                ) : permissionsQuery.isError ? (
                  <div className="error-state" role="alert">
                    [!] THE PERMISSION CATALOGUE COULD NOT BE LOADED.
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
