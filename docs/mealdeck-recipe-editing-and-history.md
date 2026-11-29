# Protected recipe editing and captured version history

Recipe edits now require the saved recipe version and the exact ingredient
sources that the editor reviewed. The database checks them under row locks and
saves the recipe, its ingredient lines, a new immutable ingredient snapshot and
an audit entry in one transaction.

The source operation is
`deploy/mealdeck/operations/20261129_recipe_edit_guard.sql`. This document records
its behavior and installation requirements; committing source does not install
it in a hosted database.

## Installation and compatibility

Apply the operation only to the independently bootstrapped MealDeck database as
its database owner. It refuses a Dishbee database or another installation. The
prerequisites are the current independent foundation and public menu operations,
`20261129_product_food_information.sql`, then
`20261129_ingredient_provenance.sql`. The recipe installer verifies that the
canonical ingredient guard and all three ingredient reference guards are
installed and enabled.

Installation leaves the historical migrations and original
`mealdeck_ops_save_recipe` definition unchanged. It revokes API-role execution of
that blind writer in the same transaction that grants the new checked writer.
The original history and read APIs remain available under their existing
contracts. Privileged compatibility work can still inspect the original writer;
ordinary clients cannot bypass current authorization, version checks and future
snapshot capture by calling it.

The database operation and new UI require a coordinated rollout. Older clients
cannot continue saving through the retired API. New clients report an unavailable
checked editor if the operation is missing; there is no legacy writer fallback.
The transaction sends PostgREST `reload schema` after committing its function
and privilege changes. Reload the staff application after installation.

## Current identity and scope

Each read, save and history request requires an actual `authenticated` database
role and a current confirmed, nonanonymous, undeleted, unbanned Auth user. Auth's
verified MFA factors require a signed AAL2 session; user-editable metadata never
establishes MFA. The installation business, active kitchen and `recipes.read`
permission must match the request. A local reader sees recipes routed to that
kitchen; global recipe readers may inspect the shared catalogue. Saving also
requires global `recipes.write`.

Authorization is checked again after all recipe and ingredient lock waits. The
helper is `VOLATILE` so a permission revocation or newly enrolled MFA factor can
reject a queued save.

## Concurrency and exact sources

Writers acquire locks in this order:

1. The canonical product row, including when it has no recipe yet.
2. Its existing recipe row, if present.
3. The union of current and proposed ingredient rows, in UUID order, with SHARE
   locks held until commit.

The product lock serializes two first-recipe creations. A checked insert also
refuses an unexpected existing recipe instead of turning creation into an
overwrite. The expected version protects method, yield, preparation time and
quantity edits. The JSON source basis contains the reviewed product name,
recipe update timestamp, and each relevant ingredient's ID, name, base unit,
allergens, active state and update timestamp. It includes newly added and removed
ingredients, while unrelated ingredient edits do not create false conflicts.

Ingredient editing locks the ingredient and its provenance, without acquiring
recipe or product locks. Stock recording locks its request and then the
ingredient. The ingredient operation's reference triggers serialize unit edits
with recipe, stock and supplier-cost references, including privileged legacy
calls. These orders avoid an ingredient-to-product lock cycle.

A stale version or source raises `mealdeck_recipe_edit_conflict` before any
recipe, archive or audit write. Conflicts require reloading and reviewing the
saved record. An unconfirmed reply is also held for reload; it is never silently
retried. Lock waits are limited to three seconds.

## What history proves

Every new checked save records its **new** recipe version in
`mealdeck_private.recipe_version_snapshots`. It captures the actual ingredient
metadata under the same source locks, together with yield, preparation time,
instructions, quantities, waste, product identity/name, actor and save time.
Application roles have no table access. Update, delete and truncate triggers
protect the append-only snapshot records. Subsequent ingredient renames,
allergen changes, archival or recipe edits leave these records unchanged.

