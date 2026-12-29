import { useId, useMemo, useState } from "react";

import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import type { PermissionRecord } from "@/lib/api/identity";
import { t } from "@/lib/labels";
import { codeLabel } from "@/lib/wording";

export interface PermissionPickerProps {
  permissions: PermissionRecord[];
  selectedCodes: string[];
  onChange: (codes: string[]) => void;
  disabled?: boolean;
  name?: string;
  testId?: string;
}

interface PermissionGroup {
  domain: string;
  permissions: PermissionRecord[];
}

/**
 * Shared domain-grouped permission selector for roles and direct grants.
 * Search filters code, name, description and domain; each domain has a
 * select-all/clear toggle scoped to its visible permissions, and codes wrap
 * inside a responsive 4/2/1-column grid.
 */
export function PermissionPicker({
  permissions,
  selectedCodes,
  onChange,
  disabled = false,
  name,
  testId = "permission-picker",
}: PermissionPickerProps) {
  const [search, setSearch] = useState("");
  const searchId = useId();
  const sectionId = useId();
  const baseId = useId();
  const selectedSet = useMemo(() => new Set(selectedCodes), [selectedCodes]);

  const domains = useMemo<Array<{ domain: string; count: number }>>(() => {
    const counts = new Map<string, number>();
    for (const permission of permissions) {
      const domain = permission.domain || "GENERAL";
      counts.set(domain, (counts.get(domain) ?? 0) + 1);
    }
    return [...counts.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([domain, count]) => ({ domain, count }));
  }, [permissions]);
  const [selectedSection, setSelectedSection] = useState<string>(
    () => domains[0]?.domain ?? "ALL",
  );
  const effectiveSection =
    selectedSection !== "ALL" &&
    !domains.some((entry) => entry.domain === selectedSection)
      ? (domains[0]?.domain ?? "ALL")
      : selectedSection;

  const groups = useMemo<PermissionGroup[]>(() => {
    const query = search.trim().toLowerCase();
    const byDomain = new Map<string, PermissionRecord[]>();
    for (const permission of permissions) {
      const domain = permission.domain || "GENERAL";
      if (
        !query &&
        effectiveSection !== "ALL" &&
        domain !== effectiveSection
      ) {
        continue;
      }
      const haystack = [
        permission.code,
        permission.name,
        permission.description,
        domain,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (query && !haystack.includes(query)) {
        continue;
      }
      const list = byDomain.get(domain) ?? [];
      list.push(permission);
      byDomain.set(domain, list);
    }
    return [...byDomain.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([domain, domainPermissions]) => ({
        domain,
        permissions: [...domainPermissions].sort((left, right) =>
          left.code.localeCompare(right.code),
        ),
      }));
  }, [effectiveSection, permissions, search]);

  const visibleCount = groups.reduce(
    (total, group) => total + group.permissions.length,
    0,
  );

  const toggleCode = (code: string, checked: boolean) => {
    if (checked) {
      if (!selectedSet.has(code)) {
        onChange([...selectedCodes, code]);
      }
      return;
    }
    onChange(selectedCodes.filter((selected) => selected !== code));
  };

  const toggleDomain = (codes: string[], clear: boolean) => {
    if (clear) {
      const removal = new Set(codes);
      onChange(selectedCodes.filter((code) => !removal.has(code)));
      return;
    }
    const additions = codes.filter((code) => !selectedSet.has(code));
    if (additions.length > 0) {
      onChange([...selectedCodes, ...additions]);
    }
  };

  return (
    <div className="permission-picker" data-testid={testId}>
      <div className="permission-picker-toolbar">
        <div className="permission-picker-section">
          <label className="mini-label" htmlFor={sectionId}>
            {t("common.section", "Section")}
          </label>
          <Select
            id={sectionId}
            data-testid="permission-section-select"
            value={effectiveSection}
            onChange={(event) => {
              setSelectedSection(event.target.value);
              if (search) {
                setSearch("");
              }
            }}
          >
            <option value="ALL">{t(
              "identity.all-sections-permissions",
              "All sections · {permissions}",
              { permissions: permissions.length },
            )}</option>
            {domains.map((entry) => (
              <option key={entry.domain} value={entry.domain}>
                {codeLabel(entry.domain)} · {entry.count}
              </option>
            ))}
          </Select>
        </div>
        <div className="permission-picker-search">
          <label className="mini-label" htmlFor={searchId}>
            {t("identity.filter-permissions", "Filter permissions")}
          </label>
          <Input
            id={searchId}
            type="search"
            aria-label={t("identity.filter-permissions", "Filter permissions")}
            placeholder={t("identity.search-code-name-description-or-domain", "Search code, name, description or domain")}
            value={search}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              const value = event.target.value;
              setSearch(value);
              if (value.trim() && selectedSection !== "ALL") {
                setSelectedSection("ALL");
              }
            }}
          />
        </div>
        <div className="permission-picker-meta">
          <span data-testid="permission-picker-visible-count">
            {t(
              "identity.showing-visible-count-of-permissions",
              "Showing {visibleCount} of {permissions}",
              { visibleCount, permissions: permissions.length },
            )}
          </span>
          <span
            className="permission-picker-selected"
            data-testid="permission-picker-selected-count"
            aria-live="polite"
          >
            {t(
              "identity.selected-codes-selected",
              "{selectedCodes} selected",
              { selectedCodes: selectedCodes.length },
            )}
          </span>
        </div>
      </div>

      {permissions.length === 0 ? (
        <div className="empty-state" data-testid="permission-picker-empty">
          {t("identity.no-permissions-available", "No permissions available.")}
        </div>
      ) : groups.length === 0 ? (
        <div className="empty-state" data-testid="permission-picker-empty">
          {t("identity.no-permissions-match-this-filter", "No permissions match this filter.")}
        </div>
      ) : (
        <div className="permission-domain-list">
          {groups.map((group, index) => {
            const selectedInGroup = group.permissions.filter((permission) =>
              selectedSet.has(permission.code),
            ).length;
            const allSelected = selectedInGroup === group.permissions.length;
            const headingId = `${baseId}-domain-${index}`;
            return (
              <section
                key={group.domain}
                className="permission-domain"
                data-testid={`permission-domain-${group.domain}`}
                aria-labelledby={headingId}
              >
                <div className="permission-domain-head">
                  <div className="permission-domain-title">
                    <h3 id={headingId}>{codeLabel(group.domain)}</h3>
                    <span
                      className="permission-domain-count"
                      data-testid={`permission-domain-count-${group.domain}`}
                    >
                      {t(
                        "identity.selected-in-group-permissions-selected",
                        "{selectedInGroup} / {permissions} selected",
                        { selectedInGroup, permissions: group.permissions.length },
                      )}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="permission-domain-toggle"
                    data-testid={`permission-domain-toggle-${group.domain}`}
                    aria-label={
                      allSelected
                        ? t(
                          "identity.clear-domain-permissions",
                          "Clear {domain} permissions",
                          { domain: codeLabel(group.domain) },
                        )
                        : t(
                          "identity.select-all-domain-permissions",
                          "Select all {domain} permissions",
                          { domain: codeLabel(group.domain) },
                        )
                    }
                    disabled={disabled}
                    onClick={() =>
                      toggleDomain(
                        group.permissions.map((permission) => permission.code),
                        allSelected,
                      )
                    }
                  >
                    {allSelected ? t("common.action-clear", "Clear") : t("identity.select-all", "Select all")}
                  </button>
                </div>
                <div className="permission-check-grid">
                  {group.permissions.map((permission) => (
                    <label
                      key={permission.code}
                      className="check-row permission-check-row"
                    >
                      <input
                        type="checkbox"
                        value={permission.code}
                        checked={selectedSet.has(permission.code)}
                        disabled={disabled}
                        name={name}
                        aria-label={permission.code}
                        data-testid={`permission-check-${permission.code}`}
                        onChange={(event) =>
                          toggleCode(permission.code, event.target.checked)
                        }
                      />
                      <span className="permission-check-text">
                        <span className="permission-check-code">
                          {permission.code}
                        </span>
                        {permission.name ? (
                          <span className="permission-check-name">
                            {permission.name}
                          </span>
                        ) : null}
                        {permission.description ? (
                          <span className="permission-check-description">
                            {permission.description}
                          </span>
                        ) : null}
                      </span>
                    </label>
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
