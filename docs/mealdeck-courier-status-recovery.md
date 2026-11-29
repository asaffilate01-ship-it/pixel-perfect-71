# Courier event intake and status recovery — 29 November 2026

This release extends the [durable courier booking phase](mealdeck-courier-booking-release.md).
It adds authenticated Uber Direct and UK Just Eat Go event receipts, a supervised
worker that checks original bookings, retained return history and filters in the
staff courier register. Source publication, database installation, provider
registration and observed live delivery behavior remain separate outcomes.

## Staff experience

In **Delivery dispatch → Courier bookings and recovery**, staff can filter by
provider, search the MealDeck order number or original/provider reference, and
choose All bookings, Needs attention, Active or Provider delivered. Counts and
search cover the loaded register; a capped-board notice explains when additional
bookings exist. Display filtering never releases a reservation or changes the
dispatch panel's knowledge of an order's courier ownership.

Each booking distinguishes delivery evidence from recovery work:

| Recovery state | Meaning |
| --- | --- |
| Waiting | A check of the original provider booking is due. |
| Checking | A worker holds a short, exclusive check lease. |
| Retrying | The previous check could not establish current progress; another bounded check is scheduled. |
| Needs attention | The original reference/account needs review, repeated checks have failed, or the automatic recovery window has ended. |
| Current | A verified provider readback was saved. This does not confirm physical handover or staff completion. |
| Disabled | The reviewed database recovery setting was withdrawn. Saved booking ownership and manual recovery remain intact. |

Booking versions and recovery revisions advance independently. An older board
poll cannot erase a new reservation, regress delivery progress or make a disabled
worker appear active. Future verification timestamps and stale board responses
do not produce positive handover guidance. Current server authorization remains
required for every staff action.

The existing manual **Check provider status** and explicit original Uber ID
recovery remain available. A provider-delivered row is not the same as a
staff-completed KDS order. The existing physical handover, sealed-bag and final
completion requirements still apply.

## Receipt and readback workflow

1. A provider posts to its fixed MealDeck receiver. The handler verifies the
   unchanged raw bytes or the exact commissioned authentication mode before
   parsing an event.
2. The server maps only the configured account and production environment to
   the independent MealDeck kitchen. No event field can select a tenant,
   backend, credential or arbitrary URL.
3. The database matches the event to an existing original booking and stores
   bounded identity metadata and a SHA-256 digest. Customer details, courier
   contact/location, tracking links and the raw payload are not retained.
4. A committed receipt queues a status check. A response is acknowledged only
   after durable storage; correctly authenticated irrelevant event types are
   ignored. Matched, unmatched and duplicate receipts have the same public
   acknowledgement. Conflicting reuse of an event ID is rejected.
5. The worker claims one original booking for 120 seconds and performs an
   authenticated GET through the fixed provider API. It verifies the original
   account, environment, references, quote and provider booking identity.
6. A fenced completion records the verified result only against the same
   booking version and lease. A newer staff update wins over stale worker
   evidence. Events arriving during a check remain due for another check.

Webhook statuses never update the booking directly. Events prompt a fresh
readback, so delayed or out-of-order notifications cannot replay an older
delivery state. Periodic reconciliation also finds submitted bookings with no
notification, which matters because the UK JET contract does not retry failed
webhooks. No path in this worker creates, cancels or replaces a courier.

## Provider contracts

| Provider | Receiver | Authentication and correlation |
| --- | --- | --- |
| Uber Direct | `POST /api/delivery/webhooks/uber_direct` | Dedicated webhook signing key; raw-body HMAC-SHA256 in `x-uber-signature` or `x-postmates-signature`. Exact configured customer, live mode, original `del_` ID, `md_` reference and quote are required. |
| Just Eat Go | `POST /api/delivery/webhooks/just_eat_go` | Exactly the commissioned `TOKEN` (`x-api-key`) or `BASIC` mode. The original estimate `requestId` selects the saved attempt; `orderId` is checked where available. Logistics `deliveryId` is never used as the original booking identity. |

Uber accepts `event.delivery_status`. JET accepts `COURIERJOBSTATUS`,
`DELIVERYCREATED`, `CANCELJOBSTATUS` and `DELIVERYREJECTED` as readback hints.
Other authenticated event types create no work. Inputs are limited to 128 KiB,
with a 24-hour past event window and five-minute future clock tolerance. The
event timestamp never refreshes delivery evidence. The database caps receipts
at 512 per attempt and prunes old receipt metadata after 30 days in bounded
batches. The original booking and its ownership are retained.

If an Uber create response was lost, a correctly correlated event may supply the
candidate original `del_` ID. The subsequent GET must still prove all original
bindings before that ID is attached. If no candidate exists, the register asks
for the original provider reference; the worker does not search for or create
another job. JET recovery always uses the saved estimate request ID.

### Returns and uncertain evidence

Uber's original delivery may progress from cancelled to returned after its
distinct return job completes. Only a verified GET of the original `del_`
identity can record this progression; a `ret_` job cannot replace it.

JET readbacks explicitly marked `deliveryProperties.isReturn=true` remain held.
They cannot confirm customer delivery, including when their status says
`DELIVERED`. The ledger retains return history after either a verified return
start or an identity-verified return-job observation. A later response that omits
the return flag cannot silently restore outbound completion. Simulator-only
statuses are not treated as documented production GET states.

