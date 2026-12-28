import { useCallback, useLayoutEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { t } from "@/lib/labels";

const DOCUMENT_RAIL_STORAGE_KEY = "w2.document-rail";
const DOCUMENT_RAIL_ATTRIBUTE = "data-document-rail";

type DocumentRailPreference = "hidden" | "shown";

function readPreference(): DocumentRailPreference {
  if (typeof window === "undefined") {
    return "shown";
  }
  try {
    const stored = window.localStorage.getItem(DOCUMENT_RAIL_STORAGE_KEY);
    return stored === "hidden" ? "hidden" : "shown";
  } catch {
    return "shown";
  }
}

function writePreference(preference: DocumentRailPreference): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(DOCUMENT_RAIL_STORAGE_KEY, preference);
  } catch {
    // Storage can be unavailable or full (private mode, quota, policy);
    // keep the in-memory state for the current screen.
  }
}

function applyPreference(preference: DocumentRailPreference): void {
  if (typeof document === "undefined") {
    return;
  }
  document.documentElement.setAttribute(DOCUMENT_RAIL_ATTRIBUTE, preference);
}

/**
 * Persisted visibility for the right-hand document rail. The document-level
 * attribute lets CSS collapse `.document-layout` without affecting editor
 * layouts (master data forms, Query Writer) that also use `.rail`.
 */
function useDocumentRailToggle() {
  const [hidden, setHidden] = useState<boolean>(
    () => readPreference() === "hidden",
  );

  useLayoutEffect(() => {
    applyPreference(hidden ? "hidden" : "shown");
  }, [hidden]);

  const toggle = useCallback(() => {
    setHidden((previous) => {
      const next = !previous;
      writePreference(next ? "hidden" : "shown");
      return next;
    });
  }, []);

  return { hidden, toggle };
}

export function DocumentRailToggle() {
  const { hidden, toggle } = useDocumentRailToggle();
  return (
    <Button
      type="button"
      data-testid="doc-rail-toggle"
      aria-expanded={!hidden}
      onClick={toggle}
    >
      {hidden ? t("layout.show-panel", "Show panel") : t("layout.hide-panel", "Hide panel")}
    </Button>
  );
}
