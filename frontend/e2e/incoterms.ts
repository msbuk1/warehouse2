import type { Page } from "@playwright/test";

/** The seeded delivery terms list (SIT-06). */
export const INCOTERMS = [
  ["EXW", "Ex Works", "ANY"],
  ["FCA", "Free Carrier", "ANY"],
  ["CPT", "Carriage Paid To", "ANY"],
  ["CIP", "Carriage and Insurance Paid To", "ANY"],
  ["DAP", "Delivered at Place", "ANY"],
  ["DPU", "Delivered at Place Unloaded", "ANY"],
  ["DDP", "Delivered Duty Paid", "ANY"],
  ["FAS", "Free Alongside Ship", "SEA"],
  ["FOB", "Free On Board", "SEA"],
  ["CFR", "Cost and Freight", "SEA"],
  ["CIF", "Cost, Insurance and Freight", "SEA"],
].map(([code, name, transport_mode]) => ({
  code,
  name,
  transport_mode,
  version: "2020",
  seller_unloads: code === "DPU",
  requires_named_place: true,
  is_active: code !== "FAS",
  row_version: 1,
}));

export interface IncotermCapture {
  reads: number;
  patches: { path: string; body: unknown; ifMatch: string | null }[];
}

/** Serve the list, with FAS deactivated, and apply changes to it. */
export async function mockIncoterms(
  page: Page,
  options: { refuseChange?: boolean } = {},
): Promise<IncotermCapture> {
  const capture: IncotermCapture = { reads: 0, patches: [] };
  let rules = INCOTERMS;
  await page.route(/\/api\/v1\/incoterms/, async (route) => {
    const request = route.request();
    if (request.method() === "GET") {
      capture.reads += 1;
      return route.fulfill({ json: rules });
    }
    const path = new URL(request.url()).pathname.replace("/api/v1", "");
    const body = request.postDataJSON() as { is_active: boolean };
    capture.patches.push({ path, body, ifMatch: request.headers()["if-match"] ?? null });
    if (options.refuseChange) {
      return route.fulfill({
        status: 409,
        json: {
          error: { code: "CONFLICT", message: "Someone else changed this.", details: {} },
        },
      });
    }
    rules = rules.map((rule) =>
      path === `/incoterms/${rule.code}/${rule.version}`
        ? { ...rule, ...body, row_version: rule.row_version + 1 }
        : rule,
    );
    const saved = rules.find((rule) => path.includes(rule.code));
    return route.fulfill({ json: saved, headers: { ETag: `"${saved?.row_version}"` } });
  });
  return capture;
}
