import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { CircleQuestionMark } from "lucide-react";

import { companySettingsQueryOptions } from "@/features/company-settings/queries";
import { t } from "@/lib/labels";

/**
 * Opens the company's help site in a new tab, by the icon or F1 (UI-08).
 * Without an address there is no icon and F1 is left to the browser.
 */
export function HelpLink() {
  const address = useQuery(companySettingsQueryOptions()).data?.data.help_url;

  useEffect(() => {
    if (!address) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "F1" || event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) {
        return;
      }
      event.preventDefault();
      if (!event.repeat) {
        window.open(address, "_blank", "noopener,noreferrer");
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [address]);

  if (!address) {
    return null;
  }
  return (
    <a
      className="help-link"
      href={address}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={t("layout.help-opens-in-a-new-tab", "Help, opens in a new tab")}
      aria-keyshortcuts="F1"
      title={t("layout.help-f1", "Help (F1)")}
    >
      <CircleQuestionMark aria-hidden="true" />
    </a>
  );
}
