import { queryOptions } from "@tanstack/react-query";

import { getCompanySettings } from "./api";

export function companySettingsQueryOptions() {
  return queryOptions({
    queryKey: ["company-settings"],
    queryFn: ({ signal }) => getCompanySettings(signal),
  });
}
