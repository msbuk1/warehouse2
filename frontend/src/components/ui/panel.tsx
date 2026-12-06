import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

export interface PanelProps {
  children: ReactNode;
  className?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
}

export function Panel({ children, className, ...props }: PanelProps) {
  return (
    <section className={cn("panel", className)} {...props}>
      {children}
    </section>
  );
}

export interface PanelHeadProps {
  title: ReactNode;
  id?: string;
  meta?: ReactNode;
  actions?: ReactNode;
  className?: string;
}

export function PanelHead({ title, id, meta, actions, className }: PanelHeadProps) {
  return (
    <div className={cn("panel-head", className)}>
      <h2 id={id}>{title}</h2>
      {actions ? (
        <div className="panel-head-actions">
          {meta ? <span className="panel-meta">{meta}</span> : null}
          {actions}
        </div>
      ) : meta ? (
        <span className="panel-meta">{meta}</span>
      ) : null}
    </div>
  );
}

export function PanelBody({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return <div className={cn("panel-body", className)}>{children}</div>;
}

export function PanelFoot({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return <div className={cn("panel-foot", className)}>{children}</div>;
}
