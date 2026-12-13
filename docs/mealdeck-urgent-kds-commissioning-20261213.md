# Urgent KDS commissioning — 13 December 2026

Forward-only review candidate: reuses the Uber Eats staff-assisted ledger and adds Just Eat and Deliveroo. Staff evidence is not provider acceptance, a Stripe payment, or dispatch. Existing approved store records remain intact. The new SQL is not auto-installed; no approvals seeded.

Publish the matching client first (compatible with older Uber-only board); older strict clients cannot parse the added platform field. Verify the independent MealDeck database, marketplace ledger/observation operations and original 20261209 assisted operation; rehearse and review the forward SQL in disposable PostgreSQL before a separately approved production installation. Register actual store/brand/station IDs, disabled bridge connector and expiring staff-assisted approval for each source. Keep native/bridge intake OFF for that store during assisted operation. Reconcile original order IDs before native cutover; duplicate injection is blocked even after handover. Do not delete history to bypass the guard.

## Manual kitchen workflow
In KDS → Marketplace → Staff-assisted orders, choose the real store, transcribe stable original ID (not short display reference), food/modifiers/allergen notes and schedule, compare each line. Verify accepted order, food, timing and zero cash due in original merchant app. Tick food lines, pack all bags, update ready in merchant app, verify original handover reference and bags. Record evidence only. Copy kitchen slip, not a payment receipt or automatic printer job. Cancel/stop if source changes; don't book another courier for platform delivery.

## Provider commissioning
| Source | Initial path | Next path and requirements |
|---|---|---|
| Uber Eats | Merchant app + approved assisted capture | Uber partner approval, NDA/API licence, sandbox OAuth, exact store IDs, signed webhook/readback, accept/cancel/ready tests |
| Just Eat | Merchant app + approved assisted capture | JET Connect registration, POS location, configured auth and webhook secrets, injection/cancellation and driver observations; verify supported accept/ready |
| Deliveroo | Merchant app + approved assisted capture | Partner Platform registration, OAuth, exact location, signed Order Events, explicit staff ready signal and sandbox |
| Own fleet | Approved driver, offer/accept and handover | Shift/capacity/zone, insurance, physical and GPS consent tests |
| Uber Direct | Approved dashboard only behind exclusive claim and verified handover | Separate Direct account/customer ID, credentials, pickup site, all-in fees, pilot; current quote/book/recovery code |
| Just Eat Go | Approved commercial interface | Separate JET Go vendor/store IDs, auth, estimate/book/status pilot; existing adapters |
| Deliveroo Express (Signature) | Confirm approved commercial/manual interface | Express agreement, sandbox Signature suite, pickup IDs, quote/create/status/cancel adapter, serviceability |
| Stuart | Approved dashboard if available on account | Separate account, sandbox OAuth, validate/price/create/status/cancel and webhook evidence |
| Other third party | Approved contracted service only | Certified adapter, exact provider/account, fees, data sharing and failure recovery |

Sources: https://developer.uber.com/docs/eats/guides/getting-started ; https://developer.uber.com/docs/deliveries/overview ; https://developers.just-eat.com/ ; https://developers.deliveroo.com/ ; https://merchants.deliveroo.com/en-gb/what-we-offer/deliveroo-express ; https://api-docs.stuart.com/ . Verify actual Luton serviceability and fees.

## Courier dispatch safety
Direct paid/sealed MealDeck orders only. Use existing approved own-driver workflow or commissioned API booking. Dashboard-only Uber/Stuart/other manual bookings require a durable system-level claim, not a staff note. Until #362–364 and manager recovery/physical handover are complete, do not run parallel manual and automatic dispatch. Reuse one canonical order lock across own/API/manual routes. Bind provider/account/site/reference, cost cap and version; uncertain submission retains original reservation, no replacement. Never fabricate provider evidence from clipboard, screenshot or OCR. Need manager-led recovery, explicit physical handover, delivery evidence and native concurrency tests. Deliveroo Express/Stuart actual adapters and third-party manual claim remain outstanding. Preserve existing customer fees and £15/4 km policy. No production changes or Lovable credits.
