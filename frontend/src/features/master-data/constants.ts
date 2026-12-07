export const productListCategories = [
  "Bearings",
  "Raw Material",
  "Packaging",
  "Hydraulics",
  "Lubricants",
  "Conveyors",
  "Electrical",
  "Drives",
] as const;

export const lotPolicies = [
  { value: "FEFO", label: "FEFO · FIRST EXPIRED FIRST OUT" },
  { value: "FIFO", label: "FIFO · FIRST IN FIRST OUT" },
] as const;

export const quantityPrecisions = ["0", "1", "2", "3", "4"] as const;
