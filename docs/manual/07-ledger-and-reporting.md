# The ledger and reporting

This chapter explains how to plan your income and costs, and how to compare the
plan with what has been posted to the ledger.

## Budgets

A budget is your plan for income and costs over one fiscal year. It holds an
amount for each account in each of the 12 accounting periods, and you can
split an account further by dimension, such as department or project.

A budget is only a plan. It never posts to the ledger, and it never changes an
account balance or the trial balance.

A fiscal year can have several versions of its budget. Each version is one of
these:

- **Draft** — still being worked on. You can change it.
- **Active** — the budget in use for that year. It can no longer be changed.
- **Archived** — kept for reference. It can no longer be changed or activated.

### What you can do

**Start a budget.** Go to **Finance > Budgets** and choose **New budget**. Pick
the fiscal year and give the budget a name. It opens as an empty draft.

**Enter amounts.** Choose **Add account** for each account you want to plan,
then type the amounts across the periods. Enter both income and costs as
positive amounts. The totals for income, costs and profit update as you type.
Choose **Save** when you are done.

You can also paste a block of cells from a spreadsheet. Add the accounts first.
Cells that do not fit are left out, and you are told how many.

**Fill a row.** Choose **Fill** beside an account to:

- **Spread evenly** — divide an amount for the year across the 12 periods.
- **Spread by %** — divide it by a percentage for each period, for seasonal
  trade. The percentages must total 100%.
- **Repeat** — put the same amount in the periods you choose.

Filling saves the budget, including any other changes you have not saved yet.

**Import from a file.** In a draft, choose **Import**. You can download the
budget from there, edit it in a spreadsheet and import it again. If the budget
is empty, the download lists every account you can use, ready to fill in.

The file is a CSV file with one amount on each line:

| Column | What to enter |
| --- | --- |
| `account_code` | The account's code |
| `period` | 1 to 12, where 1 is the first period of the fiscal year |
| `dimension` | Optional, for example `DEPT=OPS;PROJ=X1` |
| `amount` | The amount, or blank to clear it |

The file is checked before anything is saved, and you see how many amounts
would change. If any line has an error, nothing is imported. The errors are
listed by row so you can correct the file and try again.

**Activate a budget.** When a draft is ready, choose **Activate**. It becomes
the budget for its year, and the budget that was active before is archived.

**Change an active budget.** Choose **Copy** to make a new draft, change the
draft, then activate it.

**Plan next year from this year.** Choose **Copy** and pick the new fiscal
year. You can change every amount by a percentage as you copy, for example 3
for 3% more or -5 for 5% less.

### Rules to know

- Each fiscal year has at most one active budget.
- A budget needs at least one amount before you can activate it. There is no
  separate approval step.
- You can budget income and expense accounts only. Heading accounts and control
  accounts cannot be budgeted.
- An account can appear only once with the same dimension values.
- Blank means not budgeted. Zero means you plan to have nothing.
- When an amount does not divide exactly, the last period takes the difference,
  so the total is always the amount you entered. With **Spread by %**, the last
  period that has a percentage takes it.
- A budget cannot be deleted. Archive a draft you no longer need.
- Viewing, editing and activating budgets are separate permissions, so you may
  be able to see a budget but not change it.

<!-- rules: R2R-76, R2R-77, R2R-78, R2R-80, X-29 -->

## Budget vs actual

This report compares what you planned with what has been posted to the ledger.
It lists each income and expense account in the same layout as the profit and
loss report.

### What you can do

**Run the report.** Go to **Reports > Budget vs actual**, or choose **Compare
with actuals** in an open budget. From the reports menu, it starts with the
current period and the active budget. From a budget, it starts with that
version and the whole fiscal year. You can then choose another fiscal year,
budget version or range of periods.

**Switch to the year to date.** **Year to date** covers the first period of the
fiscal year up to the last period you chose.

**Look at part of the business.** Filter or group the report by a dimension,
such as department. You can also print the report or export it to a CSV file.

### How to read it

| Column | Meaning |
| --- | --- |
| Budget | What you planned. A dash means nothing was budgeted. |
| Actual | What has been posted |
| Variance | Actual minus budget |
| Variance % | The variance as a percentage of the budget |
| Outcome | Whether the variance is favourable or adverse |

For example, if you budgeted £10,000 of sales and made £11,000, the variance is
£1,000, or 10%, and it is favourable. If you budgeted £2,000 for rent and spent
£2,200, the variance is £200, also 10%, but it is adverse.

### Rules to know

- Income or profit above budget is favourable. Costs above budget are adverse.
- The actual figures match the profit and loss report for the same periods and
  dimension filter.
- The report covers whole accounting periods. It cannot start or end part-way
  through one.
- An account with postings but no budget still appears, so unplanned costs are
  not hidden.
- There is no percentage where the budget is blank or zero.
- If the year has no active budget, the report asks you to choose a version.
- You need permission to view both financial reports and budgets.

<!-- rules: R2R-79, R2R-80 -->
