# Courier booking provider contracts

This phase adds server adapters for creating one Uber Direct or UK Just Eat Go delivery and reading back its original status. Source implementation and synthetic tests do not commission a provider account or prove a real delivery. Runtime approval, the private booking ledger and current paid/accepted/ready/sealed order checks remain required.

## Request and recovery boundary

`src/lib/mealdeck-courier-booking-providers.server.ts` exports two request builders, two create adapters and two status lookup adapters. The server must build and persist the complete provider request before claiming one submission. Create validates the persisted object and sends that object without rebuilding addresses, references or timing from new browser input.

`CourierBookingReference` binds an attempt UUID to `md_<UUID without hyphens>`, its frozen quote ID, human order reference, quoted amount and any already verified provider booking ID. The caller additionally binds the provider account and environment to the database intent and must reject a changed configuration before submission or recovery.

The mounted flow currently uses the same opaque `md_` reference for the provider's
vendor/manifest reference. The staff register separately displays the canonical
MealDeck order number and the full booking reference so staff can match the
provider's pickup screen without inventing a second order number.

Only local preflight failures are classified `rejected`: no request was sent. Timeouts, network errors, malformed responses and every HTTP failure remain `uncertain`. In particular, a 404, 409 or expired quote cannot prove that the original create did not succeed. There is no automatic create retry, provider fallback or release of the order reservation.

Status reads remain possible when new-booking price approval is disabled. They use fixed official hosts and the original account and provider references. Redirects and response-provided URLs are never followed. Responses are limited to 64 KiB, and provider error text, contacts and credentials are excluded from normalized results.

## Uber Direct

Use the modern customer API, which matches the existing quote adapter:

| Operation | Request | Evidence used |
|---|---|---|
| Quote | `POST https://api.uber.com/v1/customers/{customerId}/delivery_quotes` | Existing reviewed quote adapter |
| Create | `POST https://api.uber.com/v1/customers/{customerId}/deliveries` | Delivery `id`, `external_id`, `quote_id`, `live_mode`, `status`, GBP currency and fee |
| Recover | `GET https://api.uber.com/v1/customers/{customerId}/deliveries/{deliveryId}` | The same identity checks, including exact requested delivery ID |
| Cancel, outside this phase | `POST https://api.uber.com/v1/customers/{customerId}/deliveries/{deliveryId}/cancel` | Full returned delivery needs verification; an attempted request alone is not cancellation proof |

The outgoing body uses the original `quote_id`, `idempotency_key` and `external_id`, with the latter two set to the opaque attempt reference. `manifest_reference` is the server-supplied order reference. Pickup and dropoff retain the structured address encoding used for the quote. The manifest contains the actual number of sealed food bags; the adapter does not invent bag dimensions, weight or insurance values. Uber documents a default manifest size when size is omitted. The request uses meet-at-door delivery, with no tip or leave-at-door instruction added.

Create and GET only verify the original `del_` delivery, never a `ret_` return job. Account scope comes from the fixed customer endpoint. `external_id`, `quote_id` and `live_mode` must all match. A greater fee than the frozen quote leaves the order held while retaining the identity-verified delivery ID for recovery.

If the create response is lost before a delivery ID is saved, a staff-supplied candidate or an authenticated status webhook can identify the original `del_` ID for GET recovery. That candidate confers no authority until its returned external reference, quote, mode and ID all match. The reviewed public sources expose an idempotency field but do not establish a retention period or an absence guarantee sufficient to authorize automatic resubmission after a lost response.

Uber status mapping:

| Provider status | MealDeck status |
|---|---|
| `pending` | `created` |
| `pickup` | `pickup` |
| `pickup_complete`, `dropoff` | `dropoff` |
| `delivered` | `delivered` |
| `canceled` | `cancelled` |
| `returned` | `returned` |

Unsupported shopping statuses remain held. A return job has a distinct identity and must not become a second outbound booking or customer-delivery confirmation. Uber documents the original forward delivery changing from `canceled` to `returned` when its separate return completes. Reconciliation must retain the original `del_` ID throughout that progression; it never binds a `ret_` job in its place.

