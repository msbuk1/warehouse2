/**
 * Plain wording for text that arrives in capitals, such as status codes from
 * the API ("PARTIALLY_RECEIVED" becomes "Partially received"). Text that
 * already has lower-case words is returned unchanged.
 */

const KEEP = new Set(
  (
    "ACK AP API AR A4 BACS BIC COD COGS CSV DOCX EC FEFO FIFO GB GBP GL GRN GRNI HMRC " +
    "IBAN ID ISO JPEG JSON KPI MFA MOQ O2C P2P PDF PNG PO PPV QC QR RMA ROP RRP SHA SKU " +
    "SO SQL SUN TB TIFF TOTP UOM URI URL UTC VAT WAC XLSX CODE128 DD MM YYYY KB MB OK"
  ).split(" "),
);

const SPECIAL: Record<string, string> = {
  SOD: "SoD",
  ETAG: "ETag",
  KG: "kg",
  HTTPONLY: "HttpOnly",
  ENGLAND: "England",
  JANUARY: "January",
  FEBRUARY: "February",
  MARCH: "March",
  APRIL: "April",
  JUNE: "June",
  JULY: "July",
  AUGUST: "August",
  SEPTEMBER: "September",
  OCTOBER: "October",
  NOVEMBER: "November",
  DECEMBER: "December",
};

// Document numbers and codes with a number part (PO-2026-001) match whole and are kept.
const WORD = /[A-Z][A-Z0-9_]*(?:-[A-Z0-9_]+)*-\d[A-Z0-9_-]*|[A-Z][A-Z0-9_]*(?:['’][A-Z]+)?/g;

function plainWord(word: string): string {
  if (KEEP.has(word)) return word;
  if (SPECIAL[word]) return SPECIAL[word];
  if (word.endsWith("S") && KEEP.has(word.slice(0, -1))) {
    return `${word.slice(0, -1)}s`;
  }
  // Codes such as WH1, FG_001 or a single letter stay as they are.
  if (/[0-9_]/.test(word) || (word.length === 1 && word !== "A")) return word;
  return word.toLowerCase();
}

/** Parts that are lower case even in capitals: entities, permission codes, {placeholders}. */
const FIXED_PARTS = /&\w+;|\b[a-z_]+(?::[a-z_]+)+|\{\w+\}|\bPOs\b/g;

export function isCapitals(text: string): boolean {
  const words = text.replace(FIXED_PARTS, "");
  return /[A-Z]{2}/.test(words) && !/[a-z]{2}/.test(words);
}

/** Lower-case the words; capitalise the start and each new sentence. */
export function plainCase(text: string, startsSentence = true): string {
  const plain = text
    .replace(WORD, plainWord)
    .replace(/\bwarehouse 2\b/g, "Warehouse 2")
    .replace(/([.?!·]\s+)([a-z])(?![a-z_]*:)/g, (_, gap: string, letter: string) => gap + letter.toUpperCase());
  return startsSentence
    ? plain.replace(/^([\s("“]*)([a-z])(?![a-z_]*:)/, (_, lead: string, letter: string) => lead + letter.toUpperCase())
    : plain;
}

/**
 * A stored value shown as a label, whichever case it is stored in: both
 * "sales_order" and "SALES_ORDER" become "Sales order".
 */
export function codeLabel(code: string): string;
export function codeLabel(code: string | null | undefined): string | null | undefined;
export function codeLabel(code: string | null | undefined): string | null | undefined {
  return sentenceCase(code?.toUpperCase());
}

export function sentenceCase(text: string): string;
export function sentenceCase(text: string | null | undefined): string | null | undefined;
export function sentenceCase(text: string | null | undefined): string | null | undefined {
  if (!text || !isCapitals(text)) return text;
  return plainCase(text.replaceAll("_", " "));
}
