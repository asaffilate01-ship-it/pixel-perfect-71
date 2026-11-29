# Native marketplace acceptance and recovery

This phase adds explicit staff acceptance for **commissioned Deliveroo tabletless restaurants** and **commissioned Uber Eats standard-release order-manager integrations**. Staff can recover the same acceptance after an uncertain response. The code merge, installation of the reviewed database operation, provider registration, configured credentials, and an observed provider acceptance are separate outcomes.

Nothing is activated by installing the SQL or merging the source. No live provider call is part of the automated tests. Existing MealDeck payment, direct-order acceptance, KDS and receipt RPCs are unchanged.

The later [marketplace kitchen preparation extension](mealdeck-marketplace-kitchen-preparation.md) adds saved food/packing checks and a separately commissioned Deliveroo ready signal. It also hardens current commissioning and settings-withdrawal locking for acceptance. Install its prerequisite chain after this operation; acceptance and readiness retain separate commands and approvals.

## Supported workflow

| Source                          | Acceptance request                                                                                                                         | Confirmation and recovery                                                                                                                                                                             | Remaining merchant-app workflow                                                                                                     |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Deliveroo restaurant tabletless | `PATCH /order/v1/orders/{order_id}` with `status: accepted`                                                                                | A later authenticated Order Events observation for the exact connector/order confirms acceptance. “Check updates” checks those persisted source events; it is not advertised as a fresh provider GET. | Rejection, scheduled confirmation, preparation signals, ready and handover.                                                         |
| Uber Eats standard release      | Current full `GET /v2/eats/order/{order_id}`, durable claim, one `POST /v1/eats/orders/{order_id}/accept_pos_order`, then another full GET | Only the authenticated exact-store, exact-order readback confirms acceptance. Refresh after a timeout only reads the source; it cannot send another accept.                                           | Denial/rejection, preparation/ready and handover. Stores configured for `orders.release` are not commissioned for these commands.   |
| Just Eat JET Connect            | No outbound command in this phase                                                                                                          | The documented `200 {OrderId}` response proves durable POS injection. It does not prove merchant acceptance.                                                                                          | Accept/reject and progress the order through the merchant app/approved partner workflow. New JET intake remains in the review lane. |

Uber's POS denial can fall back to its merchant tablet. `DENIED` therefore creates a review hold, not a final cancellation tombstone. Only source `CANCELED` confirms cancellation. A transport 204, the customer's payment responsibility, and the local staff click cannot independently mark a source order accepted.

Deliveroo's scheduled orders also require the provider's `confirmed` state before preparation. The native parser preserves `asap: false` as `preparationRequiresConfirmation: true`. The board will not release an accepted scheduled order simply because `start_preparing_at` has passed. Older Deliveroo records without verified schedule evidence are held from the accepted kitchen lane until a new authenticated event identifies them as ASAP or confirms preparation. The new client also holds an accepted Deliveroo ticket when an older database board omits that field.

## Database installation and registration

The database owner must independently verify the MealDeck independent installation and Luton kitchen. Apply these reviewed operations in this order:

1. `20261128_marketplace_ledger_foundation.sql`.
2. `20261129_marketplace_observe_board.sql`.
3. `20261129_marketplace_native_actions.sql`.

The new operation preserves the legacy connector `enabled = false` constraint and the legacy `marketplace_commands` no-dispatch constraint. It adds a separate private `marketplace_native_commands` ledger and `marketplace_native_action_settings`. No browser or service role has direct table privileges. Service-only RPCs verify the actual database role, current confirmed and unbanned actor, `orders.status`, installation, tenant and active shared kitchen. The HTTP handler independently checks the current Auth user, enrolled MFA, same-origin request and runtime scope before calling them.

Each reviewed settings row binds an existing native connector to one registration:

- `deliveroo_tabletless`: the approved Deliveroo restaurant tabletless integration, with working signed Order Events and permission to update the restaurant's orders.
- `uber_order_manager_standard`: the store's nominated Uber Eats order-manager application, approved scopes, and standard release mode. A read-only order integration or an on-release store does not qualify.

`accept_enabled` and `refresh_enabled` default to false. Activation requires both a commissioning timestamp and nonblank commissioning/permission references. Accept also requires refresh enabled. Provision only the exact reviewed connector; do not enable another brand/store by copying a label or token. A wrong profile/version, inactive station, disabled source observation, unpaid/unverified order, unresolved commercial-snapshot hold or stale initial intake cannot acquire an acceptance command.

The direct acceptance control also needs a recent source observation: 60 seconds for Uber (whose explicit refresh obtains a full current GET), or 10 minutes for Deliveroo's signed-event workflow. Deliveroo's documented UK ASAP acceptance window is 10 minutes; an older unconfirmed ticket stays with merchant-app review. The provider still validates the transition, and no elapsed timer creates an acceptance. Stored order identity and populated connector source identity cannot be reassigned; the handler pins them across every asynchronous database/provider step.

The new native handler adds schedule evidence to Deliveroo intake. Install the operation before enabling this updated handler for a live commissioned source. Retired implementation RPCs are revoked from all API roles; only the new wrappers can invoke them.

## Server configuration

Existing signed intake configuration remains required. Add these server-only settings after provider and kitchen acceptance:

```text
MEALDECK_MARKETPLACE_ACTIONS_ENABLED=true
MEALDECK_MARKETPLACE_ACTIONS_APPROVAL=signed-off
```

