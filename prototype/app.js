/* =========================================================================
   WAREHOUSE 2 · PROTOTYPE SHELL & INTERACTIONS
   Plain browser JavaScript. No dependencies, no build step.
   ========================================================================= */

(function () {
  "use strict";

  var THEME_KEY = "warehouse2.prototype.theme";
  var toastTimer = null;

  /* -----------------------------------------------------------------------
     Shared shell
     ----------------------------------------------------------------------- */

  var NAV = [
    {
      label: "Overview",
      items: [{ name: "Dashboard", href: "index.html", key: "dashboard" }]
    },
    {
      label: "Inventory",
      items: [
        { name: "Products", href: "products.html", key: "products", count: "12" },
        { name: "Stock" },
        { name: "Movements" },
        { name: "Counts" },
        { name: "Transfers" }
      ]
    },
    {
      label: "Purchasing",
      items: [
        {
          name: "Purchase Orders",
          href: "purchase-orders.html",
          key: "purchase-orders",
          count: "10"
        },
        { name: "Receipts" },
        { name: "Suppliers" },
        { name: "Invoices" }
      ]
    },
    {
      label: "Sales",
      items: [
        { name: "Sales Orders" },
        { name: "Customers" },
        { name: "Shipments" },
        { name: "Invoices" }
      ]
    },
    {
      label: "Finance",
      items: [{ name: "Journals" }, { name: "Periods" }, { name: "Reports" }]
    },
    {
      label: "System",
      items: [{ name: "Settings" }, { name: "Users" }, { name: "Audit" }]
    }
  ];

  function navItemMarkup(item) {
    if (item.href) {
      var count = item.count
        ? '<span class="nav-count">[ ' + item.count + " ]</span>"
        : "";
      return (
        '<a class="nav-link" data-nav="' +
        item.key +
        '" href="' +
        item.href +
        '"><span>' +
        item.name +
        "</span>" +
        count +
        "</a>"
      );
    }

    return (
      '<span class="nav-link is-stub" aria-disabled="true" title="Not included in this layout prototype">' +
      item.name +
      "</span>"
    );
  }

  function sidebarMarkup() {
    var page = document.body.getAttribute("data-page") || "";

    var sections = NAV.map(function (section) {
      var key = section.label.toLowerCase();
      var items = section.items.map(navItemMarkup).join("");
      var isDirect = section.items.length === 1 && section.items[0].href;

      if (isDirect) {
        return (
          '<section class="nav-section" aria-labelledby="nav-label-' +
          key +
          '">' +
          '<h2 class="nav-label" id="nav-label-' +
          key +
          '">' +
          section.label +
          "</h2>" +
          items +
          "</section>"
        );
      }

      var hasActive = section.items.some(function (item) {
        return item.key === page;
      });

      return (
        '<section class="nav-section" aria-labelledby="nav-label-' +
        key +
        '">' +
        '<button type="button" class="nav-parent' +
        (hasActive ? " has-active" : "") +
        '" id="nav-parent-' +
        key +
        '" aria-expanded="false" aria-controls="nav-panel-' +
        key +
        '">' +
        '<span class="nav-parent-label" id="nav-label-' +
        key +
        '">' +
        section.label +
        "</span>" +
        (hasActive ? '<span class="nav-dot" aria-hidden="true"></span>' : "") +
        '<span class="nav-marker" aria-hidden="true">[ + ]</span>' +
        "</button>" +
        '<div class="nav-panel" id="nav-panel-' +
        key +
        '" hidden>' +
        items +
        "</div>" +
        "</section>"
      );
    }).join("");

    return (
      '<nav class="sidebar" id="sidebar" aria-label="Main navigation">' +
      '<div class="sidebar-head">' +
      '<span class="sidebar-brand">WAREHOUSE 2</span>' +
      '<button type="button" class="btn btn-sm" data-nav-close aria-label="Close navigation">[ X ]</button>' +
      "</div>" +
      sections +
      "</nav>"
    );
  }

  function shellMarkup() {
    return (
      '<a class="skip-link" href="#main">SKIP TO CONTENT</a>' +
      '<header class="topbar">' +
      '<div class="topbar-inner">' +
      '<a class="brand" href="index.html" aria-label="Warehouse 2 prototype home">' +
      '<span class="wordmark" aria-hidden="true">WAREHOUSE 2<span class="wordmark-cursor"></span></span>' +
      '<span class="brand-tagline">STOCK / PURCHASE / SALES / LEDGER</span>' +
      "</a>" +
      '<form class="global-search" action="products.html" method="get" role="search">' +
      '<label class="sr-only" for="global-search">Search products</label>' +
      '<span class="search-lead" aria-hidden="true">===&gt;</span>' +
      '<input class="input" id="global-search" name="q" type="search" placeholder="SEARCH PRODUCTS / SKU" autocomplete="off">' +
      "</form>" +
      '<div class="topbar-actions">' +
      '<a class="btn btn-sm" href="purchase-orders.html">[ NEW PO ]</a>' +
      '<div class="theme-switch" role="group" aria-label="Colour theme">' +
      '<button type="button" data-set-theme="classic" aria-pressed="false">CLASSIC</button>' +
      '<button type="button" data-set-theme="as400" aria-pressed="true">AS/400</button>' +
      "</div>" +
      '<button type="button" class="btn btn-sm" data-toast="NOTIFICATIONS · 3 UNREAD · PANEL NOT IN PROTOTYPE" aria-label="Notifications, 3 unread">[ 3 ]</button>' +
      '<span class="topbar-user"><strong>MSBUK1</strong> / ADMIN</span>' +
      "</div>" +
      '<button type="button" class="menu-toggle" data-nav-toggle aria-label="Open navigation" aria-expanded="false" aria-controls="sidebar">' +
      '<span class="menu-bars" aria-hidden="true"><span></span><span></span><span></span></span>' +
      "</button>" +
      "</div>" +
      "</header>" +
      '<div class="shell">' +
      sidebarMarkup() +
      '<main id="main" tabindex="-1"></main>' +
      "</div>" +
      '<footer class="statusbar">' +
      '<div class="statusbar-inner">' +
      '<span class="dot" aria-hidden="true"></span>' +
      "<span>SYS ONLINE</span>" +
      '<span aria-hidden="true">·</span><span>WAREHOUSE 2</span>' +
      '<span aria-hidden="true">·</span><span>GBP</span>' +
      '<span aria-hidden="true">·</span><span>2026-12-05 15:42</span>' +
      '<span aria-hidden="true">·</span><span>MSBUK1 (ADMIN)</span>' +
      '<span aria-hidden="true">·</span><span class="proto">PROTOTYPE</span>' +
      "</div>" +
      "</footer>" +
      '<div class="drawer-backdrop" data-nav-backdrop hidden></div>' +
      '<div class="toast" id="toast" role="status" aria-live="polite" hidden></div>'
    );
  }

  function injectShell() {
    if (document.getElementById("main")) {
      return;
    }

    document.body.insertAdjacentHTML("afterbegin", shellMarkup());

    var template = document.getElementById("page-content");
    var main = document.getElementById("main");
    if (template && main) {
      main.appendChild(template.content.cloneNode(true));
    }

    var page = document.body.getAttribute("data-page") || "";
    document.querySelectorAll("[data-nav]").forEach(function (link) {
      if (link.getAttribute("data-nav") === page) {
        link.classList.add("is-active");
        link.setAttribute("aria-current", "page");
      }
    });
  }

  /* -----------------------------------------------------------------------
     Theme
     ----------------------------------------------------------------------- */

  function readTheme() {
    try {
      return window.localStorage.getItem(THEME_KEY);
    } catch (error) {
      return null;
    }
  }

  function writeTheme(theme) {
    try {
      window.localStorage.setItem(THEME_KEY, theme);
    } catch (error) {
      /* file:// storage can be unavailable; the in-session switch still works */
    }
  }

  function syncThemeButtons() {
    var theme =
      document.documentElement.getAttribute("data-theme") === "classic"
        ? "classic"
        : "as400";

    document.querySelectorAll("[data-set-theme]").forEach(function (button) {
      button.setAttribute(
        "aria-pressed",
        button.getAttribute("data-set-theme") === theme ? "true" : "false"
      );
    });
  }

  function initTheme() {
    var stored = readTheme();
    if (stored === "classic" || stored === "as400") {
      document.documentElement.setAttribute("data-theme", stored);
    } else if (!document.documentElement.getAttribute("data-theme")) {
      document.documentElement.setAttribute("data-theme", "as400");
    }

    syncThemeButtons();

    document.querySelectorAll("[data-set-theme]").forEach(function (button) {
      button.addEventListener("click", function () {
        var theme = button.getAttribute("data-set-theme");
        if (theme !== "classic" && theme !== "as400") {
          return;
        }

        document.documentElement.setAttribute("data-theme", theme);
        writeTheme(theme);
        syncThemeButtons();
      });
    });
  }

  /* -----------------------------------------------------------------------
     Sidebar accordion
     ----------------------------------------------------------------------- */

  function initSidebar() {
    var parents = Array.prototype.slice.call(
      document.querySelectorAll(".nav-parent")
    );

    if (!parents.length) {
      return;
    }

    function setExpanded(button, expanded) {
      var panel = document.getElementById(button.getAttribute("aria-controls"));
      var marker = button.querySelector(".nav-marker");
      var section = button.closest(".nav-section");

      button.setAttribute("aria-expanded", expanded ? "true" : "false");
      button.classList.toggle("is-open", expanded);
      if (marker) {
        marker.textContent = expanded ? "[ - ]" : "[ + ]";
      }
      if (panel) {
        panel.hidden = !expanded;
      }
      if (section) {
        section.classList.toggle("is-open", expanded);
      }
    }

    parents.forEach(function (button) {
      button.addEventListener("click", function () {
        var expanded = button.getAttribute("aria-expanded") === "true";

        parents.forEach(function (other) {
          if (other !== button) {
            setExpanded(other, false);
          }
        });
        setExpanded(button, !expanded);
      });
    });
  }

  /* -----------------------------------------------------------------------
     Mobile drawer
     ----------------------------------------------------------------------- */

  function initDrawer() {
    var toggle = document.querySelector("[data-nav-toggle]");
    var sidebar = document.getElementById("sidebar");
    var backdrop = document.querySelector("[data-nav-backdrop]");
    var closeButton = document.querySelector("[data-nav-close]");
    var mobile = window.matchMedia("(max-width: 980px)");
    var returnFocus = null;

    if (!toggle || !sidebar || !backdrop) {
      return;
    }

    function isOpen() {
      return document.body.classList.contains("nav-open");
    }

    function syncInert() {
      if ("inert" in sidebar) {
        sidebar.inert = mobile.matches && !isOpen();
      }
    }

    function openDrawer() {
      if (!mobile.matches || isOpen()) {
        return;
      }

      returnFocus = document.activeElement;
      document.body.classList.add("nav-open");
      syncInert();
      toggle.setAttribute("aria-expanded", "true");
      backdrop.hidden = false;
      if (closeButton) {
        closeButton.focus();
      }
    }

    function closeDrawer(restoreFocus) {
      document.body.classList.remove("nav-open");
      toggle.setAttribute("aria-expanded", "false");
      backdrop.hidden = true;
      syncInert();

      if (restoreFocus && returnFocus && typeof returnFocus.focus === "function") {
        returnFocus.focus();
      }
    }

    toggle.addEventListener("click", function () {
      if (isOpen()) {
        closeDrawer(true);
      } else {
        openDrawer();
      }
    });

    backdrop.addEventListener("click", function () {
      closeDrawer(true);
    });

    if (closeButton) {
      closeButton.addEventListener("click", function () {
        closeDrawer(true);
      });
    }

    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && isOpen()) {
        closeDrawer(true);
        return;
      }

      if (event.key !== "Tab" || !isOpen()) {
        return;
      }

      var focusable = Array.prototype.slice
        .call(
          sidebar.querySelectorAll(
            'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        )
        .filter(function (element) {
          return element.getClientRects().length > 0;
        });

      if (focusable.length === 0) {
        return;
      }

      var first = focusable[0];
      var last = focusable[focusable.length - 1];

      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      } else if (!sidebar.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
      }
    });

    mobile.addEventListener("change", function (event) {
      if (!event.matches && isOpen()) {
        closeDrawer(false);
      }
      syncInert();
    });

    syncInert();
  }

  /* -----------------------------------------------------------------------
     Toast
     ----------------------------------------------------------------------- */

  function showToast(message) {
    var toast = document.getElementById("toast");
    if (!toast) {
      return;
    }

    toast.textContent = message;
    toast.hidden = false;

    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () {
      toast.hidden = true;
    }, 3000);
  }

  function fallbackCopy(text) {
    var area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "readonly");
    area.style.position = "fixed";
    area.style.top = "-1000px";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();

    var copied = false;
    try {
      copied = document.execCommand("copy");
    } catch (error) {
      copied = false;
    }

    area.remove();
    showToast(
      copied ? "COPIED · " + text : "COPY FAILED · SELECT THE PO NUMBER MANUALLY"
    );
  }

  function copyText(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      navigator.clipboard.writeText(text).then(
        function () {
          showToast("COPIED · " + text);
        },
        function () {
          fallbackCopy(text);
        }
      );
    } else {
      fallbackCopy(text);
    }
  }

  function initGlobalActions() {
    document.addEventListener("click", function (event) {
      var printButton = event.target.closest("[data-print]");
      if (printButton) {
        event.preventDefault();
        window.print();
        return;
      }

      var copyButton = event.target.closest("[data-copy]");
      if (copyButton) {
        event.preventDefault();
        copyText(copyButton.getAttribute("data-copy") || window.location.href);
        return;
      }

      var toastButton = event.target.closest("[data-toast]");
      if (toastButton) {
        event.preventDefault();
        showToast(toastButton.getAttribute("data-toast"));
      }
    });

    var search = document.querySelector(".global-search");
    if (search) {
      var query = new URLSearchParams(window.location.search).get("q");
      var searchInput = search.querySelector('input[name="q"]');
      if (query && searchInput && !searchInput.value) {
        searchInput.value = query;
      }

      search.addEventListener("submit", function (event) {
        var input = search.querySelector('input[name="q"]');
        if (!input || !input.value.trim()) {
          event.preventDefault();
          showToast("ENTER A SEARCH TERM");
          if (input) {
            input.focus();
          }
        }
      });
    }

    document.querySelectorAll("form[data-prototype-form]").forEach(function (form) {
      form.addEventListener("submit", function (event) {
        event.preventDefault();
        var action = event.submitter ? event.submitter.value : "draft";

        if (action === "close") {
          showToast("SAVED · FG-001-01 · CLOSING");
          window.setTimeout(function () {
            window.location.href = "products.html";
          }, 700);
        } else {
          showToast("DRAFT SAVED · NO BACKEND IN PROTOTYPE");
        }
      });
    });
  }

  /* -----------------------------------------------------------------------
     List tables: filtering, pagination, selection
     ----------------------------------------------------------------------- */

  function padNumber(value) {
    return String(value).padStart(2, "0");
  }

  function initTable(table) {
    var panel = table.closest(".list-panel") || table.closest(".panel");
    if (!panel) {
      return;
    }

    var search = panel.querySelector("[data-filter-search]");
    var selects = Array.prototype.slice.call(
      panel.querySelectorAll("[data-filter-select]")
    );
    var statusButtons = Array.prototype.slice.call(
      panel.querySelectorAll("[data-filter-status]")
    );
    var rows = Array.prototype.slice.call(
      table.querySelectorAll("tbody tr[data-row]")
    );
    var emptyRow = table.querySelector("[data-empty]");
    var pageSize = parseInt(table.getAttribute("data-page-size"), 10);
    if (!pageSize || pageSize < 1) {
      pageSize = rows.length || 1;
    }

    var selectAll = table.querySelector("[data-select-all]");
    var info = panel.querySelector("[data-table-info]");
    var previous = panel.querySelector("[data-page-prev]");
    var next = panel.querySelector("[data-page-next]");
    var pageLabel = panel.querySelector("[data-page-label]");
    var bulkBar = panel.querySelector("[data-bulk-bar]");
    var bulkCount = panel.querySelector("[data-bulk-count]");
    var bulkActions = Array.prototype.slice.call(
      panel.querySelectorAll("[data-bulk-action]")
    );
    var applyButton = panel.querySelector("[data-filter-apply]");
    var resetButton = panel.querySelector("[data-filter-reset]");
    var filterForm = panel.querySelector(".filter-bar");
    var status = "";
    var page = 1;

    var pressed = statusButtons.find(function (button) {
      return button.getAttribute("aria-pressed") === "true";
    });
    if (pressed) {
      status = pressed.getAttribute("data-filter-status") || "";
    }

    var query = new URLSearchParams(window.location.search).get("q");
    if (query && search) {
      search.value = query;
    }

    function matches(row) {
      var text = search ? search.value.trim().toLowerCase() : "";
      if (text) {
        var haystack = (
          row.getAttribute("data-search") || row.textContent
        ).toLowerCase();
        if (haystack.indexOf(text) === -1) {
          return false;
        }
      }

      for (var index = 0; index < selects.length; index += 1) {
        var select = selects[index];
        var field = select.getAttribute("data-filter-select");
        var wanted = select.value.trim().toLowerCase();
        if (wanted) {
          var actual = (row.getAttribute("data-" + field) || "").toLowerCase();
          if (actual !== wanted) {
            return false;
          }
        }
      }

      if (status) {
        var rowStatus = (row.getAttribute("data-status") || "").toUpperCase();
        if (rowStatus !== status.toUpperCase()) {
          return false;
        }
      }

      return true;
    }

    function visibleRows() {
      return rows.filter(function (row) {
        return !row.hidden;
      });
    }

    function selectedCount() {
      return rows.filter(function (row) {
        var checkbox = row.querySelector(".row-check");
        return checkbox && checkbox.checked;
      }).length;
    }

    function syncSelectAll() {
      if (!selectAll) {
        return;
      }

      var visible = visibleRows();
      var checks = visible
        .map(function (row) {
          return row.querySelector(".row-check");
        })
        .filter(Boolean);
      var checked = checks.filter(function (checkbox) {
        return checkbox.checked;
      }).length;

      selectAll.checked = checks.length > 0 && checked === checks.length;
      selectAll.indeterminate = checked > 0 && checked < checks.length;
      selectAll.disabled = checks.length === 0;
    }

    function syncBulk() {
      var count = selectedCount();
      if (bulkCount) {
        bulkCount.textContent = "SELECTED [ " + count + " ]";
      }
      if (bulkBar) {
        bulkBar.classList.toggle("is-empty", count === 0);
      }
      bulkActions.forEach(function (button) {
        button.disabled = count === 0;
      });
    }

    function render() {
      var filtered = rows.filter(matches);
      var totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
      if (page > totalPages) {
        page = totalPages;
      }

      var start = (page - 1) * pageSize;
      var pageRows = filtered.slice(start, start + pageSize);

      rows.forEach(function (row) {
        row.hidden = true;
      });
      pageRows.forEach(function (row) {
        row.hidden = false;
      });

      if (emptyRow) {
        emptyRow.hidden = filtered.length !== 0;
      }

      if (info) {
        info.textContent =
          filtered.length === 0
            ? "SHOWING 00 OF 00"
            : "SHOWING " +
              padNumber(start + 1) +
              "\u2013" +
              padNumber(start + pageRows.length) +
              " OF " +
              padNumber(filtered.length);
      }

      if (previous) {
        previous.disabled = page <= 1;
      }
      if (next) {
        next.disabled = page >= totalPages;
      }
      if (pageLabel) {
        pageLabel.textContent =
          "PAGE " + padNumber(page) + " / " + padNumber(totalPages);
      }

      syncSelectAll();
      syncBulk();
    }

    if (search) {
      search.addEventListener("input", function () {
        page = 1;
        render();
      });
    }

    selects.forEach(function (select) {
      select.addEventListener("change", function () {
        page = 1;
        render();
      });
    });

    statusButtons.forEach(function (button) {
      button.addEventListener("click", function () {
        status = button.getAttribute("data-filter-status") || "";
        statusButtons.forEach(function (candidate) {
          candidate.setAttribute(
            "aria-pressed",
            candidate === button ? "true" : "false"
          );
        });
        page = 1;
        render();
      });
    });

    if (filterForm) {
      filterForm.addEventListener("submit", function (event) {
        event.preventDefault();
        page = 1;
        render();
      });
    }

    if (applyButton) {
      applyButton.addEventListener("click", function () {
        page = 1;
        render();
        showToast("FILTERS APPLIED · " + padNumber(rows.filter(matches).length) + " MATCHES");
      });
    }

    if (resetButton) {
      resetButton.addEventListener("click", function () {
        if (search) {
          search.value = "";
        }
        selects.forEach(function (select) {
          select.value = "";
        });
        status = "";
        statusButtons.forEach(function (button, index) {
          button.setAttribute("aria-pressed", index === 0 ? "true" : "false");
        });
        page = 1;
        render();
      });
    }

    if (selectAll) {
      selectAll.addEventListener("change", function () {
        visibleRows().forEach(function (row) {
          var checkbox = row.querySelector(".row-check");
          if (checkbox) {
            checkbox.checked = selectAll.checked;
            row.classList.toggle("is-selected", checkbox.checked);
          }
        });
        syncSelectAll();
        syncBulk();
      });
    }

    rows.forEach(function (row) {
      var checkbox = row.querySelector(".row-check");
      if (checkbox) {
        row.classList.toggle("is-selected", checkbox.checked);
        checkbox.addEventListener("change", function () {
          row.classList.toggle("is-selected", checkbox.checked);
          syncSelectAll();
          syncBulk();
        });
      }
    });

    if (previous) {
      previous.addEventListener("click", function () {
        if (page > 1) {
          page -= 1;
          render();
        }
      });
    }

    if (next) {
      next.addEventListener("click", function () {
        page += 1;
        render();
      });
    }

    bulkActions.forEach(function (button) {
      button.addEventListener("click", function () {
        var count = selectedCount();
        if (count === 0) {
          return;
        }
        showToast(
          (button.getAttribute("data-bulk-action") || "ACTION") +
            " · " +
            count +
            " SELECTED · PROTOTYPE"
        );
      });
    });

    render();
  }

  /* -----------------------------------------------------------------------
     Boot
     ----------------------------------------------------------------------- */

  function init() {
    injectShell();
    initTheme();
    initSidebar();
    initDrawer();
    initGlobalActions();

    document.querySelectorAll("[data-table]").forEach(function (table) {
      initTable(table);
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
