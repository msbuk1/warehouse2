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
import { t } from "@/lib/labels";
import { codeLabel } from "@/lib/wording";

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
      setPdfError(apiErrorMessage(error, t("documents.the-pdf-could-not-be-generated", "The PDF could not be generated.")));
    },
  });

  if (documentQuery.isPending) {
    return (
      <>
        <PageHeader
          title={t("common.purchase-order", "Purchase order")}
          subtitle={t("documents.loading-document", "Loading document")}
          breadcrumbs={[
            { label: t("documents.purchasing", "Purchasing") },
            { label: t("documents.print", "Print") },
          ]}
        />
        <div className="empty-state">
          <strong>{t("documents.loading-document", "Loading document")}</strong>
          {t(
            "documents.resolving-the-template-against-this-order",
            "Resolving the template against this order.",
          )}
        </div>
      </>
    );
  }

  if (documentQuery.isError || !data) {
    return (
      <>
        <PageHeader
          title={t("common.purchase-order", "Purchase order")}
          subtitle={t("documents.the-document-could-not-be-loaded", "The document could not be loaded")}
          breadcrumbs={[
            { label: t("documents.purchasing", "Purchasing") },
            { label: t("documents.print", "Print") },
          ]}
        />
        <div className="error-state" role="alert">
          {apiErrorMessage(documentQuery.error, t("documents.the-document-could-not-be-loaded-2", "The document could not be loaded."))}
        </div>
        <div className="form-actions no-print">
          <Button onClick={() => void documentQuery.refetch()}>{t("common.action-retry", "Retry")}</Button>
          <Link
            className="btn"
            to="/purchasing/purchase-orders/$purchaseOrderId"
            params={{ purchaseOrderId }}
          >
            {t("common.back", "Back")}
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
          subtitle={t(
            "documents.document-type-version-template-version",
            "{documentType} · Version {templateVersion}",
            { documentType: codeLabel(data.document_type), templateVersion: data.template_version },
          )}
          breadcrumbs={[
            { label: t("documents.purchasing", "Purchasing") },
            { label: t("documents.purchase-orders", "Purchase orders"), to: "/purchasing/purchase-orders" },
            {
              label: t("documents.print", "Print"),
            },
          ]}
          actions={
            <>
              <Link
                className="btn"
                to="/purchasing/purchase-orders/$purchaseOrderId"
                params={{ purchaseOrderId }}
              >
                {t("common.back", "Back")}
              </Link>
              <Button
                variant="primary"
                disabled={pdfMutation.isPending}
                onClick={() => {
                  setPdfError(null);
                  pdfMutation.mutate();
                }}
              >
                {pdfMutation.isPending ? t("documents.action-pdf", "PDF…") : t("documents.action-pdf-2", "PDF")}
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
