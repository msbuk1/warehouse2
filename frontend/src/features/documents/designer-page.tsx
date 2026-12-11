import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { locationsQueryOptions } from "@/features/master-data/queries";
import { purchaseOrdersQueryOptions } from "@/features/purchasing/queries";
import {
  activateTemplate,
  apiErrorMessage,
  deactivateTemplate,
  setDefaultTemplate,
  updateTemplate,
} from "./api";
import {
  ALIGNS,
  allowedBlockTypesFor,
  BLOCK_TYPE_LABELS,
  CUSTOM_PAGE_PRESET,
  DOCUMENT_TYPE_LABELS,
  FONT_FAMILIES,
  FONT_FAMILY_LABELS,
  isLabelDocumentType,
  isOrderDocumentType,
  MARGIN_PRESETS,
  PAGE_PRESETS,
  POSITIONS,
  SECTION_LABELS,
  SECTION_ORDER,
  WIDTH_PRESETS,
} from "./constants";
import { DocumentRenderer } from "./document-renderer";
import {
  fieldCatalogueQueryOptions,
  invalidateDocumentQueries,
  previewDataQueryOptions,
  templateQueryOptions,
  documentKeys,
} from "./queries";
import {
  blockSummary,
  defaultBlockFor,
  decimalString,
  normaliseLayout,
  stripDraftLayout,
  templateLayoutSchema,
  validateLayout,
  type Block,
  type BlockType,
  type DocumentType,
  type DraftBlock,
  type FieldCatalogueEntry,
  type FontFields,
  type LayoutSection,
  type TableBlock,
  type TableColumn,
} from "./schemas";

let bidCounter = 0;
function nextBid(): string {
  bidCounter += 1;
  return `block-${bidCounter}`;
}

type DraftSections = Record<LayoutSection, DraftBlock[]>;

function withBids(sections: Record<LayoutSection, Block[]>): DraftSections {
  const out = {} as DraftSections;
  for (const section of SECTION_ORDER) {
    out[section] = (sections[section] ?? []).map((block) => ({
      ...block,
      _bid: nextBid(),
    })) as DraftBlock[];
  }
  return out;
}

function isRequiredGridTable(section: LayoutSection, block: Block, documentType: DocumentType) {
  return (
    isOrderDocumentType(documentType) &&
    section === "grid" &&
    block.type === "table" &&
    block.source === "lines"
  );
}

function draftBlockWidth(block: DraftBlock): number {
  return "width_pct" in block ? block.width_pct : 100;
}

function draftBlockPosition(block: DraftBlock): string {
  return "position" in block ? block.position : "left";
}

/**
 * Canvas grouping mirrors both document renderers: blocks group by
 * cumulative width_pct <= 100, except a center/right block is isolated in
 * its own row. Position places the block in its row; ALIGN aligns content
 * inside it.
 */
function groupDraftBlocks(blocks: DraftBlock[]): DraftBlock[][] {
  const rows: DraftBlock[][] = [];
  let current: DraftBlock[] = [];
  let used = 0;
  for (const block of blocks) {
    if (block.type === "page_break") {
      if (current.length > 0) {
        rows.push(current);
        current = [];
        used = 0;
      }
      rows.push([block]);
      continue;
    }
    const position = draftBlockPosition(block);
    if (position === "center" || position === "right") {
      if (current.length > 0) {
        rows.push(current);
        current = [];
        used = 0;
      }
      rows.push([block]);
      continue;
    }
    const width = draftBlockWidth(block);
    if (current.length > 0 && used + width > 100) {
      rows.push(current);
      current = [];
      used = 0;
    }
    current.push(block);
    used += width;
  }
  if (current.length > 0) {
    rows.push(current);
  }
  return rows;
}

function draftSoloMarginLeft(block: DraftBlock, row: DraftBlock[]): string | undefined {
  if (row.length !== 1) {
    return undefined;
  }
  const width = draftBlockWidth(block);
  const position = draftBlockPosition(block);
  if (position === "center") {
    return `calc((100% - ${width}%)/2)`;
  }
  if (position === "right") {
    return `calc(100% - ${width}%)`;
  }
  return undefined;
}

interface FontControlsProps {
  value: FontFields;
  onPatch: (patch: Partial<FontFields>) => void;
  idPrefix: string;
}

