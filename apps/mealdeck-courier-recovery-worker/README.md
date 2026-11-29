# MealDeck courier status recovery supervisor

Run `node apps/mealdeck-courier-recovery-worker/worker.mjs` with Node 22 or later
under a process supervisor after the database and server release are installed
and commissioned. This process requests authenticated GET reconciliation of
existing bookings. It has no create, cancellation or replacement capability.

Set environment secrets through the host's secret manager:

```text
MEALDECK_COURIER_RECOVERY_WORKER_ORIGIN=https://mealdeck.co.uk
MEALDECK_COURIER_RECOVERY_WORKER_SECRET=<same dedicated secret as the server>
MEALDECK_COURIER_RECOVERY_PROVIDERS=uber_direct,just_eat_go
```

Select only commissioned providers. The credential must be 32–256 characters
from letters, digits, underscore and hyphen. The supervisor needs no database,
OAuth, provider webhook or customer credentials. Never put its credential in
command-line arguments, browser configuration or source control.

Each request processes at most one database-leased booking. The providers have
independent retry delays so an unavailable account does not prevent the other
from progressing. Empty queues wait 15 seconds; transient errors back off to a
maximum of 60 seconds. Database polling and per-booking retry intervals remain
authoritative. SIGINT/SIGTERM abort the current request and stop the loop.

Logs contain fixed provider names, HTTP statuses and counts only. A successful
request with `processed: 0` means no work was claimed; it does not prove provider
connectivity. `verified: 1` means a readback was saved, not that staff completed
physical handover or that a customer received food. Failures preserve the saved
booking; they never request another courier.

See [the complete release guide](../../docs/mealdeck-courier-status-recovery.md)
for the SQL operation, webhook registration, account binding and acceptance.