Official sources:

- [Uber Direct getting started](https://developer.uber.com/docs/deliveries/get-started): customer API, quote/create flow, account and test/production requirements.
- [Uber's official Postman collection](https://www.postman.com/uber/uber-direct/documentation/avopunf/uber-direct-api): create, get and cancel requests and response examples.
- [Uber Direct FAQ](https://developer.uber.com/docs/deliveries/faq): 15-minute quote validity and consistent quote/create address encoding.
- [Delivery status webhook](https://developer.uber.com/docs/deliveries/daas/references/api/webhooks/delivery-status-webhook): status meaning, original/return identities and manifest field defaults.

## Just Eat Go, UK DaaS

The reviewed official OpenAPI has version `1.0.11`. UK production uses `https://api-daas-produk.skipthedishes.com`; sandbox uses `https://api-daas-staguk.skipthedishes.com`. Requests carry Bearer authentication and a configured `User-Agent`.

| Operation | Request | Evidence used |
|---|---|---|
| Quote | `POST /v1/delivery/estimate` | Existing estimate and its request ID |
| Create | `POST /v1/delivery` | HTTP 202 with matching `requestId` and collect-point ID means awaiting confirmation |
| Recover | `GET /v1/delivery/status/{requestId}` | Original estimate request ID; returned `orderId`, exact vendor reference and metadata |
| Cancel, outside this phase | `PUT /v1/delivery/cancellation-request` with `{requestId}` | A request acknowledgement is not proof of cancellation; reconcile with status or authenticated cancellation notification |

The estimate request ID must be used within five minutes and cannot be reused after a successful create. This is not a documented replay-response guarantee. Persist that ID before create so a lost response can always be investigated through the original status endpoint. No new estimate or create is issued during recovery.

The body sets `paymentType: PREPAID`, a server-supplied `vendorOrderId`, and metadata containing the opaque `mealdeckReference` and canonical MealDeck order ID. Where a canonical short order number is available it should be the vendor reference; the provider recommends a human-readable value. Cash on delivery is not a UK booking option.

Because the existing ASAP estimate sends preparation duration rather than a target delivery time, create supplies `targetCollectTime`. It is derived conservatively from the quoted pickup time, including the quote adapter's upward minute rounding. Customer email must be real when obtaining the estimate; no placeholder address is manufactured.

A 202 create response does not contain a confirmed logistics-job status. The adapter therefore returns `uncertain/awaiting_confirmation`. GET confirmation requires exact `metadata.mealdeckReference` and `vendorOrderId`; the order number alone is insufficient. The returned `orderId` is saved as the provider booking ID, while all subsequent GET calls continue using the original estimate `requestId`. Webhook `deliveryId` is a separate logistics-job identity, including possible return jobs.

JET status mapping:

| Provider status | MealDeck status |
|---|---|
| `UNASSIGNED`, `ASSIGNED` | `created` |
| `IN_TRANSIT_TO_COLLECT`, `ARRIVED_TO_COLLECT` | `pickup` |
| `COLLECTED`, `IN_TRANSIT_TO_DELIVER`, `ARRIVED_TO_DELIVER` | `dropoff` |
| `DELIVERED` | `delivered` |
| `CANCELLED` | `cancelled` |
| `RETURN_INITIATED` | `returning` |
| `UNKNOWN`, `CANCELLATION_FAILURE` | `unknown` |

`ASSIGNED` means an offer was sent to a courier, not that the courier accepted. `RETURN_INITIATED` is not a completed return. Cancellation failure does not cancel the original job. `UNKNOWN` and `CANCELLATION_FAILURE` return an uncertain outcome while preserving the identity-verified booking ID for further recovery. The UK status contract does not supply a usable tracking URL or a reconciled delivery fee; the adapter does not invent either.

The GET response example includes `deliveryProperties.isReturn`. When that flag is present it must be a boolean; a true return-job observation stays uncertain with its identity-verified original order ID retained and the fixed reason `return_job_observed`. The ledger retains this return history even when no earlier `RETURN_INITIATED` was observed. A return leg reporting `DELIVERED`, or a later response omitting its return flag, cannot authorize customer delivery or physical KDS handover. The OpenAPI simulator accepts `IN_TRANSIT_TO_RETURN` and `RETURNED`, but the live GET response enum does not document those values. They remain held rather than acquiring an invented status mapping.

Official sources: [JET DaaS reference](https://uk.api.just-eat.io/docs/daas/index.html) and [official OpenAPI](https://uk.api.just-eat.io/docs/daas/openapi.yaml), specifically `DaasDaaSDeliveryRequest`, `DaasDaaSDeliveryResponse`, `DaasDaaSDeliveryStatusResponse`, `DaasDaaSCourierResponse` and `DaasDaaSCancelJobStatusResponse`.

## Authenticated webhook signals and GET recovery

`src/lib/mealdeck-courier-events.server.ts` authenticates unchanged request bytes and produces only a minimal recovery signal. It retains the provider/account/mode, event ID/time, SHA-256 body fingerprint and original booking references. Provider status, courier location/contact, customer address, tracking links and proof-of-delivery data are not copied into that signal. The receiver stores it durably; a separately authenticated worker obtains a fresh GET against the original frozen booking before any status can change.

Uber Direct uses a dedicated webhook signing key and HMAC-SHA256 over raw bytes. Both documented headers, `x-uber-signature` and `x-postmates-signature`, are accepted for delivery-status events; if both are supplied they must agree. The Eats OAuth client secret is not substituted. Only `event.delivery_status` requests recovery. The parser binds `customer_id`, both live-mode fields, the matching original `delivery_id`/`data.id`, `external_id` and `quote_id`. It keeps the `evt_` identifier for durable deduplication. See the [webhook guide](https://developer.uber.com/docs/deliveries/guides/webhooks) and [status envelope](https://developer.uber.com/docs/deliveries/daas/references/api/webhooks/delivery-status-webhook).

JET DaaS supports configured Basic authentication or a token in `x-api-key`. The parser supports exactly the configured mode, without falling back between credentials. It admits `COURIERJOBSTATUS`, `DELIVERYCREATED`, `CANCELJOBSTATUS` and `DELIVERYREJECTED` as recovery hints. Event UUID and UTC ISO timestamp are required. `data.requestId` identifies the original estimate; optional `orderId` is the provider booking ID. `deliveryId` identifies an individual logistics job and is never substituted. Metadata may be omitted by older shapes, so only the authenticated GET can establish the full saved reference binding. Other notification types are authenticated and ignored. See the [JET webhook setup](https://developers.just-eat.com/documentation/jet-go/webhook-setup) and [DaaS specification](https://uk.api.just-eat.io/docs/daas/openapi.yaml).

The provider retry policies are limited: Uber retries specified server/network failures; JET documents a ten-second timeout and no failed-notification retries. Receipt must therefore be quick and durable, with independent recovery available. MealDeck bounds admission to 128 KiB, a 24-hour event age and five-minute future skew. Those are application limits, not claimed provider guarantees. Event time never becomes a fresh status-verification time. Replay/collision checks belong in the persistent inbox, and a late or missed signal cannot authorize another booking.

Recovery has its own disabled-by-default `MEALDECK_COURIER_RECOVERY_ENABLED` and `MEALDECK_COURIER_RECOVERY_APPROVAL` gates, in addition to the existing reviewed provider account. New-booking switches are independent. The webhook receiver additionally requires `MEALDECK_UBER_DIRECT_WEBHOOK_SIGNING_KEY`, or the configured `MEALDECK_JUST_EAT_GO_WEBHOOK_AUTH_TYPE`, `MEALDECK_JUST_EAT_GO_WEBHOOK_SECRET` and (for Basic) `MEALDECK_JUST_EAT_GO_WEBHOOK_USERNAME`. Use dedicated server secrets of at least 32 printable ASCII characters; no secret appears in the normalized signal. A missing webhook secret does not disable separately approved GET recovery.

Source code does not register a live webhook or start an external worker. Customer payment, kitchen acceptance, packing, physical handover and refund authority remain unchanged. This phase does not issue provider cancellation or replacement-booking commands.