`MEALDECK_MARKETPLACE_ACTION_CONNECTIONS` is a strict JSON array, for example the following **synthetic, disabled** mapping:

```json
[
  {
    "connectorId": "10000000-0000-4000-8000-000000000004",
    "platform": "deliveroo",
    "externalStoreId": "provider-issued-store-id",
    "credentialPrefix": "MEALDECK_MARKETPLACE_EXAMPLE",
    "enabled": false,
    "approval": "unconfigured",
    "environment": "production",
    "registration": "deliveroo_tabletless"
  }
]
```

The mapping must match both the database connector and the existing `MEALDECK_MARKETPLACE_CONNECTIONS` native intake mapping. Duplicate connector or platform/store entries fail closed. All actual credentials remain in server secrets.

The global actions enable switch and each action mapping's `enabled` flag stop **new acceptance**. Turning those off preserves approved GET recovery of existing commands. Current source registration/approval, credential bindings, staff authorization and the database's separate `refresh_enabled` switch are still required. Withdrawing approval or disabling source observation blocks provider access; it is not bypassed by recovery.

For Deliveroo, `<credentialPrefix>_CLIENT_ID` and `_CLIENT_SECRET` obtain a short-lived production OAuth token from the fixed documented host. The server reuses a token within the worker process until its expiry margin. Signed source events still use the already configured intake webhook secret. There is no provider URL in a browser request.

For Uber Eats, this phase reuses the separately managed `<credentialPrefix>_ACCESS_TOKEN` and `_CLIENT_SECRET` already used by native intake. They must be the exact same app credentials as the intake mapping. Provision an application token with the approved Eats order/read scopes, maintain its documented expiration/rotation, and confirm the app is the nominated order manager. Token issuance/store activation is not performed by a staff click. An expired or rejected token fails the source check before a new accept claim; an ambiguous mutation never receives an automatic resend after token rotation.

## Durable command lifecycle

The staff endpoint is `POST /api/ops/marketplace/actions`:

```json
{
  "tenantId": "10000000-0000-4000-8000-000000000001",
  "locationId": "10000000-0000-4000-8000-000000000002",
  "orderId": "10000000-0000-4000-8000-000000000003",
  "action": "accept",
  "expectedRevision": 1
}
```

Use `action: refresh` to check the existing order/attempt. The server accepts no caller-supplied payment status, actor, external order/store ID, provider URL, price, payload or credential. Browser responses contain only the scoped order identity, current source state/revision and safe command metadata.

One unique command exists per marketplace order. The first atomic insert returns its private mutation token once. Duplicate requests, page reloads, other staff members and expired responses cannot obtain another execution token. The source connector is locked before its order, matching event ingestion; a cancellation committed before admission blocks the waiting command.

The transport result records only `acknowledged`, `uncertain` or `rejected`. It never updates source state or kitchen eligibility. Authenticated source ingestion confirms the matching command only when the unchanged, prepaid source order is accepted or further progressed. A signed cancellation remains authoritative even when acceptance was previously confirmed.

An uncertain attempt remains visible. Uber refreshes are bounded and throttled, and readback events are tied to the database-issued order claim. Deliveroo waits for authenticated events. If a command was claimed but the server stopped before sending it, this phase deliberately leaves it for source reconciliation and merchant-app review; it never assumes a missing response means the provider did nothing. Changes to purchased food stay held. No command closes that hold or overwrites the original commercial snapshot.

## Verification and commissioning evidence

Automated offline verification covers authenticated origin/scope/MFA, strict request binding, disabled registrations, source store mismatch, complete source readback, POS denial, cancelled/changed orders, transport uncertainty, lost result persistence, no repeated acceptance, bounded credentials and private responses. SQL behavioral tests exercise current actor revocation, command uniqueness, source confirmation, schedule gating, wrong readback claims, private table/RPC privileges and unchanged direct-order authority. The native PostgreSQL variant additionally races two staff requests and a cancellation against acceptance.

Before live activation, record the independently verified provider/store registration, approved scopes and release mode, observed authenticated sample orders with complete notes/options, a real source-confirmed acceptance, cancellation/retry recovery, schedule confirmation where applicable, and the staff merchant-app fallback. Record code publication and database installation separately. A successful build or simulated fixture is not evidence of a live provider integration being commissioned.

## Official contracts reviewed on 29 November 2026

- [Deliveroo restaurant order integration](https://api-docs.deliveroo.com/docs/order-integration).
- [Deliveroo update order status](https://api-docs.deliveroo.com/reference/patch-order-1).
- [Deliveroo OAuth authentication](https://api-docs.deliveroo.com/docs/authentication).
- [Deliveroo single-order GET v2](https://api-docs.deliveroo.com/reference/get-order-v2): exists, but this phase does not guess an unverified response shape.
- [Deliveroo preparation stages](https://api-docs.deliveroo.com/docs/prep-stages-endpoint): explicit physical preparation signals, separate from acceptance.
- [Uber accept order](https://developer.uber.com/docs/eats/references/api/v1/post-eats-order-orderid-acceptposorder).
- [Uber deny order](https://developer.uber.com/docs/eats/references/api/v1/post-eats-order-orderid-denyposorder).
- [Uber full order readback](https://developer.uber.com/docs/eats/references/api/v2/get-eats-order-orderid).
- [Uber authentication and token lifecycle](https://developer.uber.com/docs/eats/guides/authentication).
- [JET Connect POS integration flow](https://developers.just-eat.com/docs/pos-integration-flow).
