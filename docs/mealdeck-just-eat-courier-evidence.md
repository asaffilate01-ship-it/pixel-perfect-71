# Just Eat marketplace courier evidence — 29 November 2026

This phase adds authenticated JET Connect driver-status notifications to the
marketplace kitchen board. It extends the existing native Just Eat order intake
and [marketplace acceptance phase](mealdeck-marketplace-native-actions.md).
It does not create a Just Eat Go booking or change direct MealDeck delivery.
Source publication, database installation, provider registration and observed
live operation are separate outcomes.

## What staff see

A matched Just Eat platform-delivery ticket can show a **Just Eat courier
update** section, with the last saved report, the time reported by Just Eat and
the time received by MealDeck. It retains all food, modifiers, notes, the
restaurant state and existing action controls.

| JET Connect code | Kitchen display |
| --- | --- |
| `driverArrivingAtRestaurant` | Courier approaching the restaurant |
| `driverAtRestaurant` | Courier at the restaurant |
| `onItsWay` | Order on its way |
| `delivered` | Just Eat reports delivery |

These are provider reports. They do not accept an order, release preparation,
confirm physical handover, mark a direct MealDeck order complete or trigger a
receipt. New Just Eat orders still require the approved merchant workflow.
JET's POS-injection acknowledgement is not merchant acceptance.

Conflicting or backwards reports are flagged for checking in the original
merchant app. A delivered report while the ticket still permits preparation
also displays a clear contradiction warning. A stale board does not present its
report as current. Cancelled-source tickets have no courier evidence section.
Existing boards that omit the optional field remain valid.

The board also checks complete snapshots before displaying them. An older server
snapshot, lower source-order revision, lower independent courier revision or
changed contents under the same courier revision fails closed and asks staff to
refresh. Timestamp comparison preserves sub-millisecond ordering. A newer
authoritative snapshot may remove evidence after cancellation or withdrawn
approval; old fields are never merged back into that result. The comparison
baseline is cleared when the displayed kitchen or active workspace changes.

## Provider contract and identity

The receiver is:

```text
POST /api/marketplace/<commissioned-connector-uuid>/driver-status
Authorization: <that connector's configured JET Connect key>
Content-Type: application/json
```

It accepts only the documented payload, for example this synthetic report:

```json
{
  "orderID": "provider-issued-original-dispatch-id",
  "driverStatus": { "code": "driverAtRestaurant" },
  "happenedAt": "2026-11-29T18:00:00.371917Z"
}
```

The official JET Connect OpenAPI 0.0.1 driver-status example uses the Receive
Order example's `id` as `orderID`. Its `third_party_order_reference` is different.
Commissioning must record evidence that the actual provider store follows this
exact dispatch-ID mapping. This implementation never falls back to a display
reference, a generic Just Eat order API ID, another store or another connector.
The callback has no independently asserted restaurant identifier; its configured
connector and authentication key establish the store scope.

Authentication precedes body parsing. The published callback uses the configured
`Authorization` header; it does not declare the separate order HMAC header.
Configuring HMAC for ordinary order intake therefore does not make it a new
requirement for this callback. Browser-origin/session requests are rejected.
Server configuration selects the independent MealDeck tenant, location and
provider mapping; request fields cannot select credentials or a destination.

A valid receipt returns HTTP 200 with the same documented payload only after the
database confirms durable storage with a fresh receipt timestamp. It preserves
the original UTC `happenedAt`, including microseconds. Match results, duplicate
flags and MealDeck IDs are not returned to the provider. Database errors and
unverified receipts produce a fixed, private HTTP 500 response, allowing the
documented provider retry behavior. No provider network request is made.

Requests are bounded to 16 KiB, five seconds to read the body and five seconds for
database access. Events more than 30 days old or more than five minutes in the
future are rejected. Only the four documented driver codes are accepted.

## Durable evidence and ordering

The private ledger stores the exact connector/source-order identity, status,
source timestamp, receipt timestamp and body SHA-256. It does not retain the raw
payload, customer contact details, tracking links or driver location.

Deduplication uses connector, original dispatch ID, source timestamp and status.
Whitespace, JSON key order or equivalent UTC timestamp spelling therefore does
not turn a legitimate retry into a conflicting event. The raw-body digest is
audit evidence only. Replays return a fresh database receipt without advancing
the evidence revision.

Older source timestamps cannot replace newer evidence. Different reports at the
same source time or a later backwards stage retain the last accepted report and
set a separate review problem. A strictly newer, nonregressive report may resolve
that problem. Repeating an old report cannot clear a newer conflict.

A callback may arrive before order injection. Its reduced pending evidence
remains tied to the original connector and exact dispatch ID. The board may show
it later only when the matching source order is native-verified, belongs to the
same current JET Connect profile, uses platform delivery and has a placement time
no more than five minutes after the report. This read-time join never creates,
accepts or edits an order. Bridge, unverified, collection, merchant-delivery,
wrong-connector and cancelled records cannot acquire this evidence.

