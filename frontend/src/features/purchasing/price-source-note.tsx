import type { PurchasePriceSource } from "./api";
import type { PricedLine } from "./purchase-price";

import { t } from "@/lib/labels";

const SOURCE_LABELS: Record<PurchasePriceSource, string> = {
  TYPED: t("purchasing.typed", "Typed"),
  SUPPLIER_ITEM: t("purchasing.supplier-item", "Supplier item"),
  LAST_PURCHASE: t("purchasing.last-purchase", "Last purchase"),
};

/** Says where a line's price came from. */
export function PriceSourceNote({
  line,
  testId,
}: {
  line: Pick<PricedLine, "unitCost" | "priceSource" | "priceOrderNumber">;
  testId: string;
}) {
  if (line.unitCost.trim() === "") return null;
  return (
    <span className="cell-sub" data-testid={testId}>
      {line.priceSource ? SOURCE_LABELS[line.priceSource] : t("purchasing.source-not-recorded", "Source not recorded")}
      {line.priceOrderNumber ? ` ${line.priceOrderNumber}` : ""}
    </span>
  );
}
