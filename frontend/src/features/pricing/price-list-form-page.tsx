import { useEffect, useState } from "react";
import { useFieldArray, useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EntityPicker } from "@/components/ui/entity-picker";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { LookupField } from "@/components/ui/lookup-field";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { compareDecimalStrings } from "@/features/ledger/format";
import { productsQueryOptions } from "@/features/master-data/queries";
import {
  createPriceList,
  deactivatePriceList,
  namedLabel,
  updatePriceList,
  type PriceListLineInput,
  type PriceListOut,
} from "./api";
import { apiErrorMessage, isConflict } from "./errors";
import {
  productLabel,
  productPickerColumns,
} from "./picker-columns";
import { priceListQueryOptions } from "./queries";
import {
  priceListSchema,
  type PriceListFormValues,
  type PriceListLineFormValues,
} from "./schemas";

export interface PriceListFormPageProps {
  priceListId?: string;
  canEdit: boolean;
}

const EMPTY_LINE: PriceListLineFormValues = {
  productId: "",
  productDisplay: "",
  minQty: "1",
  unitPrice: "",
  validFrom: "",
  validTo: "",
  isActive: true,
};

const EMPTY_VALUES: PriceListFormValues = {
  name: "",
  validFrom: "",
  validTo: "",
  isActive: true,
  lines: [{ ...EMPTY_LINE }],
};

/** Lines display (and post) sorted by quantity break, lowest first. */
function sortByMinQty<T extends { minQty: string }>(lines: readonly T[]): T[] {
  return [...lines].sort((a, b) => compareDecimalStrings(a.minQty, b.minQty));
}

function toFormValues(list: PriceListOut): PriceListFormValues {
  const lines = [...list.lines]
    .sort((a, b) => compareDecimalStrings(a.min_qty, b.min_qty))
    .map((line) => ({
      productId: line.product_id,
      productDisplay: namedLabel(line.product_code, line.product_name, ""),
      minQty: line.min_qty,
      unitPrice: line.unit_price,
      validFrom: line.valid_from ?? "",
      validTo: line.valid_to ?? "",
      // The read model carries no per-line active flag; lines that came
      // back from the server are treated as active until edited.
      isActive: true,
    }));
  return {
    name: list.name,
    validFrom: list.valid_from ?? "",
    validTo: list.valid_to ?? "",
    isActive: list.is_active,
    lines: lines.length > 0 ? lines : [{ ...EMPTY_LINE }],
  };
}

function toLineInputs(values: PriceListFormValues): PriceListLineInput[] {
  return sortByMinQty(values.lines).map((line) => ({
    product_id: line.productId,
    min_qty: line.minQty.trim(),
    unit_price: line.unitPrice.trim(),
    valid_from: line.validFrom.trim() || null,
    valid_to: line.validTo.trim() || null,
    is_active: line.isActive,
  }));
}

