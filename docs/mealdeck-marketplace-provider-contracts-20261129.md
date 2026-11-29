# Marketplace provider contracts — 29 November 2026

This record describes the official API contracts used by the native provider parser. It is not evidence of approved API access, installed database changes, provider commissioning or a live received order. The parser performs no upstream acceptance, payment collection, refund, courier booking or receipt printing.

## Deliveroo

Use modern Order Events, not the deprecated POS callback. Verify `X-Deliveroo-Hmac-Sha256` as hexadecimal HMAC-SHA256 over the sequence GUID, one ASCII space, then the unchanged request bytes. The old POS protocol uses a different separator and is deliberately rejected. Require version 1, the expected event header, and the exact configured `location_id`.

Keep placed, accepted, confirmed and cancelled states distinct. Preserve `start_preparing_at` for scheduled kitchen release. Only explicit zero `cash_due` in GBP can produce the prepaid marketplace observation. A marketplace observation does not become a MealDeck Stripe payment or settled payout. Fulfilment distinguishes Deliveroo's courier, customer collection and restaurant delivery.

Sources: [Order integration](https://api-docs.deliveroo.com/docs/order-integration), [Webhook signing](https://api-docs.deliveroo.com/docs/securing-webhooks), [Order Events](https://api-docs.deliveroo.com/reference/order-events-webhook-1), [Fulfilment payloads](https://api-docs.deliveroo.com/docs/fulfillment-types).

### Deliveroo staff ready signal

The restaurant preparation endpoint is
`POST https://api.developers.deliveroo.com/order/v1/orders/{order_id}/prep_stage`.
Use the original UK `gb:<UUID>` order identity and the separately approved
Deliveroo OAuth bearer. The request contains only
`{"stage":"ready_for_collection","occurred_at":"<UTC ISO 8601>"}`. The provider
permits an event time within one hour in the past or five minutes in the future.
The stored staff action supplies that timestamp; it is not replaced by a later
retry time. No `collected`, delay, predicted-ready or acceptance instruction is
sent by this action.

Deliveroo requires an explicit staff signal when the food is cooked, packaged
and ready to collect. A timer or algorithm must not trigger it. The documented
success status is **HTTP 200**, distinct from the acceptance endpoint's 204.
This acknowledges the readiness signal, not physical handover or a new source
order state. The published Order Events status list contains no ready state;
its `confirmed` status means scheduled preparation confirmation. The available
GET v2 reference does not establish a preparation-stage readback field.

Consequently the ready action has separate durable transport evidence. A
claimed request is never automatically resent, including after a timeout or
missing result persistence. No provider idempotency guarantee is assumed.
An uncertain result stays with staff review in the original merchant workflow.
Source cancellation, commercial holds, schedule confirmation and the original
accepted/preparing state remain authoritative. Sending this signal cannot accept
an order, clear a hold, mark customer delivery complete or advance direct
MealDeck payment, printing or handover.

This phase does not infer an Uber Eats ready mutation from its retail guide's
`OrderReady` reference. Its exact method, payload, permission and independent
readback must be verified before that action is enabled. Just Eat marketplace
courier observations likewise confer no restaurant readiness authority.

Sources: [Preparation endpoint](https://api-docs.deliveroo.com/reference/create-prep-stage-1),
[Staff-triggered preparation guide](https://api-docs.deliveroo.com/docs/prep-stages-endpoint),
[OAuth authentication](https://api-docs.deliveroo.com/docs/authentication),
[Order Events statuses](https://api-docs.deliveroo.com/reference/order-events-webhook-1),
[Single-order GET v2](https://api-docs.deliveroo.com/reference/get-order-v2),
[Uber retail fulfillment guide](https://developer.uber.com/docs/eats/guides/retail-order-fulfillment).

## Uber Eats

Authenticate the original body with the application's client secret and check `X-Environment`. Bind the signed store and order identifiers, then fetch the exact order from the fixed official `https://api.uber.com/v2/eats/order/{order_id}` endpoint using the configured bearer. Never follow the webhook's supplied resource URL. Verify the fetched order/store again. Notification receipt does not accept the order upstream; Uber's explicit accept/deny flow remains a separate commissioning responsibility.

Merchant delivery with missing cash evidence remains held. Positive cash due never becomes prepaid. The returned `charges.total` is a merchant amount, not necessarily the customer total or settled net proceeds. Preserve item-level allergy notes, removed modifiers and disposable-item choices. An account commissioned for fast release waits for its release event. Unsupported scheduled events and unresolved fulfilment issues stay held.

Sources: [Webhook contract](https://developer.uber.com/docs/eats/guides/webhooks), [Order details v2](https://developer.uber.com/docs/eats/references/api/v2/get-eats-order-orderid), [Release event](https://developer.uber.com/docs/eats/references/api/webhooks/orders-release), [Order integration](https://developer.uber.com/docs/eats/guides/order-integration).

## Just Eat / JET Connect

The official JET Connect Dispatch Orders schema is used, not an invented common webhook format. Require the configured `Authorization` value. When an order HMAC secret is provisioned, also require `X-JET-Connect-Hash`, whose signature is base64 HMAC-SHA256 of the original body. The documented timestamp is not included in that signed message; timestamp checks cannot replace durable replay deduplication.

`posLocationId` must match the provisioned store. Retain promotion items as food lines; their absence from the top-level items array does not mean they should be omitted. Use the final tax-inclusive payment amount. A `CARD` injection starts in the review inbox because a successful POS injection is not documented proof of restaurant acceptance. Cash and unknown methods remain held.

Return `200 {"OrderId":"<durable local id>"}` only after complete persisted injection. Held requests use failure fallback. The asynchronous 202/callback flow is not implemented. Cancellation callbacks use the separately configured endpoint, exact original order ID and documented configured-key authentication; no undocumented HMAC requirement is imposed on that callback.

Source: [Official JET Connect OpenAPI](https://uk.api.just-eat.io/docs/jetconnect/openapi.yaml), [POS integration flow](https://developers.just-eat.com/docs/pos-integration-flow).

### Just Eat marketplace driver notifications

The separate `POST /api/marketplace/<connectorId>/driver-status` receiver follows
JET Connect's **Driver Status Notification** contract. Its payload contains only
`orderID`, `driverStatus.code` and the UTC RFC3339 `happenedAt`. Supported codes
are `driverArrivingAtRestaurant`, `driverAtRestaurant`, `onItsWay` and `delivered`.
These are marketplace courier observations, not JET Go booking events or
restaurant acceptance/progress instructions.

The official callback example's `orderID` is the Receive Order example's `id`,
whereas that order's `third_party_order_reference` is a different customer-facing
number. The schema's prose does not independently specify an identifier mapping.
Consequently each connector requires separate documented commissioning of
`dispatch_id_exact` correlation. Runtime and database switches start disabled.
The receiver never searches by the customer reference, changes an order identity,
or translates a generic Just Eat API / JET Go identifier into a dispatch ID.

This callback references the configured `Authorization` key. It does not reference
the order HMAC header, so the receiver authenticates the exact configured key before
reading JSON without imposing an undocumented callback signature. It also requires
the existing approved native Just Eat intake mapping and the separate
`MEALDECK_JUST_EAT_DRIVER_STATUS_ENABLED=true` /
`MEALDECK_JUST_EAT_DRIVER_STATUS_APPROVAL=signed-off` settings. Browser sessions
are refused. The accepted body is capped at 16 KiB, with a five-second read limit;
unknown/customer fields, unsupported codes and events outside the 30-day past /
five-minute future window are rejected.

Persist only the configured store, original provider order ID, status, original
timestamp precision and body SHA256. No event ID is supplied by this contract:
the database deduplicates the semantic order/time/status tuple, and retains the
raw-byte digest only as audit evidence. Different JSON whitespace therefore does
not turn an equivalent notification into conflicting delivery evidence. A valid
callback can be retained before its original order arrives, but only the separately
commissioned exact native platform-delivery match can expose its observation.

Return HTTP 200 with the same documented payload only after a strict, fresh
database receipt. The public echo does not disclose local IDs, matching outcomes
or duplicate status. Storage failures return a fixed HTTP 500; JET documents up
to five retries for this callback. Keep source cancellation and kitchen holds
authoritative. These records grant no payment, acceptance, preparation, packing,
handover, replacement-dispatch or customer-completion authority.

Contract source: [JET Connect OpenAPI, Driver Status Notification](https://uk.api.just-eat.io/docs/jetconnect/openapi.yaml).

## Shared persistence boundary

Uber has one primary callback URL per application and Deliveroo configures Order Events at integrator level. The shared platform webhook route therefore supports multiple brand stores. It reads a bounded store hint solely to select an existing server configuration, then verifies the unchanged raw bytes and exact store binding before any database call. An unknown/ambiguous store is rejected. JET order intake can use the same selection by `posLocationId`; cancellation remains on its exact provisioned connector endpoint because that callback lacks a store field. Sources: [Uber webhook setup](https://developer.uber.com/docs/eats/guides/webhooks), [Deliveroo webhook configuration](https://api-docs.deliveroo.com/reference/put-order-events-webhook-config).

Native verification returns an event ID, raw-body SHA256, exact external store/order binding, event time and verification time. These timestamps can differ after delivery delay. Persist the event and observation atomically under the provisioned connector before acknowledging it. An identical retry must reuse the existing outcome. A different body under the same event identity must be held rather than overwrite frozen food. Cancellation arriving before the order must create a durable tombstone so a later old event cannot revive it.

The helper returns separate `paymentEvidence`; it cannot confer a direct checkout payment, cash tender or settlement. Unknown/cash observations contain no prepaid snapshot. Provider credentials and recipient data must not appear in public replies or logs. Native API connectors and machine observation bridges require separate database admission modes; a bridge observation cannot assert native verification.

## Delivery providers are separate products

Uber Direct is distinct from Uber Eats marketplace ordering. Its current DaaS quote API returns a quote ID, fee in minor units, currency, expiry and timing. Direct callbacks use a dedicated webhook signing key, not the Eats application secret. Bind the quote to the exact pickup/drop-off input and preserve provider expiry.

JET Go uses a different API from JET Connect. UK production hosts are region-specific. The estimate request pairs a provisioned collection point with the delivery address; its `requestId` is single-use for creation and expires after five minutes. Its webhook contract allows Basic or configured API-key authentication and documents that failed callbacks are not retried. Polling/reconciliation is therefore necessary before production dispatch. Do not assume quoted fees include every contractual tax or surcharge without account-specific evidence.

Sources: [Uber Direct overview](https://developer.uber.com/docs/deliveries/overview), [Uber Direct setup and quote](https://developer.uber.com/docs/deliveries/get-started), [Direct webhook authentication](https://developer.uber.com/docs/deliveries/guides/webhooks), [Official JET Go OpenAPI](https://uk.api.just-eat.io/docs/daas/openapi.yaml).
