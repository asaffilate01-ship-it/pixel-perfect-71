export function handoffBrief(
  rows: readonly { fulfilment: string; accepted_at: string; completed_at: string }[],
  now: number,
) {
  const samples = rows
    .flatMap((row) => {
      const start = Date.parse(row.accepted_at),
        end = Date.parse(row.completed_at);
      return row.fulfilment !== "delivery" && start < end && end <= now && start >= now - 7200000
        ? [(end - start) / 60000]
        : [];
    })
    .sort((a, b) => a - b);
  const n = samples.length;
  if (n < 5) return null;
  return {
    minutes: Math.round((samples[Math.floor((n - 1) / 2)]! + samples[Math.floor(n / 2)]!) / 2),
    count: n,
  };
}
