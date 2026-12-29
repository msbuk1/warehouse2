import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw, SquareTerminal, TriangleAlert, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { formatApiErrorMessage } from "@/lib/api/client";

import { inspectorRecordQuery } from "./api";
import { FieldList } from "./field-list";
import { recordHeading } from "./format";
import { RelatedRecords } from "./related-records";
import type { RecordRef } from "./record-types";

const VIEWS = [
  { value: "fields", label: "Fields" },
  { value: "related", label: "Related records" },
];

/** Follow the page header's Unsaved marker, which every record form shows. */
function usePageUnsaved(): boolean {
  const [unsaved, setUnsaved] = useState(false);

  useEffect(() => {
    const main = document.getElementById("main");
    if (!main) {
      return;
    }
    const read = () => setUnsaved(main.querySelector(".unsaved-marker") !== null);
    read();
    const observer = new MutationObserver(read);
    observer.observe(main, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  return unsaved;
}

export interface InspectorPanelProps {
  record: RecordRef;
  onQuery: () => void;
  onClose: () => void;
}

export function InspectorPanel({ record, onQuery, onClose }: InspectorPanelProps) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const queryClient = useQueryClient();
  const unsaved = usePageUnsaved();
  const wasUnsaved = useRef(unsaved);
  const [view, setView] = useState("fields");
  const query = useQuery(inspectorRecordQuery(record));
  const { data } = query;
  const heading = data ? recordHeading(data) : null;
  const { type, id } = record;

  useEffect(() => headingRef.current?.focus(), []);

  // The marker goes when the page saves, so the values here are out of date.
  useEffect(() => {
    if (wasUnsaved.current && !unsaved) {
      void queryClient.invalidateQueries({ queryKey: ["inspector", type, id] });
    }
    wasUnsaved.current = unsaved;
  }, [unsaved, queryClient, type, id]);

  return (
    <section id="inspector-panel" className="inspector-panel" aria-labelledby="inspector-title">
      <header className="inspector-head">
        <div>
          <span>{data?.label ?? "Record inspector"}</span>
          <h2 id="inspector-title" ref={headingRef} tabIndex={-1}>
            {heading?.code || "All data"}
          </h2>
          {heading?.name ? <p>{heading.name}</p> : null}
        </div>
        <IconButton
          label="Refresh"
          onClick={() =>
            void queryClient.invalidateQueries({ queryKey: ["inspector", type, id] })
          }
        >
          <RefreshCw aria-hidden="true" />
        </IconButton>
        <IconButton label="Close" onClick={onClose}>
          <X aria-hidden="true" />
        </IconButton>
      </header>
      {unsaved ? (
        <p className="inspector-unsaved" role="status">
          <TriangleAlert aria-hidden="true" />
          Showing saved values. This page has unsaved changes.
        </p>
      ) : null}
      {data ? (
        <>
          <div className="inspector-views">
            <SegmentedControl
              label="Show"
              options={VIEWS}
              value={view}
              onChange={setView}
            />
            <Button aria-haspopup="dialog" onClick={onQuery}>
              <SquareTerminal aria-hidden="true" />
              Query
            </Button>
          </div>
          {view === "fields" ? (
            <FieldList fields={data.fields} table={type} newTab={unsaved} />
          ) : (
            <RelatedRecords record={record} related={data.related} newTab={unsaved} />
          )}
        </>
      ) : (
        <div className="inspector-body inspector-message">
          {query.isError ? (
            <div className="error-state" role="alert">
              {formatApiErrorMessage(query.error, "The record could not be loaded.")}
            </div>
          ) : (
            <p role="status">Loading…</p>
          )}
        </div>
      )}
      <footer className="inspector-foot">Read only</footer>
    </section>
  );
}
