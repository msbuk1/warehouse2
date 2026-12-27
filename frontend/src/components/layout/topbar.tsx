import { Link } from "@tanstack/react-router";

import type { AuthUser } from "@/features/auth/auth-adapter";
import { UserMenu } from "./user-menu";

export interface TopbarProps {
  user: AuthUser;
  onOpenNav: () => void;
  navOpen: boolean;
  menuButtonRef: React.RefObject<HTMLButtonElement | null>;
  onSignOut: () => void;
}

export function Topbar({
  user,
  onOpenNav,
  navOpen,
  menuButtonRef,
  onSignOut,
}: TopbarProps) {
  return (
    <header className="topbar">
      <div className="topbar-inner">
        <Link className="brand" to="/" aria-label="Warehouse 2 dashboard">
          <span className="wordmark" aria-hidden="true">
            Warehouse 2
          </span>
        </Link>

        <div className="topbar-actions">
          <UserMenu user={user} onSignOut={onSignOut} />
        </div>

        <button
          ref={menuButtonRef}
          type="button"
          className="menu-toggle"
          aria-label="Open navigation"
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
