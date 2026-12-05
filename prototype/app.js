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

  var PICKER_DATA = {
    product: [
      { sku: "FG-001-01", name: "Industrial Bearing 6204", category: "Bearings", uom: "EA", wac: 4.82, onHand: 1240 },
      { sku: "RM-014-02", name: "Steel Rod 12mm", category: "Raw Material", uom: "M", wac: 8.15, onHand: 860 },
      { sku: "PK-003-01", name: "Shipping Carton 400×300", category: "Packaging", uom: "EA", wac: 0.74, onHand: 3200 },
      { sku: "FG-002-01", name: "Hydraulic Pump HP-40", category: "Hydraulics", uom: "EA", wac: 128.5, onHand: 64 },
      { sku: "RM-022-01", name: "Hydraulic Oil ISO 46", category: "Lubricants", uom: "L", wac: 3.2, onHand: 540 },
      { sku: "FG-003-01", name: "Conveyor Roller 50mm", category: "Conveyors", uom: "EA", wac: 12.95, onHand: 210 },
      { sku: "PK-004-01", name: "Pallet Wrap 500mm", category: "Packaging", uom: "ROLL", wac: 6.4, onHand: 180 },
      { sku: "RM-031-01", name: "Aluminium Sheet 2mm", category: "Raw Material", uom: "M2", wac: 18.75, onHand: 96 }
    ],
    supplier: [
      { code: "SUP-0007", name: "Northwind Components", terms: "Net 30", location: "LEEDS · GB" },
      { code: "SUP-0012", name: "Baltic Fasteners", terms: "Net 14", location: "RIGA · LV" },
      { code: "SUP-0021", name: "Meridian Packaging", terms: "Net 30", location: "SHEFFIELD · GB" },
      { code: "SUP-0034", name: "Vertex Hydraulics", terms: "COD", location: "COVENTRY · GB" }
    ]
  };

  var NAV = [
    {
      label: "Overview",
      items: [{ name: "Dashboard", href: "dashboard.html", key: "dashboard" }]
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
      items: [
        { name: "Journals" },
        { name: "Periods" },
        { name: "Reports", href: "reports.html", key: "reports", count: "4" }
      ]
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
      '<a class="brand" href="dashboard.html" aria-label="Warehouse 2 prototype home">' +
      '<span class="wordmark" aria-hidden="true">WAREHOUSE 2<span class="wordmark-cursor"></span></span>' +
      '<span class="brand-tagline">STOCK / PURCHASE / SALES / LEDGER</span>' +
      "</a>" +
      '<form class="global-search" action="products.html" method="get" role="search">' +
      '<label class="sr-only" for="global-search">Search products</label>' +
      '<span class="search-lead" aria-hidden="true">===&gt;</span>' +
      '<input class="input" id="global-search" name="q" type="search" placeholder="SEARCH PRODUCTS / SKU" autocomplete="off">' +
      "</form>" +
      '<div class="topbar-actions">' +
      '<a class="btn btn-sm" href="purchase-order-edit.html">[ NEW PO ]</a>' +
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
     Entered order editor & record picker
     ----------------------------------------------------------------------- */

  function formatMoney(pence) {
    var sign = pence < 0 ? "-" : "";
    var text = (Math.abs(pence) / 100)
      .toFixed(2)
      .replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return sign + "\u00a3" + text;
  }

  function formatNumber(value) {
    var rounded = Math.round((value + 0) * 100) / 100;
    if (!isFinite(rounded)) {
      rounded = 0;
    }
    var parts = String(rounded).split(".");
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return parts.join(".");
  }

  function setCellValidation(input, message) {
    var cell = input.closest("td");
    if (!cell) {
      return false;
    }

    var error = cell.querySelector(".cell-error");
    if (message) {
      cell.classList.add("is-invalid");
      input.setAttribute("aria-invalid", "true");
      if (!error) {
        error = document.createElement("p");
        error.className = "cell-error";
        cell.appendChild(error);
      }
      error.textContent = "[!] " + message;
      return true;
    }

    cell.classList.remove("is-invalid");
    input.removeAttribute("aria-invalid");
    if (error) {
      error.remove();
    }
    return false;
  }

  function setCheck(name, tone, value) {
    var row = document.querySelector('[data-check="' + name + '"]');
    if (!row) {
      return;
    }

    row.classList.remove("check-ok", "check-warn", "check-idle");
    row.classList.add("check-" + tone);

    var valueElement = row.querySelector("[data-check-value]");
    if (valueElement) {
      valueElement.textContent = value;
    }
  }

  function setDraftUnsaved(dirty) {
    var marker = document.querySelector("[data-unsaved]");
    if (!marker) {
      return;
    }
    marker.hidden = !dirty;
  }

  function rowHasValues(row) {
    var skuButton = row.querySelector(".line-sku");
    var sku = skuButton
      ? skuButton.textContent.replace(/[\[\]]/g, "").trim()
      : "";
    if (sku && sku !== "...") {
      return true;
    }

    var description = row.querySelector("[data-line-desc]");
    if (description && description.textContent.trim()) {
      return true;
    }

    var quantity = row.querySelector("[data-line-qty]");
    if (quantity && quantity.value.trim() !== "") {
      return true;
    }

    var cost = row.querySelector("[data-line-cost]");
    if (cost && cost.value.trim() !== "") {
      return true;
    }

    var discount = row.querySelector("[data-line-disc]");
    if (discount && discount.value.trim() !== "") {
      if (parseFloat(discount.value) !== 0) {
        return true;
      }
    }

    return false;
  }

  function refreshDraftEditor() {
    var table = document.querySelector("[data-edit-lines]");
    if (!table) {
      return;
    }

    var rows = Array.prototype.slice.call(
      table.querySelectorAll("tbody tr")
    );
    var subtotal = 0;
    var units = 0;
    var errorCount = 0;
    var blankLine = false;

    rows.forEach(function (row) {
      var skuButton = row.querySelector(".line-sku");
      var sku = skuButton
        ? skuButton.textContent.replace(/[\[\]]/g, "").trim()
        : "";

      if (!sku || sku === "...") {
        row.setAttribute("data-blank-line", "");
        blankLine = true;
      } else {
        row.removeAttribute("data-blank-line");
      }
    });

    rows.forEach(function (row) {
      var quantityInput = row.querySelector("[data-line-qty]");
      var costInput = row.querySelector("[data-line-cost]");
      var discountInput = row.querySelector("[data-line-disc]");
      var totalCell = row.querySelector("[data-line-total]");

      if (!quantityInput || !costInput || !discountInput) {
        return;
      }

      var quantity = parseFloat(quantityInput.value);
      var cost = parseFloat(costInput.value);
      var discount = parseFloat(discountInput.value);

      var quantityValid = !isNaN(quantity) && quantity > 0;
      var costValid = !isNaN(cost) && cost >= 0;
      var discountValid = !isNaN(discount) && discount >= 0 && discount <= 100;

      var rowErrors = 0;
      if (setCellValidation(quantityInput, quantityValid ? "" : "QTY MUST BE > 0")) {
        rowErrors += 1;
      }
      if (setCellValidation(costInput, costValid ? "" : "UNIT COST MUST BE >= 0")) {
        rowErrors += 1;
      }
      if (setCellValidation(discountInput, discountValid ? "" : "DISC MUST BE 0-100")) {
        rowErrors += 1;
      }

      errorCount += rowErrors;
      row.classList.toggle("is-invalid", rowErrors > 0);

      var safeQuantity = quantityValid ? quantity : 0;
      var safeCost = costValid ? cost : 0;
      var safeDiscount = discountValid ? discount : 0;
      var linePence = Math.round(
        (safeQuantity * Math.round(safeCost * 100) * (100 - safeDiscount)) / 100
      );

      if (totalCell) {
        totalCell.textContent = formatMoney(linePence);
      }

      subtotal += linePence;
      units += safeQuantity;
    });

    var vat = Math.round(subtotal * 0.2);
    var total = subtotal + vat;
    var lineCount = rows.length;

    Array.prototype.forEach.call(
      document.querySelectorAll("[data-line-count]"),
      function (element) {
        element.textContent = padNumber(lineCount);
      }
    );

    Array.prototype.forEach.call(
      document.querySelectorAll("[data-unit-count]"),
      function (element) {
        element.textContent = formatNumber(units);
      }
    );

    Array.prototype.forEach.call(
      document.querySelectorAll("[data-subtotal]"),
      function (element) {
        element.textContent = formatMoney(subtotal);
      }
    );

    Array.prototype.forEach.call(
      document.querySelectorAll("[data-vat]"),
      function (element) {
        element.textContent = formatMoney(vat);
      }
    );

    Array.prototype.forEach.call(
      document.querySelectorAll("[data-grand-total]"),
      function (element) {
        element.textContent = formatMoney(total);
      }
    );

    var lineMeta = document.querySelector("[data-line-meta]");
    if (lineMeta) {
      lineMeta.textContent =
        padNumber(lineCount) + " LINES \u00b7 " + formatNumber(units) + " UNITS";
    }

    var supplierInput = document.getElementById("po-supplier");
    var supplierSet = !!(supplierInput && supplierInput.value.trim());

    setCheck(
      "supplier",
      supplierSet ? "ok" : "warn",
      supplierSet ? "[ SET ]" : "[ MISSING ]"
    );
    setCheck(
      "lines",
      lineCount > 0 ? "idle" : "warn",
      "[ " + lineCount + " ]"
    );
    setCheck(
      "quantities",
      errorCount > 0 ? "warn" : "ok",
      errorCount > 0
        ? "[ " + errorCount + " ERROR" + (errorCount === 1 ? "" : "S") + " ]"
        : "[ OK ]"
    );

    var checkNote = document.querySelector("[data-check-note]");
    if (checkNote) {
      checkNote.textContent =
        errorCount === 0 && supplierSet
          ? "ALL CHECKS PASS \u00b7 READY TO CONFIRM"
          : "CONFIRM BLOCKED WHILE ERRORS EXIST";
    }

    var addButton = document.querySelector("[data-add-line]");
    if (addButton) {
      addButton.disabled = blankLine;
    }

    var submitButton = document.querySelector("[data-submit-po]");
    if (submitButton) {
      submitButton.disabled = errorCount > 0 || !supplierSet;
    }
  }

  function initDraftEditor() {
    var table = document.querySelector("[data-edit-lines]");
    if (!table) {
      return;
    }

    var body = table.querySelector("tbody");
    var template = document.getElementById("line-row-template");
    var addButton = document.querySelector("[data-add-line]");
    var saveButton = document.querySelector("[data-save-draft]");
    var submitButton = document.querySelector("[data-submit-po]");
    var headerForm = document.querySelector("[data-doc-form]");

    table.addEventListener("input", function () {
      setDraftUnsaved(true);
      refreshDraftEditor();
    });
    table.addEventListener("change", function () {
      setDraftUnsaved(true);
      refreshDraftEditor();
    });

    table.addEventListener("keydown", function (event) {
      if (event.key !== "Enter") {
        return;
      }

      var input = event.target;
      var field = "";

      if (input.hasAttribute("data-line-qty")) {
        field = "data-line-qty";
      } else if (input.hasAttribute("data-line-cost")) {
        field = "data-line-cost";
      } else if (input.hasAttribute("data-line-disc")) {
        field = "data-line-disc";
      }

      if (!field) {
        return;
      }

      event.preventDefault();

      var row = input.closest("tr");
      var nextRow = row ? row.nextElementSibling : null;
      if (!nextRow) {
        return;
      }

      var nextInput = nextRow.querySelector("[" + field + "]");
      if (nextInput) {
        nextInput.focus();
      }
    });

    table.addEventListener("click", function (event) {
      var removeButton = event.target.closest("[data-remove-line]");
      if (!removeButton) {
        return;
      }

      var row = removeButton.closest("tr");
      if (!row) {
        return;
      }

      var skuButton = row.querySelector(".line-sku");
      var sku = skuButton
        ? skuButton.textContent.replace(/[\[\]]/g, "").trim()
        : "";

      if (rowHasValues(row)) {
        var label = sku && sku !== "..." ? " " + sku : "";
        if (!window.confirm("REMOVE LINE" + label + "?")) {
          return;
        }
      }

      row.remove();
      setDraftUnsaved(true);
      refreshDraftEditor();
    });

    if (addButton && template && body) {
      addButton.addEventListener("click", function () {
        var fragment = template.content.cloneNode(true);
        var newRow = fragment.querySelector("tr");
        body.appendChild(fragment);
        setDraftUnsaved(true);
        refreshDraftEditor();
        if (newRow) {
          var skuButton = newRow.querySelector(".line-sku");
          if (skuButton) {
            skuButton.focus();
          }
        }
      });
    }

    if (saveButton) {
      saveButton.addEventListener("click", function () {
        setDraftUnsaved(false);
        showToast("SAVED \u00b7 PO-20261206-001 \u00b7 LOCAL ONLY");
      });
    }

    if (submitButton) {
      submitButton.addEventListener("click", function () {
        if (submitButton.disabled) {
          return;
        }
        setDraftUnsaved(false);
        showToast("CONFIRMED \u00b7 PO-20261206-001 \u00b7 SENT TO SUPPLIER \u00b7 LOCAL ONLY");
      });
    }

    if (headerForm) {
      headerForm.addEventListener("input", function () {
        setDraftUnsaved(true);
        refreshDraftEditor();
      });
      headerForm.addEventListener("change", function () {
        setDraftUnsaved(true);
        refreshDraftEditor();
      });
    }

    refreshDraftEditor();
  }

  function initRecordPicker() {
    var dialog = document.getElementById("record-picker");
    if (!dialog) {
      return;
    }

    var title = dialog.querySelector("[data-picker-title]");
    var count = dialog.querySelector("[data-picker-count]");
    var searchForm = dialog.querySelector("[data-picker-search]");
    var searchInput = dialog.querySelector("#picker-filter");
    var table = dialog.querySelector("[data-picker-table]");
    var body = dialog.querySelector("[data-picker-rows]");
    var closeButton = dialog.querySelector("[data-picker-close]");
    var mode = "product";
    var filtered = [];
    var activeIndex = -1;
    var trigger = null;

    function documentSkuSet() {
      var skus = {};
      var buttons = document.querySelectorAll("[data-edit-lines] .line-sku");
      Array.prototype.forEach.call(buttons, function (button) {
        var sku = button.textContent.replace(/[\[\]]/g, "").trim();
        if (sku && sku !== "...") {
          skus[sku] = true;
        }
      });
      return skus;
    }

    function setActive(index) {
      var rows = Array.prototype.slice.call(
        body.querySelectorAll("[data-picker-row]")
      );
      if (!rows.length) {
        activeIndex = -1;
        return;
      }

      if (index < 0) {
        index = 0;
      }
      if (index >= rows.length) {
        index = rows.length - 1;
      }
      activeIndex = index;

      rows.forEach(function (row, rowIndex) {
        var selected = rowIndex === index;
        row.classList.toggle("is-selected", selected);
        row.setAttribute("aria-selected", selected ? "true" : "false");
      });

      if (rows[index] && rows[index].scrollIntoView) {
        rows[index].scrollIntoView({ block: "nearest" });
      }
    }

    function renderRows() {
      var query = searchInput ? searchInput.value.trim().toLowerCase() : "";
      var data = PICKER_DATA[mode] || [];

      filtered = data.filter(function (item) {
        if (!query) {
          return true;
        }

        var haystack =
          mode === "product"
            ? [item.sku, item.name, item.category, item.uom].join(" ")
            : [item.code, item.name, item.terms, item.location].join(" ");
        return haystack.toLowerCase().indexOf(query) !== -1;
      });

      if (count) {
        count.textContent = "[ " + filtered.length + " ]";
      }

      if (!filtered.length) {
        body.innerHTML =
          '<tr class="picker-empty"><td colspan="' +
          (mode === "product" ? 6 : 4) +
          '">NO MATCHES \u00b7 ADJUST THE SEARCH</td></tr>';
        activeIndex = -1;
        return;
      }

      var added = mode === "product" ? documentSkuSet() : {};

      body.innerHTML = filtered
        .map(function (item, index) {
          if (mode === "product") {
            var marker = added[item.sku]
              ? ' <span class="picker-added">[ ADDED ]</span>'
              : "";
            return (
              '<tr data-picker-row data-index="' +
              index +
              '" aria-selected="false">' +
              '<td class="col-p"><span class="sku">' +
              item.sku +
              "</span>" +
              marker +
              "</td>" +
              '<td class="col-p">' +
              item.name +
              "</td>" +
              '<td class="col-p picker-secondary">' +
              item.category +
              "</td>" +
              '<td class="col-p picker-secondary">' +
              item.uom +
              "</td>" +
              '<td class="col-p num picker-secondary">' +
              formatMoney(Math.round(item.wac * 100)) +
              "</td>" +
              '<td class="col-p num">' +
              formatNumber(item.onHand) +
              "</td>" +
              "</tr>"
            );
          }

          return (
            '<tr data-picker-row data-index="' +
            index +
            '" aria-selected="false">' +
            '<td class="col-s"><span class="sku">' +
            item.code +
            "</span></td>" +
            '<td class="col-s">' +
            item.name +
            "</td>" +
            '<td class="col-s picker-secondary">' +
            item.terms +
            "</td>" +
            '<td class="col-s">' +
            item.location +
            "</td>" +
            "</tr>"
          );
        })
        .join("");

      setActive(0);
    }

    function moveActive(delta) {
      if (!filtered.length) {
        return;
      }

      var next = activeIndex + delta;
      if (next < 0) {
        next = filtered.length - 1;
      }
      if (next >= filtered.length) {
        next = 0;
      }
      setActive(next);
    }

    function choose(index) {
      var item = filtered[index];
      if (!item) {
        return;
      }

      if (mode === "product") {
        var row = trigger ? trigger.closest("tr") : null;
        if (row) {
          row.removeAttribute("data-blank-line");
          var skuButton = row.querySelector(".line-sku");
          var description = row.querySelector("[data-line-desc]");
          var uom = row.querySelector("[data-line-uom]");
          var costInput = row.querySelector("[data-line-cost]");
          var quantityInput = row.querySelector("[data-line-qty]");

          if (skuButton) {
            skuButton.textContent = "[ " + item.sku + " ]";
          }
          if (description) {
            description.textContent = item.name;
          }
          if (uom) {
            uom.textContent = item.uom;
          }
          if (costInput) {
            costInput.value = item.wac.toFixed(2);
          }
          if (quantityInput) {
            quantityInput.setAttribute("aria-label", "Quantity for " + item.sku);
          }
          if (costInput) {
            costInput.setAttribute("aria-label", "Unit cost for " + item.sku);
          }
        }
      } else {
        var target = null;
        var targetId = trigger ? trigger.getAttribute("data-target") : "";
        if (targetId) {
          target = document.getElementById(targetId);
        }
        if (!target) {
          target = document.getElementById("po-supplier");
        }
        if (target) {
          target.value = item.name;
        }
      }

      setDraftUnsaved(true);
      dialog.close();
      refreshDraftEditor();
    }

    function openPicker(opener) {
      mode = opener.getAttribute("data-pick") === "supplier" ? "supplier" : "product";
      trigger = opener;

      if (table) {
        table.classList.toggle("is-products", mode === "product");
        table.classList.toggle("is-suppliers", mode === "supplier");
      }

      if (title) {
        title.textContent = mode === "product" ? "SELECT PRODUCT" : "SELECT SUPPLIER";
      }

      if (searchInput) {
        searchInput.value = "";
        searchInput.placeholder =
          mode === "product"
            ? "TYPE TO FILTER PRODUCTS..."
            : "TYPE TO FILTER SUPPLIERS...";
      }

      renderRows();

      if (!dialog.open) {
        dialog.showModal();
      }
      if (searchInput) {
        searchInput.focus();
      }
    }

    document.addEventListener("click", function (event) {
      var opener = event.target.closest("[data-pick]");
      if (!opener) {
        return;
      }
      event.preventDefault();
      openPicker(opener);
    });

    if (searchForm) {
      searchForm.addEventListener("submit", function (event) {
        event.preventDefault();
      });
    }

    if (searchInput) {
      searchInput.addEventListener("input", renderRows);
      searchInput.addEventListener("keydown", function (event) {
        if (event.key === "ArrowDown") {
          event.preventDefault();
          moveActive(1);
          return;
        }
        if (event.key === "ArrowUp") {
          event.preventDefault();
          moveActive(-1);
          return;
        }
        if (event.key === "Enter") {
          event.preventDefault();
          choose(activeIndex);
          return;
        }
        if (event.key === "Escape") {
          event.preventDefault();
          dialog.close();
        }
      });
    }

    if (body) {
      function activateRow(event) {
        var row = event.target.closest("[data-picker-row]");
        if (!row) {
          return;
        }
        var index = parseInt(row.getAttribute("data-index"), 10);
        if (isNaN(index)) {
          return;
        }
        setActive(index);
        choose(index);
      }

      body.addEventListener("click", activateRow);
      body.addEventListener("dblclick", activateRow);
    }

    if (closeButton) {
      closeButton.addEventListener("click", function () {
        dialog.close();
      });
    }

    dialog.addEventListener("cancel", function (event) {
      event.preventDefault();
      dialog.close();
    });

    dialog.addEventListener("close", function () {
      var opener = trigger;
      trigger = null;
      if (opener && typeof opener.focus === "function" && document.body.contains(opener)) {
        opener.focus();
      }
    });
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
    initDraftEditor();
    initRecordPicker();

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
