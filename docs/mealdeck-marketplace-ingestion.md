# Marketplace ingestion and kitchen source boundaries

Deliveroo, Uber Eats and Just Eat use a separate, scoped marketplace ledger. The
original provider order reference, food, quantities, modifiers, notes, commercial
total and delivery responsibility remain intact. These records never create a
MealDeck Stripe payment, direct order number, receipt copy or direct KDS mutation.

## Implemented contracts

- `POST /api/marketplace/webhooks/<platform>` is the shared callback for
  `deliveroo`, `uber_eats` or `just_eat`. A bounded routing hint selects the
  configured store; the original bytes and exact store are independently
  authenticated before persistence. Just Eat cancellation uses the dedicated
  connector path because that payload does not identify its store.
- `POST /api/marketplace/<connectorId>/orders` verifies the exact configured native
  provider contract before calling the native event RPC. Just Eat cancellation has
  its separate `/cancelled` path. The server mapping, not request data, chooses the
  tenant, kitchen and connector. Unknown/unconfigured providers fail closed.
- `POST /api/marketplace/bridge` accepts only a commissioned machine bearer and a
  bounded heartbeat/observation contract. Browser credentials, cookies and origins
  are rejected. Legacy observations cannot confer payment evidence. Claim always
  returns no command; result/merchant-command execution remains unavailable.
- `mealdeck_marketplace_ingest_native_event` is callable only by the server role.
  It requires a provisioned `native_api` connector for the exact store and profile.
  Events are durably deduplicated by connector/event ID and raw-body SHA-256.
  A reused event ID with different content is a conflict, not an update.
- `mealdeck_ops_marketplace_board` requires current authenticated `orders.read`
  for the exact tenant/location. It returns bounded source-specific tickets and a
  review inbox with no machine token, provider secret or raw provider payload.

## Kitchen and delivery eligibility

Only native provider evidence with platform payment responsibility and exactly
zero cash due can establish `provider_prepaid`. A bridge's `paymentStatus` input
is informational and always remains unverified in the database. The kitchen lane
also requires accepted/preparing/ready state, an elapsed preparation start time,
an enabled observation connector and no unresolved snapshot/state conflict.

New/unaccepted orders, scheduled preparation, cash due, incomplete payment evidence
and inconsistent food remain outside the operational kitchen lane. Just Eat's POS
injection acknowledgement is not merchant acceptance. Its initial order remains
new until a separately supported acceptance/readback implementation exists. Staff
use the original merchant applications for acceptance, preparation updates,
cancellation and handover in this release. There are no synthetic success controls.

Marketplace delivery remains the platform's responsibility for
`platform_delivery`. `merchant_delivery` identifies a merchant responsibility;
it does not itself grant an own-driver assignment or external courier booking.
Customer collection creates no courier job. Any later delivery integration must
bind a supported address, payment/order readiness and exactly one durable booking.

## Replay, stale events and conflicts

The native event ledger and connector row lock serialize duplicate import and
cancellation. A cancellation arriving before the order is kept as a tombstone;
the delayed initial order cannot re-enter preparation. Signed provider event time
is stored separately from the server's observation time, so late webhook delivery
does not overwrite a more recent provider state. A newer incomplete event holds
the order; an older paid event cannot clear that hold.

An initial native event more than 15 minutes old is held as `stale_intake`, even
when signed and prepaid. This prevents delayed first imports from looking like
fresh cooking work after an outage or late commissioning. Existing tracked
accepted orders do not expire under this rule. The hold clears only on a newer,
authenticated source event/readback within 15 minutes of the database clock,
with the same commercial snapshot and a non-regressing state. The clock or a
browser button cannot clear it. Cancellation always stops preparation regardless
of age. If that provider does not supply a supported fresh readback, staff must
continue handling the order in the merchant app.

The first complete commercial snapshot is immutable. Changed food, reference,
fulfilment, total or notes hold the existing snapshot for review. A source state
regression also holds it. Cancellation still stops preparation even when another
conflict exists. A merchant handover is never described as customer delivery.

The board returns up to 200 orders and up to 100 connections/review events, with
explicit overflow flags. Active and conflicted orders remain visible; ordinary
terminal history covers the last 24 hours. Unresolved native review events do not
silently expire. Full record history remains private in the ledger.

## Installation and commissioning

The new manual operation is
`deploy/mealdeck/operations/20261129_marketplace_observe_board.sql`, after the
existing `20261128_marketplace_ledger_foundation.sql`. It checks the independent
MealDeck installation and existing scoped staff authority. It creates no direct
order/payment writes and preserves the old activation and command-dispatch locks.
All connectors default to `observe_enabled=false` and `ingestion_mode=bridge`.

A database owner must independently verify the correct MealDeck database and
provider merchant/store ownership before applying the reviewed operation and
provisioning each connector. Native connectors use `ingestion_mode=native_api`,
the exact kitchen station/brand mapping, an actual commissioning reference,
permission reference and timestamp. Required native profiles are:

| Source | Profile ID | Version |
| --- | --- | --- |
| Deliveroo | `deliveroo-order-events` | `1` |
| Uber Eats | `uber-eats-order-api` | `2` |
| Just Eat | `jet-connect-dispatch` | `0.0.1` |

Only after provider-specific signature/authentication, fixture and store binding,
merchant acceptance, cancellation and duplicate delivery have been verified may
that connector's observation switch be enabled. Keep secrets in server-only
environment/Vault configuration; none belong in this document or connector labels.

Source merge is not schema installation or provider commissioning. No production
connector is enabled by this operation or these tests. Enabling an observation
connector never enables merchant commands, changes direct checkout gates, or
books a courier.

See `docs/mealdeck-marketplace-smart-delivery-release.md` for the complete runtime
configuration, acknowledgement contracts, release boundaries and courier setup.

## Verification

`tests/postgres/marketplace-observe-board-behavior.mjs` exercises the real SQL in
a disposable PostgreSQL-compatible database, with optional native PostgreSQL via
`--native`. It covers privacy/ACLs, exact scope and profiles, duplicates, immutable
food, event conflicts, cancellation-before-order, delayed events, stale holds,
native-only payment provenance, scheduled/cash/new-order exclusions, output bounds
and unchanged direct order/KDS counts and public function definitions/ACLs.

The provider, admission, protocol, projection and board Bun suites cover raw
provider contracts and browser parsing separately. These checks provide source
verification; they do not certify a live merchant order or provider account.