Transport or OAuth outages preserve historical verified evidence without
refreshing its timestamp. Identity mismatches, uncertain readbacks and return
conflicts retain the original reservation and require review. The worker's
reported verified count comes from the database-applied outcome, not merely the
provider response. Existing five-minute handover freshness checks continue to
expire normally.

## Database operation

Apply `deploy/mealdeck/operations/20261129_courier_status_recovery.sql` after
`20261129_external_courier_bookings.sql`, using an independently verified MealDeck
database owner and the Luton shared kitchen. The operation rejects a Dishbee or
wrong independent installation. It does not activate a provider or make a
network request.

The operation creates private settings, receipt and recovery-job tables, with
RLS enabled and direct privileges revoked from browser and service API roles.
Service-only RPCs independently verify the actual database role, installation,
tenant, active kitchen and exact commissioned provider/account/environment:

| RPC | Purpose |
| --- | --- |
| `mealdeck_courier_event_receive` | Store a deduplicated, correlated notification receipt. |
| `mealdeck_courier_recovery_claim` | Lease at most one due original booking and return its minimal private readback binding. |
| `mealdeck_courier_recovery_finish` | Save a fenced readback or bounded failure and schedule the next check. |

The staff result recorder and worker share the same validated result logic.
Staff identity and permission checks remain on the staff wrapper; the worker has
its own reviewed service authority and never impersonates a staff member.
Neither path alters payment, receipt history, customer fees or KDS handover.

The owner provisions `mealdeck_private.courier_recovery_settings` for the exact
`tenant_id`, `location_id`, `provider`, `account` and `live=true`. Each row starts
disabled. Enabling it requires a valid `commissioned_at` and nonblank
`permission_reference` recording the reviewed account permission. Identity
columns cannot be reassigned. Withdrawing or changing a setting fences existing
leases and advances the safe recovery revision.

Successful active checks run approximately every 30 seconds. Cancelled
deliveries remain eligible for return checks approximately every five minutes.
Failures back off from 30 seconds to a maximum of ten minutes. Automatic work
stops 48 hours after submission or after an appropriate terminal outcome;
unresolved bookings remain reserved and visible for manual review. A stopped
process does not make another process's unexpired lease available. After expiry,
another worker may safely repeat only the GET.

## Server and supervisor configuration

After installing the operation and commissioning the original accounts, set the
following server-only controls through the hosting secret manager:

```text
MEALDECK_COURIER_RECOVERY_ENABLED=true
MEALDECK_COURIER_RECOVERY_APPROVAL=signed-off
MEALDECK_COURIER_RECOVERY_WORKER_SECRET=<dedicated random 32–256 character secret>
```

The worker secret must use letters, digits, underscore or hyphen. Existing
MealDeck backend credentials, kitchen mapping and original provider approval,
account and OAuth settings remain required. New-booking enablement and current
price policy are separate; turning off new bookings does not disable an
otherwise commissioned recovery process.

Provider webhook secrets are independently configured:

```text
MEALDECK_UBER_DIRECT_WEBHOOK_SIGNING_KEY=<dedicated Uber Direct webhook key>
MEALDECK_JUST_EAT_GO_WEBHOOK_AUTH_TYPE=TOKEN
MEALDECK_JUST_EAT_GO_WEBHOOK_SECRET=<exact commissioned JET token>
```

For JET Basic mode, use `BASIC` and also set
`MEALDECK_JUST_EAT_GO_WEBHOOK_USERNAME`. The secret is then the exact configured
password. Uber Eats/JET marketplace secrets are not delivery webhook secrets.
Readback polling can operate without webhook credentials if the recovery account
itself is commissioned; event intake remains unavailable until its separate
authentication is complete.

Run the [recovery supervisor](../apps/mealdeck-courier-recovery-worker/README.md)
under a process supervisor with Node 22+, the canonical origin, the same dedicated
worker secret and only the commissioned providers. Its sole endpoint is
`POST /api/delivery/recovery/worker`, with a strict body such as
`{"provider":"uber_direct"}`. Each invocation returns only processed, verified,
deferred and conflict counts. It returns no booking or customer identifiers.

Register the HTTPS receiver with the provider using its documented dashboard or
notification configuration. Confirm the signing key/authentication and exact
production account before enabling real notifications. No registration or
secret change is performed by a merge or by the supervisor.

## Verification and commissioning

Automated tests cover raw authentication, scope/identity, bounded bodies,
metadata-only persistence, duplicate/colliding receipts, single leased work,
stale versions, lost result saves, failed OAuth, first observed return jobs,
retained return history, settings withdrawal and unchanged courier ownership.
The PostgreSQL suite runs in a disposable database; native CI adds real
two-session concurrency checks. Static staff-view tests cover filters, empty
states, authorization, timestamps and independent metadata revisions. The
supervisor tests use synthetic responses and never contact a live provider.

Live commissioning must separately observe an authenticated notification,
original-booking GET, saved progress, missed-event recovery, outage recovery,
return/cancellation handling and physical bag handover. The browser's public
responsive audit is path-filtered; staff static-render tests do not establish
interactive visual acceptance. This phase adds no customer GPS tracking,
provider cancellation/replacement command, marketplace-owned courier dispatch
or native Just Eat marketplace acceptance.

Primary provider references are recorded in
[the reviewed provider contract notes](mealdeck-courier-booking-provider-contracts.md).
