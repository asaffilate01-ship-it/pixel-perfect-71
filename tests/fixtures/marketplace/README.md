# Marketplace layout fixture

The dedicated `.github/workflows/marketplace-kitchen-qa.yml` workflow opens
`/tests/fixtures/marketplace/__marketplace-qa.html` on its disposable Vite development server,
using `tests/fixtures/marketplace/vite.config.ts`. The application router does not serve test HTML;
the separate fixture server has React and the production CSS pipeline but no application API routes.
Its exact backend-descriptor import is replaced by `backend-disabled.ts`, which always throws.
No server-function implementation or authenticated backend is available to this fixture.
The fixture renders the actual marketplace ticket component with synthetic food and references
at 320px, 390px, 768px and 1440px in Chromium and WebKit. Its preparation callbacks update only
local synthetic state. It has no authentication, API calls, real provider events, customer
records or payment actions. It is outside `public/` and is not a production route.

`scripts/audit-mealdeck-marketplace-kitchen.mjs` verifies complete dish/modifier/note wrapping,
keyboard/touch food checks, packing invalidation, explicit ready acknowledgement, uncertain
response recovery without another send, stale controls, Just Eat review and retained cancelled
history. It checks overflow and accessibility in initial, acknowledged and uncertain states.
Behavioral tests cover the authenticated board, database and API separately. No screenshot
establishes a live provider connection.
