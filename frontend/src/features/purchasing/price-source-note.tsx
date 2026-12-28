import type { PurchasePriceSource } from "./api";
import type { PricedLine } from "./purchase-price";

const SOURCE_LABELS: Record<PurchasePriceSource, string> = {
  TYPED: "Typed",
  SUPPLIER_ITEM: "Supplier item",
  LAST_PURCHASE: "Last purchase",
};

/** Says where a line's price came from. */
export function PriceSourceNote({
  line,
  testId,
}: {
  line: Pick<PricedLine, "id" | "unitCost" | "priceSource" | "priceOrderNumber">;
  testId: string;
}) {
  if (line.unitCost.trim() === "") return null;
  return (
    <span className="cell-sub" data-testid={testId}>
      {line.priceSource ? SOURCE_LABELS[line.priceSource] : "Source not recorded"}
      {line.priceOrderNumber ? ` ${line.priceOrderNumber}` : ""}
    </span>
  );
}
