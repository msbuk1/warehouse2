/** How many dimensions hold a value on one line (the summary-button text). */
export function countSetDimensions(
  dimensions: Record<string, string>,
): number {
  return Object.values(dimensions).filter(Boolean).length;
}

/** True when two dimension maps choose differently (empty counts as unset). */
export function dimensionValuesDiffer(
  current: Record<string, string>,
  next: Record<string, string>,
): boolean {
  const keys = new Set([...Object.keys(current), ...Object.keys(next)]);
  for (const key of keys) {
    if ((current[key] ?? "") !== (next[key] ?? "")) {
      return true;
    }
  }
  return false;
}
