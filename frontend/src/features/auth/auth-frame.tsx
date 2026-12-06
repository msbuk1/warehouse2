import type { ReactNode } from "react";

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
            WAREHOUSE 2<span className="wordmark-cursor" />
          </span>
          <span className="brand-tagline">STOCK / PURCHASE / SALES / LEDGER</span>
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
