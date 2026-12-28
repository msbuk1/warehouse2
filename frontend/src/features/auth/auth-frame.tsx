import type { ReactNode } from "react";

import { t } from "@/lib/labels";

export interface AuthFrameProps {
  eyebrow: string;
  title: string;
  subtitle: string;
  children: ReactNode;
  note?: ReactNode;
}

export function AuthFrame({
  eyebrow,
  title,
  subtitle,
  children,
  note,
}: AuthFrameProps) {
  return (
    <div className="auth-frame">
      <div className="auth-frame-inner">
        <div className="auth-brand">
          <span className="wordmark" aria-hidden="true">
            {t("auth.warehouse-2", "Warehouse 2")}
          </span>
        </div>
        <section className="auth-panel" aria-labelledby="auth-title">
          <div className="auth-head">
            <span className="dialog-eyebrow">{eyebrow}</span>
            <h1 className="auth-title" id="auth-title">
              {title}
            </h1>
            <p className="auth-sub">{subtitle}</p>
          </div>
          {children}
        </section>
        {note ? <p className="auth-note">{note}</p> : null}
      </div>
    </div>
  );
}
