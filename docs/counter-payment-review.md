# MealDeck counter payment review

Review only, 24 December 2026. Based on main at d7e764f, including the merge of PR 405. No production migration, trading configuration, provider call, SMS, device operation or release is part of this change.

## What the review found

PR 405 consumed one QR link in migration 0016. Its claim response contained only food choices. A second issue request could mint another code, a freshly reviewed phone basket got a new attempt in memory, and an SMS draft and a cash quote shared no server identity. The cash confirmation and Stripe integrations already protected retries of a particular quote or order. The gap was between handoff and those existing protections.

## How a sale moves

1. A kiosk session or Luton till draft carries one random draft ID. A retry before claim rotates the code and invalidates the previous one. The existing pairing, origin, availability and permission checks still apply. Within the original five minutes only the same private tab key and recipient can retrieve a lost claim response. A new browser cannot take over. The legacy service entry point loses its direct grant.
2. The server attaches each validated quote before returning it and creates one attempt ID. A claimed transfer can open a new quote for up to 30 minutes. This review choice bounds reuse of a claim key. It never extends the existing 20-minute browser basket, quote expiry or trading window. A new quote supersedes an unreserved quote. Retained quote bindings reject late payment requests. A counter quote cannot become a group or Terminal tender. The separate organiser flow continues to start its own room.
3. A phone saves the original quote, attempt, identity mode and selected slot before requesting payment. The Stripe order insert locks the sale and binds its order in the same transaction. A competing insert rolls back. The existing Stripe adapter reuses the order key and re-reads the session. **Check original order** is read-only. **Resume same payment** runs the existing admission and provider checks. A verified account or the original private guest cookie is still required. A confirmed, voided or expired provider attempt goes to receipt review. A timeout never permits cash takeover.
4. An issuing cashier may withdraw an unclaimed SMS link by reviewing cash against the same draft. A claim that wins first excludes the till. A till saves a reservation-only marker before requesting exclusive collection. Only a successful reservation displays the cash prompt. Confirmation still needs explicit cash received for the exact server amount. A lost reservation acknowledgement permits checking or closing only. A lost confirmation permits retry of the saved attestation. Check the till and return any unrecorded cash before closing an unused attempt. Closure and confirmation share the canonical locks. A committed tender wins.
5. A repeat scan by an authorised cashier can check whether a claim, reservation or order exists. It never reveals contact details or grants permission to collect again. An order may still be unpaid. Check its verified status in order history and reconcile the provider or till before further action.
6. Existing payment authority controls kitchen release. A return URL, reader response, payment link or reservation cannot release an order. Existing staff acceptance on KDS or printer creates the single original job. Inspect the physical journal after an uncertain send. Never replay a possibly printed job automatically. A deliberate numbered reprint remains separate.

The guarantee applies to a linked sale. A manually re-entered order with a different draft ID is independent. Matching by food, amount or telephone would also block legitimate repeat orders. Lost browser storage, a closed till tab, a stale device or unresolved provider evidence requires staff review. Do not clear a reservation based on elapsed time. No new automatic reversal, expiry sweep or historical job replay is included.

## Synthetic verification

Run with project dependencies and the pinned tests/postgres dependencies. The HTTP fixture uses a fake provider and Auth transport, rejects unknown requests and uses an isolated PostgreSQL database. No production credentials are needed.

```sh
node tests/postgres/counter-payments.mjs
node tests/postgres/counter-sessions.mjs
node tests/postgres/staff-cash-orders-behavior.mjs
node tests/postgres/printer-acceptance-behavior.mjs
bun test tests/counter-recovery.test.ts tests/mealdeck-payment-http-postgres.test.ts tests/mealdeck-cash-orders.test.ts tests/mealdeck-cash-recovery.test.ts
node --test tests/kiosk*.mjs tests/counter-service.test.mjs tools/receipt-bridge/test/*.test.mjs
```

The embedded database serialises connections. The native staff cash suite also exercises the phone and cashier race in both commit orders using separate PostgreSQL connections and checks for a real lock wait. Two cashiers also compete for the same linked reservation. The fixture commits or rolls back the first transaction, then races confirmation twice and checks the order, audit and number. In CI, use the PostgreSQL 17 staff-cash-orders and printer-acceptance jobs. For a local run, set MEALDECK_KDS_TEST_DATABASE_URL to a different empty disposable localhost mealdeck_kds_test_* database before each command.

```sh
node tests/postgres/staff-cash-orders-behavior.mjs --native
node tests/postgres/printer-acceptance-behavior.mjs --native
```

## Mobile checks

The basket shows the selected method and time. Change returns to order options. Checkout shortcuts point to the first incomplete section. A subtotal is provisional until the reviewed kitchen total arrives. The shortcuts never submit checkout. The customer still reviews the items, chosen time, packing and final total and acknowledges the order before payment.

The responsive browser workflow runs scripts/audit-mobile-checkout.mjs with local fixtures. It checks guest details, keyboard focus, basket navigation and explicit order review. It also reloads with a saved counter attempt, verifies recovery uses the same identifiers and checks that fresh payment actions are absent. Only guest, quote and recovery requests are expected. A real provider, installed mobile app and physical printer remain outside this rehearsal.

## Release and withdrawal

- Obtain separate approval before merging or installing. Rehearse against an isolated copy of the intended schema with synthetic identities. Confirm migration numbering, permissions, source-controlled cash and checkout functions, ownership, service grants and backups. Drain old links and active pre-upgrade checkouts with intake paused. Old QR links have no reservation and must not be migrated by guessing.
- Apply 0019 transactionally after 0016–0018 and the canonical checkout, cash and shared payment dependencies. Install compatible handlers and clients together. Verify service-only access, denial of the previous transfer entry point, revoked staff and device cases, ordinary checkout, closed service, holds, next-day ordering and historical receipts. Refresh older clients before a separately approved attended trial. Keep unattended readers off.
- If a check fails, stop new counter intake, preserve active order and till records and leave the compatible recovery, webhook and receipt paths running. Reconcile every uncertain payment, cash count, ticket and paper outcome. Roll back a failed uncommitted migration as a transaction. After use, retain the guard tables, triggers and evidence. Rolling back to the old claim route or dropping bindings can reopen a sale. Use a reviewed forward repair before reopening.
