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

If the create response is lost before a delivery ID is saved, this phase requires a staff-supplied candidate `del_` ID for GET recovery. That candidate confers no authority until its returned external reference, quote, mode and ID all match. An authenticated webhook can support a later automatic recovery worker. The reviewed public sources expose an idempotency field but do not establish a retention period or an absence guarantee sufficient to authorize automatic resubmission after a lost response.

Uber status mapping:

| Provider status | MealDeck status |
|---|---|
| `pending` | `created` |
| `pickup` | `pickup` |
| `pickup_complete`, `dropoff` | `dropoff` |
| `delivered` | `delivered` |
| `canceled` | `cancelled` |
| `returned` | `returned` |

Unsupported shopping statuses remain held. A return job has a distinct identity and must not become a second outbound booking or customer-delivery confirmation.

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

Official sources: [JET DaaS reference](https://uk.api.just-eat.io/docs/daas/index.html) and [official OpenAPI](https://uk.api.just-eat.io/docs/daas/openapi.yaml), specifically `DaasDaaSDeliveryRequest`, `DaasDaaSDeliveryResponse`, `DaasDaaSDeliveryStatusResponse`, `DaasDaaSCourierResponse` and `DaasDaaSCancelJobStatusResponse`.

## Webhook contracts for a later worker

Uber Direct uses a dedicated webhook signing key and HMAC-SHA256 over unchanged raw request bytes in `x-uber-signature`; the Eats app client secret is a different credential. Verify top-level customer and mode, event and delivery IDs, and nested original-order references. The official retry policy is bounded, so GET reconciliation is still necessary. See [Uber Direct webhook guide](https://developer.uber.com/docs/deliveries/guides/webhooks).

JET DaaS supports configured Basic authentication or `x-api-key`, not an invented HMAC scheme. Notifications carry event UUID, event type, timestamp and data. The official contract says failed webhooks are not retried and uses a ten-second request timeout. A production receiver therefore needs a durable receipt and status reconciliation. `COURIERJOBSTATUS` currently does not declare the custom metadata field: bind its request and known order/job IDs, then fetch the original status endpoint for authoritative metadata correlation. Do not substitute JET marketplace order webhook credentials or payloads.

No webhook receiver or cancellation command is activated by these adapters. New booking switches remain separate from status recovery. Customer payment, kitchen acceptance, packing, handover and refund authority are unchanged.
