# Marketplace orders and smart delivery — 29 November 2026

This document records the intake/comparison release in PR 320. The next phase
adds [native marketplace acceptance](mealdeck-marketplace-native-actions.md) and
[durable external courier booking and recovery](mealdeck-courier-booking-release.md).
Use those operation guides for the later source behavior and installation order;
the boundaries below describe this earlier phase.

## Delivered source scope

The staff kitchen workspace now has **MealDeck orders** and **Marketplace orders**
views. The original direct-order KDS stays mounted with its existing payment,
acceptance, packing, printer and handover rules. The marketplace view adds
Deliveroo, Uber Eats and Just Eat tickets from a separate private source ledger.
It preserves provider references, every food item, modifiers and notes, the
commercial total, source state and responsibility for delivery. Staff can filter
by source and stage and search the complete tickets. There are no demo orders in
the production view.

Native intake authenticates each provider's actual contract before saving a
durable, idempotent receipt. A source-confirmed prepaid, accepted/preparing/ready
order may appear as eligible to prepare; a new, cash-due, scheduled, conflicting,
late first import or unverified order stays in review. Marketplace orders do not
become direct Stripe orders or receive MealDeck payment/receipt authority.

The driver dispatch workspace adds **Compare delivery options** for current
paid, sealed, unassigned direct MealDeck deliveries. It compares Uber Direct,
Just Eat Go and available own drivers, with a reason for every excluded provider.
The selected own driver can populate the existing driver chooser. The existing
explicit offer, driver acceptance and sealed-bag handover remain required.

### Boundaries that remain visible

- Acceptance, rejection, preparation updates, cancellation and merchant handover
  still use the original marketplace merchant application. This release provides
  intake and source projection, not outbound marketplace commands.
- A Just Eat POS injection acknowledgement does not prove restaurant acceptance.
  Those orders start in review. An Uber notification read as `CREATED` also stays
  new; a later state requires supported provider evidence. A complete unattended
  integration needs outbound acceptance/status reconciliation and verified
  provider callbacks/readback before it can replace merchant-app operation.
- Platform-delivered orders never enter MealDeck's courier competition. The pure
  filtering contract can represent verified merchant-delivered marketplace
  orders, but the mounted comparison route currently accepts direct MealDeck
  orders only. Marketplace addresses, packing and dispatch are not synthesized.
- Uber Direct and Just Eat Go adapters request quotations only. No create-delivery
  call, automatic fallback or external delivery booking is implemented here.
  Staff book an external delivery through the provider's approved dispatch
  workflow. A quote is neither a reservation nor a delivered-order confirmation.
- No live provider account was enabled, production database operation applied,
  real order imported or external courier booked by source implementation/tests.

## Database prerequisites

Use the independent MealDeck database, its verified business UUID and Luton
shared-kitchen UUID. Never run these operations against Dishbee, Cafe 1 or a
different project. These are explicit reviewed operations, not automatic build
steps, and they fail on the wrong installation.

For marketplace intake, apply the existing
`deploy/mealdeck/operations/20261128_marketplace_ledger_foundation.sql`, then
`deploy/mealdeck/operations/20261129_marketplace_observe_board.sql`. Provision each
actual connector/store with the exact active brand/station mapping. Native
connectors need `ingestion_mode=native_api`, the profile below, permission and
commissioning references, a commissioning timestamp, and a deliberate
`observe_enabled` switch. The historical merchant-command dispatch lock remains
in place. See `mealdeck-marketplace-ingestion.md` for conflict, replay, stale-intake
and cancellation behavior.

| Source | Profile ID | Version |
| --- | --- | --- |
| Deliveroo | `deliveroo-order-events` | `1` |
| Uber Eats | `uber-eats-order-api` | `2` |
| Just Eat | `jet-connect-dispatch` | `0.0.1` |

For comparison, the existing own-driver migrations, current driver roster and
courier switchboard must already be installed, including
`20261107230000_mealdeck_local_driver_delivery.sql` and
`20261109235500_mealdeck_courier_switchboard.sql` in the post-install migration
sequence. Apply
`deploy/mealdeck/operations/20261129_smart_delivery_context.sql` afterward. Its
private context RPC is executable only by the service role and independently
checks the current staff actor, `orders.status`, business/kitchen scope, verified
paid release, sealed packing, delivery deadline and absence of any earlier
assignment. It returns the frozen destination only to the trusted server.

Neither operation enables provider switches, creates orders, books a delivery,
changes customer fees or relaxes direct KDS/payment authority.

## Native marketplace server configuration

Use the existing independent `MEALDECK_SUPABASE_URL`, public key, server key,
`MEALDECK_TENANT_ID` and `MEALDECK_LUTON_LOCATION_ID`. Store provider secrets on
the application server only; never in `VITE_*`, browser configuration, source,
logs or connector labels.

