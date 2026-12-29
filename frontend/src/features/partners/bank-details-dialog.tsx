import { useId } from "react";
import { createPortal } from "react-dom";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { t } from "@/lib/labels";
import type { BankDetailsOut } from "./api";
import {
  bankDetailsSchema,
  type BankDetailsFormValues,
} from "./schemas";

export interface BankDetailsDialogProps {
  open: boolean;
  /** Shared by supplier and customer bank editing (amendment refactor). */
  partnerLabel: string;
  initial: BankDetailsOut | null;
  busy?: boolean;
  error?: string | null;
  onSave: (values: BankDetailsFormValues) => void;
  onClose: () => void;
}

export function BankDetailsDialog({
  open,
  onClose,
  ...props
}: BankDetailsDialogProps) {
  const titleId = useId();
  // Portalled so the dialog form is never nested inside a page form
  // (the shared bank section renders inside the supplier/customer form).
  return createPortal(
    <Dialog
      open={open}
      onClose={onClose}
      aria-labelledby={titleId}
      className="confirm-dialog"
    >
      {open ? (
        <BankDetailsDialogBody
          {...props}
          titleId={titleId}
          onClose={onClose}
        />
      ) : null}
    </Dialog>,
    document.body,
  );
}

interface BankDetailsDialogBodyProps
  extends Omit<BankDetailsDialogProps, "open"> {
  titleId: string;
  onClose: () => void;
}

function BankDetailsDialogBody({
  partnerLabel,
  initial,
  busy = false,
  error,
  onSave,
  titleId,
  onClose,
}: BankDetailsDialogBodyProps) {
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<BankDetailsFormValues>({
    resolver: zodResolver(bankDetailsSchema),
    defaultValues: {
      accountName: initial?.account_name ?? "",
      accountNumber: initial?.account_number ?? "",
      sortCode: initial?.sort_code ?? "",
      iban: initial?.iban ?? "",
      swiftBic: initial?.swift_bic ?? "",
    },
  });

  return (
    <form
      onSubmit={(event) => {
        // React events bubble through the portal; without this the supplier
        // or customer form around the section would be submitted as well.
        event.stopPropagation();
        void handleSubmit(onSave)(event);
      }}
      noValidate
      aria-labelledby={titleId}
    >
      <div className="dialog-head">
        <div className="dialog-head-main">
          <span className="dialog-eyebrow">{t("partners.permissioned-audited", "Permissioned · Audited")}</span>
          <h2 id={titleId} className="dialog-title">
            {t("partners.edit-bank-details", "Edit bank details")}
          </h2>
          <p className="dialog-sub">
            {partnerLabel}{t(
              "partners.changes-require-partners-banking-edit-and-are",
              ". Changes require partners:banking:edit and are audited. Leave a field blank to clear it.",
            )}
          </p>
        </div>
        <IconButton
          label={t("partners.close-bank-details", "Close bank details")}
          size="sm"
          onClick={onClose}
          disabled={busy}
        >
          <X aria-hidden="true" />
        </IconButton>
      </div>
      <div className="dialog-body">
        {error ? (
          <div className="error-state" role="alert">
            {error}
          </div>
        ) : null}
        <div className="form-grid">
          <Field
            label={t("partners.account-name", "Account name")}
            htmlFor="bank-account-name"
            className="field--full"
            error={errors.accountName?.message}
          >
            <Input
              id="bank-account-name"
              autoComplete="off"
              disabled={busy}
              {...register("accountName")}
            />
          </Field>
          <Field
            label={t("partners.account-number", "Account number")}
            htmlFor="bank-account-number"
            error={errors.accountNumber?.message}
          >
            <Input
              id="bank-account-number"
              autoComplete="off"
              disabled={busy}
              {...register("accountNumber")}
            />
          </Field>
          <Field
            label={t("partners.sort-code", "Sort code")}
            htmlFor="bank-sort-code"
            error={errors.sortCode?.message}
          >
            <Input
              id="bank-sort-code"
              autoComplete="off"
              disabled={busy}
              {...register("sortCode")}
            />
          </Field>
          <Field
            label={t("partners.iban", "IBAN")}
            htmlFor="bank-iban"
            error={errors.iban?.message}
          >
            <Input
              id="bank-iban"
              autoComplete="off"
              disabled={busy}
              {...register("iban")}
            />
          </Field>
          <Field
            label={t("partners.swift-bic-2", "Swift / BIC")}
            htmlFor="bank-swift-bic"
            error={errors.swiftBic?.message}
          >
            <Input
              id="bank-swift-bic"
              autoComplete="off"
              disabled={busy}
              {...register("swiftBic")}
            />
          </Field>
        </div>
      </div>
      <div className="dialog-foot">
        <Button type="button" onClick={onClose} disabled={busy}>
          {t("common.action-cancel", "Cancel")}
        </Button>
        <Button variant="primary" type="submit" disabled={busy}>
          {busy ? t("common.action-saving", "Saving…") : t("partners.save-bank-details", "Save bank details")}
        </Button>
      </div>
    </form>
  );
}
