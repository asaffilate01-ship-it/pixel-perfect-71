# Own-driver recovery fixture

This standalone fixture renders the production dispatch card and production CSS
with synthetic data. Backend initialization is disabled. It makes no RPC or
provider request and cannot create, accept or reoffer a real job.

Use the dedicated Vite config in disposable CI. The fixture URL is
`/tests/fixtures/driver-dispatch/__driver-dispatch-qa.html?state=expired`.

States: `expired`, `declined`, `unassigned`, `legacy`, `stale`, `future`,
`wrong_scope`, `switched_off`, `missing_then_stale`, `same_version_conflict`.
The expired and declined states expose a driver chooser and **Offer again**;
selecting the synthetic approved driver enables the button. Clicking it only
increments the visible synthetic callback count and clears the selection.
The busy driver must never appear as an option. There is no automatic callback.
Only the unassigned state displays comparison. Legacy, stale, wrong-scope,
switched-off and retained-assignment states never enable a recovery offer.

This fixture tests presentation and explicit click/select behavior. Server
authorization, expiry, MFA, single assignment and external booking exclusion are
verified separately by the disposable PostgreSQL suites. Browser QA should run
only in the authorized CI environment, not a local browser.
