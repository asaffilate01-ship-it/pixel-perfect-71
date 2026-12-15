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
