# Durable courier booking and marketplace acceptance — 29 November 2026

This release continues the marketplace intake and courier comparison work in
PR 320. It adds explicit staff booking, durable recovery and delivery handover
guards for Uber Direct and UK Just Eat Go. It also adds supported native
marketplace acceptance; see [the marketplace operation guide](mealdeck-marketplace-native-actions.md).
All new runtime and database activation switches default off. The subsequent
[authenticated status recovery release](mealdeck-courier-status-recovery.md) adds
provider event intake, supervised GET checks and staff register filters. It has
its own installation and commissioning switches.

## Staff workflow

In the direct-order KDS, **Delivery dispatch** retains the existing own-driver
roster and offers. A paid, accepted, fully prepared, sealed and unassigned direct
MealDeck delivery can be compared against the configured own fleet, Uber Direct
and Just Eat Go. Existing customer fees and paid totals are unchanged.

When an approved external provider has the lowest eligible cost, the panel offers
**Book [provider] · up to [reviewed price]**. Clicking it obtains current quotes
and independently checks the order again. It proceeds only if the same external
provider still wins, its cost is no greater than the price staff reviewed, and
the current kitchen policy permits its price and timings. A changed winner or
higher price requires a new comparison. The browser cannot supply a destination,
quote ID, provider request, payment state or customer contact.

The server then stores the complete immutable request, original quote, account,
environment, address fingerprint and frozen order context. It atomically claims
one submission before sending the saved request to the provider. One booking
covers all bags in the complete multi-brand order.

**Courier bookings and recovery** shows the canonical MealDeck order number,
provider, approved quote, original reference, provider delivery reference and
last verified status. It keeps an uncertain attempt visible and prevents the
same order receiving another external booking or an own-driver assignment.
No failed, cancelled, returned or uncertain attempt is automatically replaced.

### Recovery and handover

| Situation | Available behavior |
| --- | --- |
| Saved before submission | Staff may explicitly finish that exact saved attempt. Current approval, price policy, address fingerprint, order readiness and quote lifetime are rechecked. A plain new-booking click cannot silently resume it. |
| Submission started or response lost | Preserve the original attempt. Status recovery never creates another delivery. |
| Uber ID was lost with the response | Staff copy the original `del_` reference from Uber. GET recovery verifies the exact external reference, quote, environment and account before attaching it. A candidate ID alone proves nothing. |
| Just Eat Go creation acknowledged | HTTP 202 remains awaiting confirmation. GET uses the original estimate request ID and must verify the saved vendor reference and MealDeck metadata. |
| Quote cost unexpectedly increases in Uber's response | Retain the verified provider ID, hold the booking and block handover. Do not conceal the price discrepancy or book a replacement. |
| Courier approaching/collecting/delivering | Check provider status, physically verify the courier and every sealed bag, then explicitly record KDS handover. A verified status read must be at most five minutes old. |
| Provider reports delivered | Staff still confirm completion in KDS after a recorded physical handover. Booking or readback alone never completes the MealDeck order. |
| Provider cancelled, returning, returned or failed | Keep the original reservation and use the provider's operational recovery workflow. This release exposes no cancellation or replacement-booking command. |

An external delivery merely created/offered is not accepted courier collection
evidence. In particular, JET `ASSIGNED` is an offer, so it cannot authorize KDS
handover. The existing KDS transition requires verified `pickup` or `dropoff`
progress for an external booking, and verified `delivered` for final completion.
If the provider reports delivery without the staff handover having been recorded,
the system retains the discrepancy for review instead of inventing a handover.

## Installation order

These operations are source files for a reviewed owner installation. They have
not been applied to production by source tests or a Git merge. Use only the
independent MealDeck project and its verified Luton shared-kitchen scope.

The existing own-driver, driver-app, courier-switchboard, paid order-number,
checkout and packing migrations must already be installed. Apply:

1. `deploy/mealdeck/operations/20261129_smart_delivery_context.sql`.
2. `deploy/mealdeck/operations/20261129_external_courier_bookings.sql`.

The second operation requires the independent installation and creates a private
`courier_booking_intents` ledger. It does not enable a courier, create an order,
change a customer fee or make a provider call. Its unique order constraint and
shared order-row locks atomically exclude both competing external attempts and
own-driver assignments. The immutable reference, payload and quote cannot be
changed to reuse an attempt for a different booking.

The public comparison context now rejects any saved external intent. Private
claim validation can inspect only its own exact prepared intent. This prevents
a blocked comparison from becoming a path around recovery.

