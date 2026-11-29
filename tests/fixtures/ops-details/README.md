# Operations and food information browser fixture

This disposable Vite server renders the actual staff food-information panel,
customer information component and financial dashboard. All staff RPC imports
are replaced with a synthetic in-browser ledger. The fixture has no application
API routes, credentials, customer records, payment operations or provider access.
It sits outside `public/` and is never registered as a production route.

The dedicated `ops-details-qa.yml` workflow exercises Chromium and WebKit at
320px, 390px, 768px and 1440px. It checks labelled keyboard controls, review
attestation reset, source-change refresh without losing a food draft, draft retention after a conflicting food edit, withdrawal of
reviewed public information, exclusion of private supplier evidence, financial
date/evidence copy, recovery after an expense acknowledgement is lost, refresh
without automatic resubmission, and closing an unused request. Accessibility
and page overflow checks run before and after the important transitions.

The synthetic ledger is only a component fixture. Authorisation, concurrent
database transactions, exact amount comparisons, stale-write rejection and
request tombstones are verified separately by the application and PostgreSQL
tests. Browser success does not establish live database installation or actual
allergen declarations for any MealDeck product.