function FontControls({ value, onPatch, idPrefix }: FontControlsProps) {
  return (
    <>
      <Field label="FONT FAMILY" htmlFor={`${idPrefix}-font-family`}>
        <Select
          id={`${idPrefix}-font-family`}
          aria-label="Font family"
          value={value.font_family}
          onChange={(event) =>
            onPatch({ font_family: event.target.value as FontFields["font_family"] })
          }
        >
          {FONT_FAMILIES.map((family) => (
            <option key={family} value={family}>
              {FONT_FAMILY_LABELS[family]}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="SIZE (PT)" htmlFor={`${idPrefix}-size`}>
        <Input
          id={`${idPrefix}-size`}
          aria-label="Size (pt)"
          type="number"
          min={6}
          max={36}
          step={1}
          value={value.size_pt}
          onChange={(event) => {
            const next = Number(event.target.value);
            if (Number.isFinite(next)) {
              onPatch({ size_pt: next });
            }
          }}
        />
      </Field>
      <Field label="ALIGN" htmlFor={`${idPrefix}-align`}>
        <Select
          id={`${idPrefix}-align`}
          aria-label="Align"
          value={value.align}
          onChange={(event) =>
            onPatch({ align: event.target.value as FontFields["align"] })
          }
        >
          {ALIGNS.map((align) => (
            <option key={align} value={align}>
              {align.toUpperCase()}
            </option>
          ))}
        </Select>
      </Field>
      <div className="form-actions">
        <Button
          aria-pressed={value.bold}
          variant={value.bold ? "primary" : "default"}
          size="sm"
          onClick={() => onPatch({ bold: !value.bold })}
        >
          [ BOLD ]
        </Button>
        <Button
          aria-pressed={value.italic}
          variant={value.italic ? "primary" : "default"}
          size="sm"
          onClick={() => onPatch({ italic: !value.italic })}
        >
          [ ITALIC ]
        </Button>
      </div>
    </>
  );
}

interface WidthControlsProps {
  value: number;
  onChange: (next: number) => void;
  idPrefix: string;
}

function WidthControls({ value, onChange, idPrefix }: WidthControlsProps) {
  return (
    <Field label="WIDTH (%)" htmlFor={`${idPrefix}-width-number`}>
      <span style={{ display: "flex", gap: "6px" }}>
        <Select
          id={`${idPrefix}-width-preset`}
          aria-label="Block width preset"
          value={WIDTH_PRESETS.includes(value) ? String(value) : ""}
          onChange={(event) => {
            const next = Number(event.target.value);
            if (Number.isFinite(next)) {
              onChange(next);
            }
          }}
        >
          <option value="" disabled>
            CUSTOM
          </option>
          {WIDTH_PRESETS.map((preset) => (
            <option key={preset} value={preset}>
              {preset}%
            </option>
          ))}
        </Select>
        <Input
          id={`${idPrefix}-width-number`}
          aria-label="Block width percent"
          type="number"
          min={5}
          max={100}
          step={1}
          value={value}
          onChange={(event) => {
            const next = Number(event.target.value);
            if (Number.isFinite(next)) {
              onChange(next);
            }
          }}
        />
      </span>
    </Field>
  );
}

function FormatSelect({
  entry,
  value,
  onChange,
  ariaLabel,
  id,
}: {
  entry?: FieldCatalogueEntry;
  value: string | null;
  onChange: (next: string | null) => void;
  ariaLabel: string;
  id: string;
}) {
  if (!entry) {
    return null;
  }
  return (
    <Select
      id={id}
      aria-label={ariaLabel}
      value={value ?? ""}
      onChange={(event) => onChange(event.target.value === "" ? null : event.target.value)}
    >
      <option value="">DEFAULT ({entry.default_format.toUpperCase()})</option>
      {entry.formats.map((format) => (
        <option key={format} value={format}>
          {format.toUpperCase()}
        </option>
      ))}
    </Select>
  );
}

export interface DesignerPageProps {
  templateId: string;
}

/**
 * Canvas editor for one template (DOC-03/04). Blocks move by native HTML5
 * drag-and-drop between sections, and every card also carries keyboard
 * move buttons. The preview pane honestly renders the SAVED layout via the
 * preview-data endpoint; unsaved edits are flagged until [ SAVE ] lands.
 */
export function DesignerPage({ templateId }: DesignerPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();

  const templateQuery = useQuery(templateQueryOptions(templateId));
  const template = templateQuery.data?.data;
  const documentType: DocumentType | undefined = template?.document_type;

  const catalogueQuery = useQuery({
    ...fieldCatalogueQueryOptions(documentType ?? "purchase_order"),
    enabled: Boolean(documentType),
  });
  const catalogue = useMemo(
    () =>
      catalogueQuery.data?.document_types.find(
        (entry) => entry.document_type === documentType,
      ),
    [catalogueQuery.data, documentType],
  );

  const [sections, setSections] = useState<DraftSections | null>(null);
  const [etag, setEtag] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [pageWidth, setPageWidth] = useState("210");
  const [pageHeight, setPageHeight] = useState("297");
  const [margin, setMargin] = useState("10");
  const [savedJson, setSavedJson] = useState<string | null>(null);
  const [selectedBid, setSelectedBid] = useState<string | null>(null);
  const [pickerSection, setPickerSection] = useState<LayoutSection | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [previewMode, setPreviewMode] = useState<"sample" | "real">("sample");
  const [recordId, setRecordId] = useState("");
  const [dragBid, setDragBid] = useState<string | null>(null);
  const [insertTarget, setInsertTarget] = useState<{
    section: LayoutSection;
    index: number;
  } | null>(null);

  const initializedRef = useRef<string | null>(null);

  useEffect(() => {
    if (!templateQuery.data || initializedRef.current === templateId) {
      return;
    }
    initializedRef.current = templateId;
    const loaded = templateQuery.data.data;
    const draft = withBids(normaliseLayout(loaded.layout));
    setSections(draft);
    setEtag(templateQuery.data.etag ?? `"${loaded.version}"`);
    setName(loaded.name);
    setPageWidth(decimalString(loaded.page_width_mm));
    setPageHeight(decimalString(loaded.page_height_mm));
    setMargin(decimalString(loaded.margin_mm));
    setSavedJson(JSON.stringify(stripDraftLayout(draft)));
  }, [templateId, templateQuery.data]);

  const strippedLayout = useMemo(
    () => (sections ? stripDraftLayout(sections) : null),
    [sections],
  );

  const validationErrors = useMemo(() => {
    if (!strippedLayout || !documentType) {
      return ["TEMPLATE IS NOT LOADED YET."];
    }
    const errors = validateLayout(strippedLayout, catalogue, documentType);
    const parsed = templateLayoutSchema.safeParse(strippedLayout);
    if (!parsed.success) {
      errors.push("LAYOUT IS STRUCTURALLY INVALID. CHECK BLOCK TYPES, WIDTHS AND FONT SIZES.");
    }
    const width = Number(pageWidth);
    const height = Number(pageHeight);
    const marginNum = Number(margin);
    if (!Number.isFinite(width) || width <= 0 || width > 1000) {
      errors.push("PAGE WIDTH MUST BE BETWEEN 1 AND 1000 MM.");
    }
    if (!Number.isFinite(height) || height <= 0 || height > 1000) {
      errors.push("PAGE HEIGHT MUST BE BETWEEN 1 AND 1000 MM.");
    }
    if (!Number.isFinite(marginNum) || marginNum < 0 || marginNum > 200) {
      errors.push("MARGIN MUST BE BETWEEN 0 AND 200 MM.");
    } else if (
      Number.isFinite(width) &&
      Number.isFinite(height) &&
      (marginNum * 2 >= width || marginNum * 2 >= height)
    ) {
      errors.push("MARGIN MUST LEAVE ROOM FOR CONTENT ON THE PAGE.");
    }
    return errors;
  }, [catalogue, documentType, margin, pageHeight, pageWidth, strippedLayout]);

  const isDirty =
    strippedLayout !== null &&
    savedJson !== null &&
    JSON.stringify(strippedLayout) !== savedJson;

  const selected = (() => {
    if (!sections || !selectedBid) {
      return null;
    }
    for (const section of SECTION_ORDER) {
      const index = sections[section].findIndex((b) => b._bid === selectedBid);
      if (index >= 0) {
        return { section, index, block: sections[section][index] };
      }
    }
    return null;
  })();

  // Preview records -----------------------------------------------------------
  const poRecordsQuery = useQuery({
    ...purchaseOrdersQueryOptions({ page: 1, pageSize: 20 }),
    enabled: previewMode === "real" && documentType === "purchase_order",
  });
  const locationRecordsQuery = useQuery({
    ...locationsQueryOptions({ pageSize: 100 }),
    enabled: previewMode === "real" && documentType === "putaway_label",
  });
  const previewQuery = useQuery(
    previewDataQueryOptions(
      templateId,
      previewMode === "real" && recordId ? recordId : undefined,
    ),
  );

  // Block mutation helpers ------------------------------------------------------
  const patchBlock = (bid: string, patch: Partial<DraftBlock>) => {
    setSections((current) => {
      if (!current) return current;
      const next = { ...current };
      for (const section of SECTION_ORDER) {
        next[section] = next[section].map((block) =>
          block._bid === bid ? ({ ...block, ...patch } as DraftBlock) : block,
        );
      }
      return next;
    });
  };

  const patchBlockFont = (bid: string, patch: Partial<FontFields>) => {
    setSections((current) => {
      if (!current) return current;
      const next = { ...current };
      for (const section of SECTION_ORDER) {
        next[section] = next[section].map((block) =>
          block._bid === bid ? ({ ...block, ...patch } as DraftBlock) : block,
        );
      }
      return next;
    });
  };

  const removeBlock = (bid: string) => {
    if (!sections || !documentType) return;
    const located = (() => {
      for (const section of SECTION_ORDER) {
        const index = sections[section].findIndex((b) => b._bid === bid);
        if (index >= 0) return { section, block: sections[section][index] };
      }
      return null;
    })();
    if (!located || isRequiredGridTable(located.section, located.block, documentType)) {
      return;
    }
    setSections((current) => {
      if (!current) return current;
      const next = { ...current };
      for (const section of SECTION_ORDER) {
        next[section] = next[section].filter((b) => b._bid !== bid);
      }
      return next;
    });
    if (selectedBid === bid) {
      setSelectedBid(null);
    }
  };

  const moveBlock = (section: LayoutSection, index: number, direction: -1 | 1) => {
    setSections((current) => {
      if (!current) return current;
      const list = [...current[section]];
      const target = index + direction;
      if (target < 0 || target >= list.length) {
        return current;
      }
      const [moved] = list.splice(index, 1);
      list.splice(target, 0, moved as DraftBlock);
      return { ...current, [section]: list };
    });
  };

  const moveColumn = (bid: string, columnIndex: number, direction: -1 | 1) => {
    if (!selected || selected.block.type !== "table") return;
    const table = selected.block as TableBlock;
    const columns = [...table.columns];
    const target = columnIndex + direction;
    if (target < 0 || target >= columns.length) return;
    const [moved] = columns.splice(columnIndex, 1);
    columns.splice(target, 0, moved as TableColumn);
    patchBlock(bid, { columns } as Partial<DraftBlock>);
  };

  const dropBlockAt = (targetSection: LayoutSection, targetIndex: number) => {
    if (!dragBid || !sections) return;
    let sourceSection: LayoutSection | null = null;
    let sourceIndex = -1;
    for (const section of SECTION_ORDER) {
      const index = sections[section].findIndex((b) => b._bid === dragBid);
      if (index >= 0) {
        sourceSection = section;
        sourceIndex = index;
      }
    }
    if (!sourceSection) {
      setDragBid(null);
      setInsertTarget(null);
      return;
    }
    const next = { ...sections };
    for (const section of SECTION_ORDER) {
      next[section] = [...next[section]];
    }
    const [moved] = next[sourceSection].splice(sourceIndex, 1);
    let insertAt = targetIndex;
    if (sourceSection === targetSection && sourceIndex < targetIndex) {
      insertAt -= 1;
    }
    insertAt = Math.max(0, Math.min(insertAt, next[targetSection].length));
    next[targetSection].splice(insertAt, 0, moved as DraftBlock);
    setSections(next);
    setSelectedBid(dragBid);
    setDragBid(null);
    setInsertTarget(null);
  };

  // Commands ----------------------------------------------------------------------
  const save = useMutation({
    mutationFn: () => {
      if (!strippedLayout || !etag) {
        throw new Error("THE TEMPLATE ETAG IS NOT AVAILABLE. RELOAD AND TRY AGAIN.");
      }
      return updateTemplate(
        templateId,
        {
          name: name.trim(),
          page_width_mm: pageWidth,
          page_height_mm: pageHeight,
          margin_mm: margin,
          layout: strippedLayout,
        },
        etag,
      );
    },
    onSuccess: (result) => {
      const nextEtag = result.etag ?? `"${result.data.version}"`;
      setEtag(nextEtag);
      queryClient.setQueryData(documentKeys.template(templateId), result);
      if (strippedLayout) {
        setSavedJson(JSON.stringify(strippedLayout));
      }
      invalidateDocumentQueries(queryClient, templateId);
      setSaveError(null);
      showToast("TEMPLATE SAVED.");
    },
    onError: (error) => {
      setSaveError(apiErrorMessage(error, "THE TEMPLATE COULD NOT BE SAVED."));
    },
  });

  const commandMutation = useMutation({
    mutationFn: (command: "activate" | "deactivate" | "set-default") => {
      if (command === "activate") return activateTemplate(templateId);
      if (command === "deactivate") return deactivateTemplate(templateId);
      return setDefaultTemplate(templateId);
    },
    onSuccess: (result) => {
      queryClient.setQueryData(documentKeys.template(templateId), result);
      setEtag(result.etag ?? `"${result.data.version}"`);
      invalidateDocumentQueries(queryClient, templateId);
      showToast("TEMPLATE UPDATED.");
    },
    onError: (error) =>
      showToast(apiErrorMessage(error, "THE TEMPLATE COMMAND FAILED.")),
  });

  const headerFields = useMemo(
    () =>
      (catalogue?.fields ?? []).filter(
        (entry) => entry.scope === "header" || entry.scope === "page",
      ),
    [catalogue],
  );
  const barcodeFields = useMemo(
    () =>
      (catalogue?.fields ?? []).filter(
        (entry) => entry.barcode_capable && entry.kind === "text",
      ),
    [catalogue],
  );
  const groupedHeaderFields = useMemo(() => {
    const groups = new Map<string, FieldCatalogueEntry[]>();
    for (const entry of headerFields) {
      const list = groups.get(entry.group) ?? [];
      list.push(entry);
      groups.set(entry.group, list);
    }
    return [...groups.entries()];
  }, [headerFields]);

  // Loading / error states ----------------------------------------------------------
  if (templateQuery.isPending || !sections) {
    return (
      <>
        <PageHeader
          title="DOCUMENT DESIGNER"
          subtitle="LOADING TEMPLATE"
          breadcrumbs={[{ label: "SYSTEM" }, { label: "DOCUMENT DESIGNER", to: "/system/document-designer" }, { label: "DESIGNER" }]}
        />
        <div className="empty-state">
          <strong>LOADING TEMPLATE</strong>
          READING THE TEMPLATE AND FIELD CATALOGUE.
        </div>
      </>
    );
  }

  if (templateQuery.isError || !template || !documentType) {
    return (
      <>
        <PageHeader
          title="DOCUMENT DESIGNER"
          subtitle="THE TEMPLATE COULD NOT BE LOADED"
          breadcrumbs={[{ label: "SYSTEM" }, { label: "DOCUMENT DESIGNER", to: "/system/document-designer" }, { label: "DESIGNER" }]}
        />
        <div className="error-state" role="alert">
          [!] {apiErrorMessage(templateQuery.error, "THE TEMPLATE COULD NOT BE LOADED.")}
        </div>
        <div className="form-actions">
          <Button onClick={() => void templateQuery.refetch()}>[ RETRY ]</Button>
          <Link className="btn" to="/system/document-designer">
            [ BACK ]
          </Link>
        </div>
      </>
    );
  }

  const scopeText = template.supplier_id
    ? "SUPPLIER-SCOPED TEMPLATE"
    : template.customer_id
      ? "CUSTOMER-SCOPED TEMPLATE"
      : "GLOBAL TEMPLATE";
  const setDefaultLabel = template.supplier_id
    ? "[ SET SUPPLIER DEFAULT ]"
    : template.customer_id
      ? "[ SET CUSTOMER DEFAULT ]"
      : "[ SET GLOBAL DEFAULT ]";

  const currentPreset =
    PAGE_PRESETS.find(
      (preset) => preset.widthMm === pageWidth && preset.heightMm === pageHeight,
    )?.value ?? CUSTOM_PAGE_PRESET;

  const marginOptions = MARGIN_PRESETS.includes(margin)
    ? MARGIN_PRESETS
    : [...MARGIN_PRESETS, margin].sort((a, b) => Number(a) - Number(b));

  const realPreviewUnsupported =
    documentType === "sales_order_acknowledgement" || documentType === "package_label";

  const addBlock = (type: BlockType) => {
    if (!pickerSection || !sections) return;
    const block = defaultBlockFor(type, catalogue, documentType, pickerSection);
    const withId = { ...block, _bid: nextBid() } as DraftBlock;
    setSections({ ...sections, [pickerSection]: [...sections[pickerSection], withId] });
    setSelectedBid(withId._bid ?? null);
    setPickerSection(null);
  };

  const gridHasLinesTable = sections.grid.some(
    (block) => block.type === "table" && block.source === "lines",
  );

  const renderProperties = () => {
    if (!selected) {
      return (
        <div className="empty-state">
          <strong>NO BLOCK SELECTED</strong>
          SELECT A BLOCK ON THE CANVAS TO EDIT ITS PROPERTIES.
        </div>
      );
    }
    const { block, section, index } = selected;
    const bid = block._bid ?? "";
    const required = isRequiredGridTable(section, block, documentType);
    const patch = (next: Partial<DraftBlock>) => patchBlock(bid, next);
    const fontValue = block as FontFields;

    return (
      <div className="designer-props">
        <p className="cell-sub">
          {BLOCK_TYPE_LABELS[block.type]} · {section.toUpperCase()} [{index + 1}]
        </p>
        {required ? (
          <p className="cell-sub">GRID LINES TABLE — REQUIRED, CANNOT BE REMOVED.</p>
        ) : null}

        {block.type === "text" ? (
          <Field label="TEXT" htmlFor="block-text">
            <Textarea
              id="block-text"
              aria-label="Block text"
              value={block.text}
              maxLength={2000}
              onChange={(event) => patch({ text: event.target.value } as Partial<DraftBlock>)}
            />
          </Field>
        ) : null}

        {block.type === "field" ? (
          <>
            <Field label="FIELD" htmlFor="block-field">
              <Select
                id="block-field"
                aria-label="Field"
                value={block.field}
                onChange={(event) =>
                  patch({ field: event.target.value, format: null } as Partial<DraftBlock>)
                }
              >
                {groupedHeaderFields.map(([group, entries]) => (
                  <optgroup key={group} label={group.toUpperCase()}>
                    {entries.map((entry) => (
                      <option key={entry.key} value={entry.key}>
                        {entry.label} ({entry.key})
                      </option>
                    ))}
                  </optgroup>
                ))}
              </Select>
            </Field>
            <Field label="FORMAT" htmlFor="block-format">
              <FormatSelect
                id="block-format"
                ariaLabel="Field format"
                entry={headerFields.find((e) => e.key === block.field)}
                value={block.format}
                onChange={(format) => patch({ format } as Partial<DraftBlock>)}
              />
            </Field>
            <Field label="LABEL" htmlFor="block-label">
              <Input
                id="block-label"
                aria-label="Field label"
                autoComplete="off"
                maxLength={100}
                value={block.label ?? ""}
                placeholder={headerFields.find((e) => e.key === block.field)?.label ?? ""}
                onChange={(event) =>
                  patch({
                    label: event.target.value === "" ? null : event.target.value,
                  } as Partial<DraftBlock>)
                }
              />
            </Field>
            <label className="check-control" htmlFor="block-show-label">
              <input
                id="block-show-label"
                type="checkbox"
                checked={block.show_label}
                onChange={(event) =>
                  patch({ show_label: event.target.checked } as Partial<DraftBlock>)
                }
              />
              <span>SHOW LABEL</span>
            </label>
          </>
        ) : null}

        {block.type === "barcode" ? (
          <>
            <Field label="FIELD" htmlFor="block-barcode-field">
              <Select
                id="block-barcode-field"
                aria-label="Barcode field"
                value={block.field}
                onChange={(event) =>
                  patch({ field: event.target.value } as Partial<DraftBlock>)
                }
              >
                {barcodeFields.map((entry) => (
                  <option key={entry.key} value={entry.key}>
                    {entry.label} ({entry.key})
                  </option>
                ))}
              </Select>
            </Field>
            <label className="check-control" htmlFor="block-human-readable">
              <input
                id="block-human-readable"
                type="checkbox"
                checked={block.human_readable}
                onChange={(event) =>
                  patch({ human_readable: event.target.checked } as Partial<DraftBlock>)
                }
              />
              <span>HUMAN READABLE</span>
            </label>
          </>
        ) : null}

        {block.type === "table" ? (
          <TableEditor
            block={block}
            catalogueFields={catalogue?.fields ?? []}
            allowedSources={catalogue?.allowed_table_sources ?? []}
            sourceLocked={section === "grid" && isOrderDocumentType(documentType)}
            onPatch={patch}
            onMoveColumn={(columnIndex, direction) => moveColumn(bid, columnIndex, direction)}
          />
        ) : null}

        {block.type === "totals" ? (
          <Field label="TOTALS ROWS" htmlFor="block-totals-rows">
            <div id="block-totals-rows" style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
              {(catalogue?.totals ?? []).map((entry) => (
                <label key={entry.key} className="check-control">
                  <input
                    type="checkbox"
                    aria-label={`Totals row ${entry.key}`}
                    checked={block.rows.includes(entry.key)}
                    onChange={(event) => {
                      const rows = event.target.checked
                        ? [...block.rows, entry.key]
                        : block.rows.filter((key) => key !== entry.key);
                      patch({ rows } as Partial<DraftBlock>);
                    }}
                  />
                  <span>
                    {entry.label} ({entry.key})
                  </span>
                </label>
              ))}
            </div>
          </Field>
        ) : null}

        {block.type === "spacer" ? (
          <Field label="HEIGHT (MM)" htmlFor="block-spacer-height">
            <Input
              id="block-spacer-height"
              aria-label="Spacer height (mm)"
              type="number"
              min={0}
              step="0.5"
              value={decimalString(block.height_mm)}
              onChange={(event) =>
                patch({ height_mm: event.target.value } as Partial<DraftBlock>)
              }
            />
          </Field>
        ) : null}

        {block.type === "page_break" ? (
          <p className="cell-sub">PAGE BREAK — FORCES A NEW PAGE AFTER THIS BLOCK.</p>
        ) : null}

        {block.type !== "page_break" && block.type !== "spacer" && block.type !== "logo" ? (
          <FontControls value={fontValue} onPatch={(p) => patchBlockFont(bid, p)} idPrefix="block" />
        ) : null}

        {block.type === "logo" ? (
          <Field label="ALIGN" htmlFor="block-logo-align">
            <Select
              id="block-logo-align"
              aria-label="Logo align"
              value={block.align}
              onChange={(event) =>
                patch({ align: event.target.value } as Partial<DraftBlock>)
              }
            >
              {ALIGNS.map((align) => (
                <option key={align} value={align}>
                  {align.toUpperCase()}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}

        {"position" in block ? (
          <Field
            label="POSITION"
            htmlFor="block-position"
            hint="Places the block in its row; ALIGN aligns text inside it."
          >
            <Select
              id="block-position"
              aria-label="Block position"
              value={block.position}
              onChange={(event) =>
                patch({ position: event.target.value } as Partial<DraftBlock>)
              }
            >
              {POSITIONS.map((position) => (
                <option key={position} value={position}>
                  {position.toUpperCase()}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}

        {block.type !== "page_break" && "width_pct" in block ? (
          <WidthControls
            idPrefix="block"
            value={block.width_pct}
            onChange={(next) => patch({ width_pct: next } as Partial<DraftBlock>)}
          />
        ) : null}

        <div className="form-actions">
          <Button
            variant="danger"
            size="sm"
            disabled={required}
            title={required ? "THE GRID LINES TABLE IS REQUIRED" : undefined}
            onClick={() => removeBlock(bid)}
          >
            [ REMOVE BLOCK ]
          </Button>
          {required ? (
            <span className="cell-sub">REQUIRED GRID TABLE — REMOVAL DISABLED.</span>
          ) : null}
        </div>
      </div>
    );
  };

  return (
    <>
      <PageHeader
        title="DOCUMENT DESIGNER"
        subtitle={`${DOCUMENT_TYPE_LABELS[documentType]} · ${scopeText}`}
        breadcrumbs={[
          { label: "SYSTEM" },
          { label: "DOCUMENT DESIGNER", to: "/system/document-designer" },
          { label: "DESIGNER" },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/system/document-designer">
              [ BACK ]
            </Link>
            <Button
              variant="primary"
              disabled={validationErrors.length > 0 || save.isPending}
              onClick={() => save.mutate()}
            >
              {save.isPending ? "[ SAVING ... ]" : "[ SAVE ]"}
            </Button>
            {template.is_active ? (
              <Button
                disabled={commandMutation.isPending}
                onClick={() => commandMutation.mutate("deactivate")}
              >
                [ DEACTIVATE ]
              </Button>
            ) : (
              <Button
                disabled={commandMutation.isPending}
                onClick={() => commandMutation.mutate("activate")}
              >
                [ ACTIVATE ]
              </Button>
            )}
            <Button
              disabled={template.is_default || commandMutation.isPending}
              onClick={() => commandMutation.mutate("set-default")}
            >
              {setDefaultLabel}
            </Button>
          </>
        }
      />

      {validationErrors.length > 0 ? (
        <div className="error-state" role="alert" data-testid="designer-errors">
          [!] THE LAYOUT NEEDS ATTENTION BEFORE IT CAN BE SAVED:
          <ul>
            {validationErrors.map((error) => (
              <li key={error}>{error}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {saveError ? (
        <div className="error-state" role="alert">
          [!] {saveError}
        </div>
      ) : null}
      {catalogueQuery.isError ? (
        <div className="error-state" role="alert">
          [!] {apiErrorMessage(catalogueQuery.error, "THE FIELD CATALOGUE COULD NOT BE LOADED.")}
        </div>
      ) : null}

      <Panel aria-labelledby="designer-template-title">
        <PanelHead title="TEMPLATE" id="designer-template-title" meta={`VERSION ${template.version}`} />
        <PanelBody>
          <div className="form-grid">
            <Field label="TEMPLATE NAME" htmlFor="designer-template-name" required>
              <Input
                id="designer-template-name"
                aria-label="Template name"
                autoComplete="off"
                maxLength={100}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            <div>
              <p className="cell-sub">
                {DOCUMENT_TYPE_LABELS[documentType]} · {scopeText} · VERSION {template.version}
              </p>
              <p>
                {template.is_active ? "[ ACTIVE ]" : "[ INACTIVE ]"}{" "}
                {template.is_default ? "[ DEFAULT ]" : "[ NOT DEFAULT ]"}
              </p>
              <p className="cell-sub">ASSIGNMENT IS FIXED AT CREATION — PARTY SCOPE CANNOT CHANGE.</p>
            </div>
          </div>
        </PanelBody>
      </Panel>

      <Panel aria-labelledby="designer-page-setup-title">
        <PanelHead title="PAGE SETUP" id="designer-page-setup-title" meta="MILLIMETRES" />
        <PanelBody>
          <div className="form-grid">
            <Field label="PAGE PRESET" htmlFor="designer-page-preset">
              <Select
                id="designer-page-preset"
                aria-label="Page preset"
                value={currentPreset}
                onChange={(event) => {
                  const preset = PAGE_PRESETS.find((p) => p.value === event.target.value);
                  if (preset) {
                    setPageWidth(preset.widthMm);
                    setPageHeight(preset.heightMm);
                  }
                }}
              >
                {PAGE_PRESETS.map((preset) => (
                  <option key={preset.value} value={preset.value}>
                    {preset.label}
                  </option>
                ))}
                <option value={CUSTOM_PAGE_PRESET}>CUSTOM</option>
              </Select>
            </Field>
            <Field label="WIDTH (MM)" htmlFor="designer-width-mm" required>
              <Input
                id="designer-width-mm"
                aria-label="Page width (mm)"
                type="number"
                min={1}
                max={1000}
                step="0.5"
                value={pageWidth}
                onChange={(event) => setPageWidth(event.target.value)}
              />
            </Field>
            <Field label="HEIGHT (MM)" htmlFor="designer-height-mm" required>
              <Input
                id="designer-height-mm"
                aria-label="Page height (mm)"
                type="number"
                min={1}
                max={1000}
                step="0.5"
                value={pageHeight}
                onChange={(event) => setPageHeight(event.target.value)}
              />
            </Field>
            <Field label="MARGIN (MM)" htmlFor="designer-margin-mm">
              <span style={{ display: "flex", gap: "6px" }}>
                <Select
                  id="designer-margin-preset"
                  aria-label="Margin preset"
                  value={margin}
                  onChange={(event) => setMargin(event.target.value)}
                >
                  {marginOptions.map((option) => (
                    <option key={option} value={option}>
                      {option} MM
                    </option>
                  ))}
                </Select>
                <Input
                  id="designer-margin-mm"
                  aria-label="Margin (mm)"
                  type="number"
                  min={0}
                  max={200}
                  step="0.5"
                  value={margin}
                  onChange={(event) => setMargin(event.target.value)}
                />
              </span>
            </Field>
          </div>
        </PanelBody>
      </Panel>

      <Panel aria-labelledby="designer-preview-title">
        <PanelHead title="PREVIEW" id="designer-preview-title" meta={previewQuery.data?.sample ? "SAMPLE DATA" : "REAL RECORD"} />
        <PanelBody>
          <div className="form-grid">
            <Field label="PREVIEW DATA" htmlFor="designer-preview-mode">
              <SegmentedControl
                label="Preview data"
                options={[
                  { value: "sample", label: "SAMPLE DATA" },
                  { value: "real", label: "REAL RECORD" },
                ]}
                value={previewMode}
                onChange={(value) => setPreviewMode(value === "real" ? "real" : "sample")}
              />
            </Field>
            {documentType === "purchase_order" ? (
              <Field label="PURCHASE ORDER" htmlFor="designer-preview-record">
                <Select
                  id="designer-preview-record"
                  aria-label="Preview purchase order"
                  value={recordId}
                  disabled={previewMode !== "real" || poRecordsQuery.isPending}
                  onChange={(event) => setRecordId(event.target.value)}
                >
                  <option value="">SELECT PURCHASE ORDER</option>
                  {(poRecordsQuery.data?.data ?? []).map((order) => (
                    <option key={order.id} value={order.id}>
                      {order.document_number} · {order.supplier_name ?? ""}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : documentType === "putaway_label" ? (
              <Field label="LOCATION" htmlFor="designer-preview-record">
                <Select
                  id="designer-preview-record"
                  aria-label="Preview location"
                  value={recordId}
                  disabled={previewMode !== "real" || locationRecordsQuery.isPending}
                  onChange={(event) => setRecordId(event.target.value)}
                >
                  <option value="">SELECT LOCATION</option>
                  {(locationRecordsQuery.data?.data ?? []).map((location) => (
                    <option key={location.id} value={location.id}>
                      {location.code}
                      {location.name ? ` · ${location.name}` : ""}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : (
              <Field label="REAL RECORD" htmlFor="designer-preview-record">
                <Select
                  id="designer-preview-record"
                  aria-label="Preview record"
                  value=""
                  disabled
                >
                  <option value="">SAMPLE ONLY</option>
                </Select>
              </Field>
            )}
          </div>
          {realPreviewUnsupported ? (
            <p className="cell-sub">SAMPLE ONLY UNTIL FEATURE 15/16.</p>
          ) : null}
          {isDirty ? (
            <p className="cell-sub" role="note">
              PREVIEW SHOWS SAVED LAYOUT — SAVE TO UPDATE.
            </p>
          ) : null}
        </PanelBody>
      </Panel>

      <div className="designer-layout">
        <div className="stack">
          <Panel aria-labelledby="designer-canvas-title">
            <PanelHead title="CANVAS" id="designer-canvas-title" meta={isLabelDocumentType(documentType) ? "LABEL" : "ORDER DOCUMENT"} />
            <PanelBody>
              <div
                className="designer-sheet"
                style={{
                  aspectRatio: `${Number(pageWidth) || 210} / ${Number(pageHeight) || 297}`,
                }}
              >
                {SECTION_ORDER.map((section) => {
                  const blocks = sections[section];
                  return (
                    <div
                      key={section}
                      className="designer-zone"
                      data-testid={`designer-zone-${section}`}
                      onDragOver={(event) => {
                        event.preventDefault();
                        setInsertTarget({ section, index: blocks.length });
                      }}
                      onDragLeave={() => setInsertTarget(null)}
                      onDrop={(event) => {
                        event.preventDefault();
                        dropBlockAt(section, blocks.length);
                      }}
                    >
                      <div className="designer-zone-head">
                        <span>{SECTION_LABELS[section]}</span>
                        <Button
                          size="sm"
                          data-testid={`add-block-${section}`}
                          aria-label={`Add block to ${SECTION_LABELS[section]}`}
                          onClick={() => setPickerSection(section)}
                        >
                          [ + BLOCK ]
                        </Button>
                      </div>
                      {blocks.length === 0 ? (
                        <p className="cell-sub">EMPTY — NO BLOCKS.</p>
                      ) : null}
                      {groupDraftBlocks(blocks).map((row, rowIndex) => (
                        <div
                          key={rowIndex}
                          style={{
                            display: "flex",
                            flexWrap: "nowrap",
                            alignItems: "flex-start",
                            gap: "6px",
                            width: "100%",
                          }}
                        >
                          {row.map((block) => {
                            const bid = block._bid ?? "";
                            const index = blocks.findIndex(
                              (candidate) => candidate._bid === bid,
                            );
                            const required = isRequiredGridTable(section, block, documentType);
                            const summary = blockSummary(block);
                            return (
                              <div
                                key={bid}
                                style={{
                                  width: `${draftBlockWidth(block)}%`,
                                  flexShrink: 0,
                                  marginLeft: draftSoloMarginLeft(block, row),
                                }}
                              >
                            {insertTarget?.section === section &&
                            insertTarget.index === index ? (
                              <div className="insertion-line" aria-hidden="true" />
                            ) : null}
                            <div
                              className={`designer-block-card${bid === selectedBid ? " is-selected" : ""}`}
                              data-testid="designer-block"
                              data-bid={bid}
                              onClick={() => setSelectedBid(bid)}
                              onDragOver={(event) => {
                                event.preventDefault();
                                event.stopPropagation();
                                setInsertTarget({ section, index });
                              }}
                              onDrop={(event) => {
                                event.preventDefault();
                                event.stopPropagation();
                                dropBlockAt(section, index);
                              }}
                            >
                              <span
                                className="designer-grip"
                                draggable
                                title="Drag to move this block"
                                aria-label={`Drag ${summary}`}
                                onDragStart={(event) => {
                                  setDragBid(bid);
                                  setSelectedBid(bid);
                                  event.dataTransfer.effectAllowed = "move";
                                  event.dataTransfer.setData("text/plain", bid);
                                }}
                                onDragEnd={() => {
                                  setDragBid(null);
                                  setInsertTarget(null);
                                }}
                              >
                                DRAG
                              </span>
                              <span className="designer-block-main">
                                <strong>{BLOCK_TYPE_LABELS[block.type]}</strong>{" "}
                                <span>{summary}</span>
                                {required ? (
                                  <span className="cell-sub">
                                    {" "}
                                    GRID LINES TABLE — REQUIRED.
                                  </span>
                                ) : null}
                              </span>
                              <span className="designer-block-actions">
                                <Button
                                  size="sm"
                                  aria-label={`Move ${summary} up`}
                                  disabled={index === 0}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    setSelectedBid(bid);
                                    moveBlock(section, index, -1);
                                  }}
                                >
                                  [ ↑ ]
                                </Button>
                                <Button
                                  size="sm"
                                  aria-label={`Move ${summary} down`}
                                  disabled={index === blocks.length - 1}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    setSelectedBid(bid);
                                    moveBlock(section, index, 1);
                                  }}
                                >
                                  [ ↓ ]
                                </Button>
                                <Button
                                  size="sm"
                                  aria-label={`Remove ${summary}`}
                                  disabled={required}
                                  title={required ? "THE GRID LINES TABLE IS REQUIRED" : undefined}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    removeBlock(bid);
                                  }}
                                >
                                  [ X ]
                                </Button>
                              </span>
                            </div>
                              </div>
                            );
                          })}
                        </div>
                      ))}
                      {insertTarget?.section === section &&
                      insertTarget.index === blocks.length &&
                      blocks.length > 0 ? (
                        <div className="insertion-line" aria-hidden="true" />
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </PanelBody>
          </Panel>

          <Panel aria-labelledby="designer-preview-pane-title">
            <PanelHead
              title="PREVIEW — SAVED LAYOUT"
              id="designer-preview-pane-title"
              meta={previewQuery.data?.template_name ?? ""}
            />
            <PanelBody>
              {previewQuery.isPending ? (
                <p className="cell-sub">LOADING PREVIEW ...</p>
              ) : previewQuery.isError ? (
                <div className="error-state" role="alert">
                  [!] {apiErrorMessage(previewQuery.error, "THE PREVIEW COULD NOT BE LOADED.")}
                </div>
              ) : previewQuery.data ? (
                <DocumentRenderer data={previewQuery.data} mode="preview" scaleToFit />
              ) : null}
            </PanelBody>
          </Panel>
        </div>

        <aside aria-label="Block properties">
          <Panel aria-labelledby="designer-properties-title">
            <PanelHead title="BLOCK PROPERTIES" id="designer-properties-title" meta="SELECTED BLOCK" />
            <PanelBody>{renderProperties()}</PanelBody>
          </Panel>
        </aside>
      </div>

      <Dialog
        open={pickerSection !== null}
        onClose={() => setPickerSection(null)}
        aria-label="Add block"
      >
        <div className="dialog-head">
          <div className="dialog-head-main">
            <span className="dialog-eyebrow">ADD BLOCK</span>
            <h2 className="dialog-title">
              {pickerSection ? SECTION_LABELS[pickerSection] : "BLOCK"}
            </h2>
            <p className="dialog-sub">CHOOSE A BLOCK TYPE TO INSERT AT THE END OF THIS SECTION.</p>
          </div>
        </div>
        <div className="dialog-body">
          <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
            {pickerSection
              ? allowedBlockTypesFor(pickerSection, documentType).map((type) => {
                  const blockedByGridRule =
                    type === "table" &&
                    pickerSection === "grid" &&
                    isOrderDocumentType(documentType) &&
                    gridHasLinesTable;
                  return (
                    <Button
                      key={type}
                      disabled={blockedByGridRule}
                      onClick={() => addBlock(type)}
                    >
                      {blockedByGridRule
                        ? `${BLOCK_TYPE_LABELS[type]} — GRID LINES TABLE ALREADY PRESENT (REQUIRED)`
                        : `+ ${BLOCK_TYPE_LABELS[type]}`}
                    </Button>
                  );
                })
              : null}
          </div>
        </div>
        <div className="dialog-foot">
          <Button onClick={() => setPickerSection(null)}>[ CANCEL ]</Button>
        </div>
      </Dialog>
    </>
  );
}

interface TableEditorProps {
  block: TableBlock;
  catalogueFields: FieldCatalogueEntry[];
  allowedSources: string[];
  sourceLocked: boolean;
  onPatch: (patch: Partial<DraftBlock>) => void;
  onMoveColumn: (columnIndex: number, direction: -1 | 1) => void;
}

function TableEditor({
  block,
  catalogueFields,
  allowedSources,
  sourceLocked,
  onPatch,
  onMoveColumn,
}: TableEditorProps) {
  const sourceFields = catalogueFields.filter((entry) => entry.scope === block.source);

  const patchColumn = (columnIndex: number, patch: Partial<TableColumn>) => {
    const columns = block.columns.map((column, index) =>
      index === columnIndex ? { ...column, ...patch } : column,
    );
    onPatch({ columns } as Partial<DraftBlock>);
  };

  const removeColumn = (columnIndex: number) => {
    onPatch({
      columns: block.columns.filter((_, index) => index !== columnIndex),
    } as Partial<DraftBlock>);
  };

  const addColumn = () => {
    const used = new Set(block.columns.map((column) => column.field));
    const next =
      sourceFields.find((entry) => !used.has(entry.key)) ?? sourceFields[0];
    if (!next) {
      return;
    }
    onPatch({
      columns: [
        ...block.columns,
        {
          field: next.key,
          label: null,
          format: null,
          width_pct: 10,
          font_family: "sans",
          size_pt: 10,
          bold: false,
          italic: false,
          align: "left",
        },
      ],
    } as Partial<DraftBlock>);
  };

  return (
    <>
      <Field label="SOURCE" htmlFor="block-table-source">
        <Select
          id="block-table-source"
          aria-label="Table source"
          value={block.source}
          disabled={sourceLocked}
          onChange={(event) =>
            onPatch({ source: event.target.value } as Partial<DraftBlock>)
          }
        >
          {(allowedSources.length > 0 ? allowedSources : ["lines", "charges"]).map(
            (source) => (
              <option key={source} value={source}>
                {source.toUpperCase()}
              </option>
            ),
          )}
        </Select>
      </Field>
      {sourceLocked ? (
        <p className="cell-sub">THE GRID TABLE SOURCE IS FIXED TO LINES.</p>
      ) : null}
      <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
        {block.columns.map((column, columnIndex) => {
          const entry = sourceFields.find((candidate) => candidate.key === column.field);
          return (
            <div key={columnIndex} className="designer-column-row">
              <p className="cell-sub">
                COLUMN {columnIndex + 1}: {column.field}
              </p>
              <Field label="FIELD" htmlFor={`column-${columnIndex}-field`}>
                <Select
                  id={`column-${columnIndex}-field`}
                  aria-label={`Field for column ${column.field}`}
                  value={column.field}
                  onChange={(event) => {
                    const nextEntry = sourceFields.find(
                      (candidate) => candidate.key === event.target.value,
                    );
                    patchColumn(columnIndex, {
                      field: event.target.value,
                      format: null,
                      align:
                        nextEntry?.kind === "money" || nextEntry?.kind === "quantity"
                          ? "right"
                          : column.align,
                    });
                  }}
                >
                  {sourceFields.map((candidate) => (
                    <option key={candidate.key} value={candidate.key}>
                      {candidate.label} ({candidate.key})
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="FORMAT" htmlFor={`column-${columnIndex}-format`}>
                <FormatSelect
                  id={`column-${columnIndex}-format`}
                  ariaLabel={`Format for column ${column.field}`}
                  entry={entry}
                  value={column.format}
                  onChange={(format) => patchColumn(columnIndex, { format })}
                />
              </Field>
              <Field label="LABEL" htmlFor={`column-${columnIndex}-label`}>
                <Input
                  id={`column-${columnIndex}-label`}
                  aria-label={`Label for column ${column.field}`}
                  autoComplete="off"
                  maxLength={100}
                  value={column.label ?? ""}
                  placeholder={entry?.label ?? ""}
                  onChange={(event) =>
                    patchColumn(columnIndex, {
                      label: event.target.value === "" ? null : event.target.value,
                    })
                  }
                />
              </Field>
              <span style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                <Select
                  aria-label={`Font for column ${column.field}`}
                  value={column.font_family}
                  onChange={(event) =>
                    patchColumn(columnIndex, {
                      font_family: event.target.value as TableColumn["font_family"],
                    })
                  }
                >
                  {FONT_FAMILIES.map((family) => (
                    <option key={family} value={family}>
                      {FONT_FAMILY_LABELS[family]}
                    </option>
                  ))}
                </Select>
                <Select
                  aria-label={`Align for column ${column.field}`}
                  value={column.align}
                  onChange={(event) =>
                    patchColumn(columnIndex, {
                      align: event.target.value as TableColumn["align"],
                    })
                  }
                >
                  {ALIGNS.map((align) => (
                    <option key={align} value={align}>
                      {align.toUpperCase()}
                    </option>
                  ))}
                </Select>
                <Input
                  aria-label={`Width percent for column ${column.field}`}
                  type="number"
                  min={5}
                  max={100}
                  step={1}
                  value={column.width_pct}
                  style={{ width: "72px" }}
                  onChange={(event) => {
                    const next = Number(event.target.value);
                    if (Number.isFinite(next)) {
                      patchColumn(columnIndex, { width_pct: next });
                    }
                  }}
                />
                <Button
                  size="sm"
                  aria-pressed={column.bold}
                  variant={column.bold ? "primary" : "default"}
                  onClick={() => patchColumn(columnIndex, { bold: !column.bold })}
                >
                  [ B ]
                </Button>
                <Button
                  size="sm"
                  aria-label={`Move column ${column.field} up`}
                  disabled={columnIndex === 0}
                  onClick={() => onMoveColumn(columnIndex, -1)}
                >
                  [ ↑ ]
                </Button>
                <Button
                  size="sm"
                  aria-label={`Move column ${column.field} down`}
                  disabled={columnIndex === block.columns.length - 1}
                  onClick={() => onMoveColumn(columnIndex, 1)}
                >
                  [ ↓ ]
                </Button>
                <Button
                  size="sm"
                  aria-label={`Remove column ${column.field}`}
                  onClick={() => removeColumn(columnIndex)}
                >
                  [ X ]
                </Button>
              </span>
            </div>
          );
        })}
      </div>
      <div className="form-actions">
        <Button size="sm" onClick={addColumn}>
          [ ADD COLUMN ]
        </Button>
      </div>
    </>
  );
}
