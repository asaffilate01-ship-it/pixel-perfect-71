# Saved marketplace order history

The active marketplace board is deliberately bounded to 200 orders and normally
removes handed-over/cancelled source orders after 24 hours. Its search only covers
those loaded records. A saved uncertain acceptance or ready request can outlive
that window. **Saved history** provides a separate way to find the retained order
and its original food and command evidence, regardless of age.

## Staff workflow

Open Marketplace orders, then **Saved history**. The initial **Needs checking**
view includes saved source holds, acceptance requests without source confirmation,
and ready signals without an acknowledgement. Cancelled and handed-over orders
remain in this view when one of those records is unresolved. An acknowledged
ready signal alone never changes the source order to handed over or delivered.

Choose Deliveroo, Uber Eats, Just Eat or all platforms. Search using the exact
marketplace display reference, including its original case and punctuation. A
shared reference can return more than one store/order; platform, station, brand,
date and original details distinguish them. No name, customer address or raw
provider identifier search is added.

The server returns 25 summaries per page, newest received first. Open an order to
read its complete frozen quantities, dishes, modifiers, notes, saved preparation,
packing and acceptance/ready records. The view shows dates and UK times because
these records can span several days. Return to the newest page to include new
arrivals. Each request reads the latest saved state; pagination is not a frozen
point-in-time database snapshot.

Saved history is read-only. It has no acceptance, preparation, packing, ready-send,
retry, reprint, courier booking, cancellation or handover controls. A saved
`sending` state means a confirmation is still missing; it is not evidence of a
currently running network request. Resolve uncertainty through the existing
approved source-reconciliation or merchant workflow. Reading or reopening the
record never resets its original command or resends it.

The existing active marketplace board remains the place for currently authorised
kitchen actions. History itself grants no kitchen release. Just Eat courier
reports retain their existing cancellation/withdrawal visibility rules; this
screen does not expose suppressed courier records.

## Access and installation

`POST /api/ops/marketplace/history` verifies the current Auth account, enrolled
staff MFA, same origin and the server-configured independent MealDeck kitchen.
The service-only SQL RPC separately verifies its actual database role, a current
confirmed and unbanned actor, `orders.read`, the independent installation and an
active shared kitchen. Staff who only have read permission can inspect history;
no finance or order-mutation permission is borrowed. Every page and detail read
repeats those checks.

The reviewed manual operation is
`deploy/mealdeck/operations/20261129_marketplace_saved_history.sql`. Apply it only
after independently verifying the MealDeck database and installing:

1. Marketplace ledger foundation.
2. Native observation board.
3. Native marketplace actions.
4. Just Eat courier evidence.
5. Marketplace kitchen preparation.

The operation adds the read function and scoped indexes. It does not replace the
active board, modify orders/commands, enable a connector or grant direct table
access. It is not a migration for Dishbee or Café 1. A source merge does not run
this operation. Before installation, the screen reports that saved history needs
setup and preserves access to the existing active feed.

History needs the existing independent backend configuration and server key. It
does not need provider credentials or new enable switches. Turning off provider
intake/actions/preparation/ready gates does not erase authorised access to saved
records. Withdrawn connectors and inactive stations remain searchable inside the
current authorised kitchen. Revoked staff access or an inactive kitchen denies
new reads.

## Bounded projection and pagination

List input allows only scope, platform, view, exact reference and a two-field
cursor. Detail input allows only scope and an internal order UUID. The server
supplies the actor. List queries select 26 ordered keys, return 25 summaries and
use the extra row only to report another page; there is no count-all or OFFSET.
The cursor preserves the original PostgreSQL timestamp, including microseconds,
and uses the UUID as a unique tie-breaker.

Responses omit private provider payloads, external store/order identifiers,
credentials, dispatch/readback tokens and actor details. Both SQL and strict
application schemas force every action capability off. The client verifies the
requested scope, filter, cursor, order and response time before displaying data.
Search/detail responses are private and non-cacheable. The interface keeps
history only in memory and discards results when its scope or filter changes.

## Verification and release evidence

The focused contract/HTTP suite covers precise pagination, wrong-scope and stale
responses, invalid references, disabled provider switches, current Auth/MFA,
private failure messages and rejected operational flags. Disposable SQL tests
cover more than 200 orders, terminal records older than 24 hours, scoped read
permissions, withdrawal, original food, read-only execution and unchanged direct
order and active-board authority. Synthetic browser fixtures cover history
navigation, pages, detail, empty/error states and narrow layouts in Chromium and
WebKit. Those fixtures use no customer data or provider requests.

Code publication, database installation and an observed authorised history read
in the independent MealDeck deployment are separate evidence. Keep existing
records during rollback; do not delete the command ledger to clear uncertainty.

Related: [saved kitchen preparation](mealdeck-marketplace-kitchen-preparation.md),
[native source actions](mealdeck-marketplace-native-actions.md), and
[own-driver dispatch recovery](mealdeck-driver-dispatch-recovery.md).
