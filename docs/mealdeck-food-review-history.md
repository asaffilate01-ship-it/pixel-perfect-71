# Food-review source comparisons and retained declaration history

## Scope and meaning

Operations can inspect the current product, recipe and ingredient inputs alongside the last retained reviewed declaration's source snapshot. Every future save through the checked food-information editor retains the exact declaration, review state, explicit attestation result and structured source inputs in an immutable private revision. Saving a draft still withdraws the current public approval; it does not erase the earlier reviewed revision or its captured inputs.

Source records are reference material for a human review. They do not create a declaration, establish allergen absence, or determine the complete allergen information for a customised order. Empty legacy allergen terms and empty recipes remain explicit missing information. Contains, May contain and the reviewed ingredient text still come from the existing deliberate food-information workflow. Sauces, replacements, extras, included sides and drinks, preparation and delivery/handoff information require their own accurate assessment. Nothing in this release infers a declaration from a product name, recipe or supplier revision.

The current public menu remains restricted to the existing approved source mappings. This release neither publishes arbitrary internal catalogue drafts nor widens checkout to new SKUs. It changes no purchased order, prepared payment, receipt, public price, stock rule or catalogue identity. The existing public food-information projection still exposes only the current reviewed base-dish declaration; stale and withdrawn declarations remain unknown publicly.

## What is retained

`mealdeck_private.food_review_revisions` stores the declaration and the canonical source input captured for each future checked save. A source snapshot contains:

- The product's ID, name, description, legacy allergen terms and dietary metadata, plus its food-source change version.
- The recipe's ID, version, update time, yield, preparation minutes and instructions. No recipe is represented by `recipe: null`; an existing empty recipe is a recipe object with an empty ingredient array.
- Each ingredient's stable ID, name, unit, recorded allergen terms, active state, update time, recipe quantity and waste percentage. The provenance revision is a source-change token.

Supplier names, product codes, supplier specification references, supplier evidence, stock and ingredient costs are excluded from these snapshots and the menu-review API. Permission to read menu reviews does not become permission to inspect private supplier records. The declaration's own existing staff evidence field remains part of its private saved history because it is already governed by the food-information read permission.

At installation, an existing current declaration is retained once with `origin: "legacy_baseline"`. Its original document, review state and save time are known, but its historical structured source and attestation event are not reconstructed. Both `source` and `attested` are null for that baseline. Older overwritten revisions are not recovered from present-day records. History therefore reports what was retained, rather than claiming a complete record of reviews before installation.

Future entries have `origin: "captured"`. Update, delete and truncate triggers protect the history table, RLS is enabled, and ordinary API roles have no table or private-helper privileges. The checked save adds the history entry in the same transaction as the original declaration save and audit. An append failure rolls the whole operation back.

The original privileged save function remains defined for historical compatibility, but ordinary API-role execution is revoked. Only saves through the new checked wrapper promise a captured source revision. Administrative database changes remain privileged maintenance and must not be described as having used this review workflow.

## Comparing sources honestly

Context reports the last **historical reviewed revision**, even if a later saved draft has withdrawn approval. It separately returns the current declaration and current structured inputs. This prevents an old reviewed source from being mistaken for the current draft's original basis.

Comparison coverage is one of:

| Coverage   | Meaning                                                                                                                                      |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `captured` | A retained reviewed revision includes structured inputs that can be compared directly.                                                       |
| `legacy`   | A retained reviewed declaration has only its historical fingerprint; exact old inputs are unknown.                                           |
| `none`     | No earlier reviewed revision is available in the retained history. This does not assert that no review ever happened before retention began. |

For captured revisions the comparison reports concrete categories: product details, recipe added or removed, recipe details, ingredient added or removed, ingredient canonical/recipe-line details, or an ingredient source token change. Changed ingredient IDs are stable IDs, not name guesses. A supplier-only edit can advance the ingredient source token while its displayed name and allergen terms remain identical; the comparison describes that as a source-record change without exposing or claiming knowledge of private supplier evidence.

The existing `food_information_basis` algorithm remains unchanged. Its product change version, recipe version/update time and ingredient update times make edits followed by restoration require another review. The history extension records these tokens rather than allowing restored text to resurrect an old approval. If a legacy fingerprint differs, the only cause is `legacy_source_unknown`; current ingredients cannot explain an unknown past recipe precisely.

## Authority and transaction boundaries

Context and history require the same current verified, nonanonymous, nonbanned Auth user, active independent MealDeck kitchen, scoped `menu.read` and product visibility as the existing food-information read. A local reader sees only products routed to, or associated with the MealDeck channel at, the selected kitchen. A global menu reader retains their global product visibility. Enrolled MFA requires `aal2`.

Writes additionally require global `menu.write`. The wrapper accepts the exact prior declaration revision and source basis read from the server. It locks the canonical product row, the current recipe row, then every linked ingredient in UUID order with `FOR SHARE`. This matches the checked recipe writer's order. Ingredient edits take their own canonical row and do not acquire product or recipe locks, avoiding a reverse lock dependency.

The `VOLATILE` authority helper is rechecked after the product and recipe waits and after all ingredient locks. A writer whose permission or MFA requirements changed while blocked must not save. Context and history recheck current item scope after their data reads as well, so a relation-lock wait cannot return private records after access was revoked. With source locks held, the original validator and save compare the current basis and revision, validate the full document and human attestation, write the original audit, and then append the exact source snapshot. An ingredient, recipe or product edit committed before the waiting reviewer acquires its lock makes the old expected basis fail. Edits started after the capture wait until the review transaction commits and then invalidate the public approval normally.

