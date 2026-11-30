# Food-review centre and protected menu workspace — 29 November 2026

## Implemented scope

This release follows PR #328's ingredient provenance, stock recovery and guarded
recipe versions. It completes a central staff queue for base-dish food reviews,
captures the sources used by future review revisions, and protects open menu and
food-review work throughout the actual Operations workspace.

| Area | Result |
| --- | --- |
| Review queue | Current authorised totals distinguish no declaration, draft, stale review and reviewed base dish. Search, brand/state filters and UUID pages work independently of the older bounded product list. |
| Source comparison | The reviewer can inspect current product/recipe/ingredient records, the last captured approved sources, and the source records retained with a local draft. Changes identify product, recipe or ingredient/source categories where evidence exists. |
| Historical evidence | Future saves retain an immutable declaration, human-attestation state and exact source capture. The existing current declaration is retained as an explicit legacy baseline; its missing historical source details are never reconstructed. |
| Checked saves | Product, recipe and ingredient locks serialize source verification with writes. Current authority is rechecked after waits. Validation, declaration, audit and source history commit or roll back together. |
| Menu workspace | Products/choices and Food reviews share a scoped workspace. Product, new-product, category, modifier and food drafts, uncertain food saves and pending writes participate in navigation guards. Successful and failed workspace refreshes retain the active editor. |
| Recovery | A lost food-save reply keeps its draft and requires an explicit saved-record read. Reading or refreshing the queue never repeats a write. A confirmed save followed by a failed source read stays confirmed and requires current sources before another approval. |

These screens do not publish a new SKU, infer food claims from ingredient names,
or assess every modifier, sauce, side, drink or substitution. The existing
approved storefront mappings and canonical ordering/payment paths remain in
force. A reviewed base-dish declaration is public only through the existing
food-information projection while its source basis remains current.

## Use in Operations

Open **Menus → Food reviews**, filter the queue, then open an individual review.
The selected editor remains open even when a search or state filter no longer
includes that product. A different product requires an explicit keep/discard
choice when local work remains protected.

Compare current sources with the earlier captured review and any retained draft
sources. Review actual supplier and preparation evidence, edit the declaration,
then make the explicit human attestation before publishing. Saving as a draft
withdraws the current review. Review history is read-only; it is never a shortcut
that republishes an old approval.

The queue shows current counts for the authorised kitchen scope, not counts of
loaded cards. Pages are live reads, not a frozen snapshot. A refresh starts at
the first page. Brand choices are bounded at 100 with their total and truncation
disclosed; product pages are bounded at 50 and the UI requests 25. History pages
are bounded at 50 and the UI requests 20. No bounded screen is a complete export.

Read-only staff can inspect permitted reviews and history. Writes still require
global `menu.write`; selecting a product, a cursor or a browser draft never
grants authority. Queue responses bind the current actor, tenant, kitchen,
filters and limit. History/context reads and writes validate current verified
Auth, scoped access and enrolled MFA. Private ingredient supplier notes are not
included in queue or source captures; the declaration's own staff evidence stays
inside authorised staff views.

## Installation and activation

Apply only as owner on the independently verified MealDeck database. The
operations reject Dishbee and incompatible installation profiles. No live SQL
was applied by this source release.

1. Install the existing food-information operation and PR #328's ingredient
   provenance and guarded recipe operations, with their prerequisites.
2. Apply `deploy/mealdeck/operations/20261129_food_review_history.sql`.
3. Apply `deploy/mealdeck/operations/20261129_food_review_queue.sql`.
4. Publish the UI and reload staff clients, then verify the permitted review
   workflow and public readback using a designated product in MealDeck.

The operations are transactional and repeatable. They preserve historical
function definitions and existing purchased/payment/financial data. The history
operation retires API execution of the earlier review writer in the same
transaction; updated clients use the source-locked checked writer. An older
client therefore requires a reload during coordinated rollout. Missing setup
retains the local draft and never falls back to the retired writer.

Source merge, database installation, hosted publication and production staff
acceptance are separate outcomes. Real food declarations still depend on the
operator's current supplier, recipe and preparation evidence.

## Verification

Focused Bun contracts cover strict scope, state/count/cursor validation,
captured/legacy history, saved-document verification and source/history UI.
Disposable PGlite and native PostgreSQL suites install actual operations and
exercise grants, current Auth/MFA, source invalidation, exact captures,
pagination beyond the old product-list bound and transactional rollback. Native
cases cover concurrent source/recipe changes and permissions changing during
database waits.

`food-review-qa.yml` mounts the actual Operations workspace with synthetic Auth
and RPC responses. Chromium and WebKit run at 320, 390, 768 and 1440px, checking
draft-preserving parent refresh, category/add-on read failures and missing rows,
navigation and cancelled sign-out, scoped queue paging, retained reviewers,
conflicting edits, lost replies, confirmed saves followed by failed source reads,
pending clean-document withdrawal and an already-open product discard prompt,
legacy/captured history, read-only roles, keyboard disclosure, accessibility and
overflow. The existing food/finance and inventory browser regressions remain
separate gates. PR checks and retained CI artifacts record the execution result.

## Detailed contracts and remaining publication work

The [30 November simple-product publication phase](mealdeck-simple-product-publication-20261130.md)
now implements the coordinated publication path for standalone products in the
five existing brands and approved sections, with no modifiers or meal bindings.
The broader configured-product work described below remains outside that scope.

- [Food review history and source capture](mealdeck-food-review-history.md)
- [Scoped food-review queue](mealdeck-food-review-queue.md)
- [Earlier operations/menu/financial review](mealdeck-operations-review-20261129.md)

Arbitrary new-product publication still requires a coordinated reviewed contract
across the database public-menu manifest, server projection, browser menu/choice
hydration and canonical checkout/native consumers. Widening one allowlist would
not complete that workflow. Complete configured-meal allergen evidence,
reconciled supplier/bank/marketplace financial operations and scheduled-order or
physical-device acceptance remain further phases.
