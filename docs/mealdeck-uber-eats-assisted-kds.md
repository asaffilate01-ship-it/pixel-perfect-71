# Uber Eats UK first-party assisted KDS connector

This is a **review candidate**, not a commissioned connector or production
installation. It is independent of the Uber Direct dashboard claims and of
the earlier combined review PR. MealDeck owns the implementation and does not
use a third-party aggregator, unofficial API, merchant password, screen
scraping, or automatic action against a merchant account.

## Interim operator workflow

1. A database owner reviews the independent MealDeck installation, real
   merchant store identity and authorised operating procedure. Only then may
   the owner approve the exact connector with an expiry and permission reference.
   No approval records are inserted by the operation. Do not point it at DishBee.
2. Select **Uber Eats assisted** in the marketplace kitchen workspace.
3. Staff compare the full stable original order ID, separate display/collection
   code, source time, fulfilment, food quantities, modifiers and allergen
   instructions. No customer contact/payment information is required. If the
   full stable order ID is unavailable, continue in the original merchant app.
4. Capture saves an immutable staff transcription, not an accepted/paid
   marketplace order. Same connector/ID and identical data returns the original
   record; changed data is a conflict, not a silent replacement.
5. Before cooking, staff explicitly check the original accepted order, zero
   cash due, schedule, food and allergens. The source check expires after
   15 minutes. Mark every food line prepared, then confirm all bags packed.
6. Update the original merchant app, then record the staff-observed ready state.
   Physically verify all bags and the courier/collection reference before
   recording handover. Handover is not customer delivery. Cancellation requires
   checking the original merchant app. These actions do not call Uber.
7. A kitchen-slip copy is available; it is not a payment receipt and no printer
   job is transmitted. Keep merchant printing until the separate marketplace
   print contract and Senraise device commissioning pass.
8. A lost write response requires refresh and original order review. Never
   create a new ID for a replay. Terminal records stay in the private ledger;
   the board includes active records and the most recent 24 hours of terminal
   records, bounded to 100 tickets. Escalate changed snapshots, missing stable
   IDs, or other ambiguities to the shift lead in the merchant app.

## Security and activation

The candidate is an additive manual SQL operation under deploy/mealdeck/operations,
not an automatically applied migration. Private tables have RLS and no direct
public/authenticated/service-role grants. RPCs verify live scope, verified staff
identity and, for writes, enrolled MFA/AAL2. Exact connector, tenant, location,
store mapping, version and immutable snapshot are checked in the database.
Approval expires and defaults to disabled. Connector locking prevents overlapping
native/bridge activation and manual order intake. Staff evidence never creates
a Stripe payment, native provider-prepaid record, direct KDS ticket or own-driver
booking. Do not approve a store before actual permission and kitchen acceptance.
Before official API cutover, disable the assisted approval, reconcile all open
orders and original IDs (including recent terminal records) against Uber, and
commission the existing official adapter. The connector update guard blocks
cutover while an approval or unresolved assisted order exists. No provider
credentials or live network calls are included.

## P0–P12 review matrix

| Phase | Included in this candidate | Still required |
|---|---|---|
| P0 | Scoped approval, RLS, MFA, audit, expiry | Actual store and authorised operating approval |
| P1 | Durable staff capture of source ID and food | Authorised automatic ingestion |
| P2 | Dedicated marketplace KDS tab and kitchen slip | Live printer contract, device commissioning |
| P3 | Local item/pack, merchant ready/cancel and physical handover evidence | Official provider status updates |
| P4 | Marketplace orders remain platform-delivery or collection | Uber Direct independent PRs |
| P5 | No accidental own-driver dispatch for platform orders | Separate direct-order courier comparison |
| P6 | Explicit physical handover and packed-item gate | Pilot verification of real courier workflow |
| P7 | Manual refresh and recent order check | Provider tracking and authorised notifications |
| P8 | Private append-only staff event log, no payment creation | Marketplace statement and fee reconciliation |
| P9 | Existing tenant/location/store/station/brand binding | Actual multi-store provisioning |
| P10 | Conflict/replay handling, expiry, bounded board, refresh | Live heartbeat and escalation workflow |
| P11 | Exclusive assisted/native mode and cutover guard | Official API approval and reconciliation |
| P12 | Synthetic unit and disposable DB fixtures wired to CI | Review passing checks and Luton real-device acceptance |

Run the focused tests with:
```sh
bun test tests/mealdeck-uber-eats-assisted.test.ts
npm ci --prefix tests/postgres
node tests/postgres/uber-eats-assisted-kds-behavior.mjs
```
The native suite is additionally included in the existing disposable PostgreSQL 17
CI matrix. No live account, production database or merchant orders are used.
