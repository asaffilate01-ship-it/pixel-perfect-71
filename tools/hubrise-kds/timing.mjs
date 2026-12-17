// Preserve a scheduled slot unless staff explicitly choose another time.
// HubRise uses one timestamp. expected_time_pickup defines its meaning.
export function statusBody(ticket, to, minutes, now = Date.now()) {
  if (to !== 'accepted') return minutes === undefined ? {status:to} : null;
  if (minutes !== undefined && !/^(?:[1-9]|[1-9]\d|1[01]\d|120)$/.test(String(minutes))) return null;
  const at = minutes === undefined ? Date.parse(ticket.due) : Math.floor(now/1000)*1000 + Number(minutes)*60000;
  if (!Number.isFinite(at) || at <= now) return {status:to};
  return {status:to,confirmed_time:new Date(at).toISOString()};
}

export function matchesTime(body, ticket) {
  return !body.confirmed_time || Date.parse(ticket?.confirmed) === Date.parse(body.confirmed_time);
}
