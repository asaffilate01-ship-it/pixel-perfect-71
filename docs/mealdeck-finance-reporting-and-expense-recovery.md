# Kitchen financials and expense recovery — 29 November 2026

This release improves the Financials page in Operations. It adds a scoped read-only
report and an idempotent workflow for manual operating expenses. It does not
calculate bank settlement, VAT, actual stock consumption, payroll accruals,
marketplace payouts or realised profit. No provider request or production database
change is performed by merging this source.

## What the report means

The report uses **Europe/London business dates**, including daylight saving.
Date inputs represent complete UK calendar days; the database converts them to
half-open timestamp bounds. The selected period is at most 94 days, inclusive.
The default Operations date controls also use the UK date.

| Figure                                | Basis                                                                                                                                                                                                                                 |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Recorded paid orders and gross        | Direct MealDeck orders with a saved `paid_at` inside the period. Gross is their original order total, including orders subsequently refunded or held. This is not a fresh provider or bank reconciliation.                            |
| Recorded refunds                      | Local MealDeck refund allocations recorded as settled inside the period, based on their record timestamp. Their original purchase may belong to a different period. The legacy Hive compatibility name is removed from the interface. |
| Pending order value                   | Unpaid `payment_pending` orders created inside the period, split into unresolved, checkout deadline passed and saved payment holds. These values are not sales or receivables.                                                        |
| Recorded paid orders requiring review | Paid-cohort orders with a saved Stripe void/refund flag or shared-payment hold. Their original gross remains included above.                                                                                                          |
| Operating expenses                    | Manually recorded expenses by their entered occurrence date. The headline total and category totals include the whole period.                                                                                                         |

Only GBP direct MealDeck orders are covered. A foreign-currency order in the
requested date cohort blocks the report for review rather than being converted
or silently added to pounds. Marketplace orders/payouts have their own source
ledgers and are not combined with direct customer payments.

A checkout deadline comes from the saved server payment ledger. It is not proof
that the provider cancelled a payment, and it does not release, replace or erase
the original payment attempt. Shared-payment deadlines alone are not classified
as cancellation. Existing payment recovery and verified kitchen-release rules
remain unchanged.

The report returns at most the latest 500 expense rows, with an explicit total
count and truncation flag. Category totals and the headline total include every
matching expense. The interface displays this distinction and asks staff to
narrow the date range when older records are omitted. It does not claim that a
truncated table is an accounting export.

The versioned response binds the tenant, location, exact period, GBP currency,
timezone and server timestamp. The browser validates safe integer amounts,
pending partitions, daily totals, expense/category coverage and response scope
before displaying it. Malformed or mismatched data never falls back to the old
report. A specifically missing RPC can show the validated legacy report with a
visible setup notice; legacy timezone/list completeness remain unverified and
new expense entry stays disabled until the new operation is installed.

## Recording and recovering an expense

Staff need current `finance.read` and `finance.manage` for the selected kitchen.
New entries accept dates from 1 January 2000 through 31 days after today's UK
date. The form validates this window before creating a saved request; recovery
retains the original request details without applying a moving browser date limit.
Before sending a new expense, the browser saves the exact date, category, amount,
note and request UUID in session storage scoped to the staff actor and kitchen.
Storage failure prevents sending. The saved details cannot be edited or replaced
while that request is unresolved.

The new expense RPC takes a database transaction lock on the actor/kitchen/request
identity. The first call writes one expense, one immutable request association
and one audit entry atomically. Repeating the same request and details returns
the original expense. Changed details are refused. Current identity, kitchen,
permissions and enrolled MFA are checked again after waiting for the lock.
The authorization helper is volatile so that this second check reads current
permissions after another transaction has committed a revocation.

A lost response leaves **Saved expense awaiting confirmation** visible. Reloading
the tab only checks the saved request; it never resends it automatically. Staff
can check again or explicitly retry the same expense. A confirmation is accepted
only when its identity and every saved detail match.

