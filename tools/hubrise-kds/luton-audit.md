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
