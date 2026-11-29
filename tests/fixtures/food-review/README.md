# Food-review workspace browser fixture

This fixture mounts the real `MealDeckOperations`, `MenuWorkspace`, menu manager,
review centre and food-information panel inside a memory router. The fake staff
connection and RPC ledger are confined to this Vite configuration. It contains
30 synthetic products, while the legacy menu response returns only three, so
queue paging and editing cannot accidentally depend on the older list.

The ledger persists only synthetic data in session storage to represent a
server save surviving an uncertain reply or page reload. Production food-review
components do not persist private declaration text there. No real credentials,
supplier evidence, food claims, payment or external connection belongs here.
The unrelated cashier/password components throw if mounted; their permissions
are absent. Application Auth and all database calls use the synthetic adapter.

Run the Vite config and `scripts/audit-mealdeck-food-review.mjs` in the same
environment. Set `MEALDECK_BROWSER_QA_PACKAGES` to isolated pinned Playwright and
axe packages. The CI workflow installs Playwright 1.58.2 and axe-core 4.11.1,
then checks Chromium and WebKit at four viewport widths. The optional
`MEALDECK_BROWSER_QA_ENGINES`, `MEALDECK_BROWSER_QA_PROFILE` and
`MEALDECK_CHROMIUM_PATH` variables permit a focused local reproduction.

Screenshots, failure text, accessibility findings and the JSON/Markdown result
are generated under the ignored `food-review-qa-results` directory. This tests
actual UI behavior with synthetic transport, not live database installation,
supplier accuracy or production staff acceptance.
