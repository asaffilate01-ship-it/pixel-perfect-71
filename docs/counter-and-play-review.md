# MealDeck Luton · counter and customer experience review

24 December 2026 · Supervised pilot · Changes on PR 405

## Review environment

Migration 0016 and MEALDECK_COUNTER_ENABLED=true are required for kiosk transfer. Keep this off outside controlled testing. Use a dedicated browser profile, sign in separately as a finance-authorised owner with MFA, enrol the screen, enter its invitation on /kiosk and verify its heartbeat. Revoke a lost device. A device cookie is good for up to 30 days. Revocation invalidates outstanding device links. Staff must confirm the recipient before opening an SMS draft. No SMS is sent by the server.

Use only one shared shift per location. The first opening excludes existing sales. Close after pending payments finish. A manual refund line records a cash movement only. Never treat a standalone local count as a shared shift. Run tests/postgres/counter-sessions.mjs in an isolated PGlite harness with synthetic roles. Repeat in staging against actual access functions before deployment.

The display at /menu-board lists available priced items. The kitchen brief measures recent acceptance to pickup with at least five samples. Neither is an ETA. Kiosk extras use the public basket insights endpoint without member history. Play now includes a daily trio, tips, device stats and a two-player receipt game. Live multiplayer, reader automation, caller ID, table credit, predictive models, cost-based ranking and franchise-wide controls need further integration and acceptance.

## What an operator can try

| Surface | Behaviour | Acceptance before service |
| --- | --- | --- |
| Kiosk | Choose across five menus. Hand over a five-minute basket to a phone or the cashier. Idle warning at 75 seconds, reset at 90. | Use a dedicated device locked to the kiosk, check Wi-Fi loss, expired codes, long baskets, the keyboard scanner and a shift ending at 23:00 UK. |
| Cashier | Recall parked food choices, split an unpaid basket by item quantity, request customer details afresh, or prepare an SMS checkout draft. | Confirm the customer wants the link. Check the recipient and message before sending. Never take cash for an order paid on a phone. A split creates separate future orders and offers may change. |
| Kitchen | Launch the number-only pickup window on an extended display. Print packing labels by the existing station assignment. | Use an extended display with the number window alone. Never mirror the staff screen. Confirm sealing releases the number, completion removes it, disconnection clears it, printing uses the correct stock and no private data is visible. |
| Receipt printer | Keep the existing acceptance, single original receipt and paired printer queue. | Physically confirm the paper and test a network interruption with the configured bridge or H10S. Never add a second print trigger to a payment callback. |
| Till | Start a tab-local float before taking cash. Count only verified cash results in that tab. Log cash paid in/out and previously processed refunds, enter counted cash and export the variance. | Keep the tab open. The tally is temporary and cannot replace official tender history. Closing clears the local count. |
| Finance | Select a London reporting day and export a summary from the current authorised report. | Review unresolved orders and compare cash, refunds and provider settlements. This is an interim reading. The new counter close is separate from daily finance reporting. |
| Receipt | Verified paid orders in progress show an optional matching game. Opening the library uses a separate tab with no order parameters or referrer. | Test paid, declined, delayed, held, refunded, scheduled, packed, driver handover and completed states. Keep notifications and the receipt visible. |
| Play | Four game collections, individual strategy and challenge guidance for every game, and a reduced-motion preference for board transitions. | Test focus order, touch and pause on installed PWAs. No game can grant a discount or points. |

## Critical gaps in launch order

