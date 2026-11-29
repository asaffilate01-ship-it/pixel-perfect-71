# Product ingredients and allergen review

## Implemented scope

The Operations product editor now has an Ingredients & allergen review panel. A staff member with global menu-write permission can save a private draft or explicitly publish reviewed information for the standard base dish. The record contains optional serving text, ingredient text, separate Contains and May contain selections, preparation/cross-contact information and a private supplier/recipe evidence reference. Publishing requires an explicit human attestation and nonempty ingredients, cross-contact assessment and evidence.

The selections use the 14 FSA allergen groups. Staff instructions ask for the specific cereal/nut and compound ingredient names in the ingredient text. Empty lists are distinct from an unreviewed record; neither state creates an allergen-free, vegan, halal or other dietary suitability claim. No product declaration, portion, recipe or allergen data is seeded or inferred from product names.

Reviewed customer information appears in the actual item customiser's Review step. It is explicitly base-dish information: sauces, sides, drinks, extras and substitutions require confirmation of the exact combination. Missing, malformed, draft or stale information shows that the ingredients and allergens have not been confirmed. The previous “when we launch” allergy wording is removed from this live review.

This release does not provide a complete configured-order allergen matrix or delivery/packaging declarations. Modifier-specific evidence, choice composition, receipt/handoff declarations, supplier specification attachments, expiry review reminders and dietary claims need their own reviewed flows. The product screen does not claim that software alone establishes food-law compliance.

## Backend and authority

Install `deploy/mealdeck/operations/20261129_product_food_information.sql` only in the independently verified MealDeck database, after the existing public-menu read function and recipe/ingredient foundation. It is a guarded additive operation, not a historical migration rewrite. The installer rejects the Dishbee schema, the wrong independent profile and ordinary API roles. It creates no food records and changes no product prices, ordering settings, payments, purchased snapshots or kitchen orders.

The private `product_food_information` table has RLS enabled and no direct grants to anon, authenticated or service-role clients. Authenticated RPCs recheck current verified/nonbanned Auth identity, current kitchen-scoped menu read permission, exact product scope and enrolled MFA. Writes additionally require global menu-write permission. The UI is not an authorization boundary.

Every save locks the canonical product row, rechecks current authority after any lock wait, checks the previous food-information revision and the current source fingerprint, then saves and audits the new revision in the same transaction. The authority helper is volatile so this second check sees permissions revoked while the save was waiting. A conflict or uncertain response leaves the draft on screen and requires a saved-record reload before another attempt. A reload preserves a local draft for comparison and clears its review attestation. Changing any field or allergen selection also clears the attestation. The existing product-selection and browser-unload warnings include an unsaved food-information draft.

When a refreshed master product changes its name, description or legacy allergen list, the food panel clears attestation and rechecks the saved review without remounting or discarding a dirty draft. A collapsed panel waits until reopened, and an active request finishes before the refresh starts. Failed refreshes require an explicit retry.

The fingerprint includes the recipe version/content/time and each linked ingredient's current name, unit, allergens, active flag, quantity, waste and update time. Recipe or ingredient changes require another review, including an ingredient changed and then restored to its former values. A small product-change trigger advances a private version when a dish name, description, legacy allergen array or dietary metadata changes; restoring the original values does not silently revive approval. Price-only and kitchen-visibility changes do not invalidate the declaration.

Saving as a draft withdraws reviewed publication. Review state is not automatically promoted by a matching recipe, a populated legacy allergen array or a successful save of unrelated product details.

## Public projection and compatibility

`mealdeck_public_menu_with_food_information()` obtains the existing `mealdeck_public_menu()` response unchanged and enriches only its already-published products. It exposes reviewed base-dish fields only when their source fingerprint still matches. Draft documents, private evidence, reviewer identity, source fingerprints, recipe quantities and costs stay private. The existing public catalogue function remains unchanged.

The application requests the enriched RPC. Only PostgREST `PGRST202` (extension not installed) permits fallback to the previous catalogue RPC; the customer still sees unconfirmed food information. The operation notifies PostgREST to reload its schema cache after the new functions are committed. Authorization errors or other failures from an installed projection fail closed. The application validates and strips the food record again at its server and browser boundaries.

Source merging does not install this operation or prove production readback. Production installation and a real authenticated save/public-read/withdrawal check remain separate from source, build and disposable test verification.

## Remaining catalogue and ingredient work

Operations already stores canonical product names/descriptions/prices/visibility, recipe versions, ingredient amounts and ingredient stock movements. The new review is independent of those records and never silently converts them into a customer declaration.

New products created in Operations remain internal inactive catalogue drafts. Kitchen routing and activation alone do not publish them: the current storefront uses reviewed source SKU/choice mappings. The editor now states this boundary. A fully dynamic, reviewed product/choice publication workflow is a separate phase; this release does not widen the storefront allowlist.

Ingredient creation and the existing backend upsert remain as before. A complete ingredient editor with supplier evidence, audit/revision controls and downstream review notices remains outstanding. Recipe editing still uses its existing version-history workflow; recipe-to-product allergen inference is deliberately absent.

## Verification

- `bun test tests/mealdeck-food-information.test.tsx tests/mealdeck-public-menu-server.test.ts tests/mealdeck-public-menu.test.ts tests/mealdeck-menu-manager.test.ts` exercises unknown/reviewed/empty states, malformed input, private-field stripping, source hydration, missing-extension compatibility, exact-product binding, explicit attestation and saved-result verification.
- `node tests/postgres/product-food-information-behavior.mjs` uses synthetic data in a disposable PGlite database and checks installer guards, repeatability, unchanged existing menu/products, RLS/grants, role/scope/MFA, validation, atomic stale-write rejection, audit, withdrawal, source invalidation and public visibility.
- The same SQL runner supports `--native` against the existing explicitly empty localhost test-database guard, with real multi-session stale-write and revoke-while-waiting checks. The latter proves that revoking a waiting writer's access prevents both record and audit changes. A passing emulated test does not replace those native results.
- Root release verification adds TypeScript, production build and isolated browser fixtures for operator and customer views.

## References reviewed for this implementation

- [FSA allergen guidance for food businesses](https://www.food.gov.uk/business-guidance/allergen-guidance-for-food-businesses)
- [Food allergen labelling and information requirements: technical guidance](https://www.gov.uk/government/publications/food-allergen-labelling-and-information-requirements-technical-guidance/food-allergen-labelling-and-information-requirements-technical-guidance)
- [GOV.UK running a food business: allergies](https://www.gov.uk/running-food-business/allergies)
- [Supabase database functions](https://supabase.com/docs/guides/database/functions)
- [Supabase changelog](https://supabase.com/changelog.md)
