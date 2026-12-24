/** A reconnect must not drain older jobs. Use the board's clock, never the device clock. */
export function automaticReceipt(
  job: { status: string; createdAt: string },
  since: number,
  serverTime: number,
) {
  const created = Date.parse(job.createdAt);
  return (
    job.status === "queued" &&
    since > 0 &&
    created > since &&
    created <= serverTime &&
    serverTime - created < 15 * 60000
  );
}

export function receiptWarnings(
  jobs: readonly { status: string; createdAt: string }[],
  since: number,
  serverTime: number,
) {
  return jobs.filter((job) => job.status === "queued" && !automaticReceipt(job, since, serverTime))
    .length;
}

export function serviceAdvice(s: {
  held: number;
  past: number;
  missing: number;
  delay: number | null;
  offline: number;
  open: boolean;
  pending: number;
}) {
  const actions: string[] = [];
  if (s.held)
    actions.push(
      "Inspect paper and the bridge for " + s.held + " interrupted receipts before any reprint.",
    );
  if (s.past)
    actions.push(
      "Review " +
        s.past +
        " older completed orders in the printer queue. Do not resend them as new work.",
    );
  if (s.offline)
    actions.push("Check power and connectivity on " + s.offline + " unresponsive kiosks.");
  if (s.pending)
    actions.push(
      "Reconcile " + s.pending + " unresolved group orders before requesting another payment.",
    );
  if (!s.open) actions.push("Check whether a shared shift should be open before taking cash.");
  if (s.delay !== null && s.delay >= 25)
    actions.push("Review station workload. The upper preparation estimate is at least 25 minutes.");
  if (s.missing)
    actions.push(
      "Complete recipes and ingredient costs for " +
        s.missing +
        " selling products before ranking them by contribution.",
    );
  return actions;
}
