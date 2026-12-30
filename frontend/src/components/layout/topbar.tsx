import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

import type { AuthUser } from "@/features/auth/auth-adapter";
import { t } from "@/lib/labels";
import { HelpLink } from "./help-link";
import { UserMenu } from "./user-menu";

export interface TopbarProps {
  user: AuthUser;
  onOpenNav: () => void;
  navOpen: boolean;
  menuButtonRef: React.RefObject<HTMLButtonElement | null>;
  onSignOut: () => void;
  /** Slot for shell-level action buttons, e.g. the assistant toggle. */
  actions?: ReactNode;
}

export function Topbar({
  user,
  onOpenNav,
  navOpen,
  menuButtonRef,
  onSignOut,
  actions,
}: TopbarProps) {
  return (
    <header className="topbar">
      <div className="topbar-inner">
        <Link className="brand" to="/" aria-label={t("layout.warehouse-2-dashboard", "Warehouse 2 dashboard")}>
          <span className="wordmark" aria-hidden="true">
            {t("layout.warehouse-2", "Warehouse 2")}
          </span>
        </Link>

        <div className="topbar-actions">
          {actions}
          <HelpLink />
          <UserMenu user={user} onSignOut={onSignOut} />
        </div>

        <button
          ref={menuButtonRef}
          type="button"
          className="menu-toggle"
          aria-label={t("layout.open-navigation", "Open navigation")}
          aria-expanded={navOpen}
          aria-controls="sidebar"
          onClick={onOpenNav}
        >
          <span className="menu-bars" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
        </button>
      </div>
    </header>
  );
}
