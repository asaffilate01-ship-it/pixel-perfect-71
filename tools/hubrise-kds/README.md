# MealDeck Luton developer kitchen

## Hosted staff queue

Set HUBRISE_DEV_CLIENT_ID and HUBRISE_DEV_CLIENT_SECRET in the server secret
store. Keep the existing MealDeck runtime configuration including
MEALDECK_LUTON_LOCATION_ID. The public build setting VITE_MEALDECK_LUTON_LOCATION_ID
must match the same internal UUID. Open the HTTPS Luton kitchen with orders.read
and orders.status. Choose Developer tests, Connect HubRise, then Open HubRise.
Select developer LUTON 1jrrr-0 and enter the one-time code in the KDS within
10 minutes. This requests location order write access. By default only Developer Tools
orders qualify. The encrypted staff browser session lasts one hour. Ending it
clears the browser cookie. To revoke access, disconnect in HubRise too.
Export the session log before leaving this panel. Printing uses the browser
print dialog. Keep other staff and OrderLine from updating the same test.

## Optional standalone local server

No production HubRise connection or production order writes. Run only on a trusted,
single-user development workstation with Node 22+. The server binds the loopback
interface, keeps its session in memory for one hour, and uses no MealDeck database.
The location and account are deliberately fixed to the Luton developer account.
The local page can run independently of restaurant opening hours.

