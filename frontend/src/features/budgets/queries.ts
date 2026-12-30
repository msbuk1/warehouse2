import { keepPreviousData, queryOptions } from "@tanstack/react-query";

import { getBudget, listBudgets, listEveryDimensionValue, type BudgetListParams } from "./api";

export const budgetKeys = {
  all: ["budgets"] as const,
  lists: ["budgets", "list"] as const,
  detail: (budgetId: string) => ["budgets", "detail", budgetId] as const,
};

export function budgetsQueryOptions(params: BudgetListParams) {
  return queryOptions({
    queryKey: [...budgetKeys.lists, params],
    queryFn: ({ signal }) => listBudgets(params, signal),
    placeholderData: keepPreviousData,
  });
}

export function budgetQueryOptions(budgetId: string) {
  return queryOptions({
    queryKey: budgetKeys.detail(budgetId),
    queryFn: ({ signal }) => getBudget(budgetId, signal),
  });
}

export function everyDimensionValueQueryOptions(dimensionId: string) {
  return queryOptions({
    queryKey: ["budgets", "dimension-values", dimensionId],
    queryFn: ({ signal }) => listEveryDimensionValue(dimensionId, signal),
  });
}
