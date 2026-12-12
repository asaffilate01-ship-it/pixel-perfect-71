# MealDeck cinema draw, December 2026

MealDeck is giving away a pair of tickets for the 7:20pm Avengers: Doomsday preview at Cineworld Luton on 16 December. Registered customers get one entry per qualifying paid order from 00:00 on 3 December until 00:00 on 12 December (UK time). The verified final paid total must be at least £10 after discounts. Any combination of products qualifies.

## Production setup

Install `deploy/mealdeck/operations/20261202_order_promos.sql` on the independent MealDeck database. Install `20261202_loadd_munch_boxes.sql` to publish the £20 and £25 LOAD’D boxes. Run `20261202_activate_order_promo.sql` to initialise the historical campaign row. Apply `drizzle/migrations/0008_december_cinema_spend.sql` in one transaction to switch that campaign to the spend rule and revised dates. A missing or ambiguous SKU aborts activation. The web build reads the resulting private campaign through a public projection exposing the minimum spend, schedule and published result. Publish the matching website version. The earlier environment-variable banner and per-member export are superseded.

The homepage and Offers show the full banner. Other customer pages show the compact order link. From 3 December the initial dialog closes after 15 seconds and can also be closed with the Close button or Escape. The persistent banner and its order link remain available after dismissal.

## Draw and claim

Open **Ops → Promos** as a scoped owner or administrator. The table lists verified purchases and registered contact details. A raffle reference combines the sequential order number with the handover code, preserving leading zeroes. Handover codes alone can be recycled after fulfilment. Check the claimant against the registered account privately.

During the live TikTok draw at 7pm on 12 December on @mealdeckofficial, select **Draw and publish winner** and confirm. The database selects one qualifying order, records the operator and timestamp, and returns the same winner on retries. After entry closure, all promotional banners and pop-ups are hidden; only the Offers page may display a published winning reference and the deadline 48 hours from selection. No pre-draw announcement is shown after closure. The public announcement expires at the screening. Ticket fulfilment and the live TikTok broadcast are managed by MealDeck.
