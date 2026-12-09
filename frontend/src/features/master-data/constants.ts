export const lotPolicies = [
  { value: "FEFO", label: "FEFO · FIRST EXPIRED FIRST OUT" },
  { value: "FIFO", label: "FIFO · FIRST IN FIRST OUT" },
] as const;

export const quantityPrecisions = ["0", "1", "2", "3", "4"] as const;

/** Amendment (P2I-40): location types; DAMAGED/QC_HOLD/IN_TRANSIT are virtual. */
export const locationTypes = [
  { value: "STANDARD", label: "STANDARD" },
  { value: "BULK", label: "BULK" },
  { value: "PICKING", label: "PICKING" },
  { value: "STAGING", label: "STAGING" },
  { value: "DAMAGED", label: "DAMAGED" },
  { value: "QC_HOLD", label: "QC HOLD" },
  { value: "IN_TRANSIT", label: "IN TRANSIT" },
] as const;
