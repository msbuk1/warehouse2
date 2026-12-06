import { useRef, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { X } from "lucide-react";

import { Dialog } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { Button } from "@/components/ui/button";
import { NewPoButton } from "@/features/purchasing/new-po-button";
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
  const navigate = useNavigate();
  const { showToast } = useToast();
  const [search, setSearch] = useState("");
  const [userOpen, setUserOpen] = useState(false);
  const userCloseRef = useRef<HTMLButtonElement>(null);

  const onSearchSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void navigate({ to: "/" });
    showToast(
      search.trim()
        ? `SEARCH "${search.trim().toUpperCase()}" LANDS WITH THE PRODUCTS SLICE.`
        : "GLOBAL SEARCH LANDS WITH THE PRODUCTS SLICE.",
    );
  };

  return (
    <header className="topbar">
      <div className="topbar-inner">
        <Link className="brand" to="/" aria-label="Warehouse 2 dashboard">
          <span className="wordmark" aria-hidden="true">
            WAREHOUSE 2<span className="wordmark-cursor" />
          </span>
          <span className="brand-tagline">STOCK / PURCHASE / SALES / LEDGER</span>
        </Link>

        <form className="global-search" role="search" onSubmit={onSearchSubmit}>
          <label className="sr-only" htmlFor="global-search">
            Search products or SKUs
          </label>
          <span className="search-lead" aria-hidden="true">
            ===&gt;
          </span>
          <input
            className="input"
            id="global-search"
            name="q"
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="SEARCH PRODUCTS / SKU"
            autoComplete="off"
          />
        </form>

        <div className="topbar-actions">
          <NewPoButton size="sm" />
          <ThemeSwitch />
          <Button
            size="sm"
            aria-label="Notifications, 3 unread"
            onClick={() => showToast("NOTIFICATIONS · 3 UNREAD · PANEL NOT IN THIS SLICE")}
          >
            [ 3 ]
          </Button>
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
