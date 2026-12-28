import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Link, useLocation } from "@tanstack/react-router";
import { Check, LogOut, UserRound } from "lucide-react";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { auth } from "@/features/auth";
import type { AuthUser } from "@/features/auth/auth-adapter";
import { t } from "@/lib/labels";
import { applyDisplay, type Density } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";
import { sentenceCase } from "@/lib/wording";

const LAYOUTS: { value: Density; label: string }[] = [
  { value: "comfy", label: t("layout.comfy", "Comfy") },
  { value: "compact", label: t("layout.compact", "Compact") },
];

export interface UserMenuProps {
  user: AuthUser;
  onSignOut: () => void;
}

/**
 * True when reloading could lose work: the page shows the Unsaved marker, or
 * a field outside the filters has been edited since the page was opened. Some
 * forms have no marker, so this can ask when it did not need to.
 */
function useUnsavedWork() {
  const { pathname } = useLocation();
  const edited = useRef(false);

  useEffect(() => {
    edited.current = false;
    const onInput = (event: Event) => {
      const target = event.target as Element;
      if (target.closest("#main") && !target.closest(".filter-bar")) {
        edited.current = true;
      }
    };
    document.addEventListener("input", onInput);
    return () => document.removeEventListener("input", onInput);
  }, [pathname]);

  return () => edited.current || document.querySelector(".unsaved-marker") !== null;
}

export function UserMenu({ user, onSignOut }: UserMenuProps) {
  const { theme, mode, density } = useTheme();
  const { showToast } = useToast();
  const hasUnsavedWork = useUnsavedWork();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<Density | null>(null);
  const [saving, setSaving] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const layoutLabelId = useId();

  const items = () =>
    Array.from(menuRef.current?.querySelectorAll<HTMLElement>("[role^='menuitem']") ?? []);

  const close = (returnFocus = true) => {
    setOpen(false);
    if (returnFocus) {
      buttonRef.current?.focus();
    }
  };

  useEffect(() => {
    if (!open) {
      return;
    }
    menuRef.current?.querySelector<HTMLElement>("[role^='menuitem']")?.focus();
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  const onMenuKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return;
    }
    if (event.key === "Tab") {
      setOpen(false);
      return;
    }
    const all = items();
    const current = all.indexOf(document.activeElement as HTMLElement);
    const next = {
      ArrowDown: (current + 1) % all.length,
      ArrowUp: (current - 1 + all.length) % all.length,
      Home: 0,
      End: all.length - 1,
    }[event.key];
    if (next !== undefined) {
      event.preventDefault();
      all[next]?.focus();
    }
  };

  // Save first, so this device and the account never disagree. applyDisplay
  // writes the cookies at once; a state change could lose to the reload, and
  // the reloaded page reads the cookies.
  const applyLayout = async (value: Density) => {
    setSaving(true);
    try {
      await auth.updateDisplayPreferences({ theme, mode, density: value });
    } catch {
      setSaving(false);
      setPending(null);
      showToast(t(
        "layout.your-layout-could-not-be-saved-so",
        "Your layout could not be saved, so it has not changed.",
      ));
      return;
    }
    applyDisplay({ theme, mode, density: value });
    window.location.reload();
  };

  const chooseLayout = (value: Density) => {
    close();
    if (value === density || saving) {
      return;
    }
    if (hasUnsavedWork()) {
      setPending(value);
      return;
    }
    void applyLayout(value);
  };

  return (
    <div className="user-menu" ref={rootRef}>
      <button
        ref={buttonRef}
        type="button"
        className="user-menu-button"
        aria-label={t(
          "layout.user-menu-for-display-name",
          "User menu for {displayName}",
          { displayName: user.displayName },
        )}
        title={user.displayName}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <UserRound aria-hidden="true" />
      </button>
      {open ? (
        <div className="user-menu-panel">
          <div className="user-menu-head">
            <span className="user-avatar" aria-hidden="true">
              <UserRound />
            </span>
            <div>
              <strong>{user.displayName}</strong>
              <span>{sentenceCase(user.role)}</span>
            </div>
          </div>
          <div
            ref={menuRef}
            id={menuId}
            role="menu"
            aria-label={t("layout.user-menu", "User menu")}
            onKeyDown={onMenuKeyDown}
          >
            <Link
              to="/profile"
              role="menuitem"
              tabIndex={-1}
              className="user-menu-item"
              onClick={() => close()}
            >
              <UserRound aria-hidden="true" />
              {t("layout.user-profile", "User profile")}
            </Link>
            <div role="group" aria-labelledby={layoutLabelId} className="user-menu-group">
              <span className="user-menu-label" id={layoutLabelId}>
                {t("layout.layout", "Layout")}
              </span>
              {LAYOUTS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  role="menuitemradio"
                  aria-checked={option.value === density}
                  tabIndex={-1}
                  className="user-menu-item"
                  onClick={() => chooseLayout(option.value)}
                >
                  <Check aria-hidden="true" />
                  {option.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              className="user-menu-item"
              onClick={() => {
                close(false);
                onSignOut();
              }}
            >
              <LogOut aria-hidden="true" />
              {t("layout.sign-out", "Sign out")}
            </button>
          </div>
        </div>
      ) : null}
      <ConfirmDialog
        open={pending !== null}
        title={t("layout.reload-this-page", "Reload this page?")}
        description={t(
          "layout.changing-the-layout-reloads-the-page-any",
          "Changing the layout reloads the page. Any changes you have not saved here will be lost.",
        )}
        confirmLabel={t("layout.change-layout", "Change layout")}
        busyLabel={t("common.action-saving", "Saving…")}
        busy={saving}
        onConfirm={() => {
          if (pending) {
            void applyLayout(pending);
          }
        }}
        onClose={() => setPending(null)}
      />
    </div>
  );
}
