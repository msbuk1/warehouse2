import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import type { AuthUser } from "@/features/auth/auth-adapter";
import { AssistantPanelButton } from "@/features/assistant/assistant-toggle";
import { useAssistantAvailability } from "@/features/assistant/queries";
import { t } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { Sidebar } from "./sidebar";
import { Statusbar } from "./statusbar";
import { Topbar } from "./topbar";

// Loaded only for users who have turned the inspector on (INS-02).
const Inspector = lazy(() => import("@/features/inspector/inspector"));
// Loaded the first time the assistant panel opens, so the shell never
// pulls the panel bundle (and its page-context map) in eagerly.
const AssistantPanel = lazy(
  () => import("@/features/assistant/assistant-panel"),
);

const MOBILE_QUERY = "(max-width: 980px)";

// Persisted sidebar rail choice, following the document-rail pattern
// (components/layout/document-rail.tsx): a versioned key, "collapsed" or
// "expanded", read lazily so the first paint already has the right width.
const NAV_COLLAPSED_STORAGE_KEY = "w2.sidebar-collapsed";

type NavCollapsedPreference = "collapsed" | "expanded";

function readNavCollapsedPreference(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  try {
    return (
      window.localStorage.getItem(NAV_COLLAPSED_STORAGE_KEY) === "collapsed"
    );
  } catch {
    return false;
  }
}

function writeNavCollapsedPreference(preference: NavCollapsedPreference): void {
  try {
    window.localStorage.setItem(NAV_COLLAPSED_STORAGE_KEY, preference);
  } catch {
    // Storage can be unavailable or full (private mode, quota, policy);
    // keep the in-memory state for the current screen.
  }
}

export interface AppShellProps {
  user: AuthUser;
  onSignOut: () => void;
  children: ReactNode;
}

export function AppShell({ user, onSignOut, children }: AppShellProps) {
  const [navOpen, setNavOpen] = useState(false);
  const mainRef = useRef<HTMLElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);

  // The assistant panel (feature 48, slice 2c): shown only for actors with
  // assistant:use while the server reports the feature configured.
  const canAssistant = user.permissions.includes("assistant:use");
  const assistantAvailability = useAssistantAvailability(canAssistant);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const assistantButtonRef = useRef<HTMLButtonElement>(null);
  const closeAssistant = useCallback(() => {
    setAssistantOpen(false);
    assistantButtonRef.current?.focus();
  }, []);

  const closeNav = useCallback(() => setNavOpen(false), []);
  const openNav = useCallback(() => setNavOpen(true), []);

  // Desktop icon rail. The preference only changes the desktop layout;
  // the mobile drawer ignores it (globals.css keeps the drawer full width).
  const [navCollapsed, setNavCollapsed] = useState<boolean>(() =>
    readNavCollapsedPreference(),
  );
  const toggleNavCollapsed = useCallback(() => {
    setNavCollapsed((previous) => {
      const next = !previous;
      writeNavCollapsedPreference(next ? "collapsed" : "expanded");
      return next;
    });
  }, []);

  useEffect(() => {
    if (mainRef.current) {
      mainRef.current.inert = navOpen;
    }
    document.body.style.overflow = navOpen ? "hidden" : "";
    return () => {
      document.body.style.overflow = "";
    };
  }, [navOpen]);

  useEffect(() => {
    if (navOpen) {
      wasOpen.current = true;
      closeButtonRef.current?.focus();
    } else if (wasOpen.current) {
      wasOpen.current = false;
      menuButtonRef.current?.focus();
    }
  }, [navOpen]);

  useEffect(() => {
    const mobile = window.matchMedia(MOBILE_QUERY);
    const handleChange = () => {
      if (!mobile.matches) {
        setNavOpen(false);
      }
    };
    mobile.addEventListener("change", handleChange);
    return () => mobile.removeEventListener("change", handleChange);
  }, []);

  useEffect(() => {
    if (!navOpen) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeNav();
        return;
      }
      if (event.key !== "Tab") {
        return;
      }

      const sidebar = document.getElementById("sidebar");
      if (!sidebar) {
        return;
      }
      const focusable = Array.from(
        sidebar.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => element.getClientRects().length > 0);

      if (focusable.length === 0) {
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;

      if (event.shiftKey && (active === first || !sidebar.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !sidebar.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [navOpen, closeNav]);

  return (
    <div
      className={cn(
        "app-frame",
        navOpen && "nav-open",
        navCollapsed && "nav-collapsed",
        canAssistant && assistantOpen && "assistant-open",
        user.inspectorEnabled && "has-inspector",
      )}
    >
      <a className="skip-link" href="#main">
        {t("layout.skip-to-content", "Skip to content")}
      </a>
      <Topbar
        user={user}
        onOpenNav={openNav}
        navOpen={navOpen}
        menuButtonRef={menuButtonRef}
        onSignOut={onSignOut}
        actions={
          canAssistant && (assistantAvailability.show || assistantOpen) ? (
            <AssistantPanelButton
              open={assistantOpen}
              onToggle={() => setAssistantOpen((open) => !open)}
              buttonRef={assistantButtonRef}
            />
          ) : null
        }
      />
      <div className="shell">
        <Sidebar
          onNavigate={closeNav}
          closeButtonRef={closeButtonRef}
          permissions={user.permissions}
          collapsed={navCollapsed}
          onToggleCollapsed={toggleNavCollapsed}
        />
        <main id="main" ref={mainRef} tabIndex={-1}>
          {user.breakGlass.length > 0 ? (
            <div className="break-glass-banner" role="status">
              <span>{t("layout.break-glass-active", "Break glass active")}</span>
              {user.breakGlass.map((grant) => (
                <span key={grant.assignmentId}>
                  {t(
                    "layout.role-code-until-expires-at",
                    "{roleCode} until {expiresAt}",
                    { roleCode: grant.roleCode, expiresAt: new Date(grant.expiresAt).toISOString() },
                  )}
                </span>
              ))}
            </div>
          ) : null}
          {children}
        </main>
        {/* Docked third column on desktop (globals.css .assistant-open);
            a slide-over at 980px and below. Inside .shell, which is
            display:contents, so the panel takes part in the frame grid. */}
        {canAssistant && assistantOpen ? (
          <Suspense fallback={null}>
            <AssistantPanel onClose={closeAssistant} />
          </Suspense>
        ) : null}
      </div>
      <Statusbar user={user} />
      {user.inspectorEnabled ? (
        <Suspense fallback={null}>
          <Inspector permissions={user.permissions} />
        </Suspense>
      ) : null}
      <div
        className="drawer-backdrop"
        hidden={!navOpen}
        onClick={closeNav}
        aria-hidden="true"
      />
    </div>
  );
}
