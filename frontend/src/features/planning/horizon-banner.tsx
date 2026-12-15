import { todayISODate } from "@/features/ledger/format";
import { HORIZON_TEXT } from "./constants";

/** P2I-16 horizon strip shown at the head of every planning screen. */
export function HorizonBanner() {
  return (
    <div className="empty-state" data-testid="horizon-banner">
      {HORIZON_TEXT.replace("{today}", todayISODate())}
    </div>
  );
}
