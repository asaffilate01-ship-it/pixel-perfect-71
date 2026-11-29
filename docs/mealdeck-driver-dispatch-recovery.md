# Own-driver dispatch recovery — 29 November 2026

## Staff behavior

Delivery dispatch now distinguishes an open offer, a server-confirmed expired
offer, a declined offer and an accepted assignment. The previous board supplied
no offer deadline, so an expired `offered` row kept the driver chooser hidden
even though the existing atomic offer RPC permitted an explicit new offer.

For a verified expired or declined offer, staff choose an approved, on-shift
driver with no active job and press **Offer again**. The same existing RPC checks
the current driver, order, packing, assignment and expiry under its existing
locks. Expiry alone never sends a new offer, removes an assignment or books an
external courier. An accepted job never becomes available because the original
invitation deadline passed. Each new offer retains the next assignment revision
and the existing staff audit. Recent sent/declined events are visible in the card;
earlier events remain in the audit.

The board adds canonical order numbers, active-job counts, the current own-fleet
switch and an explicit notice when more than 25 ready jobs exist. An on-shift
driver with an active offered or accepted job does not appear as available. An
expired offer releases capacity for other jobs only; it keeps ownership of its
original order until staff use its existing recovery workflow.

Courier comparison remains available only before any own-driver assignment.
Declined and expired assignments do not enter Uber Direct/Just Eat Go comparison.
External booking ownership and provider recovery remain governed by the existing
separate ledger and guards. Customer fees, payment authority, KDS preparation,
sealed-bag handover, receipts and final delivery confirmation are unchanged.

## Freshness and private scope

Version 2 of `mealdeck_ops_driver_dispatch_board` includes the authenticated
kitchen scope, server time, assignment version and original offer deadline.
Expiry is derived from that server snapshot. A browser clock cannot release an
offer. Missing, mismatched, stale or future snapshots cannot enable recovery.

The UI serializes refresh requests and discards responses from an older request,
scope or unmounted screen. It retains saved assignment versions across missing
rows and stale replies. Equal versions cannot change the driver, state or known
offer deadline. A successful offer response may retain ownership before its
subsequent read supplies the actual server deadline. External booking results
retain their existing version handling. These UI checks support staff review;
every mutation still requires current server authority.

Older board responses remain supported for existing manual dispatch. They do
not invent active-job counts or offer deadlines. Recovery of expired/declined
offers requires the installed version 2 operation. A browser refresh does not
install it.

## Installation

Apply `deploy/mealdeck/operations/20261129_driver_dispatch_recovery.sql` as the
independent MealDeck database owner after the current own-driver, paid-order
number and courier-switchboard extensions. Keep the existing external courier
booking operation and its assignment exclusion triggers installed where used.
The new operation is additive and repeatable. It must never run against Dishbee,
Cafe 1 or another project.

The operation replaces the read-only board projection and adds an entry guard
to the existing offer RPC. It preserves the offer transaction, locking,
two-minute deadline, audit and upsert behavior. The scoped guard requires current
verified staff identity and `orders.status`/`orders.read` through the existing
KDS checks. Auth users with an enrolled verified factor also require a signed
session at AAL2. Auth-owned factor state cannot be replaced by browser metadata.

The RPC grants remain authenticated and scope-checked; its private helper has
no direct browser/service grants. Audit projection contains only event identity,
action, assignment version and timestamp. The staff board does not return the
customer name, street address, phone or provider credentials.

Installation sends no offer or provider request and changes no feature switch.
No production database has been modified by source implementation or tests.

## Verification

The focused Bun suite covers server-time expiry including equality, accepted-job
retention, stale/future and wrong-scope evidence, unavailable driver filtering,
legacy compatibility, version and identity floors, omitted rows, safe history,
explicit controls and escaped text. Existing driver onboarding and route tests
remain applicable.

The disposable own-driver PostgreSQL suite installs the operation twice, checks
private scope/MFA, exercises expiry → reoffer → decline → reoffer, preserves all
audit versions, rejects acceptance of an old revision and keeps the original
order excluded from comparison. The external courier suite installs the same
operation before testing ownership exclusion; its native PostgreSQL mode also
races own-driver offers against external booking preparation.

The CI-only fixture is `tests/fixtures/driver-dispatch/`. Its audit script is
`scripts/audit-mealdeck-driver-dispatch.mjs`, with Chromium/WebKit at 320, 390,
768 and 1440 pixels. It renders the actual dispatch card with synthetic callbacks
and covers ten states including explicit expired/declined recovery, stale and
wrong-scope evidence and retained assignments. It has no backend or provider
connection. Browser execution belongs in authorized CI; no local browser check
or live dispatch is implied by these source files.
