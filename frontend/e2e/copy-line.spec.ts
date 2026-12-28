import { expect, test } from "@playwright/test";

import { duplicateLineAt } from "../src/lib/copy-line";

/**
 * Unit tests for the shared copy-transaction-line behaviour (issue 63).
 * Playwright is this repo's only test runner, so the pure function is
 * exercised here without a page; the journal screen proving case lives in
 * `ledger.spec.ts`.
 */

interface DraftLine {
  key: string;
  value: string;
}

function source(): DraftLine[] {
  return [
    { key: "line-1", value: "one" },
    { key: "line-2", value: "two" },
    { key: "line-3", value: "three" },
  ];
}

test("duplicateLineAt inserts the copy directly after the original and carries every value", () => {
  const original = source();
  const result = duplicateLineAt(original, 0, (line) => ({
    ...line,
    key: "line-9",
  }));

  expect(result.map((line) => line.key)).toEqual([
    "line-1",
    "line-9",
    "line-2",
    "line-3",
  ]);
  expect(result[1]?.value).toBe("one");
  // The caller's list is never mutated.
  expect(original.map((line) => line.key)).toEqual([
    "line-1",
    "line-2",
    "line-3",
  ]);
});

test("duplicateLineAt copies a middle line in place and the last line at the end", () => {
  const middle = duplicateLineAt(source(), 1, (line) => ({
    ...line,
    key: "line-9",
  }));
  expect(middle.map((line) => line.key)).toEqual([
    "line-1",
    "line-2",
    "line-9",
    "line-3",
  ]);
  expect(middle[2]?.value).toBe("two");

  const last = duplicateLineAt(source(), 2, (line) => ({
    ...line,
    key: "line-9",
  }));
  expect(last.map((line) => line.key)).toEqual([
    "line-1",
    "line-2",
    "line-3",
    "line-9",
  ]);
});

test("duplicateLineAt hands withFreshIdentity the untouched original", () => {
  const seen: DraftLine[] = [];
  duplicateLineAt(source(), 1, (line) => {
    seen.push(line);
    return { ...line, key: "line-9" };
  });
  expect(seen).toEqual([{ key: "line-2", value: "two" }]);
});

test("duplicateLineAt treats an out-of-range index as a harmless no-op", () => {
  const original = source();
  const result = duplicateLineAt(original, 99, (line) => ({
    ...line,
    key: "line-9",
  }));
  expect(result).toEqual(original);
  expect(result).not.toBe(original);
  expect(original.map((line) => line.key)).toEqual([
    "line-1",
    "line-2",
    "line-3",
  ]);
});
