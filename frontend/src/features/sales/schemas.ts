import {
  isDecimalText,
  isPositiveQuantity,
  isValidDateText,
  isValidDiscountPercent,
} from "@/features/purchasing/schemas";

/**
 * Document assessment for sales orders (feature 15). Strict entry
 * (20 Entered / acknowledgment) needs an orderable customer, a
 * warehouse, at least one picked line with positive quantity, valid
 * price/discount text and a required date. Planned (10) tolerates
 * incomplete work. Money maths reuses the purchasing decimal helpers
 * (scaled BigInt strings, never floats).
 */

export { isDecimalText, isPositiveQuantity, isValidDateText, isValidDiscountPercent };

/** Unit price: blank means "resolve from pricing on save"; else >= 0. */
export function isValidUnitPrice(value: string): boolean {
  const text = value.trim();
  return text === "" || isDecimalText(text);
}

export interface SalesOrderAssessmentLine {
  productId: string;
  quantity: string;
  unitPrice: string;
  discountPercent: string;
  dimensionDeviated: boolean;
  dimensionReason: string;
}

export interface SalesOrderAssessment {
  customerOk: boolean;
  warehouseOk: boolean;
  linesOk: boolean;
  quantitiesOk: boolean;
  requiredDateOk: boolean;
  dimensionsOk: boolean;
  strictOk: boolean;
  pickedCount: number;
  lineQuantityError: boolean[];
  linePriceError: boolean[];
  lineDiscountError: boolean[];
  lineDimensionError: boolean[];
}

export function isPickedLine(line: SalesOrderAssessmentLine): boolean {
  return Boolean(line.productId);
}

export function assessSalesOrder(input: {
  customerId: string;
  warehouseId: string;
  requiredDate: string;
  lines: SalesOrderAssessmentLine[];
}): SalesOrderAssessment {
  const pickedIndexes: number[] = [];
  const lineQuantityError: boolean[] = [];
  const linePriceError: boolean[] = [];
  const lineDiscountError: boolean[] = [];
  const lineDimensionError: boolean[] = [];

  input.lines.forEach((line, index) => {
    const picked = isPickedLine(line);
    if (picked) {
      pickedIndexes.push(index);
    }
    lineQuantityError[index] = picked && !isPositiveQuantity(line.quantity);
    linePriceError[index] = picked && !isValidUnitPrice(line.unitPrice);
    lineDiscountError[index] =
      picked &&
      line.discountPercent.trim() !== "" &&
      !isValidDiscountPercent(line.discountPercent);
    lineDimensionError[index] =
      picked &&
      line.dimensionDeviated &&
      line.dimensionReason.trim() === "";
  });

  const customerOk = Boolean(input.customerId);
  const warehouseOk = Boolean(input.warehouseId);
  const linesOk = pickedIndexes.length > 0;
  const quantitiesOk =
    linesOk &&
    pickedIndexes.every(
      (index) =>
        !lineQuantityError[index] &&
        !linePriceError[index] &&
        !lineDiscountError[index],
    );
  const requiredDateOk = isValidDateText(input.requiredDate);
  const dimensionsOk = pickedIndexes.every(
    (index) => !lineDimensionError[index],
  );

  return {
    customerOk,
    warehouseOk,
    linesOk,
    quantitiesOk,
    requiredDateOk,
    dimensionsOk,
    strictOk:
      customerOk &&
      warehouseOk &&
      linesOk &&
      quantitiesOk &&
      requiredDateOk &&
      dimensionsOk,
    pickedCount: pickedIndexes.length,
    lineQuantityError,
    linePriceError,
    lineDiscountError,
    lineDimensionError,
  };
}
