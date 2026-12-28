import type { ReactNode } from "react";

import { Link } from "@tanstack/react-router";

import { t } from "@/lib/labels";
import type { NavPath } from "@/lib/navigation";
import { DocumentRailToggle } from "./document-rail";

export interface BreadcrumbItem {
  label: string;
  to?: NavPath;
}

export interface BreadcrumbsProps {
  items: BreadcrumbItem[];
}

export function Breadcrumbs({ items }: BreadcrumbsProps) {
  return (
    <nav className="breadcrumbs" aria-label={t("layout.breadcrumb", "Breadcrumb")}>
      <ol>
        {items.map((item, index) => {
          const current = index === items.length - 1;
          return (
            <li key={`${item.label}-${index}`} aria-current={current ? "page" : undefined}>
              {item.to && !current ? <Link to={item.to}>{item.label}</Link> : item.label}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

export interface PageHeaderProps {
  title: string;
  subtitle?: string;
  breadcrumbs: BreadcrumbItem[];
  actions?: ReactNode;
  unsaved?: boolean;
  /** Adds the persisted hide/show toggle for a document-layout right rail. */
  documentRail?: boolean;
}

export function PageHeader({
  title,
  subtitle,
  breadcrumbs,
  actions,
  unsaved = false,
  documentRail = false,
}: PageHeaderProps) {
  return (
    <>
      <Breadcrumbs items={breadcrumbs} />
      <header className="page-head">
        <div>
          <h1 className="page-title">
            {title}
            {unsaved ? <span className="unsaved-marker">{t("layout.unsaved", "Unsaved")}</span> : null}
          </h1>
          {subtitle ? <p className="page-sub">{subtitle}</p> : null}
        </div>
        {actions || documentRail ? (
          <div className="page-actions">
            {actions}
            {documentRail ? <DocumentRailToggle /> : null}
          </div>
        ) : null}
      </header>
    </>
  );
}
