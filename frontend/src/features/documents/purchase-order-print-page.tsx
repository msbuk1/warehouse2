import { useEffect, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import {
  apiErrorMessage,
  downloadPdfBlob,
  generatePurchaseOrderPdf,
} from "./api";
import { DocumentRenderer } from "./document-renderer";
import { poDocumentDataQueryOptions } from "./queries";
import { sentenceCase } from "@/lib/wording";

export interface PurchaseOrderPrintPageProps {
  purchaseOrderId: string;
  templateId?: string;
  documentNumber?: string;
}

/**
 * Browser print view for a purchase order (DOC-06). Renders the resolved
 * document at its designed page size with a page-local `@page` rule; the
 * document area itself contains no form controls. Screen actions hide in
 * print via the `.no-print` class.
 */
export function PurchaseOrderPrintPage({
  purchaseOrderId,
  templateId,
  documentNumber,
}: PurchaseOrderPrintPageProps) {
  const [pdfError, setPdfError] = useState<string | null>(null);

  const documentQuery = useQuery(
    poDocumentDataQueryOptions(purchaseOrderId, templateId),
  );
  const data = documentQuery.data;

  const pageStyle = useMemo(() => {
    if (!data) {
      return null;
    }
    return `@page { size: ${data.page.width_mm}mm ${data.page.height_mm}mm; margin: ${data.page.margin_mm}mm; }`;
  }, [data]);

  useEffect(() => {
    if (!pageStyle) {
      return;
    }
    const style = document.createElement("style");
    style.setAttribute("data-document-print-page", "");
    style.textContent = pageStyle;
    document.head.appendChild(style);
    return () => {
      style.remove();
    };
  }, [pageStyle]);

  const resolvedTemplateId = data?.template_id;
  const pdfMutation = useMutation({
    mutationFn: () =>
      generatePurchaseOrderPdf(purchaseOrderId, resolvedTemplateId ?? templateId),
    onSuccess: (blob) => {
      setPdfError(null);
      downloadPdfBlob(blob, `${documentNumber ?? "purchase-order"}.pdf`);
    },
    onError: (error) => {
      setPdfError(apiErrorMessage(error, "The PDF could not be generated."));
    },
  });

  if (documentQuery.isPending) {
    return (
      <>
        <PageHeader
          title="Purchase order"
          subtitle="Loading document"
          breadcrumbs={[
            { label: "Purchasing" },
            { label: "Print" },
          ]}
        />
        <div className="empty-state">
          <strong>Loading document</strong>
          Resolving the template against this order.
        </div>
      </>
    );
  }

  if (documentQuery.isError || !data) {
    return (
      <>
        <PageHeader
          title="Purchase order"
          subtitle="The document could not be loaded"
          breadcrumbs={[
            { label: "Purchasing" },
            { label: "Print" },
          ]}
        />
        <div className="error-state" role="alert">
          {apiErrorMessage(documentQuery.error, "The document could not be loaded.")}
        </div>
        <div className="form-actions no-print">
          <Button onClick={() => void documentQuery.refetch()}>Retry</Button>
          <Link
            className="btn"
            to="/purchasing/purchase-orders/$purchaseOrderId"
            params={{ purchaseOrderId }}
          >
            Back
          </Link>
        </div>
      </>
    );
  }

  return (
    <>
      <div className="no-print">
        <PageHeader
          title={data.template_name}
          subtitle={`${sentenceCase(data.document_type.toUpperCase())} · Version ${data.template_version}`}
          breadcrumbs={[
            { label: "Purchasing" },
            { label: "Purchase orders", to: "/purchasing/purchase-orders" },
            {
              label: "Print",
            },
          ]}
          actions={
            <>
              <Link
                className="btn"
                to="/purchasing/purchase-orders/$purchaseOrderId"
                params={{ purchaseOrderId }}
              >
                Back
              </Link>
              <Button
                variant="primary"
                disabled={pdfMutation.isPending}
                onClick={() => {
                  setPdfError(null);
                  pdfMutation.mutate();
                }}
              >
                {pdfMutation.isPending ? "PDF…" : "PDF"}
              </Button>
            </>
          }
        />
        {pdfError ? (
          <div className="error-state" role="alert" data-testid="print-pdf-error">
            {pdfError}
          </div>
        ) : null}
      </div>
      <DocumentRenderer data={data} mode="print" />
    </>
  );
}
