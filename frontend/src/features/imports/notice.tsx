import type { ReactNode } from "react";
import {
  CheckCircle2,
  CircleX,
  Info,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";

import { cn } from "@/lib/utils";

export type NoticeTone = "info" | "success" | "warning" | "danger";

const NOTICE_ICONS: Record<NoticeTone, LucideIcon> = {
  info: Info,
  success: CheckCircle2,
  warning: TriangleAlert,
  danger: CircleX,
};

export interface NoticeProps {
  tone: NoticeTone;
  title: string;
  children?: ReactNode;
  actions?: ReactNode;
  className?: string;
  testId?: string;
}

export function Notice({
  tone,
  title,
  children,
  actions,
  className,
  testId,
}: NoticeProps) {
  const Icon = NOTICE_ICONS[tone];
  return (
    <div
      className={cn("imports-notice", `is-${tone}`, className)}
      role={tone === "danger" ? "alert" : "status"}
      aria-live={tone === "danger" ? "assertive" : "polite"}
      data-testid={testId}
    >
      <span className="imports-notice-icon">
        <Icon aria-hidden="true" />
      </span>
      <div className="imports-notice-content">
        <strong>{title}</strong>
        {children ? <div className="imports-notice-body">{children}</div> : null}
        {actions ? <div className="imports-actions">{actions}</div> : null}
      </div>
    </div>
  );
}
