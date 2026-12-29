import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { t } from "@/lib/labels";
import { BankDetailsDialog } from "./bank-details-dialog";
import {
  getCustomerBankDetails,
  getSupplierBankDetails,
  maskedBankLabel,
  updateCustomerBankDetails,
  updateSupplierBankDetails,
  type BankDetailsOut,
} from "./api";
import { apiErrorMessage } from "./errors";

export type BankRecordType = "supplier" | "customer";

export interface BankDetailsSectionProps {
  recordType: BankRecordType;
  recordId: string;
  /** Existing record, or null before the record exists. */
  editing: boolean;
  /** Header label shown in the edit dialog, e.g. "SUP-001 · Acme". */
  partnerLabel: string;
  hasBankDetails: boolean;
  accountNumberMasked: string | null;
  canViewBankDetails: boolean;
  canEditBankDetails: boolean;
  ordinal: string;
}

/**
 * Shared permissioned bank-details section for suppliers and customers
 * (amendment): masked by default, REVEAL gated by partners:banking:view,
 * HIDE clears revealed values, EDIT gated by partners:banking:edit.
 * Reads/writes are audited server-side.
 */
export function BankDetailsSection({
  recordType,
  recordId,
  editing,
  partnerLabel,
  hasBankDetails,
  accountNumberMasked,
  canViewBankDetails,
  canEditBankDetails,
  ordinal,
}: BankDetailsSectionProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [revealedBank, setRevealedBank] = useState<BankDetailsOut | null>(null);
  const [bankLoading, setBankLoading] = useState(false);
  const [bankError, setBankError] = useState<string | null>(null);
  const [bankEditOpen, setBankEditOpen] = useState(false);
  const [bankEditInitial, setBankEditInitial] = useState<BankDetailsOut | null>(
    null,
  );
  const [bankSaveError, setBankSaveError] = useState<string | null>(null);

  const maskedLabel = maskedBankLabel({
    has_bank_details: hasBankDetails,
    account_number_masked: accountNumberMasked,
  });

  const fetchDetails = () =>
    recordType === "supplier"
      ? getSupplierBankDetails(recordId)
      : getCustomerBankDetails(recordId);

  const saveBank = useMutation({
    mutationFn: (values: {
      accountName: string;
      accountNumber: string;
      sortCode: string;
      iban: string;
      swiftBic: string;
    }) => {
      const input = {
        account_name: values.accountName.trim() || null,
        account_number: values.accountNumber.trim() || null,
        sort_code: values.sortCode.trim() || null,
        iban: values.iban.trim() || null,
        swift_bic: values.swiftBic.trim() || null,
      };
      return recordType === "supplier"
        ? updateSupplierBankDetails(recordId, input)
        : updateCustomerBankDetails(recordId, input);
    },
    onSuccess: () => {
      setRevealedBank(null);
      setBankEditOpen(false);
      setBankSaveError(null);
      void queryClient.invalidateQueries({ queryKey: ["partners", recordType === "supplier" ? "suppliers" : "customers"] });
      void queryClient.invalidateQueries({ queryKey: ["partners", recordType] });
      showToast(t("partners.bank-details-updated", "Bank details updated."));
    },
    onError: (error) => {
      setBankSaveError(
        apiErrorMessage(error, t("partners.the-bank-details-could-not-be-saved", "The bank details could not be saved.")),
      );
    },
  });

  const revealBank = async () => {
    if (bankLoading) {
      return;
    }
    setBankLoading(true);
    setBankError(null);
    try {
      const details = await fetchDetails();
      setRevealedBank(details);
    } catch (error) {
      setBankError(
        apiErrorMessage(error, t("partners.the-bank-details-could-not-be-loaded", "The bank details could not be loaded.")),
      );
    } finally {
      setBankLoading(false);
    }
  };

  const openBankEdit = async () => {
    if (bankLoading) {
      return;
    }
    setBankError(null);
    setBankSaveError(null);
    let initial = revealedBank;
    if (!initial && canViewBankDetails && hasBankDetails) {
      setBankLoading(true);
      try {
        initial = await fetchDetails();
      } catch (error) {
        setBankError(
          apiErrorMessage(error, t("partners.the-bank-details-could-not-be-loaded", "The bank details could not be loaded.")),
        );
        setBankLoading(false);
        return;
      } finally {
        setBankLoading(false);
      }
    }
    setBankEditInitial(initial);
    setBankEditOpen(true);
  };

  const headingId = `${recordType}-bank`;

  return (
    <section className="form-section" aria-labelledby={headingId}>
      <div className="form-section-head">
        <span className="ordinal">{ordinal}</span>
        <h2 id={headingId}>{t("partners.bank-details", "Bank details")}</h2>
        <span className="panel-meta">{t("partners.masked-audited", "Masked · Audited")}</span>
      </div>
      {!editing ? (
        <div className="panel-body">
          <div className="empty-state">
            <strong>{t("partners.save-the-record-type-first", "Save the {recordType} first", { recordType })}</strong>
            {t(
              "partners.bank-details-become-available-once-the-record-type",
              "Bank details become available once the {recordType} exists.",
              { recordType },
            )}
          </div>
        </div>
      ) : (
        <div className="panel-body">
          <dl>
            <div className="kv">
              <dt>{t("common.bank-account", "Bank account")}</dt>
              <dd data-testid={`${recordType}-bank-masked`}>{maskedLabel}</dd>
            </div>
          </dl>
          {revealedBank ? (
            <dl data-testid={`${recordType}-bank-revealed`}>
              <div className="kv">
                <dt>{t("partners.account-name", "Account name")}</dt>
                <dd>{revealedBank.account_name ?? "—"}</dd>
              </div>
              <div className="kv">
                <dt>{t("partners.account-number", "Account number")}</dt>
                <dd>{revealedBank.account_number ?? "—"}</dd>
              </div>
              <div className="kv">
                <dt>{t("partners.sort-code", "Sort code")}</dt>
                <dd>{revealedBank.sort_code ?? "—"}</dd>
              </div>
              <div className="kv">
                <dt>{t("partners.iban", "IBAN")}</dt>
                <dd>{revealedBank.iban ?? "—"}</dd>
              </div>
              <div className="kv">
                <dt>{t("partners.swift-bic-2", "Swift / BIC")}</dt>
                <dd>{revealedBank.swift_bic ?? "—"}</dd>
              </div>
            </dl>
          ) : null}
          {bankError ? (
            <div className="error-state" role="alert">
              {bankError}
            </div>
          ) : null}
          <p className="field-hint">
            {t(
              "partners.bank-reads-and-changes-are-audited-full",
              "Bank reads and changes are audited. Full values need partners:banking:view; changes need partners:banking:edit.",
            )}
          </p>
          <div className="form-actions">
            {canViewBankDetails && hasBankDetails && !revealedBank ? (
              <Button
                type="button"
                disabled={bankLoading}
                onClick={() => void revealBank()}
              >
                {bankLoading ? t("partners.action-loading", "Loading…") : t("partners.action-reveal", "Reveal")}
              </Button>
            ) : null}
            {canViewBankDetails && revealedBank ? (
              <Button
                type="button"
                onClick={() => {
                  setRevealedBank(null);
                  setBankError(null);
                }}
              >
                {t("partners.action-hide", "Hide")}
              </Button>
            ) : null}
            {canEditBankDetails ? (
              <Button
                type="button"
                disabled={bankLoading}
                onClick={() => void openBankEdit()}
              >
                {t("partners.edit-bank-details", "Edit bank details")}
              </Button>
            ) : null}
            {!canViewBankDetails && !canEditBankDetails ? (
              <span className="cell-sub">
                {t(
                  "partners.bank-details-require-partners-banking-view",
                  "Bank details require partners:banking:view",
                )}
              </span>
            ) : null}
          </div>
        </div>
      )}

      <BankDetailsDialog
        open={bankEditOpen}
        partnerLabel={partnerLabel}
        initial={bankEditInitial}
        busy={saveBank.isPending}
        error={bankSaveError}
        onSave={(values) => saveBank.mutate(values)}
        onClose={() => {
          if (!saveBank.isPending) {
            setBankEditOpen(false);
            setBankSaveError(null);
          }
        }}
      />
    </section>
  );
}
