import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import {
  EntityPicker,
  type EntityPickerColumn,
} from "@/components/ui/entity-picker";
import type { CustomerDeliveryAddressOut } from "@/features/partners/api";
import { customerDeliveryAddressesQueryOptions } from "@/features/partners/queries";
import { apiErrorMessage } from "./errors";

const PAGE_SIZE = 50;
const SEARCH_DELAY_MS = 250;

const COLUMNS: EntityPickerColumn<CustomerDeliveryAddressOut>[] = [
  {
    key: "name",
    header: "Name",
    render: (row) => (
      <>
        {row.name}
        {row.is_default ? <span className="cell-sub">Default</span> : null}
      </>
    ),
  },
  { key: "town", header: "Town", render: (row) => row.city ?? "—" },
  { key: "postcode", header: "Postcode", render: (row) => row.postcode ?? "—" },
  {
    key: "line1",
    header: "Address line 1",
    secondary: true,
    render: (row) => row.address_line1 ?? "—",
  },
];

export interface DeliveryAddressPickerProps {
  open: boolean;
  customerId: string;
  selectedId: string | null;
  onSelect: (address: CustomerDeliveryAddressOut) => void;
  onClose: () => void;
}

/** Picks one of the customer's active delivery addresses (CDA-04). */
export function DeliveryAddressPicker({
  open,
  customerId,
  selectedId,
  onSelect,
  onClose,
}: DeliveryAddressPickerProps) {
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");

  useEffect(() => {
    const timer = window.setTimeout(
      () => setSearch(typed.trim()),
      SEARCH_DELAY_MS,
    );
    return () => window.clearTimeout(timer);
  }, [typed]);

  const query = useQuery({
    ...customerDeliveryAddressesQueryOptions(customerId, {
      isActive: true,
      pageSize: PAGE_SIZE,
      search,
    }),
    enabled: open && Boolean(customerId),
  });
  // Never offer the previous search's rows while the next one is on its way.
  const searching = typed.trim() !== search || query.isPending;
  const total = query.data?.pagination.total ?? 0;

  return (
    <EntityPicker
      open={open}
      title="Select delivery address"
      searchLabel="Search delivery addresses"
      searchPlaceholder="Search code, name, town or postcode"
      caption="The customer's active delivery addresses, the default first."
      records={searching ? [] : (query.data?.data ?? [])}
      getKey={(row) => row.id}
      getSearchText={(row) => row.name}
      columns={COLUMNS}
      loading={searching}
      error={
        query.isError
          ? apiErrorMessage(
              query.error,
              "The delivery addresses could not be loaded.",
            )
          : undefined
      }
      emptyMessage="No matching delivery addresses"
      addedKeys={selectedId ? [selectedId] : []}
      onSearchChange={setTyped}
      capNote={
        !searching && total > PAGE_SIZE
          ? `Showing ${PAGE_SIZE} of ${total}. Search to narrow the list.`
          : undefined
      }
      onSelect={onSelect}
      onClose={() => {
        setTyped("");
        setSearch("");
        onClose();
      }}
    />
  );
}
