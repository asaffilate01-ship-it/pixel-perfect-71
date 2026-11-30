# MealDeck simple-product publication — 30 November 2026

## Delivered scope

This phase gives Operations a complete path for a new standalone product in one
of MealDeck's five existing brands and an approved existing menu section:

1. Create an inactive internal draft through a retained, actor-scoped request.
2. Open that exact saved product directly, independently of the legacy bounded
   menu list.
3. Inspect and set the kitchen preparation route, availability and price.
4. Have an authorised person review the base-dish ingredients, allergen
   declaration, preparation assessment and evidence.
5. Inspect the current customer preview and explicitly publish it.
6. Discover, add, edit and restore the product in the current customer or staff
   catalogue, then obtain a canonical kitchen quotation.
7. Withdraw publication while retaining its identity, immutable history and
   already purchased records.

This is a source release and guarded database installation package. A source
merge alone does not install the SQL, update a hosted runtime or update an
installed native app. No live database, supplier order, financial settlement or
real provider payment is changed by the fixtures in this release.

## Product boundaries

The supported brands remain Tavo Chicken, Moktl, Load'd, Skorch Burgers and
Souvano. Stable section slugs are the existing reviewed source sections; a
renamed display label does not create a new section identity. No new brands,
future kitchen activation or delivery approval is implied.

Each new product receives a separate server-generated `md-simple-<UUIDv4>`
public identity. The UUID is independent of its private canonical item ID.
Names and prices are editable; the public identity is never recycled. Existing
products with another SKU are not automatically converted or published.

A simple product has no modifier-group links, price variants, included-choice
bindings, cross-brand replacement role or attached extras. Other products can
be added as separate basket lines. The existing approved dishes retain their
choices, portion/flavour matrix, replacements and exact stock-linked included
drinks. Section placement cannot give a new product those configurations or
infer ingredients, included sides, dietary claims or an exact food photograph.

There is an explicit limit of **100 publication memberships per kitchen** in
this version. Hidden or temporarily ineligible published products still occupy
a place until withdrawn. The public response also retains its existing
256-item bound. Exceeding a bound fails explicitly; products are never silently
truncated to make the response fit.

## Four distinct states

| State                  | Meaning                                                                                                                                     |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Publication membership | Staff explicitly included this exact simple identity in the customer catalogue.                                                             |
| Kitchen availability   | Product, brand and category are active; this kitchen's channel visibility is enabled; at least one current active preparation route exists. |
| Food review            | A human-reviewed declaration matches the current product and ingredient/recipe sources.                                                     |
| New ordering admission | Publication, kitchen/channel status, customer/staff authority and existing checkout/payment gates all pass.                                 |

First publication requires a current reviewed food declaration and current
kitchen prerequisites. A later source change can suspend new orders without
deleting membership or history. A name, description or food-source change
uses the existing food-review invalidation rules and needs a fresh human
review. A price-only or stock-only change does not itself invalidate that
review. Ordinary price edits do not require another publication revision.

Every fresh quote and first order materialisation independently checks current
eligibility and canonical prices. Already prepared provider attempts, frozen
group orders, confirmed cash orders and purchased receipts retain their
original recovery and financial records. Withdrawal never reports an existing
provider payment as cancelled.

## Operations recovery

Creation stores a request UUID under the current actor, business and kitchen
before sending. The database records one original document and resulting item.
An exact retry returns that item; a different document under the same request
is rejected. After an uncertain response, staff can check the original request
or close an unused request atomically. There is no automatic replacement
creation. A confirmed item opens by direct scoped detail even if omitted from
the old 750-row menu list. A minimal confirmed-product bookmark is retained
before the unresolved request is cleared. If the first detail read fails,
reloading still offers that same saved product without another creation.

Older SKU-null internal drafts require an explicit preparation action to
reserve a separate public identity. This does not publish, activate or change
their prices. Publication compares the exact inspected preview basis and
revision under locks. A concurrent change requires reloading and reviewing
the current product. An exact original publish/withdraw retry can recover its
immutable receipt without making another revision.

If an unrecorded publication request can no longer pass its original basis,
staff can explicitly close that exact action. The close operation serializes
against the original writer: it returns the original receipt if the write
committed first, or permanently closes the unrecorded attempt. A delayed copy
cannot publish even if the visible product fields later return to their old
values. Closure changes the private preview basis so another reviewed action
can proceed, without changing membership, publication revision or prices. No
replacement action is sent automatically.

The publication history preserves the original preview and action evidence.
It is read-only and paged. Re-publishing a withdrawn product is a new action
against today's state; it cannot restore an old price or obsolete allergen
claim by replaying history. Confirmation of a saved action remains distinct
from a successful subsequent refresh.

Global `menu.write`, verified current Auth and the existing enrolled-MFA rule
are required for creation and publication writes. Authority is checked again
after lock waits. Ordinary visibility and route changes retain the existing
kitchen-scoped `menu.write` capability, with verified Auth/MFA and the same
post-wait permission check. The checked route operation retains the existing
restriction against changing preparation routes while that product has active
kitchen orders. Legacy blind menu, creation, visibility and route API write grants are
retired when the checked replacements are installed; their historical SQL
definitions remain in source.

## Public and ordering contracts

