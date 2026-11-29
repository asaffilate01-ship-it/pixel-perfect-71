# Disposable ingredient, stock and recipe browser fixture

This fixture renders the real `MealDeckOperations` workspace, `OpsIngredientPanel`,
`IngredientDetailsPanel`, `StockMovementPanel` and `OpsRecipePanel`. Synthetic
Auth and RPC state replace the operations browser module through exact Vite
aliases. The role has recipe/inventory access only. Two unrelated areas which
import application server functions (cashier and password management) throw if
accidentally mounted; they are not part of this fixture's permission set.

There are no application routes, database/project credentials, real food claims,
customer records or provider calls. The browser harness rejects external
requests. Its disposable session ledger exists only to emulate server receipts
across page reloads. The real production recovery helpers and strict schemas
are exercised unchanged.

Run the Vite configuration on 127.0.0.1:4173 and execute
`scripts/audit-mealdeck-ops-inventory.mjs` with
`MEALDECK_BROWSER_QA_PACKAGES` pointing to isolated Playwright/axe dependencies.
CI runs both Chromium and WebKit at four widths and uploads synthetic evidence.
Optional `MEALDECK_BROWSER_QA_ENGINES`, `MEALDECK_BROWSER_QA_PROFILE` and
`MEALDECK_CHROMIUM_PATH` support a focused local diagnostic run; they are unset
in CI. Screenshots, failures, reports and accessibility findings are written to
the ignored `ops-inventory-qa-results/` directory.

Browser fixtures verify the actual UI behavior. The separate disposable
PostgreSQL suites verify current authority, transaction isolation, precise
numbers, row/advisory locks, immutable history and installation privileges.
