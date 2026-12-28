import type { Locator } from "@playwright/test";

/**
 * Lists the cells whose visible text or control runs past the edge of its
 * column, for example "2026-12-12 +37px", and the inputs too narrow for their
 * value. Empty means everything fits.
 */
export async function overlappingCells(table: Locator): Promise<string[]> {
  return table.evaluate(async (element) => {
    await document.fonts.ready;
    const found: string[] = [];
    for (const cell of element.querySelectorAll("th, td")) {
      const edge = cell.getBoundingClientRect();
      const boxes = [...cell.querySelectorAll("button, input, select")].map(
        (control) => control.getBoundingClientRect(),
      );
      const texts = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      while (texts.nextNode()) {
        const text = texts.currentNode;
        if (text.parentElement?.closest(".sr-only, select")) continue;
        const range = document.createRange();
        range.selectNodeContents(text);
        boxes.push(...range.getClientRects());
      }
      const over = Math.max(
        0,
        ...boxes
          .filter((box) => box.width > 0)
          .map((box) => Math.max(box.right - edge.right, edge.left - box.left)),
      );
      for (const input of cell.querySelectorAll("input")) {
        if (input.scrollWidth > input.clientWidth + 1) {
          found.push(`${input.id} cuts off ${input.value}`);
        }
      }
      if (over > 1) {
        found.push(`${(cell.textContent ?? "").trim()} +${Math.round(over)}px`);
      }
    }
    return found;
  });
}
