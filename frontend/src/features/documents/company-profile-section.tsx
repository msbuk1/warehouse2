import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { bankAccountsQueryOptions } from "@/features/banking/queries";
import { t } from "@/lib/labels";
import { apiErrorMessage, companyLogoUrl, updateCompanyProfile, uploadCompanyLogo } from "./api";
import { companyProfileQueryOptions, invalidateDocumentQueries } from "./queries";

const TEXT_FIELDS = [
  { key: "company_name", label: t("documents.company-name", "Company name"), id: "company-profile-name" },
  { key: "address_line1", label: t("common.address-line-1", "Address line 1"), id: "company-profile-address1" },
  { key: "address_line2", label: t("documents.address-line-2", "Address line 2"), id: "company-profile-address2" },
  { key: "city", label: t("documents.city", "City"), id: "company-profile-city" },
  { key: "county", label: t("documents.county", "County"), id: "company-profile-county" },
  { key: "postcode", label: t("common.postcode", "Postcode"), id: "company-profile-postcode" },
  { key: "company_registration_number", label: t("documents.company-registration-number", "Company registration number"), id: "company-profile-number" },
  { key: "registered_in", label: t("documents.registered-in-e-g-england-and-wales", "Registered in, e.g. England and Wales"), id: "company-profile-registered-in" },
  { key: "registered_office", label: t("documents.registered-office-address", "Registered office address"), id: "company-profile-registered-office" },
  { key: "vat_registration_number", label: t("documents.vat-registration-number", "VAT registration number"), id: "company-profile-vat" },
  { key: "phone", label: t("common.phone", "Phone"), id: "company-profile-phone" },
  { key: "email", label: t("common.email", "Email"), id: "company-profile-email" },
  { key: "accounts_payable_email", label: t("documents.email-for-supplier-invoices", "Email for supplier invoices"), id: "company-profile-accounts-email" },
  { key: "purchase_terms_location", label: t(
    "documents.where-to-find-your-purchase-terms-e",
    "Where to find your purchase terms, e.g. web address",
  ), id: "company-profile-purchase-terms" },
] as const;

type ProfileFieldKey =
  | (typeof TEXT_FIELDS)[number]["key"]
  | "country_code"
  | "invoice_terms"
  | "payment_note";
type ProfileValues = Record<ProfileFieldKey, string>;

const EMPTY_VALUES: ProfileValues = {
  company_name: "",
  address_line1: "",
  address_line2: "",
  city: "",
  county: "",
  postcode: "",
  country_code: "",
  company_registration_number: "",
  registered_in: "",
  registered_office: "",
  vat_registration_number: "",
  phone: "",
  email: "",
  accounts_payable_email: "",
  purchase_terms_location: "",
  invoice_terms: "",
  payment_note: "",
};

/**
 * Company document profile (DOC-02): postal identity printed on every
 * document plus the single company logo. Partner forms carry the country as
 * a two-letter code input, so this section reuses that pattern rather than
 * inventing a country select.
 */
