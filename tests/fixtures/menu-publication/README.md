# Standalone menu publication browser fixture

This fixture mounts the actual `MealDeckOperations`, `LaunchMenuBrowser` and
`GroupRoomMenu` components. Staff RPCs and the public menu endpoint terminate in a
disposable in-browser ledger. It has no database credentials, provider calls,
checkout writes or live publication capability.

Start Vite from the repository root and run the audit while it is running:

```sh
node_modules/.bin/vite --config tests/fixtures/menu-publication/vite.config.ts
MEALDECK_BROWSER_QA_PACKAGES=/path/to/isolated-browser-tools node scripts/audit-mealdeck-menu-publication.mjs
```

The page is
`http://127.0.0.1:4179/tests/fixtures/menu-publication/__menu-publication-qa.html`.
The tools directory supplies Playwright and axe-core. The default audit runs
Chromium and WebKit at 320, 390, 768 and 1440 pixels. Local overrides are
`MEALDECK_BROWSER_QA_ENGINES`, `MEALDECK_BROWSER_QA_PROFILE` and
`MEALDECK_CHROMIUM_PATH`; the report lists the exact selected profiles and fails
unless every selected profile finishes.

The audit covers these connected workflows:

- Existing catalogue identities cannot be converted. An older internal draft
  can explicitly reserve a standalone identity without becoming published.
- A confirmed creation whose direct detail read fails remains reachable after
  reload. A lost creation reply is checked by its original request without a
  duplicate create. New products are deliberately omitted from the bounded menu
  list so the actual direct-detail path is required.
- Newly created products start inactive and hidden. Checked preparation routes
  remain visible and repairable after activation. Route and kitchen-availability
  reply loss is resolved by an explicit read without repeating the write.
- A human completes the actual food-review form, inspects the current customer
  preview and confirms publication. Membership, effective price, stock setting,
  routing and food review remain separate states.
- The real inline workspace navigation guard retains a prepared preview. An
  unrecorded action whose source changes can be durably closed; a delayed copy
  stays refused and a fresh preview can be submitted.
- A lost first publication reply is recovered using real history cursors and an
  exact actor/action/basis/revision receipt. Confirmed withdrawal remains
  confirmed when its follow-up detail read fails.
- The actual customer and group menus discover, add and edit the simple product;
  restore a mixed static/simple basket with unchanged expiry; and retain removable
  unavailable selections after withdrawal. The group brand strip remains
  keyboard reachable when it scrolls horizontally on narrow screens.
- A stale food review prevents new public discovery while membership remains.
  A read-only staff role can directly reopen the product and inspect history
  without receiving write controls.

The synthetic ledger and memory-router path use keys prefixed
`mealdeck-synthetic-` solely to survive a browser reload during QA. The production
recovery markers are checked separately and contain only scoped request/item
identity, original action/revision/basis and timestamps. Food evidence is never
stored in those production markers or included in the public snapshot. The
fixture's private synthetic data is clearly labelled and must not be used as a
real food declaration.

`menu-publication-qa-results` receives screenshots, failure diagnostics,
`results.json` and the Actions-ready `summary.md`. The overflow check allows only
clipped descendants of the bounded, intentionally scrollable group brand strip;
the page-wide overflow and axe accessibility assertions still apply.
