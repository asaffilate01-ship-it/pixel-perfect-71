# MealDeck Luton road delivery

This release is for the Luton web checkout. It leaves the marketplace catalogues, HubRise and the existing own-driver offer separate. The default remains unchanged. A single payment covers food after discounts and one customer delivery fee for all brands. Uber bills the merchant separately. No second customer charge is authorised at dispatch.

| Driving distance in whole metres | Food from £15 through £49.99 | Expected all-in Uber quote | MealDeck contribution |
|---|---:|---:|---:|
| 1–1,609 | £4.49 | £5.76 | £1.27 |
| 1,610–2,414 | £5.49 | £6.42 | £0.93 |
| 2,415–3,218 | £6.49 | £7.08 | £0.59 |
| 3,219–4,023 | £6.99 | £7.74 | £0.75 |
| 4,024–4,828 | £7.49 | £8.40 | £0.91 |

At £50 of food after discounts the customer delivery fee becomes zero. MealDeck covers the entire courier bill. Contributions compare gross amounts only. The register uses booking quotes for delivered orders paid in the last seven days. Reconcile separately against invoices, refunds and VAT returns.

## Before enabling

1. Use the existing independent MealDeck owner migration process for 20261216120000_mealdeck_road_delivery.sql. The function fingerprints must match the reviewed baseline. Confirm service-only access, actor isolation, kitchen availability and the Uber provider switch. Run the optional 20261216_road_delivery_report.sql only after the courier booking and recovery SQL is installed. Release the compatible board reader before installing the report.
2. Provision MEALDECK_GOOGLE_ROUTES_KEY on the server only. Limit it to Routes and configure billing limits and origin controls appropriate to the server. MEALDECK_PUBLIC_PLACES_BROWSER_KEY is optional, visible by design and must be restricted to the website referrers and required Google Maps JavaScript and Places APIs. Never reuse the server key. Test content security policy, keyboard input, Google attribution, privacy notice and the manual address path.
3. Set the Uber customer ID, client ID and secret in the server secret store. Confirm that the contracted quote currency, tax basis, pickup address, monthly billing and actual Luton route prices match the table. If the API returns ex-VAT amounts, leave all-in signoff disabled. Do not infer VAT from the fee. Differences between Google and Uber routes block checkout. Never charge on an estimated postcode radius.
4. Review smart-delivery pickup, city, preparation time, quote lifetime and limits. All five bands including free delivery require both checkout caps and the smart provider cap to allow 840 pence. Version the checkout policy. Retain the existing owner, checkout, smart-delivery, provider and all-in approval gates. MEALDECK_OWN_DRIVER_DELIVERY_ENABLED still gates local kitchen capability. Only select MEALDECK_UBER_DIRECT_CHECKOUT_FUNDING=road_bands after review. Treat switch changes as a maintenance window with payment reconciliation.
5. Exercise guest and member checkout, offers, voucher consumption, address edits, expired quotes, Stripe cancellation and delayed webhooks, receipts, printer and kitchen tickets. Check minimum and free thresholds and neighbouring addresses on both sides of each band. Check pickup and legacy delivery separately. Keep WhatsApp and split delivery outside this flow.
6. Follow the existing guarded auto-dispatch runbook. A quote never reserves a courier. Dispatch needs paid, sealed kitchen evidence and a fresh capped quote. Check duplicate seal, unknown provider response, unavailable courier, manual own-driver eligibility and tracking on the verified customer receipt. Confirm customer alerts on real devices before promising them. Never replace an uncertain booking. If pricing must be paused, stop new delivery admissions, retain immutable payments and reconcile in-flight bookings before restoring the previous policy.