| RPC | Access and purpose |
| --- | --- |
| `mealdeck_courier_booking_get` | Service role; independently checks the current scoped actor, returns the existing private attempt or null. |
| `mealdeck_courier_booking_prepare` | Service role; verifies current order/quote context and inserts the immutable intent under the order lock. |
| `mealdeck_courier_booking_claim` | Service role; returns submission authority once, after checking current readiness and quote validity again. |
| `mealdeck_courier_booking_record` | Service role; binds original account/reference/quote, expected version and provider identity; records only correlated outcomes. |
| `mealdeck_ops_courier_booking_board` | Authenticated, scoped `orders.read`; returns at most 100 safe summaries, prioritizing unresolved bookings and explicitly indicating overflow. |

The browser cannot access private tables or service RPCs directly. HTTP actions
verify same-origin requests, the current Auth identity, enrolled MFA and exact
configured tenant/location. The database independently checks the current actor
and `orders.status`. Service credentials, addresses and provider request payloads
are never included in the browser booking register.

## Runtime configuration

Keep the existing independent backend configuration and reviewed smart-delivery
configuration from [the comparison release guide](mealdeck-marketplace-smart-delivery-release.md).
New booking also requires these server-only approvals:

```text
MEALDECK_COURIER_BOOKING_ENABLED=true
MEALDECK_COURIER_BOOKING_APPROVAL=signed-off
```

Enable only the provider that has actually been commissioned:

```text
MEALDECK_UBER_DIRECT_BOOKING_APPROVAL=signed-off
MEALDECK_JUST_EAT_GO_BOOKING_APPROVAL=signed-off
```

The existing per-provider account approval, credentials, all-in-price approval,
private kitchen switch and current smart-delivery policy are still required.
Uber Eats marketplace credentials do not authorize Uber Direct. JET Connect
marketplace credentials do not authorize Just Eat Go. The mounted booking flow
accepts production accounts only; tests use synthetic responses without real
provider requests.

Turning off new bookings does not erase saved attempts. GET recovery remains
available with the original account and environment while their reviewed
credentials are valid. An account or collect-point change cannot relabel an old
attempt as belonging to the replacement account. Restore the original reviewed
configuration to investigate it.

## HTTP contracts

`POST /api/ops/delivery/book` accepts only:

```json
{
  "tenantId": "<verified kitchen tenant UUID>",
  "locationId": "<verified kitchen location UUID>",
  "orderId": "<canonical direct MealDeck order UUID>",
  "provider": "uber_direct",
  "maxAmountPence": 500
}
```

`provider` is `uber_direct` or `just_eat_go`. The amount is staff consent to a
ceiling; it cannot override the server's configured cost limit or create a quote.
Only the explicit resume UI adds the original prepared `attemptId`.

`POST /api/ops/delivery/reconcile` accepts the three scope/order UUIDs and, only
when recovering a lost Uber reference, an optional original `providerBookingId`.
It makes status reads only. No endpoint accepts arbitrary provider URLs or a
client-reported delivery status.

Both return the scope, server time and validated safe booking summary. All
responses are private and uncached. The existing comparison route still creates
no reservation and returns no provider quote IDs or customer details.

## Verification and remaining commissioning

Offline provider fixtures exercise create and GET contracts, account/reference
binding, live/test mode, bounded responses, redirects, late/changed prices,
unknown JET status, timeouts and uncertain acknowledgements. HTTP regressions
exercise current staff/MFA/scope, strict input, the reviewed price ceiling,
durable-save-before-network ordering, duplicate requests, explicit prepared
resume, slow authorization/claim expiry and GET-only recovery. Static-render
checks cover honest staff status labels and disabled stale recovery controls.

The PostgreSQL behavior suite checks private grants, immutable snapshots,
same-order ownership exclusion, one-shot submission, confirmed provider identity,
terminal monotonicity, current paid/packing evidence, KDS handover/completion and
safe board output. Its native PostgreSQL variant additionally uses two sessions
to race own-driver assignment against external preparation in both directions,
and concurrent submission claims.

Provider registration, live credentials, database installation, deployed runtime,
actual sandbox/merchant acceptance and physical bag handover remain separate
commissioning evidence. The original booking phase did not run a webhook worker; the separately
commissioned status recovery extension now provides that worker. Neither phase
issues provider cancellations, automatically retries creation, books marketplace-owned deliveries,
or connects marketplace merchant-delivery addresses to direct-order dispatch.
Source implementation and mocked verification do not establish any of those
live outcomes.

For exact documented provider endpoints and their limits, see
[the provider contract notes](mealdeck-courier-booking-provider-contracts.md).