`mealdeck_public_menu_with_publications()` composes the existing source public
menu and food-information projection with eligible simple products. The
server accepts only explicit version-one simple publication metadata with an
approved brand and section. It strips private fields and rejects duplicate
identities, malformed declarations, unexpected choices and unsupported
replacement or promotion data.

Only a missing RPC (`PGRST202`) permits falling back to the prior food-aware
projection and then the oldest public-menu projection. An installed function
that errors does not silently downgrade to a different catalogue.

For a new selection containing reserved simple identities, the server reads
`mealdeck_checkout_simple_products` using its own configured tenant/kitchen and
service client. It checks the exact requested identities, scope, brand,
section and revision. Browser prices, supplied catalogues and publication
flags never establish authority. Ordinary source-only selections require no
additional registry request and retain their existing canonical hashes.

The database pricing entry point independently checks simple publication and
source state under locks, then calls the full preserved canonical pricing
chain. This covers fresh online, cash, Terminal and group-order materialisation
even if the product is withdrawn between the registry read and quotation.
WhatsApp handoff uses the same server admission; a saved original handoff hash
and prepared payment recovery remain separate from new selection validation.

Saved baskets and favourites retain well-formed simple draft identities before
the menu is loaded. A withdrawn product remains visible as an unavailable,
removable choice; it cannot erase unrelated valid basket lines or become a
price source. Existing basket expiry and transfer-integrity rules still apply.

### Native compatibility

An installed older Terminal client requesting `{ action: "catalogue" }`
continues receiving the established source catalogue. The updated client
explicitly requests `catalogueVersion: 2` and validates a current hydrated
catalogue. Unknown versions are rejected. Every composer lookup, price
calculation and basket mutation uses that accepted catalogue; unavailable
items can be removed without a missing-item assertion crash.

This protocol is independent of Stripe device acceptance. Successful Android
or iPhone compilation does not prove installation or an actual Tap to Pay
transaction on a physical device.

## Purchasing integrity fix

The separate `20261130_purchase_ingredient_unit_guard.sql` operation prevents
an ingredient's base unit from changing while any purchase line references it.
This includes draft, unreceived and cancelled purchase orders. Existing
purchase quantities and received quantities are preserved. Names and other
ordinary ingredient edits remain supported.

Purchase-line insertion/rebinding takes a shared lock on the exact ingredient.
A competing unit editor waits and sees a newly committed reference before it
can change the unit. An unreferenced ingredient can still change unit. The
existing ingredient provenance guard and audit function remain unchanged.

This prevents reinterpretation of saved purchase quantities. It does not
retroactively invent historical supplier/unit snapshots or supply expected
versions for every older procurement form. Full source-bound purchase lines,
durable receiving recovery, purchasing workspace protection and reconciled
financial exports remain separate next work. Existing Financials totals,
expense recovery and supplier invoice approval behavior are preserved.

## Installation and acceptance

Use only an independently verified MealDeck database with the
`mealdeck-independent-v1` installation and 313 Brands Ltd business identity.
The guarded operations explicitly reject Dishbee/shared schemas and API-role
installation. Do not run a fresh bootstrap against an existing application.

The simple-publication operation follows the existing independent checkout,
public-menu and exact included-drink stock pricing chain, plus these completed
Operations extensions:

- `20261107_coke_public_manifest.sql` (current Coke identities and exact included-drink stock bindings)
- `20261129_product_food_information.sql`
- `20261129_ingredient_provenance.sql`
- `20261129_recipe_edit_guard.sql`
- `20261129_food_review_history.sql`
- `20261129_menu_master_edit_guard.sql`

Install `deploy/mealdeck/operations/20261130_simple_menu_publication.sql`
atomically after those dependencies and before publishing its matching staff
UI. Its exact pricing-chain guard must pass; do not alter a recorded hash to
force installation over an unreviewed live definition. The purchase-unit
operation requires the existing procurement tables and ingredient provenance
guard and can be installed independently of catalogue publication.

On staging, use synthetic products to verify creation/recovery, current route,
human food review, preview, publication, public display, basket persistence,
canonical quotation, withdrawal and recovery of an already prepared order.
Confirm permissions and namespace isolation before applying the same reviewed
operation to the verified MealDeck deployment. Do not seed real allergen or
supplier declarations from the synthetic fixtures.

## Verification evidence

The release's reproducible gates are:

- Strict publication/creation contracts and recovery tests.
- Browser/native consumer and current server registry tests, including mixed
  saved baskets, withdrawn items, safe food presentation and legacy Terminal
  capability negotiation.
- Real HTTP-handler → named Supabase RPC → disposable PostgreSQL integration
  for public menu, online, cash, Terminal and group selection, first
  materialisation and original recovery after withdrawal.
- Additive-install, immutable history, canonical pricing and permission tests
  in PGlite, plus native PostgreSQL concurrency tests for publication/source/
  authority races and purchase reference/unit changes.
- Actual Operations and customer screens in Chromium and WebKit at 320, 390,
  768 and 1440 pixels, with keyboard, accessible controls and overflow checks.
- TypeScript, focused lint, production build and existing native compilation
  workflows.

Final executed results and the reviewed merge are recorded in the pull
request. This document does not assert a live SQL installation, hosted
deployment or physical-device acceptance.