export function CompanyProfileSection({
  canChooseBankAccount = false,
}: {
  /** accounting:bank:reveal — the chosen account's full number is printed. */
  canChooseBankAccount?: boolean;
}) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [overrides, setOverrides] = useState<Partial<ProfileValues>>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [logoError, setLogoError] = useState<string | null>(null);

  const profileQuery = useQuery(companyProfileQueryOptions());
  const profile = profileQuery.data?.data;
  const etag = profileQuery.data?.etag ?? (profile ? `"${profile.version}"` : null);

  const [bankAccountOverride, setBankAccountOverride] = useState<string | null>(null);
  const bankAccountId = bankAccountOverride ?? profile?.invoice_bank_account_id ?? "";
  const bankAccountsQuery = useQuery({
    ...bankAccountsQueryOptions({ pageSize: 100 }),
    enabled: canChooseBankAccount,
  });
  const bankAccounts = (bankAccountsQuery.data?.data ?? []).filter(
    (row) => row.is_active || row.id === bankAccountId,
  );

  const valueFor = (key: ProfileFieldKey): string =>
    overrides[key] ?? (profile ? String(profile[key] ?? "") : EMPTY_VALUES[key]);

  const save = useMutation({
    mutationFn: (input: Parameters<typeof updateCompanyProfile>[0]) => {
      if (!etag) {
        throw new Error(t(
          "documents.the-company-profile-etag-is-not-available",
          "The company profile ETag is not available. Reload and try again.",
        ));
      }
      return updateCompanyProfile(input, etag);
    },
    onSuccess: (result) => {
      queryClient.setQueryData(["documents", "company-profile"], result);
      setOverrides({});
      setBankAccountOverride(null);
      setSaveError(null);
      showToast(t("documents.company-profile-saved", "Company profile saved."));
    },
    onError: (error) => {
      setSaveError(apiErrorMessage(error, t("documents.the-company-profile-could-not-be-saved", "The company profile could not be saved.")));
    },
  });

  const uploadLogo = useMutation({
    mutationFn: (file: File) => uploadCompanyLogo(file),
    onSuccess: () => {
      void invalidateDocumentQueries(queryClient);
      setLogoError(null);
      showToast(t("documents.company-logo-updated", "Company logo updated."));
    },
    onError: (error) => {
      setLogoError(apiErrorMessage(error, t("documents.the-company-logo-could-not-be-uploaded", "The company logo could not be uploaded.")));
    },
  });

  const onSave = () => {
    setSaveError(null);
    save.mutate({
      company_name: valueFor("company_name"),
      address_line1: valueFor("address_line1"),
      address_line2: valueFor("address_line2"),
      city: valueFor("city"),
      county: valueFor("county"),
      postcode: valueFor("postcode"),
      country_code: valueFor("country_code").trim().toUpperCase(),
      company_registration_number: valueFor("company_registration_number"),
      registered_in: valueFor("registered_in"),
      registered_office: valueFor("registered_office"),
      vat_registration_number: valueFor("vat_registration_number"),
      phone: valueFor("phone"),
      email: valueFor("email"),
      accounts_payable_email: valueFor("accounts_payable_email"),
      purchase_terms_location: valueFor("purchase_terms_location"),
      invoice_terms: valueFor("invoice_terms"),
      ...(overrides.payment_note === undefined ? {} : { payment_note: overrides.payment_note }),
      ...(bankAccountOverride === null
        ? {}
        : { invoice_bank_account_id: bankAccountOverride || null }),
    });
  };

  return (
    <Panel aria-labelledby="company-profile-title">
      <PanelHead title={t("documents.company-document-profile", "Company document profile")} id="company-profile-title" meta={t("documents.printed-on-documents", "Printed on documents")} />
      <PanelBody>
        {profileQuery.isPending ? (
          <p className="cell-sub">{t("documents.loading-company-profile", "Loading company profile…")}</p>
        ) : profileQuery.isError ? (
          <div className="error-state" role="alert">
            {apiErrorMessage(profileQuery.error, t(
              "documents.the-company-profile-could-not-be-loaded",
              "The company profile could not be loaded.",
            ))}
            <div className="form-actions">
              <Button onClick={() => void profileQuery.refetch()}>{t("common.action-retry", "Retry")}</Button>
            </div>
          </div>
        ) : (
          <>
            {saveError ? (
              <div className="error-state" role="alert">
                {saveError}
              </div>
            ) : null}
            <div className="form-grid">
              {TEXT_FIELDS.map((field) => (
                <Field key={field.key} label={field.label} htmlFor={field.id}>
                  <Input
                    id={field.id}
                    aria-label={field.label}
                    autoComplete="off"
                    value={valueFor(field.key)}
                    onChange={(event) =>
                      setOverrides((current) => ({ ...current, [field.key]: event.target.value }))
                    }
                  />
                </Field>
              ))}
              <Field
                label={t("documents.country-code", "Country code")}
                htmlFor="company-profile-country"
                hint={t("documents.iso-alpha-2-code-e-g-gb", "ISO alpha-2 code, e.g. GB")}
              >
                <Input
                  id="company-profile-country"
                  aria-label={t("documents.country-code", "Country code")}
                  autoComplete="off"
                  maxLength={2}
                  value={valueFor("country_code")}
                  onChange={(event) =>
                    setOverrides((current) => ({
                      ...current,
                      country_code: event.target.value,
                    }))
                  }
                />
              </Field>
              <Field
                label={t("documents.terms-printed-on-invoices", "Terms printed on invoices")}
                htmlFor="company-profile-invoice-terms"
                hint={t(
                  "documents.e-g-late-payment-interest-leave-blank",
                  "E.g. late payment interest. Leave blank to print nothing.",
                )}
              >
                <Textarea
                  id="company-profile-invoice-terms"
                  aria-label={t("documents.terms-printed-on-invoices", "Terms printed on invoices")}
                  maxLength={500}
                  rows={3}
                  value={valueFor("invoice_terms")}
                  onChange={(event) =>
                    setOverrides((current) => ({ ...current, invoice_terms: event.target.value }))
                  }
                />
              </Field>
              {canChooseBankAccount ? (
                <Field
                  label={t("documents.other-ways-to-pay", "Other ways to pay")}
                  htmlFor="company-profile-payment-note"
                  hint={t(
                    "documents.prints-below-the-bank-details-e-g",
                    "Prints below the bank details, e.g. IBAN and SWIFT or a payment link.",
                  )}
                >
                  <Textarea
                    id="company-profile-payment-note"
                    aria-label={t("documents.other-ways-to-pay", "Other ways to pay")}
                    maxLength={300}
                    rows={3}
                    value={valueFor("payment_note")}
                    onChange={(event) =>
                      setOverrides((current) => ({ ...current, payment_note: event.target.value }))
                    }
                  />
                </Field>
              ) : null}
              {canChooseBankAccount ? (
                <Field
                  label={t("documents.bank-account-on-invoices", "Bank account on invoices")}
                  htmlFor="company-profile-bank-account"
                  hint={t(
                    "documents.its-sort-code-and-account-number-print",
                    "Its sort code and account number print on every sales invoice.",
                  )}
                >
                  <Select
                    id="company-profile-bank-account"
                    aria-label={t("documents.bank-account-on-invoices", "Bank account on invoices")}
                    disabled={bankAccountsQuery.isPending || bankAccountsQuery.isError}
                    value={bankAccountId}
                    onChange={(event) => setBankAccountOverride(event.target.value)}
                  >
                    <option value="">{t("documents.none-no-bank-details-printed", "None — no bank details printed")}</option>
                    {bankAccounts.map((row) => (
                      <option key={row.id} value={row.id}>
                        {row.name}
                      </option>
                    ))}
                  </Select>
                </Field>
              ) : null}
            </div>

            <div className="form-actions">
              <Button variant="primary" disabled={save.isPending} onClick={onSave}>
                {save.isPending ? t("common.action-saving", "Saving…") : t("common.action-save", "Save")}
              </Button>
            </div>

            <div style={{ marginTop: "12px" }}>
              <p className="cell-sub">{t("documents.company-logo", "Company logo")}</p>
              {profile?.has_logo ? (
                <img
                  src={companyLogoUrl(profile.logo?.sha256 ?? null)}
                  alt={t("documents.company-logo", "Company logo")}
                  data-testid="company-logo-preview"
                  style={{ maxWidth: "220px", maxHeight: "80px", display: "block", margin: "8px 0" }}
                />
              ) : (
                <p className="cell-sub">{t("documents.no-logo-uploaded", "No logo uploaded.")}</p>
              )}
              {logoError ? (
                <div className="error-state" role="alert">
                  {logoError}
                </div>
              ) : null}
              <label htmlFor="company-profile-logo-file">{t("documents.logo-file-png-or-jpeg", "Logo file, PNG or JPEG")}</label>
              <input
                id="company-profile-logo-file"
                aria-label={t("documents.company-logo-file", "Company logo file")}
                type="file"
                accept=".png,.jpg,.jpeg,image/png,image/jpeg"
                disabled={uploadLogo.isPending}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) {
                    setLogoError(null);
                    uploadLogo.mutate(file);
                  }
                  event.target.value = "";
                }}
              />
              <p className="cell-sub">
                {uploadLogo.isPending ? t("documents.uploading", "Uploading…") : t("documents.a-new-file-replaces-the-current-logo", "A new file replaces the current logo.")}
              </p>
            </div>
          </>
        )}
      </PanelBody>
    </Panel>
  );
}
