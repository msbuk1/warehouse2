import { useId } from "react";
import { createPortal } from "react-dom";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import type {
  CustomerDeliveryAddressOut,
  CustomerOut,
  PostalAddressFields,
} from "./api";
import {
  deliveryAddressSchema,
  type DeliveryAddressFormValues,
} from "./schemas";

export interface DeliveryAddressDialogProps {
  open: boolean;
  customer: CustomerOut;
  /** The address to edit, or null to add one. */
  address: CustomerDeliveryAddressOut | null;
  busy?: boolean;
  error?: string | null;
  onSave: (values: DeliveryAddressFormValues) => void;
  onClose: () => void;
}

const ADDRESS_INPUTS = [
  { name: "addressLine1", label: "Address line 1", maxLength: 200 },
  { name: "addressLine2", label: "Address line 2", maxLength: 200 },
  { name: "city", label: "City", maxLength: 100 },
  { name: "county", label: "County", maxLength: 100 },
  { name: "postcode", label: "Postcode", maxLength: 20 },
  { name: "countryCode", label: "Country code", maxLength: 2 },
] as const;

function addressValues(source: PostalAddressFields | null) {
  return {
    addressLine1: source?.address_line1 ?? "",
    addressLine2: source?.address_line2 ?? "",
    city: source?.city ?? "",
    county: source?.county ?? "",
    postcode: source?.postcode ?? "",
    countryCode: source?.country_code ?? "",
  };
}

/** Add or edit one saved delivery address (CDA-02, CDA-03). */
export function DeliveryAddressDialog({
  open,
  onClose,
  ...props
}: DeliveryAddressDialogProps) {
  const titleId = useId();
  // Portalled so this form is never nested inside the customer form.
  return createPortal(
    <Dialog
      open={open}
      onClose={onClose}
      aria-labelledby={titleId}
      className="confirm-dialog"
    >
      {open ? (
        <DeliveryAddressDialogBody
          {...props}
          titleId={titleId}
          onClose={onClose}
        />
      ) : null}
    </Dialog>,
    document.body,
  );
}

interface DeliveryAddressDialogBodyProps
  extends Omit<DeliveryAddressDialogProps, "open"> {
  titleId: string;
}

function DeliveryAddressDialogBody({
  customer,
  address,
  busy = false,
  error,
  onSave,
  titleId,
  onClose,
}: DeliveryAddressDialogBodyProps) {
  const {
    register,
    handleSubmit,
    setValue,
    clearErrors,
    control,
    formState: { errors },
  } = useForm<DeliveryAddressFormValues>({
    resolver: zodResolver(deliveryAddressSchema),
    defaultValues: {
      code: address?.code ?? "",
      name: address?.name ?? "",
      sameAsBilling: address?.same_as_billing ?? false,
      isDefault: address?.is_default ?? false,
      isActive: address?.is_active ?? true,
      ...addressValues(address),
    },
  });
  const sameAsBilling = useWatch({ control, name: "sameAsBilling" });
  const alreadyDefault = address?.is_default ?? false;

  // Ticking shows the billing values. Clearing keeps them as a starting point.
  const showBillingValues = () => {
    const billing = addressValues(customer);
    for (const { name } of ADDRESS_INPUTS) {
      setValue(name, billing[name], { shouldDirty: true });
    }
    clearErrors(ADDRESS_INPUTS.map(({ name }) => name));
  };

  return (
    <form
      onSubmit={(event) => {
        // React events bubble through the portal; without this the customer
        // form around the section would be submitted as well.
        event.stopPropagation();
        void handleSubmit(onSave)(event);
      }}
      noValidate
      aria-labelledby={titleId}
    >
      <div className="dialog-head">
        <div className="dialog-head-main">
          <h2 id={titleId} className="dialog-title">
            {address ? "Edit delivery address" : "Add delivery address"}
          </h2>
          <p className="dialog-sub">
            {customer.code} · {customer.name}. Orders already saved keep the
            address they have.
          </p>
        </div>
        <IconButton
          label="Close delivery address"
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
            label="Code"
            htmlFor="delivery-address-code"
            required
            hint={address ? "The code cannot be changed" : "e.g. LEEDS"}
            error={errors.code?.message}
          >
            <Input
              id="delivery-address-code"
              autoComplete="off"
              maxLength={30}
              disabled={busy}
              readOnly={address !== null}
              {...register("code")}
            />
          </Field>
          <Field
            label="Name"
            htmlFor="delivery-address-name"
            required
            hint="e.g. Leeds depot"
            error={errors.name?.message}
          >
            <Input
              id="delivery-address-name"
              autoComplete="off"
              maxLength={200}
              disabled={busy}
              {...register("name")}
            />
          </Field>
          <div className="field field--full">
            <div className="field-control">
              <label
                className="check-control"
                htmlFor="delivery-address-same-as-billing"
              >
                <input
                  id="delivery-address-same-as-billing"
                  type="checkbox"
                  aria-describedby="delivery-address-same-as-billing-hint"
                  disabled={busy}
                  {...register("sameAsBilling", {
                    onChange: (event: { target: { checked: boolean } }) => {
                      if (event.target.checked) {
                        showBillingValues();
                      }
                    },
                  })}
                />
                <span>Same as billing</span>
              </label>
            </div>
            <p
              className="field-hint"
              id="delivery-address-same-as-billing-hint"
            >
              Uses the saved billing address, and follows later changes to it.
            </p>
          </div>
          {ADDRESS_INPUTS.map((input) => (
            <Field
              key={input.name}
              label={input.label}
              htmlFor={`delivery-address-${input.name}`}
              required={input.name === "addressLine1" && !sameAsBilling}
              hint={
                input.name === "countryCode"
                  ? "ISO alpha-2 code (e.g. GB)"
                  : undefined
              }
              error={errors[input.name]?.message}
            >
              <Input
                id={`delivery-address-${input.name}`}
                autoComplete="off"
                maxLength={input.maxLength}
                disabled={busy}
                readOnly={sameAsBilling}
                {...register(input.name)}
              />
            </Field>
          ))}
          <div className="field">
            <div className="field-control">
              <label className="check-control" htmlFor="delivery-address-default">
                <input
                  id="delivery-address-default"
                  type="checkbox"
                  aria-describedby="delivery-address-default-hint"
                  disabled={busy || alreadyDefault}
                  {...register("isDefault")}
                />
                <span>Default address</span>
              </label>
            </div>
            <p className="field-hint" id="delivery-address-default-hint">
              {alreadyDefault
                ? "To change it, make another address the default"
                : "New sales orders start with the default"}
            </p>
          </div>
          {address ? (
            <div className="field">
              <div className="field-control">
                <label className="check-control" htmlFor="delivery-address-active">
                  <input
                    id="delivery-address-active"
                    type="checkbox"
                    aria-invalid={errors.isActive ? true : undefined}
                    aria-describedby="delivery-address-active-hint"
                    disabled={busy || alreadyDefault}
                    {...register("isActive")}
                  />
                  <span>Active</span>
                </label>
              </div>
              <p className="field-hint" id="delivery-address-active-hint">
                {alreadyDefault
                  ? "The default address must stay active"
                  : "Inactive addresses cannot be picked on new orders"}
              </p>
              {errors.isActive ? (
                <p className="field-error" role="alert">
                  {errors.isActive.message}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
      <div className="dialog-foot">
        <Button type="button" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button variant="primary" type="submit" disabled={busy}>
          {busy ? "Saving…" : "Save address"}
        </Button>
      </div>
    </form>
  );
}
