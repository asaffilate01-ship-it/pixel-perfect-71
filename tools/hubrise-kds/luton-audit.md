# Luton integration review

This branch is a proposal. Do not use a production connection for developer tests. Never paste tokens, real order payloads or private delivery links into review notes.

| Phase | Work and remaining acceptance check |
|---|---|
| P0 | Luton only. Keep production secrets separate and other branches disabled. |
| P1 | Confirm developer OAuth and inspect connection logs by client. |
| P2 | Developer list and individual reads. Test signed create and update separately before enabling the marketplace. |
| P3 | Review sql/luton-market.sql with database owner. Exercise tenant isolation, duplicate events, replay, late arrivals, simultaneous reservations and retention in a disposable database. No automatic migration. |
| P4 | Check guest initial, order ref, collection code, quantities, variants, notes, pickup time and inclusive VAT against provider samples. Confirm mapping of platform courier refs before enablement. |
| P5 | Verify accept, reject, prepare, ready, cancel and external cancellation. A Just Eat EPOS acknowledgement does not prove customer status sync. Check merchant device requirements. |
| P6 | Keep marketplace courier handoff under platform control. Resolve pending writes by comparing provider and local history before operator intervention. Never retry an uncertain write automatically. |
| P7 | Verify physical test print and reprint on the Luton printer. |
| P8 | Website orders remain native. Keep the existing paid and sealed Uber Direct booking safeguards. One dispatch owner only. No website order forwarding in this patch. |
| P9 | Receipt tracking needs an approved upstream tracking URL and expiry tests. Confirm the status worker supplies it before enablement. |
| P10 | Test opted-in notifications separately. Never treat cancellation as a confirmed refund. Verify with the payment owner. |
| P11 | Correlate test ID, UTC time, app, method, endpoint and HTTP result with the sanitised session export. Record late changes and failed refreshes separately. |
| P12 | Require provider review, production approval, both marketplace mappings, representative tickets and monitored rollout. Disable writes first for rollback and reconcile outstanding orders on the platform. |