Keep `MEALDECK_MARKETPLACE_PROVIDERS_ENABLED=false` until the provider contract,
exact store binding and private connector are commissioned. Then the global
approval must be `signed-off`. `MEALDECK_MARKETPLACE_CONNECTIONS` is a JSON array
of these strict objects:

```json
{
  "connectorId": "<actual provisioned connector UUID>",
  "platform": "deliveroo",
  "externalStoreId": "<exact provider store ID>",
  "credentialPrefix": "MEALDECK_MARKETPLACE_LUTON_BRAND_DELIVEROO",
  "enabled": false,
  "approval": "unconfigured",
  "environment": "production"
}
```

This is a template, not a deployable fixture. Supply real provisioned identifiers
and change the per-connector approval to `signed-off` and `enabled` to `true` only
for the reviewed store. Platforms are `deliveroo`, `uber_eats` and `just_eat`.
Connector IDs and platform/store pairs must be unique; at most 100 connectors
are accepted. The configured credential prefix selects these server variables:

| Platform | Secret variable suffixes | Additional configuration |
| --- | --- | --- |
| Deliveroo | `_WEBHOOK_SECRET` | Sequence-GUID/raw-body signature contract |
| Uber Eats | `_CLIENT_SECRET`, `_ACCESS_TOKEN` | Required `uberReleaseMode`: `standard` or `on_release`; maintain the provider access token's expiry and rotation |
| Just Eat | `_AUTHORIZATION_KEY`, optional `_HMAC_SECRET` | UK GBP JET Connect contract; configured Authorization plus HMAC when provisioned |

Do not enable a different webhook version by changing its profile label. Each
adapter validates the supported payload and exact source identity. The Uber
adapter retrieves the exact order from the fixed official API host and never
follows a webhook-supplied resource URL.

### Callback routes and durable acknowledgements

| Route | Purpose | Successful acknowledgement |
| --- | --- | --- |
| `POST /api/marketplace/webhooks/deliveroo` | Shared callback across configured Deliveroo stores | HTTP 200 after durable receipt |
| `POST /api/marketplace/webhooks/uber_eats` | Single primary callback across configured Uber stores | Empty HTTP 200 after durable receipt |
| `POST /api/marketplace/webhooks/just_eat` | Shared JET order callback | HTTP 200 with stored `OrderId` only for complete, unheld injection |
| `POST /api/marketplace/<connectorId>/orders` | Exact connector-specific native callback where supported | Same provider-specific receipt contract |
| `POST /api/marketplace/<connectorId>/cancelled` | JET cancellation; payload lacks a store hint | Empty HTTP 202 after durable cancellation receipt |

The shared endpoint uses a bounded, unsigned store hint only to select a
configured verifier. It verifies the original bytes and exact store before any
database write. The server mapping controls tenant/location; payloads do not.
Browser sessions/cookies/origins are refused. Failure to authenticate, parse or
persist never returns a false successful injection. A cancellation before the
order creates a durable tombstone without inventing payment or food.

The optional machine observation bridge uses separate
`MEALDECK_MARKETPLACE_BRIDGE_ENABLED` and
`MEALDECK_MARKETPLACE_BRIDGE_APPROVAL` settings. It remains disabled by default,
needs a provisioned scoped bearer hash, cannot establish prepaid evidence, and
cannot lease or report executed merchant commands.

## Smart delivery server configuration

The comparison route is `POST /api/ops/delivery/compare`. It accepts only the
current `tenantId`, `locationId` and `orderId`, verifies the current staff session
and enrolled MFA, then obtains private current facts from the database. A browser
cannot choose the destination, price, payment state, driver capacity or provider
account. Responses contain comparison summaries and reasons, not private
addresses, provider tokens, quote IDs or address fingerprints.

Keep `MEALDECK_SMART_DELIVERY_ENABLED=false` until setup is accepted; enablement
also requires `MEALDECK_SMART_DELIVERY_APPROVAL=signed-off` and a complete
`MEALDECK_SMART_DELIVERY_CONFIG` JSON object. The following is an illustrative
configuration, with policy values that the operator must actually choose and
validate before deployment:

```json
{
  "policy": {
    "maximumCostPence": 600,
    "maximumPickupMinutes": 15,
    "maximumDeliveryMinutes": 30,
    "maximumQuoteAgeSeconds": 45,
    "minQuoteValiditySeconds": 20
  },
  "pickup": {
    "name": "<verified kitchen name>",
    "addressLines": ["<verified pickup address>"],
    "city": "Luton",
    "postalCode": "<verified postcode>",
    "country": "GB",
    "phoneNumber": "<verified E.164 kitchen phone>"
  },
  "deliveryCity": "Luton",
  "preparationMinutes": 5,
  "ownFleet": null
}
```

