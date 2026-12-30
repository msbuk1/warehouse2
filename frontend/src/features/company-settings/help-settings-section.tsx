import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { useToast } from "@/components/ui/toast";
import { ApiError, formatApiErrorMessage } from "@/lib/api/client";
import { t } from "@/lib/labels";
import { updateHelpAddress } from "./api";
import { companySettingsQueryOptions } from "./queries";

/** The address the help icon and F1 open (UI-08). Blank hides the icon. */
export function HelpSettingsSection({ canEdit }: { canEdit: boolean }) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [typed, setTyped] = useState<string | null>(null);
  const settingsQuery = useQuery(companySettingsQueryOptions());
  const settings = settingsQuery.data?.data;

  const save = useMutation({
    mutationFn: ({ address, version }: { address: string; version: number }) =>
      updateHelpAddress(address, version),
    onSuccess: (result) => {
      queryClient.setQueryData(companySettingsQueryOptions().queryKey, result);
      setTyped(null);
      showToast(t("company-settings.help-address-saved", "Help address saved."));
    },
  });

  const refused = save.error instanceof ApiError && save.error.status === 422;

  return (
    <Panel aria-labelledby="help-settings-title">
      <PanelHead title={t("common.help", "Help")} id="help-settings-title" />
      <PanelBody>
        {settingsQuery.isPending ? (
          <p className="cell-sub">{t("ledger.loading-settings", "Loading settings…")}</p>
        ) : !settings ? (
          <div className="error-state" role="alert">
            {formatApiErrorMessage(
              settingsQuery.error,
              t("ledger.the-settings-could-not-be-loaded", "The settings could not be loaded."),
            )}
          </div>
        ) : (
          <form
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              save.mutate({ address: typed ?? settings.help_url ?? "", version: settings.version });
            }}
          >
            {save.isError && !refused ? (
              <div className="error-state" role="alert">
                {formatApiErrorMessage(
                  save.error,
                  t("ledger.the-settings-could-not-be-saved", "The settings could not be saved."),
                )}
              </div>
            ) : null}
            <Field
              label={t("company-settings.help-address", "Help address")}
              htmlFor="settings-help-address"
              hint={t(
                "company-settings.help-address-hint",
                "The help icon and the F1 key open this address in a new tab. Leave it blank to hide the icon.",
              )}
              error={
                refused
                  ? t(
                      "company-settings.enter-a-full-web-address",
                      "Enter a full web address starting with https://.",
                    )
                  : undefined
              }
            >
              <Input
                id="settings-help-address"
                type="url"
                autoComplete="off"
                spellCheck={false}
                maxLength={2000}
                value={typed ?? settings.help_url ?? ""}
                disabled={!canEdit}
                onChange={(event) => {
                  setTyped(event.target.value);
                  save.reset();
                }}
              />
            </Field>
            {canEdit ? (
              <div className="form-actions">
                <Button type="submit" variant="primary" disabled={save.isPending}>
                  {save.isPending
                    ? t("common.action-saving", "Saving…")
                    : t("company-settings.save-help-address", "Save help address")}
                </Button>
              </div>
            ) : (
              <p className="cell-sub">
                {t(
                  "ledger.read-only-accounting-settings-edit-required-to",
                  "Read only · accounting:settings:edit required to change.",
                )}
              </p>
            )}
          </form>
        )}
      </PanelBody>
    </Panel>
  );
}
