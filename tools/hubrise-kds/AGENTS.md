# tools/hubrise-kds

## Luton HubRise marketplace ingestion — owner direction, 21 December 2026

- Production HubRise work is Luton `175yq-0` only, Uber Eats only, **read-only**. The managed owner connection requests the read scope until provider writes are separately approved; never reuse developer credentials or a fixed token. Keep provider status writes and auto-accept off, and do not activate Just Eat or Deliveroo without a new instruction.
- Verified Luton Uber Eats orders have `created_by` "Uber Eats Bridge", `channel` "Uber Eats", `service_type` "delivery" and a null `service_type_ref`: match exactly that with courier responsibility shown as not confirmed, never assumed. The grant scope is `orders.read` only for this rollout.
- Bridge rk6jj has blank Takeaway and delivery ref codes: with no collection ref configured, the same Uber Eats tuple with `service_type` "collection" and a null ref is customer collection with no courier. An explicitly configured ref always takes precedence; no blank-ref fallback for other channels or locations.
- Match delivery and collection only by the exact configured client name and service refs taken from a real order. An order from the verified source that matches nothing is stored as a content-free diagnostic and shown as "not matched"; never guess a ref or prepare/print from it.
- Missed-order recovery only reads from HubRise, dedupes by one event per order state, never imports closed history, never reopens a closed ticket, and marks late open orders historical (no alert, no print). Printing is a deliberate staff action. See `tools/hubrise-kds/README.md`.


## Staff screen wording and feed status — owner direction, 21 December 2026

- No MealDeck screen, print, message, accessible name or owner health reply shows the integration vendor's name, links, account or location identifiers, or setting names. Use "Marketplace orders", the platform name such as "Uber Eats", and owner-only "Connection settings". Code paths, OAuth domains, stored grant and settings keep their names: staff never see them, and renaming them would break the live connection.
- The kitchen panel tells apart setup pending, not connected, access refused and a temporary fault. Only a definite server answer clears orders; a timeout, network drop or 5xx keeps the last orders marked as not updated and retries with back-off. It never reloads the page by itself: an open ticket must not be interrupted.
- A verified connection or registered notifications is never worded as an order having been received. Counts and "last order" come only from stored orders.
- Luton does not mount or request the older connector board: its backing function is not installed there. Other kitchens keep it.
