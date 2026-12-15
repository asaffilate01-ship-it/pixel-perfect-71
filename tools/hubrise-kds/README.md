# MealDeck Luton developer kitchen

## Hosted staff queue

Set HUBRISE_DEV_CLIENT_ID and HUBRISE_DEV_CLIENT_SECRET in the server secret
store. Keep the existing MealDeck runtime configuration including
MEALDECK_LUTON_LOCATION_ID. The public build setting VITE_MEALDECK_LUTON_LOCATION_ID
must match the same internal UUID. Open the HTTPS Luton kitchen with orders.read
and orders.status. Choose Developer tests, Connect HubRise, then Open HubRise.
Select developer LUTON 1jrrr-0 and enter the one-time code in the KDS within
10 minutes. This requests location order write access. Only Developer Tools
orders qualify. The encrypted staff browser session lasts one hour. Ending it
clears the browser cookie. To revoke access, disconnect in HubRise too.
Export the session log before leaving this panel. Printing uses the browser
print dialog. Keep other staff and OrderLine from updating the same test.

## Optional standalone local server

No production HubRise connection or production order writes. Run only on a trusted,
single-user development workstation with Node 22+. The server binds the loopback
interface, keeps its session in memory for one hour, and uses no MealDeck database.
The location and account are deliberately fixed to the Luton developer account.
The local page can run independently of restaurant opening hours.

## Test without credentials

    node --test tools/hubrise-kds/*.test.mjs
    node tools/hubrise-kds/server.mjs --fixture

Open http://127.0.0.1:4762/ directly. The local test server is independently accessible on the
workstation. Do not expose it through a tunnel or shared host. Fixtures reset on reload.
Labels describe simulated delivery responsibility. No driver, payment, messaging
or receipt service is contacted. Preview a marked ticket before selecting print.

## Connect the developer client

1. Stop fixture mode. In a private local process environment set HUBRISE_DEV_CLIENT_ID
   and HUBRISE_DEV_CLIENT_SECRET from MealDeck KDS - Developer. Never prefix these
   variables with VITE_, log them, or commit an env file.
2. Start node tools/hubrise-kds/server.mjs for read-only inspection. For status
   testing restart with --manage-tests and authorise the write scope separately.
3. Open the local page, select Open HubRise and confirm developer account 1jrrr,
   location 1jrrr-0. Enter the single-use installed-app code only on the local page.
   The exchange requires matching state, account and location. Disconnect clears
   the local session. Revoke the grant through HubRise Connections if required.
4. Send an order from Developer Tools. Polling covers the last 24 hours in pages
   every 20 seconds when visible. The board refuses orders from other apps.
   Verify the HubRise order ID, not the reused marketplace display reference.
   Do not operate a test in OrderLine at the same time. A fresh read precedes
   each status update but there is no cross-app transaction lock. Refresh after
   an uncertain result and verify in HubRise before continuing.
5. Exercise accept, preparation, collection, delivery and completion. Cancel a
   separate accepted order. Verify the final states in HubRise. Export the JSON
   observation log before closing. It omits customer, product, credential and
   address data. Correlate it with HubRise request logs. Polling may miss transient
   states. Screenshots, real printer evidence and HubRise review remain separate.

The standard KDS All orders view combines the existing direct and marketplace
panels for the configured Luton UUID. The developer panel never writes those
queues. A production marketplace bridge and its authorisation are still required.
For the Luton smart-delivery comparison path only Uber Direct is eligible by
default, including when another provider is cheaper. Missing quotes block new
selection. Leave MEALDECK_LUTON_WEBSITE_COURIER unset. The explicit multi_provider
setting preserves the pre-existing multi-provider test configuration. This
does not enable checkout, switch on dispatch, change fees, replace earlier
bookings or override manual staff allocation. Other locations retain their policy.

References: https://www.hubrise.com/developers/api/authentication
and https://www.hubrise.com/developers/api/orders
