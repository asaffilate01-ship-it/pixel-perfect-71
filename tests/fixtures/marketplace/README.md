# Marketplace layout fixture

Open `/tests/fixtures/marketplace/__marketplace-qa.html` on the local Vite development server.
The fixture renders the actual marketplace ticket component with synthetic food and references,
at 320px, 390px, 768px and desktop widths. It has no authentication, API calls, provider events,
customer records or payment actions. It is outside `public/` and is not a production route.

Check complete dish/modifier/note wrapping, readable source and payment status, marketplace
courier ownership, and the Just Eat initial review state. Behavioral tests cover the authenticated
board and API separately. No screenshot establishes a live provider connection.
