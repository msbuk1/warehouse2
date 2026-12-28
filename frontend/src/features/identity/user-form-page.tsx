import { useEffect, useState } from "react";
import { useController, useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { useToast } from "@/components/ui/toast";
import { createUser, resetUserMfa, setUserPermissions, setUserRoles, updateUser } from "@/lib/api/identity";
import { ApiError } from "@/lib/api/client";
import { isReauthenticationRequired } from "@/features/identity/errors";
import { PermissionPicker } from "@/features/identity/permission-picker";
import { ReauthDialog } from "@/features/identity/reauth-dialog";
import {
  identityKeys,
  permissionsQueryOptions,
  rolesQueryOptions,
  userQueryOptions,
} from "@/features/identity/queries";

const schema = z.object({
  login: z.string().trim().min(1, "Login is required.").max(50),
  displayName: z.string().trim().min(1, "Display name is required.").max(100),
  // Amendment: optional email for alerts/notifications; empty -> null.
  email: z
    .string()
    .trim()
    .max(255, "Email must be 255 characters or fewer.")
    .refine(
      (value) => value.trim() === "" || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()),
      "Email must be a valid email address.",
    ),
  password: z.string(),
  isActive: z.boolean(),
  mfaRequired: z.boolean(),
  locationScope: z.string(),
  roleCodes: z.array(z.string()),
  permissionCodes: z.array(z.string()),
  grantReason: z.string(),
  sodOverrideReason: z.string(),
});

type UserFormValues = z.infer<typeof schema>;

const SOD_PERMISSION_PAIRS: Array<[string, string]> = [
  ["purchasing:order:create", "purchasing:order:approve"],
  ["sales:order:create", "sales:order:approve"],
  ["purchasing:planned_po:create", "purchasing:planned_po:release"],
  ["inventory:count:create", "inventory:count:approve"],
];

function hasSodConflict(permissionCodes: Iterable<string>): boolean {
  const codes = new Set(permissionCodes);
  return SOD_PERMISSION_PAIRS.some(
    ([create, approve]) => codes.has(create) && codes.has(approve),
  );
}

export interface UserFormPageProps {
  userId?: string;
  canManage: boolean;
  canGrant: boolean;
  canViewRoles: boolean;
}

