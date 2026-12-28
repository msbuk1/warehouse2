import { labelText } from "./labels";
import { isCapitals, plainCase } from "./plain-case";

export { isCapitals, plainCase };

/**
 * A stored value shown as a label, whichever case it is stored in: both
 * "sales_order" and "SALES_ORDER" become "Sales order".
 */
export function codeLabel(code: string): string;
export function codeLabel(code: string | null | undefined): string | null | undefined;
export function codeLabel(code: string | null | undefined): string | null | undefined {
  return sentenceCase(code?.toUpperCase());
}

/**
 * Shows a code from the server ("PARTIALLY_RECEIVED") as words ("Partially
 * received"). The words are a label, so a company can reword or translate them;
 * the code itself never changes.
 */
export function sentenceCase(text: string): string;
export function sentenceCase(text: string | null | undefined): string | null | undefined;
export function sentenceCase(text: string | null | undefined): string | null | undefined {
  if (!text || !isCapitals(text)) return text;
  return labelText(`code.${text.toLowerCase()}`) ?? plainCase(text.replaceAll("_", " "));
}