Each original order permits at most 128 retained unique receipts. Each connector
permits at most 10,000 receipts per 24 hours, including at most 1,000 receipts that
arrived without a matching order. The receipt path prunes old receipts and
unmatched pending projections after 30 days, in batches of at most 500. Known
order evidence remains available as historical evidence. The source order's
revision, connector intake health and last-seen timestamp are not advanced by
courier callbacks.

## Independent database installation

The reviewed manual owner operation is:

```text
deploy/mealdeck/operations/20261129_just_eat_courier_evidence.sql
```

Apply it only to the independently verified MealDeck database, after
`20261129_marketplace_native_actions.sql` and its prerequisites. The operation
rejects Dishbee and incorrect installations. It creates private settings,
receipts and reduced evidence tables with RLS enabled and direct access revoked
from anonymous, authenticated and service API roles.

The service-only `mealdeck_marketplace_receive_courier_status` RPC independently
checks the actual database role, installation, tenant, active shared kitchen and
station, exact store mapping, current native observation approval and separate
courier commissioning. It locks the connector before its settings/evidence,
consistent with source order ingestion and cancellation. Withdrawal cannot pass
the settings share lock during a committed receipt. Subsequent receipts and
board presentation honor withdrawn approval.

The board keeps the existing current `orders.read` authority, native acceptance
metadata and preparation rules. The new evidence field is a small allowlisted
projection, not table access. Connector identity cannot be reassigned once its
saved courier receipts or evidence exist.

The database owner provisions one row in
`mealdeck_private.marketplace_courier_settings` for the reviewed native connector:

| Field | Required value/evidence |
| --- | --- |
| `connector_id` | Exact commissioned native Just Eat connector UUID |
| `identity_mode` | `dispatch_id_exact` |
| `enabled` | Starts `false`; set only after verification |
| `commissioned_at` | Valid completed commissioning time |
| `permission_reference` | Record of permission to receive this store's courier notifications |
| `mapping_evidence_reference` | Evidence that callback `orderID` equals this connector's original dispatch `id` |

The connector must retain profile `jet-connect-dispatch`, version `0.0.1`,
`native_api` ingestion, current observation permission and the correct active
station. Installing this operation does not create or enable any settings row.

## Runtime configuration and commissioning

After the database operation and store-specific review, configure these
server-only values through the hosting secret manager:

```text
MEALDECK_JUST_EAT_DRIVER_STATUS_ENABLED=true
MEALDECK_JUST_EAT_DRIVER_STATUS_APPROVAL=signed-off
```

The existing native provider enable/approval switches,
`MEALDECK_MARKETPLACE_CONNECTIONS` mapping and its
`<credentialPrefix>_AUTHORIZATION_KEY` remain required. Never put keys in
`VITE_*`, source files or browser requests. Register the exact connector callback
with the provider using its approved authentication configuration.

Before activation, record the actual dispatch-ID/callback-ID correspondence, a
durably received sample with preserved timestamp precision, duplicate delivery,
callback-before-order handling, all four source stages, cancellation,
contradictory reports and withdrawal. Confirm that the restaurant acceptance,
packing, physical handover and payment records remain unchanged. Use the original
merchant app during setup or any unavailable feed.

Turning off the runtime enable switch stops new receipts. Withdrawing the
database courier setting or current source observation approval also hides the
saved courier projection. Saved identities and audit receipts remain retained;
no rollback should rewrite orders or delete courier ownership/history.

## Verification

The release includes focused HTTP admission, board-schema and rendered-ticket
regressions; an isolated disposable-database behavior suite; and a native
PostgreSQL 17 variant that exercises concurrent duplicate delivery, order intake,
cancellation and commissioning withdrawal. CI runs these alongside the existing
marketplace, delivery, payment and KDS checks. No automated test contacts a live
provider or books a courier.

The same release fixes the homepage's named-group ARIA semantics and the two
red-panel paragraphs found below the expected text-contrast threshold. Browser
QA retains complete hero screenshots, records actionable accessibility targets
and requires the homepage's resolved accessibility baseline to remain clear.
The already-merged Uber Eats, Deliveroo and Just Eat hero presence is preserved.
Deliveroo and Just Eat labels remain noninteractive until their exact merchant
URLs are verified.

## Official contract

- [JET Connect OpenAPI, including Driver Status Notification](https://uk.api.just-eat.io/docs/jetconnect/openapi.yaml).
- [Provider-contract review and separate acceptance limitation](mealdeck-marketplace-provider-contracts-20261129.md).
- [Uber Direct / Just Eat Go event recovery](mealdeck-courier-status-recovery.md) concerns separately booked direct deliveries, not these marketplace reports.
