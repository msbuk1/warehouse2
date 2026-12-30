import { Bot } from "lucide-react";

import { t } from "@/lib/labels";

/** The topbar control that opens the panel. Hidden until the capabilities
 * answer says the feature is configured.
 *
 * Lives apart from the panel itself so the shell can render the button
 * without loading the panel bundle (which reaches the record-inspector's
 * type map through page context) — the inspector proves its own modules
 * stay unloaded while it is switched off. */
export const AssistantPanelButton = ({
  open,
  onToggle,
  buttonRef,
}: {
  open: boolean;
  onToggle: () => void;
  buttonRef: React.RefObject<HTMLButtonElement | null>;
}) => {
  const label = open
    ? t("assistant.close-assistant", "Close assistant")
    : t("assistant.open-assistant", "Open assistant");
  return (
    <button
      ref={buttonRef}
      type="button"
      className="assistant-panel-toggle"
      aria-label={label}
      title={label}
      aria-expanded={open}
      aria-controls={open ? "assistant-panel" : undefined}
      onClick={onToggle}
    >
      <Bot aria-hidden="true" />
    </button>
  );
};
