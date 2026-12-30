import { useRef, useState, type ReactNode } from "react";
import { Link, useRouterState } from "@tanstack/react-router";
import {
  Boxes,
  CalendarClock,
  ChevronRight,
  Database,
  FileText,
  House,
  Landmark,
  LayoutDashboard,
  BookOpen,
  PanelLeftClose,
  PanelLeftOpen,
  Settings2,
  Shield,
  ShoppingCart,
  X,
} from "lucide-react";

import { IconButton } from "@/components/ui/icon-button";
import { t } from "@/lib/labels";
import { NAV_GROUPS, type NavItem } from "@/lib/navigation";
import { cn } from "@/lib/utils";

const GROUP_ICONS: Record<string, ReactNode> = {
  overview: <LayoutDashboard aria-hidden="true" />,
  inventory: <Boxes aria-hidden="true" />,
  "master-data": <Database aria-hidden="true" />,
  purchasing: <ShoppingCart aria-hidden="true" />,
  sales: <FileText aria-hidden="true" />,
  banking: <Landmark aria-hidden="true" />,
  planning: <CalendarClock aria-hidden="true" />,
  finance: <BookOpen aria-hidden="true" />,
  "ledger-setup": <Settings2 aria-hidden="true" />,
  system: <Shield aria-hidden="true" />,
};

export interface SidebarProps {
  onNavigate: () => void;
  closeButtonRef: React.RefObject<HTMLButtonElement | null>;
  /** Permissions the signed-in user holds; permission-gated entries hide without theirs. */
  permissions?: readonly string[];
  /** Desktop icon-rail state. On mobile the drawer always shows labels. */
  collapsed: boolean;
  /** Toggles the rail. */
  onToggleCollapsed: () => void;
}

function navItem({
  item,
  active,
  onNavigate,
  collapsed,
}: {
  item: NavItem;
  active: boolean;
  onNavigate: () => void;
  collapsed: boolean;
}) {
  const Icon = item.icon;
  // The leaf icon renders in both modes; CSS shows it only in the rail
  // (expanded mode keeps its label-only layout, mobile drawer included).
  const icon = (
    <span className="nav-link-icon" aria-hidden="true">
      <Icon aria-hidden="true" />
    </span>
  );
  if (item.stub || !item.to) {
    return (
      <span
        key={item.label}
        className="nav-link is-stub"
        aria-disabled="true"
        // In the rail the label is hidden, so the stub keeps its name
        // here and on hover (title) instead.
        aria-label={collapsed ? item.label : undefined}
        title={
          collapsed
            ? item.label
            : t("layout.not-built-in-this-slice", "Not built in this slice")
        }
      >
        {icon}
        <span className="nav-link-label">{item.label}</span>
        {item.count ? <span className="nav-count">{item.count}</span> : null}
      </span>
    );
  }

  return (
    <Link
      key={item.label}
      to={item.to}
      search={item.search}
      className={cn("nav-link", active && "is-active")}
      aria-current={active ? "page" : undefined}
      // In the rail the label is hidden, so the link keeps its name here
      // and on hover (title) instead.
      aria-label={collapsed ? item.label : undefined}
      title={collapsed ? item.label : undefined}
      onClick={onNavigate}
    >
      {icon}
      <span className="nav-link-label">{item.label}</span>
      {item.count ? <span className="nav-count">{item.count}</span> : null}
    </Link>
  );
}

export function Sidebar({
  onNavigate,
  closeButtonRef,
  permissions,
  collapsed,
  onToggleCollapsed,
}: SidebarProps) {
  const visibleGroups = NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter(
      (item) =>
        item.permission === undefined ||
        (permissions ?? []).includes(item.permission),
    ),
  })).filter((group) => group.items.length > 0);
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const [openKey, setOpenKey] = useState<string | null>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const activeGroupKey = visibleGroups.find((group) =>
    group.items.some(
      (item) =>
        item.to === pathname ||
        (item.to !== undefined &&
          item.to !== "/" &&
          pathname.startsWith(`${item.to}/`)),
    ),
  )?.key;

  const toggle = (key: string) => {
    setOpenKey((current) => (current === key ? null : key));
  };

  const collapseLabel = collapsed
    ? t("layout.expand-navigation", "Expand navigation")
    : t("layout.collapse-navigation", "Collapse navigation");
  const brandLabel = t("layout.warehouse-2-dashboard", "Warehouse 2 dashboard");

  return (
    <nav
      ref={sidebarRef}
      className="sidebar"
      id="sidebar"
      aria-label={t("layout.main-navigation", "Main navigation")}
    >
      <div className="sidebar-head">
        <Link
          className="sidebar-brand"
          to="/"
          aria-label={brandLabel}
          title={collapsed ? brandLabel : undefined}
        >
          <span className="sidebar-brand-icon" aria-hidden="true">
            <House aria-hidden="true" />
          </span>
          <span className="sidebar-brand-label">
            {t("layout.warehouse-2", "Warehouse 2")}
          </span>
        </Link>
        <button
          ref={closeButtonRef}
          type="button"
          className="btn btn-sm"
          aria-label={t("layout.close-navigation", "Close navigation")}
          onClick={onNavigate}
        >
          <X aria-hidden="true" />
        </button>
        <IconButton
          label={collapseLabel}
          size="sm"
          className="sidebar-collapse-toggle"
          aria-expanded={!collapsed}
          onClick={onToggleCollapsed}
        >
          {collapsed ? (
            <PanelLeftOpen aria-hidden="true" />
          ) : (
            <PanelLeftClose aria-hidden="true" />
          )}
        </IconButton>
      </div>

      {visibleGroups.map((group) => {
        const expanded = openKey === group.key;
        const hasActive =
          group.key === activeGroupKey &&
          group.items.some(
            (item) =>
              item.to === pathname ||
              (item.to !== undefined &&
                item.to !== "/" &&
                pathname.startsWith(`${item.to}/`)),
          );
        const panelId = `nav-panel-${group.key}`;
        const labelId = `nav-label-${group.key}`;
        return (
          <section
            key={group.key}
            className="nav-section"
            aria-labelledby={labelId}
          >
            <button
              type="button"
              className={cn("nav-parent", expanded && "is-open")}
              id={`nav-parent-${group.key}`}
              aria-expanded={expanded}
              aria-controls={panelId}
              // In the rail the group label is hidden; the icon button
              // keeps the group's name (and shows it on hover).
              aria-label={collapsed ? group.label : undefined}
              title={collapsed ? group.label : undefined}
              onClick={() => toggle(group.key)}
            >
              {GROUP_ICONS[group.key]}
              <span className="nav-parent-label" id={labelId}>
                {group.label}
              </span>
              {hasActive ? <span className="nav-dot" aria-hidden="true" /> : null}
              <span className="nav-marker" aria-hidden="true">
                <ChevronRight />
              </span>
            </button>
            <div className="nav-panel" id={panelId} hidden={!expanded}>
              {group.items.map((item) =>
                navItem({
                  item,
                  active:
                    item.to === pathname ||
                    (item.to !== undefined &&
                      item.to !== "/" &&
                      pathname.startsWith(`${item.to}/`)),
                  onNavigate,
                  collapsed,
                }),
              )}
            </div>
          </section>
        );
      })}
    </nav>
  );
}
