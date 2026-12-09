# Dashboard claim adapter preview

Review-only follow-up to the dashboard-claim database candidate. There is no
production endpoint or KDS mount, and the adapter exits without any I/O unless
both explicit internal-review flags are set in its supplied environment. Do
not set these flags on a website or connect the review adapter to a live
database. Tests supply a synthetic transport only.

The adapter delegates scoped actor/MFA enforcement to the database using the
original signed staff bearer and publishable key. It binds the request to the
configured Luton scope and only calls the three new database functions. Claim
and record commands confirm against a separate read of the exact scoped
receipt; inconsistent, absent, or lost readback never grants fresh submission.
An old or uncertain claim is read, not silently repeated. Staff receipt and
fee evidence do not become a provider-confirmed booking or a KDS handover.

The next phase still requires manager-led recovery for an unavailable
claimant, safe physical collection and completion, reviewed UI/transport, and
separate approval to commission. No delivery, payment, provider HTTP call,
auto-release, or movement of an order is added.
