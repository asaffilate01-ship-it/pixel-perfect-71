# Operations, menu and financials review — 29 November 2026

## Delivered scope

This phase extends the existing MealDeck application and its independent database
profile. It addresses three operational gaps found while reviewing the backend,
staff workflows, menu management, ingredient/recipe information and financials.
It follows the saved marketplace-history and own-driver recovery work in PR #326.

| Area                      | Problem addressed                                                                                                                                                | Result                                                                                                                                                                                                                                                                                          |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Menu master edits         | A client reread could still be followed by an overlapping staff edit before the update reached the database.                                                     | Individual product saves and bulk deactivation now send the reviewed name, description, canonical price and active state. The database locks, rechecks current authority, compares the exact saved values, updates and audits atomically.                                                       |
| Ingredients and allergens | Legacy ingredient/allergen fields were not a reviewed customer declaration, and there was no publication/withdrawal workflow bound to current recipe evidence.   | Staff can save a draft or explicitly review base-dish ingredients, portions, Contains/May contain groups and cross-contact information. Public projection excludes private supplier evidence and automatically stops publishing a declaration when its product/recipe/ingredient basis changes. |
| Financial reporting       | Existing period/list semantics did not establish UK business-day boundaries or completeness, and failed expense acknowledgements could prompt duplicate entries. | A versioned scoped report uses Europe/London dates and separates recorded paid, refund, pending and held values. Expense requests retain their exact identity through retries, reloads and explicit closure, with one database transaction and audit.                                           |
| Operator guidance         | Activation could be understood as public catalogue publication, and raw totals could be interpreted as accounting evidence.                                      | Internal catalogue drafts, reviewed storefront mappings, food-review status, expense recovery and financial evidence limits are visible in the actual screens.                                                                                                                                  |

The work does not seed food claims, change historical prices or purchased
choices, rewrite payment evidence, release unpaid orders to KDS, contact a
marketplace/courier, or record live expenses. Synthetic fixtures describe no
real menu product.

## Implementation and installation references

- [Atomic menu master edits](mealdeck-menu-master-edit-guard.md)
- [Product ingredients and allergen review](mealdeck-product-food-information.md)
- [Kitchen financials and expense recovery](mealdeck-finance-reporting-and-expense-recovery.md)
- [Independent backend profile](mealdeck-independent-backend-phase47.md)

The three additive operations are:

1. `deploy/mealdeck/operations/20261129_menu_master_edit_guard.sql`
2. `deploy/mealdeck/operations/20261129_product_food_information.sql`
3. `deploy/mealdeck/operations/20261129_finance_reporting_and_expense_recovery.sql`

Apply them only as the owner of the independently verified MealDeck database,
after their existing dependencies. Each operation is transactional and repeatable,
refuses the Dishbee schema, restricts public execution and notifies PostgREST to
reload the new RPC schema. They preserve existing data and historical migrations.
Install the guarded menu operation before rolling out its new writer. With a
missing operation, the interface retains the draft and refuses an unchecked
save. Missing food/finance extensions show explicit unconfirmed/setup states;
only the defined missing-function response permits the read-only compatibility
fallback.

Source merge, SQL installation, website deployment and live acceptance are
separate outcomes. During this review, the connected database account exposed
only the unrelated Dishbee project. No SQL from this release was applied there
or to any live MealDeck database.

After installation on the correct project, acceptance should use a permitted
staff account and a designated test product: verify read/scope denial, a reviewed
edit conflict, food draft/review/withdrawal/public readback, London-date report
totals and recovery of the same designated expense request. Inspect the audit
and immutable request association. A real food declaration still requires the
operator's current supplier, recipe and preparation evidence. The fixture data
must never be copied into a production declaration.

## Verification gates

The implementation includes application regression tests, strict transport
schemas, actual SQL execution in disposable databases, native two-session race
tests and isolated browser checks using the real components.

- The focused application suite covers exact product snapshots, bulk baseline
  preservation, food draft/review states and public sanitization, financial
  arithmetic/scope/period validation and expense storage/result verification.
- The three SQL suites exercise the actual independent installer and operations,
  including grants/RLS, verified identity, permissions, enrolled MFA, audit
  rollback, stale writes, review invalidation and immutable expense recovery.
- The PostgreSQL 17 CI matrix adds `menu-master-edit`,
  `product-food-information` and `finance-reporting`. Native runs exercise
  concurrent writers and authority revoked while an operation waits for a lock.
- `ops-details-qa.yml` exercises Chromium and WebKit at 320, 390, 768 and 1440px,
  including keyboard review attestation, conflicting drafts, public withdrawal,
  private-field exclusion, lost expense replies, page reload recovery and closing
  an unused request. Accessibility and overflow checks run at the important states.
- TypeScript, the production build, targeted ESLint and existing public-menu,
  operations, payment and kitchen checks remain release gates.

The PR check results record execution evidence. A compiled fixture alone is not
browser evidence, and disposable database success is not a production readback.

## Next implementation phases identified by the review

These are concrete remaining capabilities, rather than claims that the current
screens already provide them. Work should preserve the same independent backend,
current staff authority, immutable evidence and explicit recovery patterns.

### 1. Ingredient provenance and stock recovery — implemented in source

The follow-on [ingredient, stock and recipe phase](mealdeck-ingredient-stock-recipe-phase-20261129.md)
adds checked ingredient edits, private supplier references, immutable source history,
archive/reactivation impacts, source-bound stock recovery and protected recipe
versions with captured ingredient metadata. It includes the cross-feature database,
current-authority/concurrency and actual-workspace browser checks described there.

The additive operations require coordinated installation on the independent MealDeck
database. Source implementation does not establish that live installation or that
supplier records have been entered. The affected-recipe view exposes current review
states. The follow-on [food-review centre](mealdeck-food-review-centre-phase-20261129.md)
now implements the cross-product queue, captured review-source history, checked food
save locks and protected menu-workspace drafts. It retains the full configured-meal
and catalogue-publication boundaries below.

### 2. Reviewed catalogue and configured-meal publication

New products are internal inactive drafts. The storefront still uses approved
SKU/choice mappings. Build a reviewable publication workflow for products,
categories, required/optional modifiers, kitchen routes, prices and availability,
with a server-side publish preview and rollback/version history.

The new food record covers the standard base dish. A complete configured-order
assessment needs explicit ingredient/allergen evidence for modifiers, sauces,
sides, drinks and substitutions, then a frozen customer-order/handoff projection.
Never infer missing evidence from a product name or an empty allergen list.

### 3. Reconciled financial operations

Recorded gross/refunds/expenses and ingredient-only recipe estimates are useful
operational inputs. They are not a reconciled profit-and-loss statement.
Supplier/invoice matching needs an approved posting and exception workflow;
marketplace payouts, payment-provider fees, bank settlement, actual ingredient
consumption, payroll accruals and VAT require their own validated source records.
Corrections need an explicit audit/reversal trail rather than editing the saved
expense request or original paid order. A complete export must page all records
and reconcile its totals; the bounded on-screen expense table is not such an export.

### 4. Scheduling and live operational acceptance

Scheduling/capacity helpers need a persisted reservation lifecycle integrated
with canonical checkout, expiry and verified payment before scheduled ordering
can be represented as live. Marketplace and courier adapters require their real
configured-account acceptance. Receipt printers, staff native applications and
physical handover also retain their separate device and operational checks.

The [post-launch roadmap](mealdeck-post-launch-roadmap-20261125.md) continues to
cover storefront performance, customer ordering and channel rollout. This review
adds the operations work above without weakening any paid-only kitchen-release
or production evidence gate.
