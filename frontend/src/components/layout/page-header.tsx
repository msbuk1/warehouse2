import type { ReactNode } from "react";

import { Link } from "@tanstack/react-router";

import type { NavPath } from "@/lib/navigation";

export interface BreadcrumbItem {
  label: string;
  to?: NavPath;
}

export interface BreadcrumbsProps {
  items: BreadcrumbItem[];
}

export function Breadcrumbs({ items }: BreadcrumbsProps) {
  return (
    <nav className="breadcrumbs" aria-label="Breadcrumb">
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
}

export function PageHeader({
  title,
  subtitle,
  breadcrumbs,
  actions,
  unsaved = false,
}: PageHeaderProps) {
  return (
    <>
      <Breadcrumbs items={breadcrumbs} />
      <header className="page-head">
        <div>
          <h1 className="page-title">
            {title}
            {unsaved ? <span className="unsaved-marker">[ UNSAVED ]</span> : null}
          </h1>
          {subtitle ? <p className="page-sub">{subtitle}</p> : null}
        </div>
        {actions ? <div className="page-actions">{actions}</div> : null}
      </header>
    </>
  );
}
