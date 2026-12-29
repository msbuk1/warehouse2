import { t } from "@/lib/labels";

export const lotPolicies = [
  { value: "FEFO", label: t("master-data.fefo-first-expired-first-out", "FEFO · First expired first out") },
  { value: "FIFO", label: t("master-data.fifo-first-in-first-out", "FIFO · First in first out") },
] as const;

export const quantityPrecisions = ["0", "1", "2", "3", "4"] as const;

/** Amendment (P2I-40): location types; DAMAGED/QC_HOLD/IN_TRANSIT are virtual. */
export const locationTypes = [
  { value: "STANDARD", label: t("master-data.standard", "Standard") },
  { value: "BULK", label: t("master-data.bulk", "Bulk") },
  { value: "PICKING", label: t("master-data.picking", "Picking") },
  { value: "STAGING", label: t("master-data.staging", "Staging") },
  { value: "DAMAGED", label: t("master-data.damaged", "Damaged") },
  { value: "QC_HOLD", label: t("master-data.qc-hold", "QC hold") },
  { value: "IN_TRANSIT", label: t("master-data.in-transit", "In transit") },
] as const;