## Test without credentials

    node --test tools/hubrise-kds/*.test.mjs
    node tools/hubrise-kds/server.mjs --fixture

Open http://127.0.0.1:4762/ directly. The local test server is independently accessible on the
workstation. Do not expose it through a tunnel or shared host. Fixtures reset on reload.
Labels describe simulated delivery responsibility. No driver, payment, messaging
or receipt service is contacted. Preview a marked ticket before selecting print.

## Connect the developer client

1. Stop fixture mode. In a private local process environment set HUBRISE_DEV_CLIENT_ID
   and HUBRISE_DEV_CLIENT_SECRET from MealDeck KDS - Developer. Never prefix these
   variables with VITE_, log them, or commit an env file.
2. Start node tools/hubrise-kds/server.mjs for read-only inspection. For status
   testing restart with --manage-tests and authorise the write scope separately.
3. Open the local page, select Open HubRise and confirm developer account 1jrrr,
   location 1jrrr-0. Enter the single-use installed-app code only on the local page.
   The exchange requires matching state, account and location. Disconnect clears
   the local session. Revoke the grant through HubRise Connections if required.
4. Send an order from Developer Tools. Polling covers the last 24 hours in pages
   every 20 seconds when visible. The board refuses orders from other apps.
   Verify the HubRise order ID, not the reused marketplace display reference.
   Do not operate a test in OrderLine at the same time. A fresh read precedes
   each status update but there is no cross-app transaction lock. Refresh after
   an uncertain result and verify in HubRise before continuing.
5. Exercise accept, preparation, collection, delivery and completion. Cancel a
   separate accepted order. Verify the final states in HubRise. Export the JSON
   observation log before closing. It omits customer, product, credential and
   address data. Correlate it with HubRise request logs. Polling may miss transient
   states. Screenshots, real printer evidence and HubRise review remain separate.

The standard KDS All orders view combines the existing direct and marketplace
panels for the configured Luton UUID. The developer panel never writes those
queues. A production marketplace bridge and its authorisation are still required.
For the Luton smart-delivery comparison path only Uber Direct is eligible by
default, including when another provider is cheaper. Missing quotes block new
selection. Leave MEALDECK_LUTON_WEBSITE_COURIER unset. The explicit multi_provider
setting preserves the pre-existing multi-provider test configuration. This
does not enable checkout, switch on dispatch, change fees, replace earlier
bookings or override manual staff allocation. Other locations retain their policy.

References: https://www.hubrise.com/developers/api/authentication
and https://www.hubrise.com/developers/api/orders

## Luton developer acceptance checks

1. Review deploy/mealdeck/operations/20261215_hubrise_dev_events_candidate.sql
   on a disposable database before any installation. Verify duplicate inserts
   give a single row and anon/authenticated cannot read or write. On the
   verified MealDeck project only, arrange owner cleanup after audit and
   retain rows at least one hour for replay protection. The server uses the
   existing project-bound privileged key. No browser database grants.
2. After installation and deployment, confirm the owner control row is enabled.
   Check the developer connection for an existing subscription before
   registering order.create and order.update on the HTTPS application path
   /api/ops/hubrise?callback=developer. Never replace a production callback.
   Verify HubRise sends a signed event with location_id and order_id.
   A 204 means the insert or duplicate was accepted. A 503 requests retry.
   Inspect 4xx errors before further testing as HubRise may discard these.
   The receiver accepts up to 256 KiB and one hour of age with two minutes
   of clock skew. Disable the subscription before turning off the flag.
3. Accept a fresh Developer Tools order in KDS. Cancel from a different
   developer client. Check the next visible refresh within about 20 seconds,
   the stop notice, absence of preparation actions and the signed event ID
   in the exported log. Match the actor, order and time in HubRise logs.
   A local observation alone cannot prove the actor. Only the latest 500
   notifications within 24 hours are considered. Polling remains authoritative.
4. After HubRise confirms a developer Flyt feed, set HUBRISE_DEV_JUST_EAT_CREATOR
   to the exact verified created_by value starting with Just Eat. Test a
   new order, modifiers and cancellation. Verify no PATCH, print or dispatch.
   Unset to remove the read-only feed. Do not route real orders here.
5. Test website delivery separately with approved Uber Direct credentials,
   correct customer account, smart delivery configuration and cost approval.
   Check the quote, booking once, recovery after a lost response and tracking
   with a provider-approved test account before any live authorisation.
   Keep booking and automatic dispatch disabled during this KDS exercise.
6. For paper evidence use an active synthetic order, choose the connected
   receipt printer, check the order number, modifiers, total and final line
   on paper before confirming. Export the session and retain a photo of the
   synthetic slip. A print dialog or a staff assertion alone is insufficient.

https://www.hubrise.com/developers/api/callbacks
https://www.hubrise.com/apps/just-eat-flyt/connect-hubrise

### Register from the developer panel after deployment

Use the existing MealDeck developer client on https://mealdeck.co.uk only.
The production and developer secrets must differ. After reviewing and installing
the candidate register and enabling the developer receiver, the control row designates one
verified global owner. HUBRISE_DEV_CALLBACK_ADMIN_ID can additionally pin that UUID. This user still needs
Luton read and status permissions and the sealed developer connection.
Choose Check developer callback. Only an empty callback can be registered.
Avoid simultaneous subscription edits because HubRise uses replacement
semantics. A fresh GET precedes registration and another GET checks the result.
A conflict or uncertain response requires inspection. Never retry blindly.
Use HUBRISE_DEV_CALLBACK_ENABLED=false as an emergency stop. The database control row must be enabled even if the environment flag is true. The SQL schedules daily expiry of developer event metadata after 30 days.

Confirm with a new Developer Tools order and an update from OrderLine. Record
the event IDs, UTC times, order ID and callback HTTP status. A registered
subscription or a polled order alone does not prove delivery or verification.
The handler integration test uses fixture HMAC keys and a mocked database
transport. Run with Node and tsx available in the review environment.

    node --import tsx --test tools/hubrise-kds/signed-handler.test.mts tools/hubrise-kds/*.test.mjs

## 21 December 2026 — Luton read-only Uber Eats commissioning (175yq-0)

Scope: Uber Eats through HubRise for Luton only. No provider status write, no
automatic acceptance, no Just Eat or Deliveroo activation. Migrations 0009–0011
are sufficient; this change adds no database object.

- **Least privilege.** The managed owner connection now requests
  `location[orders.read]`. `location[orders.write]` is requested only when
  `MEALDECK_LUTON_MARKETPLACE_WRITES` is separately approved, and the owner must
  then reconnect. Every provider PATCH is additionally refused in code while
  writes are off.
- **Delivery and collection.** `service_type` and `service_type_ref` are matched
  exactly against `MEALDECK_UBER_EATS_COURIER_REF` (platform courier delivery)
  and `MEALDECK_UBER_EATS_COLLECTION_REF` (customer collection). Copy both refs
  and the `created_by` client name (`MEALDECK_UBER_EATS_BRIDGE_CLIENT`) from a
  real order of this connection; none is assumed. Collection tickets show the
  collection code and no courier, and are never written to the provider.
- **Fail closed, visibly.** An order from the verified source whose service
  type or ref matches nothing (restaurant delivery, eat-in, unset collection
  ref) is stored as a content-free diagnostic: order ref, collection code,
  service type and ref only. The kitchen sees a red "not matched" card with no
  food, total, print or action. Orders from other HubRise clients are ignored.
- **Missed-order recovery.** A verified kitchen screen runs `market_recover`
  when it connects, on returning to the screen or network, and every two
  minutes. It lists the last 24 hours for each verified source (GET only),
  re-reads each differing order, and records it with the deterministic event
  `recovery-<order>-<status>`, so repeated sweeps and several screens cannot
  duplicate work. A closed order with no ticket is never imported. A ticket
  already closed locally is never reopened. An open order found late (due more
  than 45 minutes ago, or older than 90 minutes with no due time) is marked
  historical: no alert, printing blocked. At most 10 orders per sweep; the
  remainder is reported as incomplete and continued by the next sweep.
- **Kitchen screen.** New open and unmatched orders sound the existing kitchen
  alert once. Printing stays a deliberate browser print; blocked for unmatched,
  historical, pending, conflicting, cancelled, rejected and failed tickets, and
  a repeat print from the same screen is confirmed and marked COPY. The queue
  refreshes every 15 seconds and shows the last check and recovery result.
  The panel appears by itself once the server is configured;
  `VITE_MEALDECK_LUTON_MARKET_QUEUE=false` hides it.
- **Owner health.** `market_health` (tenant owner with staff management)
  returns which settings are missing by name, safety warnings, grant phase,
  storage reachability and queue counts. It never returns a value or calls
  HubRise.

Verification: `node --import tsx --test tools/hubrise-kds/*.test.mjs tools/hubrise-kds/*.test.mts`,
`bun test tests/mealdeck-hubrise-market-ui.test.tsx`, and in a disposable checkout with
`@electric-sql/pglite` 0.5.10, `node --test tools/hubrise-kds/market.integration.mjs`.
All fixtures are synthetic. A real signed callback, a real Uber Eats order on
the screen, tablet comparison and paper output remain unverified until observed.

Just Eat and Deliveroo: code paths exist for exact-ref platform-courier delivery
only (no collection), read-only, each needing its own verified client name and
courier ref; Deliveroo writes and Just Eat auto-accept have independent gates.
Neither is configured and neither is activated by this change.

### Same day update — verified Luton order shape and panel access

- Verified production evidence: `location_id` 175yq-0, `created_by` "Uber Eats Bridge", `channel` "Uber Eats",
  `service_type` "delivery", `service_type_ref` null. With `MEALDECK_UBER_EATS_BRIDGE_CLIENT` set and no
  `MEALDECK_UBER_EATS_COURIER_REF`, exactly that tuple becomes a kitchen ticket marked **courier not confirmed**:
  no platform-courier claim, no driver action, never written to the provider. Any other ref, channel or
  service type from that client is a "not matched" diagnostic. Only Uber Eats may run without a courier ref.
  `MEALDECK_UBER_EATS_COLLECTION_REF` stays optional until a real collection order shows its ref.
- The managed grant scope is fixed to `location[orders.read]` for this rollout, regardless of other settings.
- The Luton HubRise panel no longer depends on `VITE_MEALDECK_LUTON_MARKET_QUEUE=true`; staff with order read and
  status permission always see it with its own status line. Owner health and connection controls show for
  staff managers only. The older connector panel is labelled as a separate feed with its own failure message.
- HubRise documents callback read, create and delete at Location access level for any connection, with one
  callback per connection. Registration with a read-only grant is confirmed only by the read-back after connecting.

### Same day update — verified bridge settings, blank-ref collection

- Verified from live bridge rk6jj at 175yq-0: Takeaway ref code blank, both delivery ref codes blank, "Send orders
  delivered by Uber as delivery orders" selected. With no `MEALDECK_UBER_EATS_COLLECTION_REF`, exactly
  `created_by` "Uber Eats Bridge" + `channel` "Uber Eats" + `service_type` "collection" + null `service_type_ref`
  is a customer-collection ticket with no courier state. Setting a collection ref switches to that exact ref only.
  No blank-ref fallback exists for Just Eat, Deliveroo or any other location.

### 21 December — kitchen panel status, retries and wording

- Kitchen reads return `v` (screen version) and the configured source names. A new signed-in read-only action `market_status` reports whether the saved connection is still accepted and whether notifications are on, as two fixed words. A storage or network fault on a kitchen read is now `503 {reason:"temporary"}` instead of a `403`.
- The panel is titled "Marketplace orders", keeps a Refresh button in every state, retries every state (5 s, 15 s, 30 s, 60 s after failures; 30 s while setup is pending), reads again on return to the screen, and bounds the sign-in lookup to eight seconds so a stalled refresh cannot freeze it.
- Owner settings are one collapsed section. Health replies carry plain labels, not setting names.
- Browser audit: `scripts/audit-mealdeck-luton-market.py` against `tests/fixtures/luton-market`.
