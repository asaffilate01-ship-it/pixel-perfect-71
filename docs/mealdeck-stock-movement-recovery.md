# Stock movement recovery — 29 November 2026

## Implemented scope

The Ingredients & stock workspace can record a generic stock movement and inspect
the most recent movements for a selected ingredient and kitchen. A new movement
uses the ingredient's current saved name, base unit and source update timestamp.
The browser and database both preserve quantities exactly to three decimal places.
No movement is inferred from an order, recipe, supplier invoice or physical count.

This workflow does not post a supplier payment, create a procurement receipt,
deduct recipe consumption automatically, change catalogue availability or establish
the quantity physically on hand. Existing purchasing and batch workflows retain
their own transaction records. Entering their movement again here would be a
separate manual record; request identity prevents duplicate retries of the same
request, not duplicates deliberately entered under a new request.

## Exact quantities and source binding

New entries preserve the existing manual movement limit of **1,000,000 base units
in either direction**. Decimal text is parsed before any floating-point conversion.
For example, `0.125` becomes the integer `125` thousandths; `-0.001` becomes `-1`.
The writer receives canonical integer text and divides an exact PostgreSQL numeric
value by 1,000 before inserting into `numeric(14,3)`. There is no intermediate
rounded numeric argument.

A fourth fractional digit, exponent, comma, hexadecimal value, zero or excessive
magnitude is rejected. `1.0000` is rejected even though its fourth digit is zero;
the interface does not silently round or discard precision. Historical movement
rows can use the column's full precision and are displayed using integer
thousandths, without limiting them to the new-entry range.

| Movement type                   | Required direction               |
| ------------------------------- | -------------------------------- |
| Opening, purchase, transfer in  | Positive                         |
| Production, waste, transfer out | Negative                         |
| Adjustment                      | Either direction, excluding zero |

The selected ingredient's history RPC supplies a fresh `{name, unit, updatedAt}`
source. The complete timestamp string, including fractional seconds and UTC
offset, remains unchanged in the saved request. The database locks the canonical
ingredient, compares that exact source and requires an active ingredient and
kitchen before recording a new movement. A changed name, unit or source timestamp
causes a conflict; an archived ingredient cannot receive a new entry.

The form retains an unsent quantity and reference when background data changes.
It continues to bind those values to their original source and blocks recording
until the operator explicitly uses the current ingredient details, which clears
the unsent entry. Switching ingredients with unsent content requires a deliberate
discard. The form also offers an explicit discard action and warns before leaving
with an unsent or unresolved request. A saved request is never edited by these
unsent-draft controls.

## Persist before sending, recover the original request

The browser saves the request UUID, actor, kitchen, ingredient, source snapshot,
exact quantity, reason and note before sending the write. Session-storage failure
prevents dispatch. An unresolved request cannot be replaced with different details.

The server derives the actor from the current authenticated session; a client
cannot choose another actor. A transaction-level advisory lock is scoped to the
tenant, kitchen, actor and request UUID. The first successful call creates one
movement, its immutable request association and its audit entry atomically.
Repeated calls with exactly the same document return the original movement.
Changed details under the same request are refused.

A lost response keeps **Saved stock movement awaiting confirmation** visible.
Reloading checks the saved request's status; it does not resend it automatically.
The operator can check again, explicitly retry the same movement, or close an
unused request. Confirmation requires the original actor/kitchen/request identity,
ingredient, signed quantity, reason, note and saved source snapshot.

Status and closure share the writer's request lock. If the movement already
committed, closing returns that original result. If closure wins first, a retained
tombstone prevents a delayed save from creating a movement. A plain “not recorded”
response does not clear recovery evidence. Closing does not reverse or delete an
already recorded stock movement.

Original recorded requests remain recoverable after the ingredient is renamed or
archived, or the kitchen becomes inactive, provided the actor still has current
inventory permissions. Recovery returns the name and unit saved with the movement;
it never rewrites them to the current ingredient metadata. New writes still
require active current source rows.

Session storage survives refresh in the same browser tab. It is not cross-device
backup. The interface asks staff to keep the tab open until uncertainty is
resolved. Losing storage does not delete a committed movement: staff must review
the ledger before re-entering an uncertain event. Corrections are explicit new
reviewed movements, not edits to original request identities or saved quantities.

## Recent history and evidence limits

The read-only history response includes the exact ingredient/kitchen scope,
current ingredient metadata, server timestamp, total matching count and at most
the latest **100** movements. The interface discloses truncation and says when
older records remain outside the visible list. This is not a complete export or
a stock balance.

New recovery-backed movements include their saved ingredient name, unit and
source timestamp. Older movement rows that lack such a snapshot return
`snapshot: null`; the table explicitly says that their historical name/unit was
not saved. Current metadata is not substituted for missing historical evidence.
Recorded timestamps are displayed using Europe/London. Notes are rendered as
text, and legacy multiline notes remain readable.