Existing `mealdeck_ops_recipe_history` entries contain ingredient IDs and
quantities but omit the original names, units and allergens. They remain labeled
`legacy_incomplete`. The history reader does not join present ingredient names
onto an old version or imply that metadata observed today existed when that
version was originally saved. When a version has a genuine new capture, history
prefers that capture over its duplicate legacy quantity archive.

The history endpoint uses descending version pagination with up to 50 entries
per call. Its cursor is the last returned recipe version. It does not modify or
restore historical versions.

## Browser contract

`src/lib/mealdeck-recipe-edit.ts` defines and validates the web editor contracts.
It is a separate web module; shared native catalogue types do not import its
schemas or browser dependencies.

The RPCs are:

```text
mealdeck_ops_recipe_detail(p_tenant, p_location, p_item)

mealdeck_ops_save_recipe_checked(
  p_tenant, p_location, p_item,
  p_expected_version, p_expected_basis,
  p_yield, p_prep, p_instructions, p_ingredients
)

mealdeck_ops_recipe_history_checked(
  p_tenant, p_location, p_item,
  p_before_version = null, p_limit = 20
)
```

Detail and save return the same scoped version-1 envelope: item identity/name,
current recipe or null, source ingredient records, whether the current recipe
version has a captured snapshot, and source-list limit/completeness. Writers
receive the first 1,000 ingredient records plus all current recipe ingredients;
readers receive the current recipe sources. Missing catalogue choices are
reported explicitly.

Yield, quantity and waste values are decimal strings. Yield and quantity permit
three decimal places; waste permits two. The client rejects implicit rounding,
exponent notation, duplicate ingredients and unreviewed or inactive proposed
sources. Result verification checks the exact tenant, kitchen, product, new
version, recipe identity, saved method/amounts and captured source metadata.
Generic success values or malformed replies do not confirm a save.

The replacement `OpsRecipePanel` lives in
`src/components/ops/recipe-manager.tsx` and accepts the existing recipe, ingredient,
menu, scope, permission, reload and notice props, plus optional `onDirtyChange`
and `onBusyChange` callbacks. Parent refreshes do not replace the local draft.
Dish changes require explicit discard when a draft or uncertain save exists.
Reload retains the draft for comparison; explicit discard or a confirmed save
resets it. The editor separates current ingredient records from historical
captures and labels missing historical metadata. It provides no recipe restore
or implicit food-information publication action.

A retained draft also retains the ingredient records and units it originally
used. If reload finds changed proposed sources, saving stays blocked until the
operator selects **Use current ingredient sources** after reviewing the old and
new records. Accepting a unit change or missing source clears only that line's
unsent quantity, preserving the method, other lines and waste percentage. It
never relabels a gram quantity as millilitres or silently converts a number.
Selecting a different ingredient also clears its quantity. Equivalent decimal
forms such as `2.5` and `2.500` compare equal when recovering a saved draft.

Each saved recipe increments the existing canonical version. That changes the
food-information source fingerprint and requires a new human review of any
previous approval. Ingredient declarations are never inferred from recipe lines.

## Verification

```sh
bun test tests/mealdeck-recipe-edit.test.ts
node tests/postgres/recipe-edit-behavior.mjs
node tests/postgres/recipe-edit-behavior.mjs --native
```

The SQL runner installs the actual independent foundation, public menu, food
information and ingredient guards in a disposable database. It verifies
dependency refusal, permissions and legacy API retirement, exact source/version
conflicts, safe first creation, inactive ingredient removal, history pagination,
immutable captures, transaction rollback, current identity/MFA and food-review
invalidation.

The native runner additionally exercises real PostgreSQL row-lock waits between
connections: simultaneous creation, concurrent edits, an ingredient change
committed while a recipe save waits, ingredient locks held through snapshot
capture, authorization revoked while waiting, and newly enrolled MFA. It uses
the existing `MEALDECK_KDS_TEST_DATABASE_URL` safety checks and requires an empty
localhost database named `mealdeck_kds_test*`. Its CI matrix suite is
`recipe-edit`.
