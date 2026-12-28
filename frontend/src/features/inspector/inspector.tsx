import { lazy, Suspense, useEffect, useId, useRef, useState } from "react";
import { useLocation, useParams } from "@tanstack/react-router";
import { ChevronRight, DatabaseZap } from "lucide-react";

import { Dialog } from "@/components/ui/dialog";

import type { RecordRef } from "./api";
import { InspectorPanel } from "./inspector-panel";
import type { QueryDraft } from "./query-popup";

// The SQL editor is large, so it loads when the popup first opens.
const QueryPopup = lazy(() => import("./query-popup"));

/** The record on the page, read from the address so record screens need no changes. */
function useCurrentRecord(): RecordRef | null {
  const params = useParams({ strict: false });
  const { customerId, supplierId, productId } = params;
  const { salesOrderId, purchaseOrderId, salesInvoiceId } = params;
  if (customerId) return { type: "customer", id: customerId };
  if (supplierId) return { type: "supplier", id: supplierId };
  if (productId) return { type: "product", id: productId };
  if (salesOrderId) return { type: "sales_order", id: salesOrderId };
  if (purchaseOrderId) return { type: "purchase_order", id: purchaseOrderId };
  if (salesInvoiceId) return { type: "sales_invoice", id: salesInvoiceId };
  return null;
}

/**
 * The edge tab on every page while the user has it switched on. It opens the
 * record's panel, or the Query popup on a page without a record.
 */
export default function Inspector({ permissions }: { permissions: string[] }) {
  const record = useCurrentRecord();
  const pathname = useLocation({ select: (location) => location.pathname });
  const [panelOpen, setPanelOpen] = useState(false);
  // The page the popup was opened on, so moving to another page closes it.
  const [queryPage, setQueryPage] = useState<string | null>(null);
  const [draft, setDraft] = useState<QueryDraft | null>(null);
  const tabRef = useRef<HTMLButtonElement>(null);
  const queryTitleId = useId();

  const open = panelOpen && record !== null;
  const openQuery = () => setQueryPage(pathname);
  const closeQuery = () => setQueryPage(null);
  const close = () => {
    setPanelOpen(false);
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
        aria-haspopup={record ? undefined : "dialog"}
        aria-expanded={record ? open : undefined}
        aria-controls={open ? "inspector-panel" : undefined}
        onClick={() => (open ? close() : record ? setPanelOpen(true) : openQuery())}
      >
        {open ? <ChevronRight aria-hidden="true" /> : <DatabaseZap aria-hidden="true" />}
      </button>
      {open ? (
        <InspectorPanel
          key={`${record.type}-${record.id}`}
          record={record}
          onQuery={openQuery}
          onClose={close}
        />
      ) : null}
      <Dialog
        className="inspector-query"
        aria-labelledby={queryTitleId}
        open={queryPage === pathname}
        onClose={closeQuery}
      >
        <Suspense fallback={<div className="dialog-body">Loading…</div>}>
          <QueryPopup
            titleId={queryTitleId}
            record={record}
            draft={draft}
            onDraftChange={setDraft}
            permissions={permissions}
            onClose={closeQuery}
          />
        </Suspense>
      </Dialog>
    </>
  );
}
