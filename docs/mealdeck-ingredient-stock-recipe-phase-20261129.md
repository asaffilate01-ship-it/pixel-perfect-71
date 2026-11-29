# Ingredient, stock and recipe controls — 29 November 2026

## Result

This phase follows the operations/menu/financial release in PR #327. It replaces
the three blind ingredient, manual-stock and recipe UI writers with checked
operations, while keeping the existing independent MealDeck data and historical
function definitions. It does not use Lovable credits or alter purchased orders,
payment evidence, financial entries, public catalogue mappings or paid-only KDS
release rules.

| Area                | Implemented behavior                                                                                                                                                                                                                                                        |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ingredient records  | Create, edit, archive and reactivate with an expected revision/source snapshot, required reason, private supplier/product/specification/evidence fields, affected-recipe review states and immutable source history.                                                        |
| Base units          | Existing recipe, stock and cost references prevent a unit change. Canonical and reference triggers serialize concurrent reference creation and ingredient editing. A different base unit needs a separate ingredient.                                                       |
| Stock movements     | Decimal text is validated exactly to three places before conversion to integer thousandths. Each request has one actor/kitchen-scoped identity, a checked source snapshot, status-only remount recovery, explicit same-request retry and an unused-request close tombstone. |
| Recipe editing      | The writer compares the expected recipe version and relevant ingredient sources under locks. It captures future saved versions with the names, units, quantities and recorded allergens observed at that save. Older incomplete archives remain explicitly incomplete.      |
| Workspace           | Real operations navigation protects ingredient/recipe drafts and unresolved requests. Same-scope refresh keeps editors mounted. Stock and source-history views stay mounted when switching locally.                                                                         |
| Review invalidation | Supplier-only and canonical ingredient changes advance the source token and invalidate linked reviewed food declarations. Historical recipe and stock snapshots remain unchanged.                                                                                           |

Allergen terms are staff source records. Empty terms do not mean allergen-free.
Reviewed customer food information still needs an operator's current recipe,
supplier and preparation evidence. This release does not complete the assessment
of every modifier, side, sauce, drink or substituted item.

## Coordinated database and UI rollout

Use the owner connection to the verified independent MealDeck installation. The
operations reject Dishbee and mismatched installation profiles. The connected
project previously exposed in this workspace was the unrelated Dishbee project;
these operations must not be installed there.

After the existing standalone/operations/public-menu foundations, install in this
order:

1. `20261129_product_food_information.sql` from the previous release, if not
   already installed.
2. `20261129_ingredient_provenance.sql`.
3. `20261129_stock_movement_recovery.sql` and
   `20261129_recipe_edit_guard.sql`. Both require the ingredient guards.
4. Publish the updated UI and reload existing staff clients.

Each operation is additive, transactional and repeatable and reloads the
PostgREST schema. Installation revokes API-role execute permission on the
corresponding legacy blind writer in the same transaction. Its historical
definition and data remain intact. The new UI stops with a setup message if the
checked operation is missing; it never falls back to the old writer.

Keep the established current Auth, scoped permission and enrolled MFA checks.
Shared ingredient/recipe changes require global `recipes.write`; manual stock
changes require current kitchen `inventory.write`. Request identifiers and local
browser recovery markers confer no authority. Reads and outcomes are validated
against the selected actor, kitchen and ingredient or recipe scope.

The operations can be installed before the UI release, but this creates a short
period when old clients cannot use the retired write endpoints. Plan that reload
with staff. Do not restore unsafe API grants as a compatibility workaround.

## Recovery and historical boundaries

Stock recovery retains its exact scoped draft in the browser tab until the
server confirms a recorded or closed outcome. Ingredient recovery stores only a
minimal scoped request marker; private supplier notes and draft text are not
persisted in browser recovery storage. A remounted ingredient panel can check or
close the request but can retry only while its exact original payload remains
in memory. Neither workflow automatically repeats a write after mounting.

Session storage supports ordinary tab reloads. It does not promise recovery of
unsaved private text, cleared storage or a discarded browser profile. Server
receipts, source history and stock/recipe snapshots remain the durable records.

An archive never deletes an ingredient or disables a dish. Staff must handle
recipe replacements, food review and menu availability explicitly. Existing
stock records remain recoverable after an ingredient is archived. Legacy stock
rows without a captured name/unit show that limitation rather than substituting
today's metadata.

The stock balance view discloses its first 1,000 active ingredients; movement
history discloses its latest 100 and total count. Source history returns the
latest 20 revisions with total/truncation, affected recipes return up to 100
visible links with total/truncation, and recipe history is paged. These bounded
screens are not complete ledger exports or a physical stock check.

## Verification evidence

The checked code is covered by focused Bun contracts, TypeScript, targeted
ESLint, the production build and the existing operations/menu/financial
regressions. Three feature SQL suites run real operations in disposable PGlite
and PostgreSQL 17. Native PostgreSQL cases exercise simultaneous writers,
request close/save races, first-reference unit changes, current permission
revocation and newly enrolled MFA while an operation waits for a lock.

`ingredient-recipe-integration-behavior.mjs` installs all three new operations
together with reviewed food information. It verifies supplier-only invalidation,
stale stock/recipe rejection, immutable prior captures, explicit archive impacts,
historical request recovery, reactivation and unchanged orders/financial entries.

`ops-inventory-qa.yml` uses the actual `MealDeckOperations` workspace and new
panels, with synthetic Auth/RPC state and no external requests. Chromium and
WebKit cover 320, 390, 768 and 1440px: exact decimals, changed source handling,
lost replies, status-only page reloads, closed unused requests, private-marker
minimization, recipe conflicts, captured/legacy history, archive acknowledgement,
draft-preserving refresh/navigation, keyboard scrolling, axe and overflow.

CI artifacts and PR checks are the execution record. Source merge and a green
build do not prove SQL installation, web deployment, production staff acceptance
or the correctness of a real supplier declaration. After installation, verify
these workflows with a designated product/ingredient and a permitted staff
account in the independent MealDeck project; retain the audit/readback evidence.

## Detailed contracts and subsequent work

- [Ingredient provenance and history](mealdeck-ingredient-provenance.md)
- [Stock recovery and exact quantities](mealdeck-stock-movement-recovery.md)
- [Guarded recipe editing and history](mealdeck-recipe-editing-and-history.md)
- [Prior operations/menu/financial review](mealdeck-operations-review-20261129.md)

The follow-on [food-review centre](mealdeck-food-review-centre-phase-20261129.md)
implements the cross-product review queue and immutable food-review source history.
The next capabilities remain a reviewed catalogue publication workflow, complete
configured-order allergen evidence, reconciled
supplier/bank/marketplace financial operations and scheduled-order/live-device
acceptance. Existing financials remain recorded operating evidence, with their
previous explicit reconciliation limits.