Read context is a single stable statement snapshot, so its current declaration, fingerprint and structured inputs are coherent for that read. It is not a lock or a promise that no source can subsequently change. Checked saving remains the final concurrency boundary. Missing ingredient references or an unexpectedly oversized source set refuse a new context/review rather than silently dropping source lines. Retained historical declarations can still be read separately.

## RPC and TypeScript contract

The strict web module is `src/lib/mealdeck-food-review-history.ts`. It does not enter the dependency-free native catalogue graph. The existing `OpsFoodInformation` shape is unchanged.

| RPC                                          | Parameters                                                                                         | Result                                                                                                                 |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `mealdeck_ops_food_review_context`           | `p_tenant`, `p_location`, `p_item`                                                                 | `{version:1, tenantId, locationId, record, currentSource, reviewedSource, comparison}`                                 |
| `mealdeck_ops_food_review_history`           | Scope, nullable `p_before_revision`, `p_limit` from 1 to 50 (default 20)                           | `{version:1, tenantId, locationId, itemId, entries, historyCount, historyLimit, historyTruncated, nextBeforeRevision}` |
| `mealdeck_ops_save_food_information_checked` | Existing save parameters: scope, expected revision/basis, document, reviewed and attested booleans | The same verified `OpsFoodInformation` result as before                                                                |

`readFoodReviewContext` verifies the requested tenant, kitchen and item, the current product identity, historical coverage and comparison structure. `readFoodReviewHistory` verifies scope, strict descending unique revisions, the requested cursor and limit, source/product bindings and continuation metadata. Extra private source fields are rejected. Numeric quantities are strings so their canonical precision is preserved; revision numbers must remain safe JavaScript integers.

History uses a descending revision keyset, not offsets. `historyCount` counts all retained revisions for the product, independently of the cursor. `historyTruncated` means another page remains after the returned page. Only then is `nextBeforeRevision` the last returned revision; the next call requests revisions strictly below it. Each response reports current retained totals, so a concurrent new save may change the count without changing already returned immutable entries. The API does not claim a frozen multi-request snapshot.

There is no new request or payment ledger. After a timeout or unverifiable save response, the editor requires an explicit saved-record reload. It keeps the local draft, clears human attestation when sources or revisions change, and does not automatically retry against a newer baseline. A confirmed save followed by a failed context refresh remains a confirmed save, with further review blocked until the current context can be read. Draft and pending protections in the actual Operations workspace are part of the corresponding UI release.

## Installation and rollout

Install `deploy/mealdeck/operations/20261129_food_review_history.sql` only as the verified owner of the independent MealDeck database, after these existing additive operations:

1. `20261129_product_food_information.sql`
2. `20261129_ingredient_provenance.sql`
3. `20261129_recipe_edit_guard.sql`

The operation refuses Dishbee, the wrong installation profile, an ordinary API role, missing prerequisites, disabled/wrong ingredient or product change triggers, nonvolatile authority checks, or a still-executable blind ingredient/recipe API. It preserves the old food save definition and basis algorithm, adds the private retained history and new RPCs, atomically revokes old food-save API execution, and notifies PostgREST to reload the schema. Historical installer files are unchanged.

Coordinate the operation before publishing the checked editor, and have old open staff clients reload. Do not reinstall the old food-information operation afterward: that historical operation grants its original save API. SQL installation, source merge, hosted application publication and an actual authorised live save/read/history check are separate rollout evidence. This work does not apply live SQL.

## Verification

- `bun test tests/mealdeck-food-review-history.test.ts tests/mealdeck-food-information.test.tsx` verifies strict scope, compatible saved records, unknown legacy causes, source privacy, draft/history semantics, page cursors, malformed responses and the checked save transport. Local result: 17 tests, 126 assertions, all passing.
- `node tests/postgres/food-review-history-behavior.mjs` uses synthetic data in PGlite. Local result: nine groups passing, covering guard/ACL/RLS installation, legacy baseline, exact source captures, draft withdrawal, stale editors, changes and reverts, absent/empty recipes and line changes, immutable pagination, current authority/MFA, append rollback, missing references and unchanged orders/public functions.
- The same runner with `--native` adds ten independent-session checks using actual PostgreSQL locks: concurrent save conflict, ingredient/recipe/product changes during waits, source lock retention through commit, product/ingredient-wait permission revocation, MFA enrollment during a source wait, and context/history read access revoked during relation waits. The harness requires an explicitly empty disposable localhost database. A PGlite pass does not establish that native result; release CI runs it separately.
- TypeScript and targeted ESLint pass locally. Parent release verification covers the integrated queue, actual Operations workspace, browser profiles and production builds.

## References

- [PostgreSQL row locking](https://www.postgresql.org/docs/17/explicit-locking.html)
- [PostgreSQL function volatility and snapshots](https://www.postgresql.org/docs/17/xfunc-volatility.html)
- [Supabase database functions](https://supabase.com/docs/guides/database/functions)
- [FSA allergen guidance for food businesses](https://www.food.gov.uk/business-guidance/allergen-guidance-for-food-businesses)
- [UK food-allergen information technical guidance](https://www.gov.uk/government/publications/food-allergen-labelling-and-information-requirements-technical-guidance/food-allergen-labelling-and-information-requirements-technical-guidance)
