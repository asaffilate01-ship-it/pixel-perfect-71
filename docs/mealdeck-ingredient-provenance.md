# Ingredient records, supplier evidence and immutable history

## Implemented scope

The ingredient detail panel supports creating an ingredient, editing its shared master fields and supplier references, and explicitly archiving or reactivating it. Fields are the ingredient name, grams/millilitres/each unit, recorded allergen terms, reorder threshold, supplier, supplier product code, specification/label reference, evidence notes and optional check date. A change reason is required. No supplier identity, ingredient term or allergen declaration is seeded or inferred.

Ingredient terms remain staff reference data. Empty terms mean that no terms were recorded, and are not an allergen-free assertion. The existing human-reviewed product food-information workflow remains the customer declaration boundary, including its separate Contains, May contain, cross-contact and optional-choice limitations. Supplier evidence is never added to a public menu response.

The detail view shows affected recipes, product active state and each visible base-dish declaration's current review state. A local reader sees only recipes routed to the selected kitchen. Global recipe readers can see all linked recipes. The response reports full visible counts and explicit limits/truncation; it does not present the first page as the whole set.

Archiving retains the ingredient, its history, stock ledger, cost quotes and recipe references. Archiving a linked ingredient requires explicit acknowledgement of its recipe impacts. **Archiving does not switch off products or ordering.** Staff must separately amend recipes, review food declarations and operate product availability where needed. There is no automatic recipe-to-stock deduction or stock-to-catalogue availability rule in this release.

## Database installation and rollout

The source operation is `deploy/mealdeck/operations/20261129_ingredient_provenance.sql`. Install it only in the verified independent MealDeck database, after the previous `20261129_product_food_information.sql` operation and before the checked ingredient UI is published. The new recipe and stock controls depend on its unit/reference guards and should be installed afterward. This is a reviewed additive operation; the historical migrations and legacy upsert function definition remain unchanged.

Installation rejects Dishbee, the wrong independent installation profile, ordinary API roles and missing prerequisites. It creates private provenance, immutable history, transaction-context and request-outcome tables with RLS enabled and no direct API-role grants. New RPCs use an empty search path and fixed UTC output. PostgREST receives a schema-reload notification when the operation commits.

The old `mealdeck_ops_upsert_ingredient` has no expected-version, current Auth or MFA contract. Its direct API-role execute grants are revoked atomically with installing the checked replacement; read RPCs remain intact. An old client must reload after the coordinated rollout. There is deliberately no silent fallback to the blind writer. An owner-run historical upsert or direct canonical-table update is still recorded by the new history trigger and must pass the unit guard.

Source merging does not install the SQL, publish an application, or prove a production save. Independent-database installation and a real authenticated save/read/history/recovery check remain separate rollout evidence.

## Authority, history and review invalidation

Reads require a current verified, nonanonymous, nonbanned Auth user, an active kitchen, current scoped recipe or inventory read permission and exact ingredient visibility. Source write, archive/reactivation and request recovery additionally require **global `recipes.write`**. Enrolled MFA requires `aal2`. Request identifiers, browser state and UI controls do not grant authority.

The authority helper is `VOLATILE`. Saves recheck current authority after waiting for the request lock and again after the canonical ingredient row lock. A revoked writer must not commit after waiting. The canonical row is locked before its provenance/history changes. Expected revision and source snapshot are both compared while the row is held; the snapshot also observes linked recipe versions.

Every canonical ingredient insert/update after installation creates one immutable source revision and audit entry. Checked saves pass supplier metadata and the required change note through a private transaction context consumed by the table trigger. Owner-run canonical changes have a distinct `database` origin and preserve the prior source evidence rather than inventing a new supplier check. The context has no client grants and cannot be supplied through an ordinary session setting.

Existing ingredients start at revision zero with no invented source history. The first later update records the actual prior canonical fields. History therefore begins at installation; earlier supplier evidence is not reconstructed. All revisions remain in the database, while the detail response returns the latest 20 with `historyCount`, `historyLimit` and `historyTruncated`. Mutation/truncation triggers and private grants protect history and request outcomes from ordinary modification.

Canonical update times always advance, including changes followed by restoration of an old value. Supplier/specification/evidence-only changes deliberately update the canonical ingredient under the same lock. The existing food-information fingerprint already includes ingredient `updated_at`, so previously approved linked declarations become `needs_review`; reverting the supplier text cannot silently restore approval. This is conservative: saving an ingredient revision can invalidate a linked review even when its allergen terms are unchanged. Costs and stock movements do not update the ingredient source token.

## Units and concurrent reference writers

The ingredient unit cannot change once any recipe line, stock movement or cost quote references it. This check runs in a canonical `BEFORE UPDATE` trigger after the ingredient row is locked. Reference-table triggers take `FOR SHARE` on the ingredient before inserting or updating a reference. The two sides therefore serialize even when a historical writer's earlier unit check happened before it waited.

The cross-feature lock order is:

- Ingredient edit: its request advisory lock, then the canonical ingredient row, then private provenance/history. It never locks a recipe or product row.
- Recipe edit: product row, existing recipe row, then the union of old and proposed ingredient rows in UUID order with `FOR SHARE`.
- Stock recording: its request advisory lock, then the canonical ingredient with `FOR SHARE`.

