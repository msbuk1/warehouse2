import { useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { X } from "lucide-react";

import { Dialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import type { AuthUser } from "@/features/auth/auth-adapter";
import { ThemeSwitch } from "./theme-switch";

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
  const [userOpen, setUserOpen] = useState(false);
  const userCloseRef = useRef<HTMLButtonElement>(null);

  return (
    <header className="topbar">
      <div className="topbar-inner">
        <Link className="brand" to="/" aria-label="Warehouse 2 dashboard">
          <span className="wordmark" aria-hidden="true">
            WAREHOUSE 2<span className="wordmark-cursor" />
          </span>
          <span className="brand-tagline">STOCK / PURCHASE / SALES / LEDGER</span>
        </Link>

        <div className="topbar-actions">
          <ThemeSwitch />
          <button
            type="button"
            className="topbar-user"
            aria-haspopup="dialog"
            aria-expanded={userOpen}
            onClick={() => setUserOpen(true)}
          >
            <strong>{user.displayName}</strong> / {user.role}
          </button>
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

      <Dialog
        open={userOpen}
        onClose={() => setUserOpen(false)}
        aria-labelledby="session-dialog-title"
        initialFocusRef={userCloseRef}
      >
        <div className="dialog-head">
          <div className="dialog-head-main">
            <span className="dialog-eyebrow">SESSION</span>
            <h2 className="dialog-title" id="session-dialog-title">
              {user.displayName}
            </h2>
            <p className="dialog-sub">
              {user.role} · {user.permissions.length} SCOPES
            </p>
          </div>
          <button
            ref={userCloseRef}
            type="button"
            className="icon-btn icon-btn-sm"
            aria-label="Close session panel"
            onClick={() => setUserOpen(false)}
          >
            <X aria-hidden="true" />
          </button>
        </div>
        <div className="dialog-body">
          <dl className="kv">
            <dt>LOGIN</dt>
            <dd>{user.login}</dd>
          </dl>
          <dl className="kv">
            <dt>ROLES</dt>
            <dd>
              <strong>{user.roles.join(" · ") || "NONE"}</strong>
            </dd>
          </dl>
          <dl className="kv">
            <dt>LOCATION SCOPE</dt>
            <dd>{user.locationScope ? user.locationScope.join(" · ") : "ALL LOCATIONS"}</dd>
          </dl>
          {user.breakGlass.length > 0 ? (
            <dl className="kv">
              <dt>BREAK GLASS</dt>
              <dd>
                <strong>
                  {user.breakGlass.map((grant) => grant.roleCode).join(" · ")}
                </strong>
              </dd>
            </dl>
          ) : null}
          <p className="auth-hint">
            THE SESSION IS SERVER-SIDE AND HTTPONLY. SIGNING OUT REVOKES IT; THE THEME COOKIES REMAIN
            IN PLACE.
          </p>
        </div>
        <div className="dialog-foot">
          <Button
            onClick={() => {
              setUserOpen(false);
              onSignOut();
            }}
          >
            [ SIGN OUT ]
          </Button>
        </div>
      </Dialog>
    </header>
  );
}
