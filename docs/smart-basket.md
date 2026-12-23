# Luton basket recommendations

The direct order menu and personal checkout use the live public catalogue. Suggestions never alter prices, stock, discounts, delivery eligibility or payment authorisation. A two-item suggestion adds the listed dishes at their individual prices. Required customisation, group payments, separate bags, WhatsApp drafts, reviewed quotes and paid orders keep their original paths. Only eligible direct delivery uses the £30 minimum after discounts. Click & Collect and kerbside have no minimum.

## Installation and checks

Use the independent MealDeck database only. Verify the existing trading controls and the delivery changes from 20261223_delivery_3mi.sql. Do not repeat that migration. Install 20261223_smart_basket.sql through the project's migration workflow. Rehearse on a disposable database or roll back the complete transaction first. Verify anonymous access is denied on the four functions, authenticated users can call only the admin function, and writes require the existing location and finance checks plus two-step verification. Use Trading Desk → Basket recommendations to disable the feature or turn off checkout and cross-brand suggestions independently. Save a new revision to revert a rule. A missing feed before installation falls back to catalogue-based suggestions.

## Ranking and privacy

Merchant priorities precede item similarity. The model compares unique fulfilled paid baskets over 30 days, normalising shared purchases by each item's popularity using cosine similarity. At least five shared orders are required. The public feed has product IDs and scores only. Guests can use an explicit repeat-order list in the current tab. Verified members can opt into signals from their last 90 days in the current checkout. Personal results remain in memory. No external AI service is used.

Quote attribution uses a 20-minute tab marker and only IDs matching validated lines. The database keeps a quote reference, scope, timestamp and acceptance flag. Multiple reviews may produce multiple quotes. Conversion counts paid Stripe orders linked to those quotes. Revenue is whole-order revenue for orders with a reported add-on. It cannot establish incremental revenue or profit. Do not use client attribution for payments, accounting or rewards.

## Test

Run bun test tests/smart-basket.test.ts tests/mealdeck-own-driver-payment.test.ts tests/mealdeck-delivery-postcode-notice.test.ts. Check the 4828/4829 metre handoff and £29.99/£30 boundary. In an isolated checkout, add a mixed-brand pair, remove a line, change the fulfilment method and review the scheduled time before payment. Confirm that a new price or stock change requires a fresh review.
