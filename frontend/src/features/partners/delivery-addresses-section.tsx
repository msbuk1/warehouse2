import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Pagination } from "@/components/ui/pagination";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import {
  createCustomerDeliveryAddress,
  updateCustomerDeliveryAddress,
  type CustomerDeliveryAddressOut,
  type CustomerOut,
} from "./api";
import { DeliveryAddressDialog } from "./delivery-address-dialog";
import { apiErrorMessage } from "./errors";
import { customerDeliveryAddressesQueryOptions } from "./queries";
import type { DeliveryAddressFormValues } from "./schemas";

const PAGE_SIZE = 20;

export interface DeliveryAddressesSectionProps {
  /** Null until the customer has been saved. */
  customer: CustomerOut | null;
  canEdit: boolean;
  ordinal: string;
}

function addressSummary(address: CustomerDeliveryAddressOut): string {
  return (
    [address.address_line1, address.city, address.postcode]
      .filter(Boolean)
      .join(", ") || "No address entered"
  );
}

function addressInput(values: DeliveryAddressFormValues) {
  // An address that is the same as billing holds no values of its own (CDA-03).
  if (values.sameAsBilling) {
    return {};
  }
  return {
    address_line1: values.addressLine1 || null,
    address_line2: values.addressLine2 || null,
    city: values.city || null,
    county: values.county || null,
    postcode: values.postcode || null,
    country_code: values.countryCode || null,
  };
}

/**
 * The customer's saved delivery addresses (CDA-02, CDA-03). Each change is
 * saved on its own, so it neither needs nor discards edits to the form.
 */
export function DeliveryAddressesSection({
  customer,
  canEdit,
  ordinal,
}: DeliveryAddressesSectionProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [page, setPage] = useState(1);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<CustomerDeliveryAddressOut | null>(
    null,
  );
  const [saveError, setSaveError] = useState<string | null>(null);
  const [defaultError, setDefaultError] = useState<string | null>(null);

  const customerId = customer?.id ?? "";
  const query = useQuery(
    customerDeliveryAddressesQueryOptions(customerId, {
      page,
      pageSize: PAGE_SIZE,
    }),
  );
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: ["partners", "delivery-addresses", customerId],
    });

  const save = useMutation({
    mutationFn: (values: DeliveryAddressFormValues) => {
      const shared = {
        name: values.name,
        same_as_billing: values.sameAsBilling,
        ...addressInput(values),
      };
      return editing
        ? updateCustomerDeliveryAddress(editing, {
            ...shared,
            is_default: values.isDefault,
            is_active: values.isActive,
          })
        : createCustomerDeliveryAddress(customerId, {
            ...shared,
            code: values.code,
            is_default: values.isDefault,
          });
    },
    onSuccess: () => {
      void refresh();
      setDialogOpen(false);
      showToast(
        editing ? "Delivery address updated." : "Delivery address added.",
      );
    },
    onError: (error) => {
      setSaveError(
        apiErrorMessage(error, "The delivery address could not be saved."),
      );
    },
  });

  const makeDefault = useMutation({
    mutationFn: (address: CustomerDeliveryAddressOut) =>
      updateCustomerDeliveryAddress(address, { is_default: true }),
    onSuccess: (address) => {
      showToast(`${address.name} is now the default delivery address.`);
    },
    onError: (error) => {
      setDefaultError(
        apiErrorMessage(error, "The default address could not be changed."),
      );
    },
    onSettled: () => void refresh(),
  });

  const openDialog = (address: CustomerDeliveryAddressOut | null) => {
    setSaveError(null);
    setEditing(address);
    setDialogOpen(true);
  };

  const columns: DataTableColumn<CustomerDeliveryAddressOut>[] = [
    {
      key: "code",
      header: "Code",
      render: (row) => <span className="sku">{row.code}</span>,
    },
    { key: "name", header: "Name", render: (row) => row.name },
    {
      key: "address",
      header: "Address",
      render: (row) => (
        <>
          {addressSummary(row)}
          {row.same_as_billing ? (
            <span className="cell-sub">Same as billing</span>
          ) : null}
        </>
      ),
    },
    {
      key: "status",
      header: "Status",
      render: (row) => (
        <StatusPill
          tone={
            row.is_default ? "success" : row.is_active ? "default" : "muted"
          }
        >
          {row.is_default ? "Default" : row.is_active ? "Active" : "Inactive"}
        </StatusPill>
      ),
    },
  ];
  if (canEdit) {
    columns.push({
      key: "actions",
      header: "Action",
      render: (row) => (
        <span className="row-actions">
          <button
            type="button"
            className="row-action"
            aria-label={`Edit ${row.name}`}
            onClick={() => openDialog(row)}
          >
            Edit
          </button>
          {row.is_active && !row.is_default ? (
            <button
              type="button"
              className="row-action"
              aria-label={`Make ${row.name} the default`}
              disabled={makeDefault.isPending}
              onClick={() => {
                setDefaultError(null);
                makeDefault.mutate(row);
              }}
            >
              Make default
            </button>
          ) : null}
        </span>
      ),
    });
  }

  const total = query.data?.pagination.total ?? 0;

  return (
    <section
      className="form-section"
      aria-labelledby="customer-delivery-addresses"
    >
      <div className="form-section-head">
        <span className="ordinal">{ordinal}</span>
        <h2 id="customer-delivery-addresses">Delivery addresses</h2>
        <span className="panel-meta">New orders start with the default</span>
      </div>
      {!customer ? (
        <div className="panel-body">
          <div className="empty-state">
            <strong>Save the customer first</strong>
            New customers start with one delivery address that is the same as
            billing. You can add more once the customer exists.
          </div>
        </div>
      ) : (
        <>
          {defaultError ? (
            <div className="panel-body">
              <div className="error-state" role="alert">
                {defaultError}
              </div>
            </div>
          ) : null}
          {query.isPending ? (
            <div className="panel-body">
              <div className="empty-state">Loading delivery addresses…</div>
            </div>
          ) : query.isError ? (
            <div className="panel-body">
              <div className="error-state" role="alert">
                {apiErrorMessage(
                  query.error,
                  "The delivery addresses could not be loaded.",
                )}
              </div>
              <div className="form-actions">
                <Button type="button" onClick={() => void query.refetch()}>
                  Retry
                </Button>
              </div>
            </div>
          ) : (
            <DataTable
              columns={columns}
              rows={query.data.data}
              getRowKey={(row) => row.id}
              caption="Delivery addresses with code, name, address and status."
              emptyTitle="No delivery addresses"
              emptyMessage="Add an address to use it on sales orders."
            />
          )}
          {total > PAGE_SIZE ? (
            <Pagination
              page={page}
              pageSize={PAGE_SIZE}
              total={total}
              onPageChange={setPage}
              unit="addresses"
            />
          ) : null}
          {canEdit ? (
            <div className="panel-body">
              <Button type="button" onClick={() => openDialog(null)}>
                Add delivery address
              </Button>
            </div>
          ) : null}
          <DeliveryAddressDialog
            open={dialogOpen}
            customer={customer}
            address={editing}
            busy={save.isPending}
            error={saveError}
            onSave={(values) => {
              setSaveError(null);
              save.mutate(values);
            }}
            onClose={() => {
              if (!save.isPending) {
                setDialogOpen(false);
              }
            }}
          />
        </>
      )}
    </section>
  );
}
