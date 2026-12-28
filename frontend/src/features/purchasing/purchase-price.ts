import { useCallback, useRef, type Dispatch, type SetStateAction } from "react";

import { previewPurchasePrices, type PurchasePriceSource } from "./api";

/** The parts of an order line that decide its price (SIT-03, SIT-04). */
export interface PricedLine {
  key: string;
  id: string | null;
  productId: string;
  unitCost: string;
  /** Null when the line has no price, or when its source was not recorded. */
  priceSource: PurchasePriceSource | null;
  /** The order a last purchase price came from, known when it was just found. */
  priceOrderNumber: string | null;
  /** The saved price no longer stands, so the server must find it again. */
  findPrice: boolean;
}

/** What typing in the unit cost box does to a line. */
export function typedPrice(value: string) {
  return {
    unitCost: value,
    priceSource: value.trim() ? ("TYPED" as const) : null,
    priceOrderNumber: null,
    findPrice: value.trim() === "",
  };
}

const NO_PRICE = typedPrice("");

/**
 * Only a blank price or one the server found is looked up again. A typed price
 * stays until the buyer clears it, and so does one with no recorded source.
 */
export function isPriceFindable(line: PricedLine): boolean {
  return (
    line.unitCost.trim() === "" ||
    line.priceSource === "SUPPLIER_ITEM" ||
    line.priceSource === "LAST_PURCHASE"
  );
}

/**
 * The price to send: a typed one as it is, null to have the server find it, and
 * nothing at all to keep the price the saved line has.
 */
export function priceToSend(
  line: Pick<PricedLine, "id" | "unitCost" | "priceSource" | "findPrice">,
): string | null | undefined {
  const value = line.unitCost.trim();
  if (value !== "" && line.priceSource === "TYPED") return value;
  return line.id && value !== "" && !line.findPrice ? undefined : null;
}

/** Looks up and fills in the prices of the given lines. */
export function useFindPrices<Line extends PricedLine>(
  setLines: Dispatch<SetStateAction<Line[]>>,
  purchaseOrderId: string | null,
) {
  // Which lookup each line waits for, so that a slow answer for an earlier
  // supplier or product cannot replace a later one.
  const latest = useRef(new Map<string, number>());
  const lookups = useRef(0);
  return useCallback(
    async (targets: PricedLine[], supplierId: string) => {
      const wanted = new Map(
        targets
          .filter((line) => line.productId && isPriceFindable(line))
          .map((line) => [line.key, line.productId]),
      );
      if (!supplierId || wanted.size === 0) return;
      const lookup = ++lookups.current;
      const waiting = latest.current;
      for (const key of wanted.keys()) waiting.set(key, lookup);
      const stillWanted = (line: Line) =>
        waiting.get(line.key) === lookup &&
        wanted.get(line.key) === line.productId && isPriceFindable(line);
      setLines((current) =>
        current.map((line) =>
          stillWanted(line) ? { ...line, ...NO_PRICE } : line,
        ),
      );
      try {
        const prices = await previewPurchasePrices({
          supplier_id: supplierId,
          product_ids: [...new Set(wanted.values())],
          purchase_order_id: purchaseOrderId,
        });
        const byProduct = new Map(prices.map((row) => [row.product_id, row]));
        setLines((current) =>
          current.map((line) => {
            const price = byProduct.get(line.productId);
            if (!price?.unit_cost || !stillWanted(line)) return line;
            return {
              ...line,
              unitCost: price.unit_cost,
              priceSource: price.price_source,
              priceOrderNumber: price.source_order_number,
              findPrice: true,
            };
          }),
        );
      } catch {
        // The cost stays blank for the buyer to type.
      }
    },
    [setLines, purchaseOrderId],
  );
}