Run node --test tools/hubrise-kds/*.test.mjs. The mocked requests cannot prove the hosted callback or SQL transaction.

## Configuration review

The server needs HUBRISE_LUTON_PRODUCTION_LOCATION, HUBRISE_PRODUCTION_CLIENT_SECRET and HUBRISE_LUTON_PRODUCTION_TOKEN. Configure exact MEALDECK_UBER_EATS_BRIDGE_CLIENT and MEALDECK_UBER_EATS_COURIER_REF or corresponding MEALDECK_JUST_EAT values. Verify only platform delivery is eligible. The signed POST handler shares /api/ops/hubrise with staff operations. It requires a complete order snapshot. Validate the real event schema, provider retries and payload size before use.

MEALDECK_LUTON_MARKETPLACE_APPROVAL and MEALDECK_LUTON_MARKETPLACE_WRITES each require signed-off. VITE_MEALDECK_LUTON_MARKET_QUEUE controls visibility only. Keep writes off during read-only validation. The proposed queue contains limited customer data including free-text notes. Establish a scheduled purge and reconcile stale active tickets before activation. Event-driven cleanup alone is insufficient during inactivity.

MEALDECK_LUTON_RECEIPT_TRACKING requires signed-off and MEALDECK_TRACKING_ALLOWED_HOSTS requires approved exact hosts. MEALDECK_LUTON_BRIDGE_DISPATCH set to enabled blocks direct bookings. It cannot activate a bridge.

## 17 December 2026 — production commissioning update

This section supersedes the earlier complete snapshot assumption. Signed production events go to
`https://mealdeck.co.uk/api/ops/hubrise?callback=production`. The server reads the single
order by its signed ID, projects a ticket and commits it before writing received. The
production KDS refreshes its local SQL queue. Developer list polling remains isolated.

1. Review and install tools/hubrise-kds/sql/luton-market.sql once on the independently
   verified MealDeck database only. It creates the two private tables and service-only RPC.
   Verify role isolation, retention and a scheduled purge before admitting customer data.
   No deployment or Git merge runs this script.
2. Obtain production approval and a location token scoped to 175yq-0. Store the token,
   distinct production secret, mapped bridge names and exact platform courier service refs
   in the server secret store as described above. No restaurant delivery or collection
   mapping is inferred. Keep marketplace writes and automatic acceptance disabled.
3. Configure MEALDECK_HUBRISE_PRODUCTION_ADMIN_ID for the designated global owner.
   After read-only approval enable the Luton queue and open Marketplace orders,
   Production connection, Check Luton callback. Registration checks the token location,
   account, currency and empty subscription, then reads back the subscription.
   Never replace an existing subscription. Confirm callback delivery and compare a
   controlled order with the platform tablet before enabling writes.
4. With marketplace writes approved the receiver acknowledges new mapped orders.
   MEALDECK_JUST_EAT_AUTO_ACCEPT=signed-off is an additional independent gate.
   Enable only if MealDeck owns acceptance, never alongside provider auto-acceptance.
   This path preserves a future requested slot. Staff must choose a time for missing
   or overdue slots. HubRise confirmed_time is pickup or delivery according to the
   provider flag. Check the actual displayed time on the platform.
5. Test preparation and ready from KDS, then observe platform handoff, completion
   and an independent cancellation. Test print separately. If a write is uncertain,
   compare the platform record with the pending reservation before intervention.
   Disable writes first to roll back. Leave the existing tablet workflow available.

Local repeatable verification uses Node 22+, tsx and the project dependencies.
Run node --import tsx --test tools/hubrise-kds/*.test.mjs tools/hubrise-kds/*.test.mts
and, in a disposable checkout with @electric-sql/pglite 0.5.10 installed,
node --test tools/hubrise-kds/market.integration.mjs.
The database suite runs in memory with simulated provider responses. It never uses live tokens.

## Deliveroo Luton

Keep catalogue 99g53 separate from website, Just Eat and Uber Eats. Check branch
852417 against location 175yq-0 and verify existing middleware before routing.
Set MEALDECK_DELIVEROO_BRIDGE_CLIENT and MEALDECK_DELIVEROO_COURIER_REF together
from verified bridge settings. Only matching rider deliveries are eligible.
Start read-only. Compare the tablet, options, collection code and cancellation
with a controlled ticket. Confirm the bridge sends Succeeded on accepted only.
Keep MEALDECK_DELIVEROO_WRITES unset until this is verified. Setting it to
signed-off also requires global marketplace writes. Just Eat auto-accept does
not cover Deliveroo. Leave handoff and completion to the provider.

## 18 December 2026 — integration sheet follow-up

Scope: location-level order processing for the Luton KDS. Website orders,
payments and menu prices remain native. Catalogue/customer-list write scopes are
not requested. Do not certify unimplemented catalogue transfer or customer-list
management simply because a marketplace portal maintains a menu.

- Developer OAuth supports a no-copy/paste redirect after registering
  `https://mealdeck.co.uk/api/ops/hubrise?oauth=developer` in the developer client
  and setting `HUBRISE_DEV_WEB_OAUTH=enabled` on the hosted server. Until a hosted
  approval test succeeds, the installed-app fallback remains available. The
  original authenticated staff tab exchanges the one-use code and sealed state.
- Successful owner-approved developer connection now checks and registers an
  absent callback automatically. Never overwrite a differing subscription.
  Connection resource names and IDs are shown without exposing tokens. Active
  developer grant disconnection sends an authenticated revocation and clears the
  cookie only after a 200 response. Expired grants require HubRise Manager;
  persistent production token rotation/revocation is an owner operation.
- Incoming order snapshots retain allowlisted SKU, option-list/name/ref and
  quantities, removals, deal map and line label, discounts, charges, payments,
  supplied amounts and tax rates, service ref and scoped customer ID. Display
  provider gross total, never recalculate marketplace totals or infer mixed VAT.
  Customer ID is an external association, not a local customer profile match.
  No addresses/telephone/marketing/card details are persisted or transmitted.
- Missing requested time still permits received acknowledgement in simulation.
  Require a future staff-confirmed time for acceptance. Never send a customer
  message outside the originating provider. Verify actual customer-facing status
  propagation with each bridge and its approved acceptance ownership.
- Production connection is intentionally not auto-enabled. The existing
  server-pinned credential and role guards remain, and verified account/location
  resource metadata is displayed after the owner checks the callback. A live
  callback, KDS ticket, merchant tablet comparison, independent cancellation,
  actual time/status propagation and print evidence remain required before
  switching writes on. Do not change menu data, remove existing integrations or
  send a real order as part of synthetic fixtures.

## Mandatory spreadsheet close-out — managed production grant

The production owner now has a separate, opt-in browser redirect flow;
the developer browser grant is unchanged. Do not use production for synthetic
orders. The existing environment-token connector remains available for
legacy commissioning, but does not qualify as the managed OAuth connection.

| Row | Implementation / acceptance evidence |
|---|---|
| Connection 4 | Production OAuth authorisation initiation, one-use owner-bound state, redirect to the existing HTTPS route, exact Luton/GBP token scope read-back, encrypted durable token. Verify hosted popup and owner approval. |
| Connection 10 / 11 | Owner's Disconnect and revoke access action locks the grant, uses the production client to revoke it, clears ciphertext only on confirmed HTTP 200. Verify on an isolated approved grant; never revoke an unrelated bridge. |
| Connection 18 | Automatically checks/registers create + update subscription after durable exchange. Check existing callback first, preserve conflicts and verify read-back. Demonstrate a fresh signed production event before marking complete. |
| Orders 45 | Existing verified HubRise status updates, including preparation and readiness, go only to the originating platform. API acknowledgement is not proof of a customer notification. Ask each provider to verify customer-visible order states; do not send marketplace customer SMS/push directly. |
| Orders 99 / Customers 5 | Signed order GET uses the documented nested customer.id. A private unique identity maps repeat orders to the same local external customer UUID; no guest, malformed, anonymous or conflicting identity is inferred. No email/phone/name matching, native login account link or loyalty transfer. Verify two provider-approved orders for the same actual customer ID and one guest. |

Owner commissioning after review and deployment:

1. Independently verify MealDeck's Luton database, backup and migration history; install tracked 0010 after 0009 using the owner's migration workflow. Never execute against Dishbee. The migration creates no connections and sends no messages. Inactive external customer identities are eligible for removal after 90 days, if no retained ticket refers to them; confirm retention/anonymisation policy with the owner. No historical identity is backfilled.
2. Confirm HubRise configured the production client for the redirect
   `https://mealdeck.co.uk/api/ops/hubrise?oauth=production`. Configure the
   production client ID and secret (`HUBRISE_PRODUCTION_CLIENT_ID`,
   `HUBRISE_PRODUCTION_CLIENT_SECRET`), `HUBRISE_LUTON_PRODUCTION_LOCATION=175yq-0`
   and the verified owner's `MEALDECK_HUBRISE_PRODUCTION_ADMIN_ID`.
   The developer and production clients and secrets must differ.
3. Resolve any existing legacy MealDeck production connection with HubRise
   before setting `MEALDECK_HUBRISE_MANAGED_CONNECTION=enabled`.
   A configured `HUBRISE_LUTON_PRODUCTION_TOKEN` prevents managed OAuth on
   purpose. Never remove or revoke a bridge to migrate the MealDeck grant.
   The new mode never silently falls back to the legacy token.
4. Keep marketplace writes off, coordinate bridge routing with support.
   In Luton KDS → Platform deliveries → Production connection, check status
   and select Connect to HubRise; approve location 175yq-0. Confirm callback
   read-back. If an exchange or revocation is uncertain, inspect HubRise
   Manager/support before taking further action. Do not replay an exchange.
5. Check signed callback reception and actual KDS persistence for a controlled
   order using the approved bridge; record sanitised event/order IDs, times
   and statuses. Confirm provider customer-visible acceptance, preparation,
   readiness, courier collection, completion and external cancellation using
   approved test facilities. Confirm merchant tablet states and print evidence.
   Only then consider write approval. Keep Just Eat/Deliveroo activation and
   Uber Direct dispatch separately controlled.
6. For row 10/11, conduct a supported revoke test before real orders are
   routed: initiate disconnect, confirm HubRise's grant removal and that a
   subsequent API read is denied; reconnect and check callback registration.

The code/tests do not establish production approval, customer-facing
notifications, live provider acceptance, an installed database migration,
or delivery dispatch. Keep those spreadsheet rows pending until evidenced.

## Pending HubRise approval — receiver readiness and independent revocation

Managed production approval, code exchange and explicit callback registration
now require the same Luton approval and exact bridge/service mapping used by
the signed receiver, plus a successful read of the existing scoped queue RPC.
The designated owner can check receiver readiness without sending an order.
A green check verifies configuration and queue reachability only, not a real
callback, provider acceptance or delivery. Marketplace writes and automatic
acceptance remain separately gated. If the queue or receiver configuration
fails, the owner can still revoke the already-authorised grant using the
independent grant store. No production migration or additional OAuth scopes
are required for these changes.

Before customer orders are routed, HubRise must issue/approve distinct
production OAuth credentials, confirm the exact provider mappings, and review
the developer integration logs. Verify one controlled production callback
and ticket per approved platform, acknowledgement, acceptance time, status
propagation, independent cancellation and printer evidence. No synthetic order
may be sent to a live ordering platform. Keep the existing provider devices
available until their respective acceptance tests and onboarding are complete.
