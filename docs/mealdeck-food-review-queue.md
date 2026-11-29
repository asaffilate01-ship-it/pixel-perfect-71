# Scoped food-review queue

## Purpose and authority

The queue gives permitted staff one current view of base-dish review work across
the products they can inspect. It uses the existing independent MealDeck
catalogue and food-information records. It does not publish new catalogue SKUs,
change product availability, infer an allergen declaration or send a message.

`mealdeck_ops_food_review_queue` requires a current verified, nonanonymous,
nondeleted, nonbanned Auth user, an active kitchen in the independent MealDeck
installation, current kitchen `menu.read`, and the enrolled-MFA check. An API
request must execute as `authenticated`; anon and service-role execution is
revoked. Its private authority helper is not directly executable by API roles.

Product visibility follows the existing food reviewer: global `menu.read` can
inspect the tenant's products; a kitchen-only reader can inspect products with a
station route or an explicit MealDeck channel rule for that kitchen. An explicit
hidden channel rule still permits inspection. The SQL filters this scope before
calling the shared source-summary helper. Brand choices and counts obey the same
scope. A guessed product or brand identifier does not widen it.

The authority helper is volatile and is checked again before returning the
result. A private fingerprint of the visible product IDs is also compared with
a fresh scoped read, including current global-read permission. A revoked role,
a downgrade to local access, or a removed route/channel rule while the read
waits prevents an earlier wider scope from being returned, including its counts
and brand choices. The fingerprint is not returned or used as a data-snapshot
claim. This is a read operation; it takes no product or ingredient row locks and
performs no record or audit writes.

## Review states and source reasons

| Queue state | Meaning                                                                                                                                |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `empty`     | No food-information revision has been saved.                                                                                           |
| `draft`     | The latest saved declaration is private and unreviewed. This also covers an explicitly withdrawn review.                               |
| `stale`     | The current declaration was reviewed, but its saved source fingerprint differs from the current product, recipe or ingredient sources. |
| `reviewed`  | The reviewed declaration's fingerprint matches the current sources.                                                                    |

The queue uses `mealdeck_private.food_review_summary` from the history operation,
so its classifications and source comparisons agree with the detailed reviewer.
Captured comparisons can identify changed product details, an added/removed or
changed recipe, added/removed ingredient lines, changed ingredient details and
changed ingredient source revisions. The comparison is with the most recent
retained reviewed revision; a later private draft can still show source changes
since that review.

Legacy declarations have only an opaque saved fingerprint. A changed legacy
review reports `legacy_source_unknown`; it does not invent which ingredient or
recipe field changed. Unchanged legacy records retain `coverage: legacy`, not
`captured`. A record without a retained prior review has `coverage: none`.

The rows contain product/brand/category labels, revision and review/update times,
the current source fingerprint, reason codes, and current kitchen settings.
They contain no declaration text, private supplier evidence, source documents,
ingredient IDs, recipe quantities, costs or reviewer identity. The authorized
detail/history endpoints are separate reads.

`productActive`, `kitchenVisible` and `hasKitchenRoute` are operational settings.
The visibility flag uses the existing channel-rule default when no rule exists.
None of these flags proves that a product is included in the reviewed storefront
SKU mapping, orderable now, or safe for a particular customer's requirements.
The existing public projection and configured-order boundaries are unchanged.

## Exact RPC and client contract

The read accepts:

| Parameter                | Meaning                                                                                                                              |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `p_tenant`, `p_location` | Requested independent business and kitchen UUIDs.                                                                                    |
| `p_state`                | `all`, `empty`, `draft`, `stale` or `reviewed`. Default `all`.                                                                       |
| `p_search`               | Literal, case-insensitive substring of product, brand or category name; at most 100 characters. `%` and `_` are ordinary characters. |
| `p_brand`                | Optional brand UUID; null means all authorized brands.                                                                               |
| `p_cursor`               | Null for the first page, otherwise `{afterId, queryKey}` from a prior page.                                                          |
| `p_limit`                | Whole number from 1 to 50. Default 25.                                                                                               |

The version-1 response binds `tenantId`, `locationId`, `actorId`, `filters`,
`cursor`, `limit` and `queryKey` to that request. `checkedAt` records the server's
read time. `counts` contains the full current authorized scope before search,
brand or state filters: `total`, `empty`, `draft`, `stale` and `reviewed`.
`matchingCount` counts all current matches for the exact filters, before the
cursor. Neither count is derived from the loaded page or the legacy menu's
750-product limit.

Rows are ordered by ascending canonical product UUID. `nextCursor` is null at
the end or names the last returned row with the same query key. The key binds
actor, tenant, kitchen, exact filters and page size. It is not a secret or an
authorization token. A cursor for another actor, scope, filter or page size is
rejected, even if that actor can otherwise access both kitchens.

Every page is a **new current read**, not part of a frozen report. Counts and
states may change between pages. A new or newly matching product whose UUID is
before the cursor requires a refresh from the first page. A later page can be
empty while `matchingCount` remains positive. The UI must describe current
counts and the last check time and offer refresh; it must not imply a complete
point-in-time export or silently manufacture a zero total from a failed request.

`brandOptions` contains at most 100 authorized brand identities, ordered by name
and UUID. `brandCount` and `brandsTruncated` disclose that bound. Selected review
details remain a separate scoped read and do not depend on an item being present
in the current queue page or legacy menu list.

`src/lib/mealdeck-food-review-queue.ts` exports `readFoodReviewQueue`,
`parseFoodReviewQueuePage`, and the scope/filter/cursor/page/row types. The strict
client checks scope, request filters, cursor, limit, current timestamp, unique
ordered IDs, state consistency, count arithmetic and brand truncation. Unknown
fields, including accidental private fields, invalidate the response. An
unavailable or uninstalled queue is not replaced by the capped legacy menu.

## Installation and verification

Install the reviewed additive operations only against the independently verified
MealDeck database. The queue installer rejects API-role installation, Dishbee,
the wrong installation profile and a missing shared history helper. The order is
the existing food-information operation, ingredient provenance and checked
recipes, then `20261129_food_review_history.sql`, then
`20261129_food_review_queue.sql`. Both new operations are repeatable and reload
the PostgREST schema cache. No historical migration needs modification.

The queue adds functions only. The scoped reads use the existing tenant/product
unique keys and route/channel-rule primary keys. It calculates source summaries
once for each visible product in a materialized relation; it does not execute a
per-row authorization RPC or fetch private evidence into the browser.

Focused verification commands:

```sh
bun test tests/mealdeck-food-review-queue.test.ts tests/mealdeck-food-review-history.test.ts
node tests/postgres/food-review-queue-behavior.mjs
node tests/postgres/food-review-queue-behavior.mjs --native
```

The Bun suite checks strict transport/state boundaries, malformed and stale
responses, private-field exclusion, cursor ordering, changing live counts and
the absence of legacy fallback. The disposable SQL suite checks installation and
grants, all review states, literal filters, local scope and MFA, cursor binding,
805 matching products beyond the legacy cap, bounded brands, unchanged
operational records, and native reads blocked while permission is revoked,
global access is reduced to local access, or a local route/channel rule is
removed.
Native mode uses the shared explicit empty-localhost database guard. It never
opens a production project or provider connection.

CI logs are the execution record for native and browser checks. Source merge,
build and disposable tests do not establish live SQL installation or production
staff acceptance. The reviewer and workspace integration have separate browser
coverage for draft preservation, source rechecks and deliberate review actions.
