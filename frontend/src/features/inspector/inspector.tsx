import { useEffect, useRef, useState } from "react";
import { useParams } from "@tanstack/react-router";
import { ChevronRight, DatabaseZap } from "lucide-react";

import type { RecordRef } from "./api";
import { InspectorPanel } from "./inspector-panel";

/** The record on the page, read from the address so record screens need no changes. */
function useCurrentRecord(): RecordRef | null {
  const { customerId, supplierId, productId } = useParams({ strict: false });
  if (customerId) return { type: "customer", id: customerId };
  if (supplierId) return { type: "supplier", id: supplierId };
  if (productId) return { type: "product", id: productId };
  return null;
}

/** The edge tab and its panel, on every page while the user has it switched on. */
export default function Inspector() {
  const record = useCurrentRecord();
  const [open, setOpen] = useState(false);
  const tabRef = useRef<HTMLButtonElement>(null);

  const close = () => {
    setOpen(false);
    tabRef.current?.focus();
  };

  useEffect(() => {
    if (!open) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      // A dialog, menu or the sidebar drawer on top closes first.
      const covered = document.querySelector("dialog[open], .nav-open") !== null;
      if (event.key === "Escape" && !event.defaultPrevented && !covered) {
        close();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open]);

  const label = open ? "Close record inspector" : "Open record inspector";
  return (
    <>
      <button
        ref={tabRef}
        type="button"
        className="inspector-tab"
        aria-label={label}
        title={label}
        aria-expanded={open}
        aria-controls={open ? "inspector-panel" : undefined}
        onClick={() => (open ? close() : setOpen(true))}
      >
        {open ? <ChevronRight aria-hidden="true" /> : <DatabaseZap aria-hidden="true" />}
      </button>
      {open ? (
        <InspectorPanel
          key={record ? `${record.type}-${record.id}` : "none"}
          record={record}
          onClose={close}
        />
      ) : null}
    </>
  );
}
