/**
 * Shared "copy a line" behaviour for transaction lines (issue 63).
 *
 * The screens own their line type and their line identity (draft keys,
 * row ids); this owns the parts that must behave the same everywhere:
 *
 * - the duplicate is inserted directly after the original, in the same list;
 * - the source list is never mutated;
 * - an out-of-range index is a harmless no-op (the list is returned as-is).
 *
 * `withFreshIdentity` is supplied by the screen so the copy gets a new
 * identity — and any screen-specific defaults — while every value the user
 * entered (amounts, descriptions, dates, dimensions, …) is carried over
 * exactly as the caller returns it. The copy is a draft like any other line:
 * it is ready to edit before saving, and it flows through the screen's own
 * validation, permissions and unsaved-changes handling because nothing here
 * bypasses the screen's state.
 */
export function duplicateLineAt<T>(
  lines: readonly T[],
  index: number,
  withFreshIdentity: (line: T) => T,
): T[] {
  const original = lines[index];
  if (original === undefined) {
    return [...lines];
  }
  const copy = withFreshIdentity(original);
  return [...lines.slice(0, index + 1), copy, ...lines.slice(index + 1)];
}
