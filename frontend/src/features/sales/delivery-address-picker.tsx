import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import {
  EntityPicker,
  type EntityPickerColumn,
} from "@/components/ui/entity-picker";
import type { CustomerDeliveryAddressOut } from "@/features/partners/api";
import { customerDeliveryAddressesQueryOptions } from "@/features/partners/queries";
import { t } from "@/lib/labels";
import { apiErrorMessage } from "./errors";

const PAGE_SIZE = 50;
const SEARCH_DELAY_MS = 250;

const COLUMNS: EntityPickerColumn<CustomerDeliveryAddressOut>[] = [
  {
    key: "name",
    header: t("common.name", "Name"),
    render: (row) => (
      <>
        {row.name}
        {row.is_default ? <span className="cell-sub">{t("common.default", "Default")}</span> : null}
      </>
    ),
  },
  { key: "town", header: t("sales.town", "Town"), render: (row) => row.city ?? "—" },
  { key: "postcode", header: t("common.postcode", "Postcode"), render: (row) => row.postcode ?? "—" },
  {
    key: "line1",
    header: t("common.address-line-1", "Address line 1"),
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
      title={t("sales.select-delivery-address", "Select delivery address")}
      searchLabel={t("sales.search-delivery-addresses", "Search delivery addresses")}
      searchPlaceholder={t("sales.search-code-name-town-or-postcode", "Search code, name, town or postcode")}
      caption={t(
        "sales.the-customers-active-delivery-addresses-the-default",
        "The customer's active delivery addresses, the default first.",
      )}
      records={searching ? [] : (query.data?.data ?? [])}
      getKey={(row) => row.id}
      getSearchText={(row) => row.name}
      columns={COLUMNS}
      loading={searching}
      error={
        query.isError
          ? apiErrorMessage(
              query.error,
              t(
                "sales.the-delivery-addresses-could-not-be-loaded",
                "The delivery addresses could not be loaded.",
              ),
            )
          : undefined
      }
      emptyMessage={t("sales.no-matching-delivery-addresses", "No matching delivery addresses")}
      addedKeys={selectedId ? [selectedId] : []}
      onSearchChange={setTyped}
      capNote={
        !searching && total > PAGE_SIZE
          ? t(
            "sales.showing-page-size-of-total-search-to-narrow",
            "Showing {pageSize} of {total}. Search to narrow the list.",
            { pageSize: PAGE_SIZE, total },
          )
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
