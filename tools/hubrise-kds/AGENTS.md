# tools/hubrise-kds

## Luton HubRise marketplace ingestion — owner direction, 21 December 2026

- Production HubRise work is Luton `175yq-0` only, Uber Eats only, **read-only**. The managed owner connection requests the read scope until provider writes are separately approved; never reuse developer credentials or a fixed token. Keep provider status writes and auto-accept off, and do not activate Just Eat or Deliveroo without a new instruction.
- Verified Luton Uber Eats orders have `created_by` "Uber Eats Bridge", `channel` "Uber Eats", `service_type` "delivery" and a null `service_type_ref`: match exactly that with courier responsibility shown as not confirmed, never assumed. The grant scope is `orders.read` only for this rollout.
- Bridge rk6jj has blank Takeaway and delivery ref codes: with no collection ref configured, the same Uber Eats tuple with `service_type` "collection" and a null ref is customer collection with no courier. An explicitly configured ref always takes precedence; no blank-ref fallback for other channels or locations.
- Match delivery and collection only by the exact configured client name and service refs taken from a real order. An order from the verified source that matches nothing is stored as a content-free diagnostic and shown as "not matched"; never guess a ref or prepare/print from it.
- Missed-order recovery only reads from HubRise, dedupes by one event per order state, never imports closed history, never reopens a closed ticket, and marks late open orders historical (no alert, no print). Printing is a deliberate staff action. See `tools/hubrise-kds/README.md`.