History and new writes use the existing ingredient-visibility rule. A kitchen reader can inspect
an ingredient with a local movement or a recipe routed to that kitchen; global
recipe-read or kitchen cost-read permission also grants the existing broader
visibility. Knowing an otherwise-unlisted ingredient ID does not grant its history.
New movements require that same visibility after acquiring the ingredient lock,
as well as current inventory write permission. Original recorded request recovery
is resolved before this new-entry check and remains available after archival.

## Additive installation and authority

Install these reviewed operations in order on the independently verified MealDeck
database, with the existing public-menu and operations foundation already present:

1. Product food information, if not installed:
   `deploy/mealdeck/operations/20261129_product_food_information.sql`.
2. Ingredient provenance and canonical/reference guards:
   `deploy/mealdeck/operations/20261129_ingredient_provenance.sql`.
3. Stock movement recovery:
   `deploy/mealdeck/operations/20261129_stock_movement_recovery.sql`.

The stock installer requires the active canonical ingredient guard and the stock
reference guard. These also protect a legacy owner-run unit edit whose original
reference check happened before waiting for a new stock movement. The installation
refuses a different independent profile, the Dishbee schema, ordinary API roles or
missing dependencies. It is transactional and repeatable and does not rewrite
historical migrations or stock rows.

| RPC                                 | Purpose                                                                                                    |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `mealdeck_ops_stock_movement_list`  | Current `inventory.read`; selected ingredient and kitchen, explicit history coverage and current source.   |
| `mealdeck_ops_record_stock_v2`      | Current `inventory.read` and `inventory.write`; record or recover the exact immutable request.             |
| `mealdeck_ops_stock_request_status` | Current `inventory.read` and `inventory.write`; original result lookup or explicit unused-request closure. |

Each RPC verifies current confirmed, nonanonymous, nondeleted, unbanned Auth
identity, current kitchen permissions and enrolled MFA. A verified enrolled
factor requires AAL2. API-role execution is limited to authenticated callers;
anonymous and service-role clients have no grant. The private request table has
RLS enabled and no direct API privileges. Private helpers have no API execution
grant. Security-definer functions use an empty search path.

The authorization helper is deliberately **VOLATILE**, so checks after a lock
wait observe a committed permission revocation. New records lock in this order:
request advisory lock, active kitchen row in SHARE mode, canonical ingredient row
in SHARE mode. Ingredient editors do not acquire stock request locks. Existing
requests are resolved before taking ingredient locks, allowing original recovery
after archival. Status and closure take only the request lock.

The operation preserves the old `mealdeck_ops_record_stock` definition but revokes
its direct execution from public, anon, authenticated and service roles. This is
a coordinated database/UI rollout: the updated interface exclusively uses the new
writer, and an older client can no longer bypass request identity or current MFA
checks. Missing setup blocks new writes with a setup message; there is no fallback
to the unchecked writer. Existing read functions and procurement's transactional
inserts are preserved.

Retain movement associations and closed-request tombstones during rollback or
maintenance. Deleting them would remove retry evidence. Source merge, database
installation and live operator acceptance are separate results.

## Verification

- `bun test tests/mealdeck-stock-movement.test.ts` covers exact decimal parsing,
  precision boundaries, sign rules, canonical RPC arguments, strict scope and
  history coverage, immutable storage, corrupt/failed storage and original-result
  identity/source validation.
- `node tests/postgres/stock-movement-recovery-behavior.mjs` installs the real
  independent schema and required operations in a disposable PGlite database.
  It exercises dependency guards, RLS/ACLs, revoked legacy execution, exact
  thousandths, sign/input rejection, replay and closure, archived-source recovery,
  101-row history, unknown legacy snapshots, current Auth/permissions/MFA,
  inactive kitchens and audit-failure rollback.
- The same runner with `--native` retains the empty-localhost database guard and
  adds independent-session retry and close/save races, permission revocation
  during both request and ingredient lock waits, and concurrent ingredient unit
  changes/archival. Embedded execution alone is not native concurrency evidence.
- Root release checks cover TypeScript, lint, production build, coordinated
  ingredient/recipe installation and browser recovery/navigation/accessibility.

The tests use synthetic records and do not contact a live MealDeck database,
supplier or payment provider. Successful tests do not establish live installation,
physical stock accuracy or an accounting posting.

References checked: [PostgreSQL numeric types](https://www.postgresql.org/docs/17/datatype-numeric.html),
[PostgreSQL explicit locking](https://www.postgresql.org/docs/17/explicit-locking.html)
and [Supabase database functions](https://supabase.com/docs/guides/database/functions).