export function PriceListFormPage({
  priceListId,
  canEdit,
}: PriceListFormPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const editing = priceListId !== undefined;
  const [formError, setFormError] = useState<string | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [deactivateOpen, setDeactivateOpen] = useState(false);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);
  const [pickerLine, setPickerLine] = useState<number | null>(null);

  const listQuery = useQuery({
    ...priceListQueryOptions(priceListId ?? ""),
    enabled: editing,
  });
  const productsQuery = useQuery(productsQueryOptions({ pageSize: 100 }));

  const {
    register,
    handleSubmit,
    reset,
    setValue,
    control,
    formState: { errors, isDirty },
  } = useForm<PriceListFormValues>({
    resolver: zodResolver(priceListSchema),
    defaultValues: EMPTY_VALUES,
  });
  const { fields, append, remove } = useFieldArray({
    control,
    name: "lines",
  });

  const isActive = useWatch({ control, name: "isActive" });
  const watchedLines = useWatch({ control, name: "lines" }) ?? [];
  const list = listQuery.data?.data;

  useEffect(() => {
    if (!list) {
      return;
    }
    reset(toFormValues(list));
  }, [reset, list]);

  const save = useMutation({
    mutationFn: async (values: PriceListFormValues) => {
      const base = {
        name: values.name,
        valid_from: values.validFrom.trim() || null,
        valid_to: values.validTo.trim() || null,
        is_active: values.isActive,
        lines: toLineInputs(values),
      };
      if (editing && priceListId) {
        return updatePriceList(priceListId, base, listQuery.data?.etag);
      }
      return createPriceList(base);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["pricing", "price-lists"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["pricing", "price-list"],
      });
      showToast(editing ? "PRICE LIST UPDATED." : "PRICE LIST CREATED.");
      void navigate({ to: "/sales/price-lists" });
    },
    onError: (error) => {
      if (isConflict(error)) {
        setConflictError(
          apiErrorMessage(
            error,
            "THE PRICE LIST CHANGED SINCE THIS FORM WAS LOADED.",
          ),
        );
        return;
      }
      setFormError(apiErrorMessage(error, "THE PRICE LIST COULD NOT BE SAVED."));
    },
  });

  const deactivate = useMutation({
    mutationFn: () => {
      if (!priceListId) {
        throw new Error("NO PRICE LIST SELECTED.");
      }
      return deactivatePriceList(priceListId);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["pricing", "price-lists"],
      });
      showToast("PRICE LIST DEACTIVATED. ORDER LINES KEEP THEIR PRICES.");
      setDeactivateOpen(false);
      void navigate({ to: "/sales/price-lists" });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "THE PRICE LIST COULD NOT BE DEACTIVATED."),
      );
    },
  });

  const onSubmit = handleSubmit((values) => {
    setFormError(null);
    setConflictError(null);
    if (!canEdit) {
      return;
    }
    save.mutate(values);
  });

  const reloadRecord = async () => {
    const result = await listQuery.refetch();
    if (result.data) {
      reset(toFormValues(result.data.data));
      setConflictError(null);
      setFormError(null);
    }
  };

  const productDisplayFor = (line: PriceListLineFormValues): string => {
    const product = (productsQuery.data?.data ?? []).find(
      (row) => row.id === line.productId,
    );
    if (product) {
      return productLabel(product);
    }
    if (line.productDisplay) {
      return line.productDisplay;
    }
    return line.productId && productsQuery.isPending ? "LOADING ..." : "";
  };

  const title = editing ? (list?.name ?? "EDIT PRICE LIST") : "NEW PRICE LIST";
  const subtitle = editing
    ? `${list?.lines.length ?? 0} LINES · QUANTITY BREAKS`
    : "CREATE A PRICE LIST WITH QUANTITY-BREAK LINES";

  if (editing && listQuery.isPending) {
    return (
      <>
        <PageHeader
          title="EDIT PRICE LIST"
          subtitle="LOADING PRICE LIST RECORD"
          breadcrumbs={[
            { label: "SALES" },
            { label: "PRICE LISTS", to: "/sales/price-lists" },
            { label: "EDIT" },
          ]}
        />
        <div className="empty-state">
          <strong>LOADING PRICE LIST</strong>
          READING THE PRICE LIST MASTER.
        </div>
      </>
    );
  }

  if (editing && listQuery.isError) {
    return (
      <>
        <PageHeader
          title="EDIT PRICE LIST"
          subtitle="THE PRICE LIST COULD NOT BE LOADED"
          breadcrumbs={[
            { label: "SALES" },
            { label: "PRICE LISTS", to: "/sales/price-lists" },
            { label: "EDIT" },
          ]}
        />
        <Panel aria-labelledby="price-list-load-error">
          <PanelHead title="PRICE LIST" id="price-list-load-error" meta="[ ! ]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                listQuery.error,
                "THE PRICE LIST COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void listQuery.refetch()}>[ RETRY ]</Button>
              <Link className="btn" to="/sales/price-lists">
                [ BACK TO PRICE LISTS ]
              </Link>
            </div>
          </PanelBody>
        </Panel>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title={title}
        subtitle={subtitle}
        breadcrumbs={[
          { label: "SALES" },
          { label: "PRICE LISTS", to: "/sales/price-lists" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/sales/price-lists">
              [ CANCEL ]
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="price-list-form"
                disabled={save.isPending}
              >
                {save.isPending ? "[ SAVING ... ]" : "[ SAVE ]"}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="price-list-read-only">
                READ ONLY · sales:pricing:edit REQUIRED
              </span>
            )}
          </>
        }
      />
      <form id="price-list-form" onSubmit={onSubmit} noValidate>
        <div className="editor-layout">
          <div>
            {formError ? (
              <div className="error-state" role="alert">
                [!] {formError}
              </div>
            ) : null}
            {conflictError ? (
              <div
                className="error-state"
                role="alert"
                data-testid="price-list-conflict"
              >
                [!] {conflictError}
                <div className="form-actions">
                  <Button onClick={() => void reloadRecord()}>
                    [ RELOAD RECORD ]
                  </Button>
                </div>
              </div>
            ) : null}

            <section className="form-section" aria-labelledby="price-list-identity">
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="price-list-identity">IDENTITY</h2>
                <span className="panel-meta">PRICE LIST MASTER</span>
              </div>
              <div className="form-grid">
                <Field
                  label="NAME"
                  htmlFor="price-list-name"
                  required
                  error={errors.name?.message}
                >
                  <Input
                    id="price-list-name"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("name")}
                  />
                </Field>
                <Field
                  label="ACTIVE"
                  htmlFor="price-list-active"
                  hint="INACTIVE LISTS NEVER RESOLVE FOR NEW LINES"
                >
                  <label className="check-control" htmlFor="price-list-active">
                    <input
                      id="price-list-active"
                      type="checkbox"
                      disabled={!canEdit}
                      {...register("isActive")}
                    />
                    <span>{isActive ? "ON" : "OFF"}</span>
                  </label>
                </Field>
                <Field
                  label="VALID FROM"
                  htmlFor="price-list-valid-from"
                  hint="LEAVE BLANK FOR NO START BOUND"
                  error={errors.validFrom?.message}
                >
                  <Input
                    id="price-list-valid-from"
                    type="date"
                    disabled={!canEdit}
                    {...register("validFrom")}
                  />
                </Field>
                <Field
                  label="VALID TO"
                  htmlFor="price-list-valid-to"
                  hint="LEAVE BLANK FOR NO END BOUND"
                  error={errors.validTo?.message}
                >
                  <Input
                    id="price-list-valid-to"
                    type="date"
                    disabled={!canEdit}
                    {...register("validTo")}
                  />
                </Field>
              </div>
            </section>

            <section className="form-section" aria-labelledby="price-list-lines">
              <div className="form-section-head">
                <span className="ordinal">02</span>
                <h2 id="price-list-lines">LINES</h2>
                <span className="panel-meta">QUANTITY BREAKS · SALES UOM QTY</span>
              </div>
              <div className="panel-body">
                <p className="cell-sub">
                  EACH LINE PRICES ONE PRODUCT FROM ITS MINIMUM (SALES UOM)
                  QUANTITY. LINES ARE KEPT SORTED BY MIN QTY; SAVING REPLACES
                  THE STORED LINES WITH THESE.
                </p>
              </div>
              {errors.lines?.message ? (
                <div className="error-state" role="alert">
                  [!] {errors.lines.message}
                </div>
              ) : null}
              {fields.map((field, index) => {
                const line = watchedLines[index] ?? field;
                const lineErrors = errors.lines?.[index];
                return (
                  <div key={field.id}>
                    <div className="form-grid">
                      <LookupField
                        id={`price-list-line-${index + 1}-product`}
                        label={`LINE ${index + 1} PRODUCT`}
                        required
                        value={line.productId ? productDisplayFor(line) : ""}
                        placeholder="OPEN THE RECORD PICKER"
                        hint="FOREIGN KEYS ARE PICKED, NEVER TYPED."
                        error={lineErrors?.productId?.message}
                        disabled={!canEdit}
                        onBrowse={() => setPickerLine(index)}
                        onClear={
                          line.productId
                            ? () => {
                                setValue(`lines.${index}.productId`, "", {
                                  shouldDirty: true,
                                  shouldValidate: true,
                                });
                                setValue(`lines.${index}.productDisplay`, "", {
                                  shouldDirty: true,
                                });
                              }
                            : undefined
                        }
                        browseLabel={`Browse line ${index + 1} product`}
                        testId={`price-list-line-${index + 1}-product-display`}
                      />
                      <Field
                        label="MIN QTY"
                        htmlFor={`price-list-line-${index + 1}-min-qty`}
                        required
                        hint="SALES UOM QTY · THE BREAK APPLIES FROM THIS QUANTITY"
                        error={lineErrors?.minQty?.message}
                      >
                        <Input
                          id={`price-list-line-${index + 1}-min-qty`}
                          inputMode="decimal"
                          autoComplete="off"
                          disabled={!canEdit}
                          data-testid={`price-list-line-${index + 1}-min-qty`}
                          {...register(`lines.${index}.minQty`)}
                        />
                      </Field>
                      <Field
                        label="UNIT PRICE (GBP)"
                        htmlFor={`price-list-line-${index + 1}-unit-price`}
                        required
                        hint="DECIMAL STRING · 0 OR MORE"
                        error={lineErrors?.unitPrice?.message}
                      >
                        <Input
                          id={`price-list-line-${index + 1}-unit-price`}
                          inputMode="decimal"
                          autoComplete="off"
                          disabled={!canEdit}
                          data-testid={`price-list-line-${index + 1}-unit-price`}
                          {...register(`lines.${index}.unitPrice`)}
                        />
                      </Field>
                      <Field
                        label="VALID FROM"
                        htmlFor={`price-list-line-${index + 1}-valid-from`}
                        hint="LEAVE BLANK FOR NO START BOUND"
                        error={lineErrors?.validFrom?.message}
                      >
                        <Input
                          id={`price-list-line-${index + 1}-valid-from`}
                          type="date"
                          disabled={!canEdit}
                          {...register(`lines.${index}.validFrom`)}
                        />
                      </Field>
                      <Field
                        label="VALID TO"
                        htmlFor={`price-list-line-${index + 1}-valid-to`}
                        hint="LEAVE BLANK FOR NO END BOUND"
                        error={lineErrors?.validTo?.message}
                      >
                        <Input
                          id={`price-list-line-${index + 1}-valid-to`}
                          type="date"
                          disabled={!canEdit}
                          {...register(`lines.${index}.validTo`)}
                        />
                      </Field>
                      <Field
                        label="LINE ACTIVE"
                        htmlFor={`price-list-line-${index + 1}-active`}
                        hint="INACTIVE LINES NEVER RESOLVE"
                      >
                        <label
                          className="check-control"
                          htmlFor={`price-list-line-${index + 1}-active`}
                        >
                          <input
                            id={`price-list-line-${index + 1}-active`}
                            type="checkbox"
                            disabled={!canEdit}
                            {...register(`lines.${index}.isActive`)}
                          />
                          <span>{line.isActive ? "ON" : "OFF"}</span>
                        </label>
                      </Field>
                    </div>
                    <div className="form-actions">
                      <Button
                        type="button"
                        disabled={!canEdit || fields.length <= 1}
                        onClick={() => remove(index)}
                      >
                        [ REMOVE LINE ]
                      </Button>
                    </div>
                  </div>
                );
              })}
              <div className="panel-body">
                <Button
                  type="button"
                  disabled={!canEdit}
                  onClick={() => append({ ...EMPTY_LINE })}
                >
                  [ ADD LINE ]
                </Button>
              </div>
            </section>
          </div>

          <aside className="rail" aria-label="Price list record rail">
            <Panel aria-labelledby="price-list-status-title">
              <PanelHead title="STATUS" id="price-list-status-title" meta="PRICING" />
              <PanelBody>
                <p className="rail-status">
                  <StatusPill tone={isActive ? "default" : "muted"}>
                    {isActive ? "ACTIVE" : "INACTIVE"}
                  </StatusPill>
                </p>
                <dl>
                  <div className="kv">
                    <dt>VALID FROM</dt>
                    <dd>{list?.valid_from ?? "—"}</dd>
                  </div>
                  <div className="kv">
                    <dt>VALID TO</dt>
                    <dd>{list?.valid_to ?? "OPEN"}</dd>
                  </div>
                  <div className="kv">
                    <dt>LINES</dt>
                    <dd>{String(list?.lines.length ?? fields.length).padStart(2, "0")}</dd>
                  </div>
                </dl>
              </PanelBody>
            </Panel>

            {editing && canEdit && list?.is_active ? (
              <Panel aria-labelledby="price-list-danger-title">
                <PanelHead
                  title="DANGER ZONE"
                  id="price-list-danger-title"
                  meta="AUDITED"
                />
                <div className="danger-zone">
                  <p>
                    DEACTIVATION STOPS THIS LIST RESOLVING FOR NEW LINES.
                    ORDER LINES KEEP THEIR PRICES.
                  </p>
                  <Button
                    variant="danger"
                    className="btn-block"
                    onClick={() => {
                      setDeactivateError(null);
                      setDeactivateOpen(true);
                    }}
                  >
                    [ DEACTIVATE ]
                  </Button>
                </div>
              </Panel>
            ) : null}
          </aside>
        </div>
      </form>

      <EntityPicker
        open={pickerLine !== null}
        title="SELECT PRODUCT"
        searchLabel="Search products"
        searchPlaceholder="SEARCH SKU OR DESCRIPTION"
        caption="Products that can be priced on this list."
        records={productsQuery.data?.data ?? []}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.sku} ${row.description}`}
        columns={productPickerColumns}
        loading={productsQuery.isPending}
        error={
          productsQuery.isError
            ? "THE PRODUCT CATALOGUE COULD NOT BE LOADED."
            : undefined
        }
        addedKeys={
          pickerLine !== null && watchedLines[pickerLine]?.productId
            ? [watchedLines[pickerLine].productId]
            : []
        }
        onSelect={(row) => {
          if (pickerLine !== null) {
            setValue(`lines.${pickerLine}.productId`, row.id, {
              shouldDirty: true,
              shouldValidate: true,
            });
            setValue(`lines.${pickerLine}.productDisplay`, productLabel(row), {
              shouldDirty: true,
            });
          }
          setPickerLine(null);
        }}
        onClose={() => setPickerLine(null)}
      />

      <ConfirmDialog
        open={deactivateOpen}
        title="DEACTIVATE PRICE LIST"
        description={
          list ? `${list.name}. ORDER LINES KEEP THEIR PRICES.` : undefined
        }
        confirmLabel="[ DEACTIVATE ]"
        busy={deactivate.isPending}
        error={deactivateError}
        onConfirm={() => deactivate.mutate()}
        onClose={() => {
          if (!deactivate.isPending) {
            setDeactivateOpen(false);
            setDeactivateError(null);
          }
        }}
      />
    </>
  );
}
