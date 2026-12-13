# Uber Dashboard claim — database review candidate

Not installed or commissioned. No browser action, provider API, new fee,
payment, setting, or delivery transition is wired by this candidate. Do not
apply the SQL in production or add it to publish workflows. The three RPCs are
an internal review contract, not a working dispatch service.

- New claims require an explicitly approved, unexpired tenant/location row;
  none is seeded and there is no approval setter. The signed staff session
  must be AAL2 with a currently enrolled verified factor and scoped
  `orders.status`. The server resolves the original sequential paid order
  number and existing KDS readiness under the canonical order lock.
- The first successful claim returns `created: true` once. New requests,
  repeats, and recovery reads of this order only expose the existing claim.
  After an uncertain RPC or Uber submission, do not treat readback as another
  permission to submit. Use the original **Store Order ID** and escalate.
- Receipt updates are claimant-only, versioned and idempotent for the exact
  same outcome, including after approval expires. Dashboard IDs and fees are
  staff observations only, not verified provider readback. A fee over the
  reviewed ceiling is retained and explicitly flagged. Neither an uncertain
  state nor a receipt releases ownership or enables KDS handover.
- There is no cancel, release, takeover, payment, collection, or completion
  action. A later reviewed phase must support manager-led recovery when the
  original claimant is unavailable, and a separate actual handover flow.
  Until that phase, enabling claims would hold orders without completion;
  leave the approval table empty.

The disposable external-courier fixture covers permission, no approval,
replay, stale updates, duplicate receipt, uncertainty and handover denial.
Its `--native` path additionally exercises simultaneous claims and both
winning directions against API and own-driver ownership. No fixture sends
requests to Uber or installs anything on a live database.
