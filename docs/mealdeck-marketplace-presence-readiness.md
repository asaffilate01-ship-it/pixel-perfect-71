# Marketplace presence and connection readiness — 29 November 2026

## Public availability

The owner confirms that MealDeck Luton trades on Deliveroo and Just Eat as well
as Uber Eats. The homepage and Luton hero now show all three in one shared
“Also available on” group. The site footer removes the obsolete Deliveroo and
Just Eat “coming soon” descriptions, and the Luton search description names all
three marketplaces. Future-location heroes retain their existing coming-soon
scope; the shared footer explicitly identifies the Luton listings.

`src/lib/mealdeck-marketplace-listings.ts` is the public listing source. Its
availability is independent of staff order-feed configuration: an unconfigured
KDS integration does not mean that the restaurant is unavailable in that app.

The existing verified Uber Eats restaurant URL remains clickable, including the
footer's ordinary HTTPS navigation. Deliveroo and Just Eat currently have no
verified restaurant URL in the project or earlier supplied context. Their names
are truthful, noninteractive availability labels. Do not substitute another
business at the shared-kitchen address, a guessed merchant slug or a platform
homepage for a MealDeck order link. Once the exact restaurant URLs are supplied
and verified, update their `orderUrl` entries; the shared hero and footer will
then render the corresponding links with accessible labels and focus styles.

## Staff connection report

The owner/admin integration report separates marketplace server configuration
from recorded connection activity for Deliveroo, Uber Eats and Just Eat. It retains the
existing authentication, enrolled-MFA, kitchen scope and finance permission
checks. Marketplace evidence additionally uses the caller's existing scoped
marketplace-board access. These marketplace checks perform no marketplace provider
request, registration, order action or database mutation.

Only aggregate setup/evidence counts and the last connection-activity time may
leave the server. Credentials, store identities, connector identities, order
contents and customer details remain private. A configured credential or a past
connection observation does not establish a currently working live integration.
Connection activity may include a bridge heartbeat and does not prove that an
order was received.
Missing permission, missing schema and unavailable evidence must remain explicit
states. Existing report handlers without marketplace diagnostics remain readable.

## Remaining order-flow boundary

The current native acceptance implementation covers commissioned Deliveroo and
Uber Eats connections. Just Eat JET Connect intake and cancellation are built,
but POS injection acknowledgement is not merchant acceptance. Just Eat tickets
therefore retain their review/merchant-app workflow until a verified acceptance
and status contract is implemented. This release does not enable a connector,
install a database operation or change kitchen/payment/delivery authority.

See [marketplace native actions](mealdeck-marketplace-native-actions.md) and
[marketplace ingestion](mealdeck-marketplace-ingestion.md) for the existing
commissioning and source-confirmation requirements.
