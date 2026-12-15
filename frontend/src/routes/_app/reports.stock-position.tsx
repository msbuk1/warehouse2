import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";

import { StockPositionPage } from "@/features/reporting/stock-position-page";

const boolSearch = () =>
  z
    .union([z.boolean(), z.string()])
    .transform((value) => value === true || value === "true")
    .optional()
    .default(false);

const searchSchema = z.object({
  warehouse_id: z.string().optional().default(""),
  product_id: z.string().optional().default(""),
  below_rop: boolSearch(),
  page: z.coerce.number().optional().default(1),
});

export const Route = createFileRoute("/_app/reports/stock-position")({
  validateSearch: searchSchema,
  beforeLoad: ({ context }) => {
    if (
      !context.auth.hasPermission(
        context.session,
        "reports:operational:view",
      )
    ) {
      throw redirect({
        to: "/denied",
        search: { scope: "reports:operational:view" },
      });
    }
  },
  component: StockPositionRoute,
});

function StockPositionRoute() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const { auth, session } = Route.useRouteContext();
  return (
    <StockPositionPage
      search={{
        warehouseId: search.warehouse_id,
        productId: search.product_id,
        belowRop: search.below_rop,
        page: search.page,
      }}
      onSearchChange={(next) => {
        void navigate({
          search: {
            warehouse_id: next.warehouseId,
            product_id: next.productId,
            below_rop: next.belowRop,
            page: next.page,
          },
          replace: true,
        });
      }}
      canExport={auth.hasPermission(session, "reports:export")}
    />
  );
}
