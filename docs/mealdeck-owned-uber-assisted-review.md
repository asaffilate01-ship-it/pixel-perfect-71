# First-party Uber UK interim connectors — review candidate

MealDeck owns the integration. No third-party order aggregator, unofficial API,
merchant credentials in code, browser scraping, or automated courier booking.

## Uber Eats UK

The existing marketplace bridge on main is fixture-only. This candidate adds a
staff transcription worksheet with exact store/order identity, bounded food
items, quantities, modifiers and allergen notes, and a line-by-line review.
It rejects duplicate store/order keys supplied by the authoritative review
context. It does not assign an internal order number, assert marketplace
payment, accept an order, mutate the KDS or persist data. No customer contact
or payment fields are accepted. Staff still use the original merchant app.

Before any live mount: commission an authorised source, bind each store to its
tenant/location/brand, implement durable scoped intake/deduplication and an
explicit staff-evidence lane that cannot be mistaken for verified provider
payment, then test cancellation, scheduled orders, preparation, printer
behaviour, conflicts and access control. Preserve the native API ledger.
Do not change the disabled bridge worker or existing provider gates.

## Uber Direct UK

This candidate is stacked above the review-only claim and staff adapter in
PRs #362 and #363. It presents fresh claim, existing/uncertain claim, staff
receipt and fee-review states. A missing result after a claim attempt requires
original-order recovery, never a second booking. It does not expose a route,
invoke the adapter, copy customer data, open the dashboard, place a booking,
charge a customer or assert collection/delivery. The durable claim and
server-side checks remain the future authority.

Before commissioning: approve the kitchen/account and commercial limit,
review the database and adapter changes, provide manager-led recovery and a
separate verified physical handover workflow, then mount the approved staff
UI with fresh scope binding and audit history. Keep API dispatch disabled
until official Uber Direct approval and credentials. Run concurrency tests
before permitting dashboard and own/API dispatch at the same kitchen.

## Testing

`bun test tests/mealdeck-uber-assisted-review.test.tsx`

No production files are mounted, no deployment, secrets or database changes
are part of this layer. Tests use synthetic orders. The candidate must remain
review-only until these gates and real device acceptance are complete.