Ingredient details read affected recipes without taking product/recipe locks, avoiding a reverse lock order. Existing reference rows and amounts are never rewritten to fit a new unit. Create a distinct ingredient when a genuinely different base unit is required.

## Lost replies and browser recovery

Every save carries a fresh request UUID. The database serializes the actor/kitchen/request key and retains either an immutable saved receipt or a closed unused-request tombstone. Replaying the same request with the same payload returns the original receipt; changing its payload is rejected. A close/save race has one recorded or closed outcome, and a committed save wins over later closure.

Before dispatch, the browser stores and verifies only this marker in `sessionStorage`:

```json
{
  "actorId": "10000000-0000-4000-8000-000000000003",
  "tenantId": "10000000-0000-4000-8000-000000000001",
  "locationId": "10000000-0000-4000-8000-000000000002",
  "requestId": "10000000-0000-4000-8000-000000000005",
  "ingredientId": null
}
```

The example is synthetic. Supplier notes, ingredient draft text, request payloads, tokens and credentials are absent. A storage write failure prevents dispatch. While the original tab still has the exact attempt in memory, the operator can check its outcome, retry that same request explicitly, or close an unused attempt. No automatic write retry occurs.

After an ordinary reload with the marker retained, the panel performs a status-only check. A recorded receipt is validated before the marker is cleared. An open attempt must be closed before a fresh draft is prepared; without the original in-memory payload there is no retry button. Closing a request cannot erase a committed save. Corrupt markers or unverified responses block new writes instead of being discarded.

The marker is scoped to the staff actor and kitchen; another signed-in actor does not inherit its authority. An expired or revoked session must regain its own permission before resolving the request. The panel reports unsaved/unresolved state to workspace navigation and uses a browser-unload warning. Session storage is not a durable cross-device or full-browser-loss journal, and unsaved private draft text is not restored after a reload.

## RPC and component contracts

`IngredientDetailsPanel` is exported from `src/components/ops/ingredient-details-panel.tsx` with:

```ts
{
  tenantId: string;
  locationId: string;
  staffUserId: string;
  ingredients: OpsIngredient[];
  canEdit: boolean;
  reload: () => Promise<void>;
  notice: (message: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
}
```

The client schemas and injectable transports are in `src/lib/mealdeck-ingredient-provenance.ts`:

| RPC                                       | Inputs                                                                                                                                     | Result                                                                                                                                                   |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mealdeck_ops_ingredient_detail`          | `p_tenant`, `p_location`, `p_ingredient`                                                                                                   | Exact scoped ingredient, source revision/snapshot, current canonical fields and source metadata, unit lock, visible affected recipes and bounded history |
| `mealdeck_ops_save_ingredient_provenance` | Scope, `p_request`, nullable `p_ingredient` for create, expected revision/snapshot, `p_document`, `p_change_note`, `p_acknowledge_impacts` | Immutable validated detail receipt for that request                                                                                                      |
| `mealdeck_ops_ingredient_request`         | Scope, `p_request`, `p_close`                                                                                                              | `{state: "open"                                                                                                                                          | "closed", requestId}`or`{state: "recorded", requestId, record}` |

The document is `{name, baseUnit, allergens, reorderThreshold, active, source}`; source is `{supplier, productCode, specification, evidence, checkedOn}`. Create uses revision `0`, a null snapshot and a null ingredient ID. Existing edits use the exact revision and fingerprint from a verified detail read. The server generates the ingredient UUID inside the recorded request.

Affected recipes are limited to 100 and carry `affectedRecipeCount`, `affectedRecipeLimit` and `affectedRecipeTruncated`. History is limited to 20 with the equivalent `history*` fields. The client validates those relationships, scope, unique recipe IDs, contiguous history revisions and agreement between the latest history snapshot and returned current data.

## Verification

- `bun test tests/mealdeck-ingredient-provenance.test.ts` checks strict scoped detail parsing, exact saved receipts, source/quantity/date validation, unit/archive constraints, request status, minimal marker contents, storage failures and protection against clearing another attempt.
- `node tests/postgres/ingredient-provenance-behavior.mjs` uses only synthetic records in PGlite. It covers guards, repeatability, RLS/grants, retired blind API execution, immutable/audited history, create replay/closure, stale and owner-database changes, source invalidation including reverts, archive impact, each unit-reference kind, scoped reads, MFA and bounded history.
- The same runner with `--native` uses the existing empty, localhost-only database guard. It adds independent-session create/retry, stale-editor and close/save races, permission revocation during a canonical row-lock wait, and a legacy owner-run unit change waiting behind the first stock reference. A passing embedded run does not establish the native result.
- Release verification additionally covers the integrated recipe/stock/food-information operations, TypeScript, lint, builds and isolated browser fixtures. No live database or supplier records are used by these tests.

## Technical references

- [PostgreSQL row and advisory locking](https://www.postgresql.org/docs/17/explicit-locking.html)
- [PostgreSQL trigger behavior](https://www.postgresql.org/docs/17/trigger-definition.html)
- [Supabase database functions](https://supabase.com/docs/guides/database/functions)
- [FSA allergen guidance for food businesses](https://www.food.gov.uk/business-guidance/allergen-guidance-for-food-businesses)
