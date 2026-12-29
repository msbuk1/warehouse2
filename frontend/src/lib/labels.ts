import { createElement, Fragment, type ReactNode } from "react";

import { readCookie, writeCookie } from "./theme";

/**
 * On-screen text (feature 38, UI-04). Built-in English sits beside the code
 * that shows it: t("sales.new-order", "New order"). Company text and other
 * languages come from the server, already in order of preference, and are
 * loaded before the first screen is drawn. Changing language reloads the page,
 * so a label never changes while it is on screen.
 *
 * After adding or changing a label, run: npm run labels
 */
export const DEFAULT_LANGUAGE = "en";

/** How long to wait for the label text before starting without it. */
const LOAD_TIMEOUT_MS = 1000;

/** The text last received on this device, for when the server is slow or away. */
const COPY_KEY = "label-text";

const LANGUAGE_COOKIE = "language";

type Value = string | number | null | undefined;

let texts: Record<string, string> = {};
let language = DEFAULT_LANGUAGE;
let plurals = new Intl.PluralRules(DEFAULT_LANGUAGE);

/** The language last used on this device. */
export function savedLanguage(): string {
  return readCookie(LANGUAGE_COOKIE) ?? DEFAULT_LANGUAGE;
}

/**
 * Saves a language on this device. Returns true when the page has to be
 * reloaded to show it.
 */
export function saveLanguage(wanted: string | null): boolean {
  const next = wanted ?? DEFAULT_LANGUAGE;
  const changed = next !== savedLanguage();
  writeCookie(LANGUAGE_COOKIE, next);
  return changed;
}

/** The language on screen. It is English when the saved one is not available. */
export function currentLanguage(): string {
  return language;
}

/** Replacement text for a label, or undefined when built-in English applies. */
export function labelText(key: string): string | undefined {
  return Object.hasOwn(texts, key) ? texts[key] : undefined;
}

function fill(text: string, values?: Record<string, Value>): string {
  if (!values) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) =>
    Object.hasOwn(values, name) ? String(values[name] ?? "") : whole,
  );
}

/** A label. Values replace {placeholders} in the text. */
export function t(key: string, english: string, values?: Record<string, Value>): string {
  return fill(labelText(key) ?? english, values);
}

/** A label whose wording depends on a number: "{count} line" or "{count} lines". */
export function tn(
  key: string,
  count: number,
  english: { one: string; other: string },
  values?: Record<string, Value>,
): string {
  const all = { count, ...values };
  const text = labelText(`${key}.${plurals.select(count)}`) ?? labelText(`${key}.other`);
  return fill(text ?? (count === 1 ? english.one : english.other), all);
}

/** A label with formatted parts, such as a bold name, in place of {placeholders}. */
export function tx(key: string, english: string, values: Record<string, ReactNode>): ReactNode {
  const parts = (labelText(key) ?? english).split(/\{(\w+)\}/);
  return createElement(
    Fragment,
    null,
    ...parts.map((part, index) => {
      if (index % 2 === 0) return part;
      return Object.hasOwn(values, part) ? values[part] : `{${part}}`;
    }),
  );
}

type LabelTexts = { language: string; texts: Record<string, string> };

function show(body: Partial<LabelTexts>): boolean {
  // An answer without texts must not leave the screens blank.
  if (!body.language || !body.texts) return false;
  plurals = new Intl.PluralRules(body.language);
  texts = body.texts;
  language = body.language;
  document.documentElement.lang = language === DEFAULT_LANGUAGE ? "en-GB" : language;
  return true;
}

function showCopy(wanted: string): void {
  try {
    const copy = JSON.parse(localStorage.getItem(COPY_KEY) ?? "{}") as Partial<LabelTexts & { wanted: string }>;
    if (copy.wanted === wanted) show(copy);
  } catch {
    // Built-in English is always there.
  }
}

function keepCopy(wanted: string, body: LabelTexts): void {
  try {
    localStorage.setItem(COPY_KEY, JSON.stringify({ wanted, language: body.language, texts: body.texts }));
  } catch {
    // Storage is full or switched off. The next start asks the server again.
  }
}

/**
 * Loads the text for a language. When the server fails or is slow, the copy
 * from last time is shown, or built-in English when there is none.
 */
async function loadLabels(wanted: string): Promise<void> {
  try {
    const response = await fetch(`/api/v1/labels/text/${encodeURIComponent(wanted)}`, {
      credentials: "same-origin",
      signal: AbortSignal.timeout(LOAD_TIMEOUT_MS),
    });
    if (response.ok) {
      const body = (await response.json()) as LabelTexts;
      if (show(body)) {
        keepCopy(wanted, body);
        return;
      }
    }
  } catch {
    // Too slow, no connection, or not an answer we can read.
  }
  showCopy(wanted);
}

// Many screens read their labels as soon as they are imported, so every file
// that imports this one waits here until the text has arrived.
await loadLabels(savedLanguage());