1. **Payment and replay.** The new counter route atomically consumes a five-minute opaque token. A basket transfer is not a payment lock. Before unattended service add reservation and reconciliation of the same provider attempt across retries. Never use reader acknowledgement alone as proof of payment. Verify the merchant, exact reader model, installation and provider support for the operating country. Existing staff Tap to Pay stays separate.
2. **Device and privacy acceptance.** Test supported scanners, long SMS links and native message composition on UK iOS and Android devices. Check that link previews do not consume a token before the recipient taps Review basket. Caller ID needs a contracted telephony provider and authenticated incoming events. Do not match or expose customer history based on a phone number alone.
3. **Durable cash and table service.** Migration 0016 records a shared location shift with a sequential close and cash order references. Reconcile adjustments against authorised reversals. Require a supervisor to approve differences and lock a sequential close, with reruns reproducing the same totals. Add table occupancy, seat allocation and per-tender partial-payment recovery before supporting live restaurant tabs. Parked baskets currently stay on the cash panel.
4. **Fleet and routing.** Verify pairing and revocation with real devices. Monitor last contact, service version, printer and reader state without cart contents. A stale device must block new transactions. No remote reboot during payment. Require proof of print before retry and station-specific label templates, including manual allergen checks.
5. **Release evidence.** Verify the actual installed PWA, card reader and paper output. Reconfirm native builds and database checks, Android back navigation, iOS app switching, slow-network recovery, external monitor privacy, large text and keyboard-only input. Do not show a verified payment screen in response to an untrusted return URL.

## International benchmarks and product decisions

| Reference | Decision for MealDeck |
| --- | --- |
| [Toast](https://pos.toasttab.com/hardware/restaurant-kiosk) and [Deliverect](https://www.deliverect.com/en-gb/deliverect-kiosk) | Keep one cross-brand menu, a short checkout and one final review. Measure abandonment and service time before changing the number of suggestions. |
| [Orbit iTech](https://orbititech.com/restaurant-epos-birmingham/) and [OrderPin](https://www.orderpin.co/products-pos/) | Prioritise station controls, calling, labels and cashier speed. Keep collection credential details out of public displays. |
| [Lightspeed](https://www.lightspeedhq.com/uk/pos/restaurant/kitchen-display-system/) and [Flipdish](https://www.flipdish.com/ie/best-kitchen-display-system) | Reuse the kitchen feed. Packing and actual handover are distinct. Never duplicate a ticket for the same paid order. |
| [Square](https://squareup.com/help/gb/en/article/8344-start-and-end-a-cash-drawer-session) and [Petpooja](https://blog.petpooja.com/glossary/restaurant-billing-software/) | Compare counted with expected cash and support item splitting. A permanent close needs a cross-device ledger. |
| [me&u](https://discover.meandu.com/) and [Restroworks](https://www.restroworks.com/restrodmb-digital-menu-boards/) | Test opt-in repeat preferences and synchronised menu screens. Avoid unverified popularity and availability claims. |
| [Stripe Terminal](https://support.stripe.com/questions/using-terminal-in-attended-semi-attended-and-unattended-retail-environments) | A staffed kiosk and a fully unattended deployment require different hardware assessments. Confirm UK availability before committing to equipment. |

## AI and developer tools

- [Playwright MCP](https://github.com/microsoft/playwright-mcp) can exercise synthetic kiosk, cashier, accessibility and stale-display scenarios in staging. Deny live payment, refund, print, messaging and deployment actions. Save synthetic regressions as code.
- [Phaser](https://github.com/phaserjs/phaser) is worth a performance trial for future animation-heavy titles. Keep the accessible React boards and avoid adding an engine to checkout. [Open POS](https://github.com/yviler/open-pos-yviler) is a workflow reference for splits and ESC/POS. No third-party game or POS implementation was copied.
- A read-only manager assistant could summarise late tickets, failed prints, declining attach rates and till differences from aggregated counts, with links to the underlying report. Require human review for proposed changes. Exclude names, phone numbers, allergens, addresses, credentials and payment payloads. Use deterministic eligibility and pricing checks. See [agent safety](https://developers.openai.com/api/docs/guides/agent-builder-safety).
- Track the share of paid orders with an extra, net contribution after offers, p90 kitchen time, interrupted payments, stale displays, duplicate tenders, print recovery and voluntary game starts. Establish a baseline before claiming improvement.

Run the focused tests on Node 24 with project dependencies installed.

```sh
node --test tests/kiosk-code.test.mjs tests/kiosk-integration.mjs tests/kiosk-qr.test.mjs tests/counter-service.test.mjs
```
