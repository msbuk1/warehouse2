export const lotPolicies = [
  { value: "FEFO", label: "FEFO · First expired first out" },
  { value: "FIFO", label: "FIFO · First in first out" },
] as const;

export const quantityPrecisions = ["0", "1", "2", "3", "4"] as const;

/** Amendment (P2I-40): location types; DAMAGED/QC_HOLD/IN_TRANSIT are virtual. */
export const locationTypes = [
  { value: "STANDARD", label: "Standard" },
  { value: "BULK", label: "Bulk" },
  { value: "PICKING", label: "Picking" },
  { value: "STAGING", label: "Staging" },
  { value: "DAMAGED", label: "Damaged" },
  { value: "QC_HOLD", label: "QC hold" },
  { value: "IN_TRANSIT", label: "In transit" },
] as const;