**Close unused request** shares the same database lock. If the expense was already
recorded, the original result is returned. If closure wins first, a retained
tombstone prevents a delayed save from creating the expense afterwards. A plain
“not recorded” status is not permission to discard an in-flight request. Closure
does not cancel, refund or delete a recorded expense.

Confirmed results clear the matching saved request. Session storage survives
refresh in that browser tab, but is not a cross-device backup. Staff are told to
keep the tab open until an uncertain result is resolved. The request ledger and
audit remain in the database. Losing browser storage does not delete a recorded
expense; staff must inspect recorded expenses before entering an uncertain item
again. Corrections of already recorded expenses remain a separate reviewed
accounting workflow; this release does not silently edit or reverse records.

## Installation and authorization

Apply `deploy/mealdeck/operations/20261129_finance_reporting_and_expense_recovery.sql`
only as the database owner after independently verifying the dedicated MealDeck
installation. It requires the existing independent profile, direct Stripe
checkout, shared/Terminal payments, local refund ledger, operations expenses,
staff permissions and Supabase Auth MFA-factor table. Never install it on Dishbee
or Café 1. The installation is additive, transactional and repeatable.

| RPC                                   | Purpose                                                                                                                                 |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `mealdeck_ops_finance_report`         | Current scoped `finance.read`; returns aggregate figures and bounded expense rows. It is a stable read-only function.                   |
| `mealdeck_ops_record_expense_v2`      | Current scoped `finance.read` + `finance.manage`; saves or recovers the exact original request.                                         |
| `mealdeck_ops_expense_request_status` | Current scoped `finance.read` + `finance.manage`; reads the original result or explicitly closes an unused request under the same lock. |

The RPCs accept no actor ID. Identity comes from the authenticated session and is
checked against the current confirmed, nonanonymous, nondeleted, unbanned Auth
account. Verified enrolled MFA requires AAL2. The database independently checks
the independent installation, GBP tenant and active selected kitchen. Anonymous
and service API roles have no execute grant. The request table has RLS enabled
and no direct API-role privileges; private helper functions have no API grants.
Security-definer functions retain an empty search path and fully qualified
relations. No customer contacts or provider credentials are returned.

Existing finance, expense and payment functions are preserved for compatibility;
the updated Financials UI uses the new writer exclusively. Original expense,
order, payment and refund rows are never rewritten by installation. Keep request
and tombstone records during rollback: deleting them would remove retry evidence.

## Verification

- `bun test tests/mealdeck-finance-report.test.ts` checks report scope and numeric
  integrity, UK dates, explicit truncation, unavailable-versus-malformed fallback,
  immutable recovery storage and strict original-result binding.
- `node tests/postgres/finance-reporting-behavior.mjs` installs the real independent
  schema and payment extensions in a disposable embedded PostgreSQL database.
  It checks installation guards and ACLs, GMT/BST and both DST boundaries, session
  timezone independence, separate refund periods, foreign-currency refusal,
  pending partitions, idempotent expense replay, changed-detail rejection,
  closure tombstones, more than 500 expenses, current permissions and MFA, invalid
  inputs, preserved original records and unchanged historical payment functions.
- The same SQL suite with `--native` uses the existing empty-localhost database
  guard and adds independent-session simultaneous save/retry and close/save races.
  It also revokes staff access while a save waits on its request lock and checks
  that the post-lock authority check refuses the write.
  Embedded execution does not claim native concurrency evidence.

Successful source tests do not establish production installation or live staff
acceptance. Root release verification records the exact build/CI/merge evidence
separately. No production expense, payment, refund or supplier transaction is
created by the tests.

Current Supabase guidance reviewed for this implementation:
[database functions](https://supabase.com/docs/guides/database/functions),
[row-level security](https://supabase.com/docs/guides/database/postgres/row-level-security)
and the [changelog](https://supabase.com/changelog).
