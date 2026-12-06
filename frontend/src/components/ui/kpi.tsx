import { cn } from "@/lib/utils";

export type KpiTone = "primary" | "info" | "warn" | "success";

export interface Kpi {
  index: string;
  label: string;
  value: string;
  meta: string;
  tone: KpiTone;
}

export interface KpiStripProps {
  items: Kpi[];
  label?: string;
  className?: string;
}

export function KpiStrip({ items, label = "Summary", className }: KpiStripProps) {
  return (
    <div className={cn("kpi-strip", className)} aria-label={label}>
      {items.map((item) => (
        <div key={item.index} className={`kpi is-${item.tone}`}>
          <span className="kpi-index">{item.index}</span>
          <div className="kpi-label">{item.label}</div>
          <div className="kpi-value">{item.value}</div>
          <div className="kpi-meta">{item.meta}</div>
        </div>
      ))}
    </div>
  );
}
