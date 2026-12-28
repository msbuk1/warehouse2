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
import { apiErrorMessage, companyLogoUrl, updateCompanyProfile, uploadCompanyLogo } from "./api";
import { companyProfileQueryOptions, invalidateDocumentQueries } from "./queries";

const TEXT_FIELDS = [
  { key: "company_name", label: "COMPANY NAME", id: "company-profile-name" },
  { key: "address_line1", label: "ADDRESS LINE 1", id: "company-profile-address1" },
  { key: "address_line2", label: "ADDRESS LINE 2", id: "company-profile-address2" },
  { key: "city", label: "CITY", id: "company-profile-city" },
  { key: "county", label: "COUNTY", id: "company-profile-county" },
  { key: "postcode", label: "POSTCODE", id: "company-profile-postcode" },
  { key: "company_registration_number", label: "COMPANY REGISTRATION NUMBER", id: "company-profile-number" },
  { key: "registered_in", label: "REGISTERED IN (E.G. ENGLAND AND WALES)", id: "company-profile-registered-in" },
  { key: "registered_office", label: "REGISTERED OFFICE ADDRESS", id: "company-profile-registered-office" },
  { key: "vat_registration_number", label: "VAT REGISTRATION NUMBER", id: "company-profile-vat" },
  { key: "phone", label: "PHONE", id: "company-profile-phone" },
  { key: "email", label: "EMAIL", id: "company-profile-email" },
  { key: "accounts_payable_email", label: "EMAIL FOR SUPPLIER INVOICES", id: "company-profile-accounts-email" },
  { key: "purchase_terms_location", label: "WHERE TO FIND YOUR PURCHASE TERMS (E.G. WEB ADDRESS)", id: "company-profile-purchase-terms" },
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
        throw new Error("THE COMPANY PROFILE ETAG IS NOT AVAILABLE. RELOAD AND TRY AGAIN.");
      }
      return updateCompanyProfile(input, etag);
    },
    onSuccess: (result) => {
      queryClient.setQueryData(["documents", "company-profile"], result);
      setOverrides({});
      setBankAccountOverride(null);
      setSaveError(null);
      showToast("COMPANY PROFILE SAVED.");
    },
    onError: (error) => {
      setSaveError(apiErrorMessage(error, "THE COMPANY PROFILE COULD NOT BE SAVED."));
    },
  });

  const uploadLogo = useMutation({
    mutationFn: (file: File) => uploadCompanyLogo(file),
    onSuccess: () => {
      void invalidateDocumentQueries(queryClient);
      setLogoError(null);
      showToast("COMPANY LOGO UPDATED.");
    },
    onError: (error) => {
      setLogoError(apiErrorMessage(error, "THE COMPANY LOGO COULD NOT BE UPLOADED."));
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
      <PanelHead title="COMPANY DOCUMENT PROFILE" id="company-profile-title" meta="PRINTED ON DOCUMENTS" />
      <PanelBody>
        {profileQuery.isPending ? (
          <p className="cell-sub">LOADING COMPANY PROFILE ...</p>
        ) : profileQuery.isError ? (
          <div className="error-state" role="alert">
            [!] {apiErrorMessage(profileQuery.error, "THE COMPANY PROFILE COULD NOT BE LOADED.")}
            <div className="form-actions">
              <Button onClick={() => void profileQuery.refetch()}>[ RETRY ]</Button>
            </div>
          </div>
        ) : (
          <>
            {saveError ? (
              <div className="error-state" role="alert">
                [!] {saveError}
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
                label="COUNTRY CODE"
                htmlFor="company-profile-country"
                hint="ISO ALPHA-2 CODE (E.G. GB)"
              >
                <Input
                  id="company-profile-country"
                  aria-label="Country code"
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
                label="TERMS PRINTED ON INVOICES"
                htmlFor="company-profile-invoice-terms"
                hint="E.G. LATE PAYMENT INTEREST. LEAVE BLANK TO PRINT NOTHING"
              >
                <Textarea
                  id="company-profile-invoice-terms"
                  aria-label="Terms printed on invoices"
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
                  label="OTHER WAYS TO PAY"
                  htmlFor="company-profile-payment-note"
                  hint="PRINTS BELOW THE BANK DETAILS, E.G. IBAN AND SWIFT OR A PAYMENT LINK"
                >
                  <Textarea
                    id="company-profile-payment-note"
                    aria-label="Other ways to pay"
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
                  label="BANK ACCOUNT ON INVOICES"
                  htmlFor="company-profile-bank-account"
                  hint="ITS SORT CODE AND ACCOUNT NUMBER PRINT ON EVERY SALES INVOICE"
                >
                  <Select
                    id="company-profile-bank-account"
                    aria-label="Bank account on invoices"
                    disabled={bankAccountsQuery.isPending || bankAccountsQuery.isError}
                    value={bankAccountId}
                    onChange={(event) => setBankAccountOverride(event.target.value)}
                  >
                    <option value="">NONE — NO BANK DETAILS PRINTED</option>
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
                {save.isPending ? "[ SAVING ... ]" : "[ SAVE ]"}
              </Button>
            </div>

            <div style={{ marginTop: "12px" }}>
              <p className="cell-sub">COMPANY LOGO</p>
              {profile?.has_logo ? (
                <img
                  src={companyLogoUrl(profile.logo?.sha256 ?? null)}
                  alt="Company logo"
                  data-testid="company-logo-preview"
                  style={{ maxWidth: "220px", maxHeight: "80px", display: "block", margin: "8px 0" }}
                />
              ) : (
                <p className="cell-sub">NO LOGO UPLOADED.</p>
              )}
              {logoError ? (
                <div className="error-state" role="alert">
                  [!] {logoError}
                </div>
              ) : null}
              <label htmlFor="company-profile-logo-file">LOGO FILE (PNG OR JPEG)</label>
              <input
                id="company-profile-logo-file"
                aria-label="Company logo file"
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
                {uploadLogo.isPending ? "UPLOADING ..." : "A NEW FILE REPLACES THE CURRENT LOGO."}
              </p>
            </div>
          </>
        )}
      </PanelBody>
    </Panel>
  );
}