export function UserFormPage({
  userId,
  canManage,
  canGrant,
  canViewRoles,
}: UserFormPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const editing = userId !== undefined;
  const [formError, setFormError] = useState<string | null>(null);
  const [reauthOpen, setReauthOpen] = useState(false);
  const userQuery = useQuery({
    ...userQueryOptions(userId ?? "new"),
    enabled: editing,
  });
  const rolesQuery = useQuery({
    ...rolesQueryOptions(),
    enabled: canViewRoles,
  });
  const permissionsQuery = useQuery({
    ...permissionsQueryOptions(),
    enabled: canGrant,
  });

  const {
    register,
    handleSubmit,
    reset,
    control,
    formState: { errors, isSubmitting },
  } = useForm<UserFormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      login: "",
      displayName: "",
      email: "",
      password: "",
      isActive: true,
      mfaRequired: false,
      locationScope: "",
      roleCodes: [],
      permissionCodes: [],
      grantReason: "",
      sodOverrideReason: "",
    },
  });
  const permissionField = useController({ control, name: "permissionCodes" });
  const selectedPermissionCodes = permissionField.field.value ?? [];
  const selectedRoleCodes = useWatch({ control, name: "roleCodes" }) ?? [];
  const assignableRoles = (rolesQuery.data ?? []).filter(
    (role) => !role.is_break_glass,
  );
  const effectivePermissionCodes = new Set(selectedPermissionCodes);
  if (canViewRoles) {
    for (const role of rolesQuery.data ?? []) {
      if (selectedRoleCodes.includes(role.code)) {
        for (const code of role.permissions) {
          effectivePermissionCodes.add(code);
        }
      }
    }
  }
  const sodConflict = hasSodConflict(effectivePermissionCodes);
  // A manager may hold grant rights without the roles view scope, so the role
  // bundles are hidden from this form. Keep the reason field available: the
  // server still computes the effective conflict and may reject the change.
  const showSodOverride = canGrant || sodConflict;

  useEffect(() => {
    const user = userQuery.data;
    if (!user) {
      return;
    }
    reset({
      login: user.login,
      displayName: user.display_name,
      email: user.email ?? "",
      password: "",
      isActive: user.is_active,
      mfaRequired: user.mfa_required,
      locationScope: user.location_scope?.join(", ") ?? "",
      roleCodes: user.roles.map((role) => role.code),
      permissionCodes: user.explicit_permissions,
      grantReason: "",
      sodOverrideReason: "",
    });
  }, [reset, userQuery.data]);

  const resetMfa = useMutation({
    mutationFn: () => resetUserMfa(userId ?? ""),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: identityKeys.user(userId ?? "") });
      showToast("MFA credential reset. The user must enrol again at next sign-in.");
    },
    onError: (error) => {
      if (isReauthenticationRequired(error)) {
        setReauthOpen(true);
        return;
      }
      setFormError(error instanceof ApiError ? error.message : "MFA reset failed.");
    },
  });

  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    if (!canManage) {
      return;
    }
    try {
      const locationScope = values.locationScope
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
      if (editing && userId) {
        const originalGrants = userQuery.data?.explicit_permissions ?? [];
        const grantsChanged =
          canGrant &&
          (values.permissionCodes.length !== originalGrants.length ||
            values.permissionCodes.some(
              (code) => !originalGrants.includes(code),
            ));
        const originalRoles = userQuery.data?.roles.map((role) => role.code) ?? [];
        const rolesChanged =
          values.roleCodes.length !== originalRoles.length ||
          values.roleCodes.some((code) => !originalRoles.includes(code));
        const sodOverrideReason = values.sodOverrideReason.trim();
        if (grantsChanged && values.grantReason.trim().length < 3) {
          setFormError(
            "A reason of at least 3 characters is required when explicit grants change.",
          );
          return;
        }
        if (
          sodConflict &&
          (grantsChanged || rolesChanged) &&
          sodOverrideReason.length < 3
        ) {
          setFormError(
            "A segregation-of-duties override reason is required when the change introduces both create and approve duties.",
          );
          return;
        }
        await updateUser(userId, {
          display_name: values.displayName,
          email: values.email.trim() || null,
          clear_email: values.email.trim().length === 0,
          is_active: values.isActive,
          location_scope: locationScope.length ? locationScope : null,
          clear_location_scope: locationScope.length === 0,
          mfa_required: values.mfaRequired,
        });
        const sodOverrideForRequest =
          sodOverrideReason.length >= 3 ? sodOverrideReason : undefined;
        await setUserRoles(
          userId,
          values.roleCodes,
          undefined,
          sodOverrideForRequest,
        );
        if (grantsChanged) {
          await setUserPermissions(
            userId,
            values.permissionCodes,
            values.grantReason.trim(),
            sodOverrideForRequest,
          );
        }
      } else {
        const grantReason = values.grantReason.trim();
        if (canGrant && values.permissionCodes.length > 0 && grantReason.length < 3) {
          setFormError(
            "A reason of at least 3 characters is required when explicit grants are selected.",
          );
          return;
        }
        if (sodConflict && values.sodOverrideReason.trim().length < 3) {
          setFormError(
            "A segregation-of-duties override reason is required when the effective permissions include both create and approve duties.",
          );
          return;
        }
        const created = await createUser({
          login: values.login,
          display_name: values.displayName,
          email: values.email.trim() || null,
          password: values.password,
          role_codes: values.roleCodes,
          permission_codes: canGrant ? values.permissionCodes : [],
          grant_reason:
            canGrant && values.permissionCodes.length > 0 ? grantReason : null,
          sod_override_reason:
            values.sodOverrideReason.trim().length >= 3
              ? values.sodOverrideReason.trim()
              : null,
          location_scope: locationScope.length ? locationScope : null,
          mfa_required: values.mfaRequired,
        });
        await setUserRoles(
          created.id,
          values.roleCodes,
          undefined,
          values.sodOverrideReason.trim() || undefined,
        );
      }
      await queryClient.invalidateQueries({ queryKey: ["identity", "users"] });
      showToast(editing ? "User updated." : "User created.");
      void navigate({ to: "/admin/users" });
    } catch (error) {
      if (isReauthenticationRequired(error)) {
        setReauthOpen(true);
        return;
      }
      setFormError(error instanceof ApiError ? error.message : "Save failed.");
    }
  });

  const title = editing ? "Edit user" : "New user";
  const canResetMfa = editing && userQuery.data?.mfa_enrolled;

  return (
    <>
      <PageHeader
        title={title}
        subtitle="Login · Roles · MFA · Location scope"
        breadcrumbs={[
          { label: "System" },
          { label: "Users", to: "/admin/users" },
          { label: title },
        ]}
        actions={
          <>
            <Link className="btn" to="/admin/users">
              Cancel
            </Link>
            {canManage ? (
              <Button
                variant="primary"
                type="submit"
                form="user-form"
                disabled={isSubmitting}
              >
                {isSubmitting ? "Saving…" : "Save"}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="user-read-only">
                Read only · identity:users:manage required
              </span>
            )}
          </>
        }
      />
      <form id="user-form" onSubmit={onSubmit} noValidate>
        <div className="identity-stack">
          <div className="identity-span">
            {formError ? (
              <div className="error-state" role="alert">
                {formError}
              </div>
            ) : null}
          </div>
          <Panel aria-labelledby="user-details-title">
            <PanelHead title="Identity" id="user-details-title" meta="01" />
            <PanelBody>
              <div className="form-section identity-form-section">
                <div className="form-grid identity-form-grid">
                  <Field
                    label="Login"
                    htmlFor="user-login"
                    required
                    error={errors.login?.message}
                  >
                    <Input
                      id="user-login"
                      autoComplete="off"
                      disabled={editing || !canManage}
                      {...register("login")}
                    />
                  </Field>
                  <Field
                    label="Display name"
                    htmlFor="user-display-name"
                    required
                    error={errors.displayName?.message}
                  >
                    <Input
                      id="user-display-name"
                      disabled={!canManage}
                      {...register("displayName")}
                    />
                  </Field>
                  <Field
                    label="Email"
                    htmlFor="user-email"
                    hint="Optional · Alerts and notifications only · Login stays the identifier"
                    error={errors.email?.message}
                  >
                    <Input
                      id="user-email"
                      type="email"
                      autoComplete="off"
                      disabled={!canManage}
                      {...register("email")}
                    />
                  </Field>
                  {!editing ? (
                    <Field
                      label="Password"
                      htmlFor="user-password"
                      required
                      hint="At least 12 characters"
                      error={errors.password?.message}
                    >
                      <Input
                        id="user-password"
                        type="password"
                        autoComplete="new-password"
                        {...register("password", {
                          validate: (value) =>
                            value.length >= 12 ||
                            "The password must be at least 12 characters.",
                        })}
                      />
                    </Field>
                  ) : null}
                  <Field
                    label="Location scope"
                    htmlFor="user-location-scope"
                    hint="Comma-separated location codes. Leave blank for all locations."
                  >
                    <Input
                      id="user-location-scope"
                      placeholder="WH1, WH2"
                      disabled={!canManage}
                      {...register("locationScope")}
                    />
                  </Field>
                  <label className="check-row">
                    <input
                      type="checkbox"
                      disabled={!canManage}
                      {...register("isActive")}
                    />
                    <span>Active</span>
                  </label>
                  <label className="check-row">
                    <input
                      type="checkbox"
                      disabled={!canManage}
                      {...register("mfaRequired")}
                    />
                    <span>Require MFA regardless of role</span>
                  </label>
                </div>
                {showSodOverride ? (
                  <Field
                    label="SoD override reason"
                    htmlFor="user-sod-override-reason"
                    hint={
                      sodConflict
                        ? "The effective permissions include create and approve duties. Record why this is safe."
                        : "Required if the server finds a create and approve conflict in a hidden role bundle."
                    }
                    className="field--full"
                  >
                    <Input
                      id="user-sod-override-reason"
                      disabled={!canManage}
                      {...register("sodOverrideReason")}
                    />
                  </Field>
                ) : null}
              </div>
            </PanelBody>
          </Panel>

          <Panel aria-labelledby="user-roles-title">
            <PanelHead title="Roles" id="user-roles-title" meta="02" />
            <PanelBody>
              {!canViewRoles ? (
                <div className="empty-state" data-testid="roles-scope-missing">
                  Role catalogue requires identity:roles:view.
                  {(userQuery.data?.roles ?? []).length > 0
                    ? ` Assigned: ${userQuery.data?.roles.map((role) => role.code).join(", ")}.`
                    : ""}
                </div>
              ) : rolesQuery.isPending ? (
                <div className="empty-state">Loading roles…</div>
              ) : rolesQuery.isError ? (
                <div className="error-state" role="alert">
                  Roles could not be loaded.
                </div>
              ) : assignableRoles.length === 0 ? (
                <div className="empty-state">No roles available.</div>
              ) : (
                <div className="role-check-grid" data-testid="user-role-grid">
                  {assignableRoles.map((role) => (
                    <label key={role.id} className="check-row role-check-row">
                      <input
                        type="checkbox"
                        value={role.code}
                        disabled={!canManage}
                        {...register("roleCodes")}
                      />
                      <span>
                        {role.code} · {role.name}
                        {role.requires_mfa ? " · MFA" : ""}
                      </span>
                    </label>
                  ))}
                </div>
              )}
            </PanelBody>
            {editing ? (
              <PanelFoot>
                <span>MFA credential</span>
                <Button
                  type="button"
                  variant="danger"
                  disabled={!canManage || !canResetMfa || resetMfa.isPending}
                  onClick={() => resetMfa.mutate()}
                >
                  Reset MFA
                </Button>
              </PanelFoot>
            ) : null}
          </Panel>

          {canGrant ? (
            <Panel aria-labelledby="user-grants-title" className="identity-span">
              <PanelHead
                title="Direct permission grants"
                id="user-grants-title"
                meta="Explicit · Audited"
              />
              <PanelBody>
                {permissionsQuery.isPending ? (
                  <div className="empty-state">Loading permissions…</div>
                ) : permissionsQuery.isError ? (
                  <div className="error-state" role="alert">
                    The permission catalogue could not be loaded.
                  </div>
                ) : (
                  <>
                    <PermissionPicker
                      permissions={permissionsQuery.data}
                      selectedCodes={selectedPermissionCodes}
                      onChange={(codes) => permissionField.field.onChange(codes)}
                      disabled={!canManage}
                      name={permissionField.field.name}
                    />
                    <Field
                      label="Grant reason"
                      htmlFor="user-grant-reason"
                      hint="Required when explicit grants are selected or change"
                      className="field--full identity-panel-field"
                    >
                      <Input
                        id="user-grant-reason"
                        disabled={!canManage}
                        {...register("grantReason")}
                      />
                    </Field>
                  </>
                )}
              </PanelBody>
            </Panel>
          ) : null}
        </div>
      </form>
      <ReauthDialog
        open={reauthOpen}
        onClose={() => setReauthOpen(false)}
        onAuthenticated={() => showToast("Re-authenticated. Submit the change again.")}
      />
    </>
  );
}