Optional pickup `emailAddress` and paired `latitude`/`longitude` are supported.
Maximum pickup/delivery windows are 1–60 minutes; the delivery limit is further
capped by the existing order's remaining 60-minute deadline. Preparation minutes
are 5–60 for the provider request contract. This does not allow a kitchen to
compare an unsealed order.

For own-driver comparison, replace `ownFleet:null` with a reviewed cost/capacity
model:

```json
{
  "approval": "signed-off",
  "baseCostPence": 200,
  "perKilometrePence": 50,
  "pickupMinutes": 5,
  "travelMinutesPerKilometre": 4,
  "drivers": [
    { "driverId": "<actual approved staff driver UUID>", "capacityBags": 8 }
  ]
}
```

These example costs and times are not asserted operating costs. The operator must
account for their complete driver cost and calibrate the estimate. The current
model uses the already-verified delivery distance, not live road routing or GPS.
The UI labels it a configured driver estimate. Runtime own-driver candidates
require the scoped roster's current approval, on-shift state, no active jobs and
enough configured bag capacity. Duplicate driver IDs are refused. The existing
4,000-metre boundary is unchanged.

### External quote credentials and switches

| Provider | Required server configuration |
| --- | --- |
| Uber Direct | `MEALDECK_UBER_DIRECT_APPROVAL=signed-off`, `_CLIENT_ID`, `_CLIENT_SECRET`, `_CUSTOMER_ID` using that same prefix |
| Just Eat Go | `MEALDECK_JUST_EAT_GO_APPROVAL=signed-off`, `_CLIENT_ID`, `_CLIENT_SECRET`, `_COLLECT_POINT_ID`, `_USER_AGENT`, `_ENVIRONMENT=production`, `_ACCOUNT_CURRENCY=GBP` using that same prefix |

For either provider, `MEALDECK_<PROVIDER>_ALL_IN_PRICE_APPROVAL=signed-off` is
required before its quote can win comparison. Confirm what the actual merchant
contract includes, including tax/surcharges; an unverified bare fee is excluded.
The provider's private kitchen switch must also be enabled. A switch alone is not
evidence of connected credentials or an accepted integration. Marketplace intake
credentials do not substitute for Uber Direct or Just Eat Go account credentials.

Just Eat Go requires the actual recipient email for its estimate contract. If the
order has no usable saved email, that candidate is unavailable; no email is
invented. Sandbox quotes never enter the mounted production comparison.

### Filtering and recovery behavior

The comparison rejects unpaid, unaccepted, unready, unsealed, cancelled or
already-assigned orders; marketplace courier ownership; unsupported currency;
wrong scope/address; unavailable, expired or stale quotes; unverified all-in
prices; and cost/pickup/delivery policy breaches. Existing, uncertain or failed
attempts require the original recovery workflow, not a new automatic courier.

Candidates rank by complete cost, then delivery ETA, pickup ETA and deterministic
provider preference. The server obtains fresh order, deadline, driver and provider
switch facts again after network requests. Quotes cannot move between orders or
destinations. The UI disables stale selections and preserves an explicit manual
offer step. Choosing a quote does not reserve provider capacity.

Provider calls have fixed approved hosts, bounded responses and timeouts. A
missing or failed provider does not receive a fabricated fallback quote. Customer
delivery pricing, the current £15 minimum after discounts and free own-driver
delivery are unchanged.

## Verification and operational rollout

The new suites cover provider signatures and exact stores, multi-store callback
routing, durable receipt contradictions, cancellation/replay, cash/scheduled/new
order holds, UI escaping/full food details, authenticated comparison, address
binding, changing readiness/driver state, stale quotes and cost/capacity filters.
The SQL behavior suites execute against disposable PGlite and the CI native
PostgreSQL 17 matrix. They verify private ACLs, scoped staff authority and unchanged
direct payment/KDS/receipt behavior. Tests use synthetic orders and mocked provider
requests; they are not proof of a live integration.

Before enabling an individual live source, record its actual provider approval,
store/profile binding, signature/authentication acceptance, duplicate/cancellation
behavior and kitchen presentation with complete food/notes. Test source state
updates through the real merchant process. Before enabling comparison, verify the
frozen destination and actual account quote, complete price basis, current driver
model and exclusion behavior. Keep outbound merchant commands and automatic
external dispatch unavailable until those distinct flows are implemented and
accepted.

For rollback, switch the new marketplace/comparison server flags off and disable
the relevant private connector/provider switch. Preserve event receipts and
cancellation tombstones for recovery; do not delete the ledger to replay orders.
Merchant-app work and the existing direct KDS/manual own-driver workflow remain
the operational fallback.

Provider contract references and reviewed limitations are recorded in
`mealdeck-marketplace-provider-contracts-20261129.md`.
