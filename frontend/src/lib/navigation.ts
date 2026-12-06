export interface NavItem {
  label: string;
  to?: "/";
  count?: string;
  stub?: boolean;
}

export interface NavGroup {
  key: string;
  label: string;
  items: NavItem[];
}

/**
 * Sidebar navigation. Only the dashboard route exists in feature 02; every
 * other item is deliberately inert until its slice lands. Counts are static
 * sample data used to prove density, matching the prototype.
 */
export const NAV_GROUPS: NavGroup[] = [
  {
    key: "overview",
    label: "Overview",
    items: [{ label: "Dashboard", to: "/" }],
  },
  {
    key: "inventory",
    label: "Inventory",
    items: [
      { label: "Products", count: "12", stub: true },
      { label: "Stock", stub: true },
      { label: "Movements", stub: true },
      { label: "Counts", stub: true },
      { label: "Transfers", stub: true },
    ],
  },
  {
    key: "purchasing",
    label: "Purchasing",
    items: [
      { label: "Purchase Orders", count: "10", stub: true },
      { label: "Receipts", stub: true },
      { label: "Suppliers", stub: true },
      { label: "Invoices", stub: true },
    ],
  },
  {
    key: "sales",
    label: "Sales",
    items: [
      { label: "Sales Orders", stub: true },
      { label: "Customers", stub: true },
      { label: "Shipments", stub: true },
      { label: "Invoices", stub: true },
    ],
  },
  {
    key: "finance",
    label: "Finance",
    items: [
      { label: "Journals", stub: true },
      { label: "Periods", stub: true },
      { label: "Reports", count: "4", stub: true },
    ],
  },
  {
    key: "system",
    label: "System",
    items: [
      { label: "Settings", stub: true },
      { label: "Users", stub: true },
      { label: "Audit", stub: true },
    ],
  },
];
