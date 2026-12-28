import { expect, test } from "@playwright/test";

import {
  fiscalYearLabel,
  formatPeriod,
  type FiscalYearSpan,
} from "../src/features/ledger/format";

const SPANNING_YEAR: FiscalYearSpan = {
  start_date: "2026-04-01",
  end_date: "2027-03-31",
};

test("formatPeriod shows the issue 45 example 2026/27-01", () => {
  expect(formatPeriod(SPANNING_YEAR, 1)).toBe("2026/27-01");
});

test("formatPeriod pads a single-digit period number to two digits", () => {
  expect(formatPeriod(SPANNING_YEAR, 1)).toBe("2026/27-01");
  expect(formatPeriod(SPANNING_YEAR, 9)).toBe("2026/27-09");
  expect(formatPeriod(SPANNING_YEAR, 12)).toBe("2026/27-12");
});

test("fiscalYearLabel spans the century with a two-digit end year", () => {
  const centuryYear: FiscalYearSpan = {
    start_date: "1999-04-06",
    end_date: "2000-04-05",
  };
  expect(fiscalYearLabel(centuryYear)).toBe("1999/00");
  expect(formatPeriod(centuryYear, 3)).toBe("1999/00-03");
});

test("fiscalYearLabel shows only the start year inside one calendar year", () => {
  const calendarYear: FiscalYearSpan = {
    start_date: "2026-01-01",
    end_date: "2026-12-31",
  };
  expect(fiscalYearLabel(calendarYear)).toBe("2026");
  expect(formatPeriod(calendarYear, 1)).toBe("2026-01");
});
