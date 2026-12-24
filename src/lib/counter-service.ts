type ReceiptState = {
  verifiedPaid: boolean;
  paymentStatus: string;
  status: string;
  held: boolean;
  readyForCollectionAt?: string | null;
  completedAt?: string | null;
  deliveredAt?: string | null;
  driverHandoverAt?: string | null;
  scheduled?: { due: string; review: boolean };
  serverNow: string;
  passStatus?: string | null;
};
export function canPlayWhileWaiting(r: ReceiptState) {
  return (
    r.verifiedPaid === true &&
    r.paymentStatus === "paid" &&
    !r.held &&
    !/cancel|refund|reject|fail|expired|complete|delivered|void|declin|ready/i.test(r.status) &&
    !r.readyForCollectionAt &&
    !r.completedAt &&
    !r.deliveredAt &&
    !r.driverHandoverAt &&
    r.passStatus !== "sealed" &&
    r.passStatus !== "ready_for_handoff" &&
    (!r.scheduled ||
      (!r.scheduled.review &&
        Date.parse(r.scheduled.due) - Date.parse(r.serverNow) <= 30 * 60000 &&
        Date.parse(r.scheduled.due) > Date.parse(r.serverNow)))
  );
}

export function dealPairs(random = Math.random) {
  const cards = ["Burger", "Fries", "Shake", "Wrap", "Burger", "Fries", "Shake", "Wrap"];
  for (let i = cards.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [cards[i], cards[j]] = [cards[j]!, cards[i]!];
  }
  return cards;
}
export type Round = { cards: string[]; open: number[]; matched: number[]; moves: number };
export function flip(round: Round, index: number): Round {
  if (
    !Number.isInteger(index) ||
    !round.cards[index] ||
    round.matched.includes(index) ||
    round.open.includes(index) ||
    round.open.length === 2
  )
    return round;
  const first = round.open[0];
  if (first === undefined) return { ...round, open: [index] };
  const match = round.cards[first] === round.cards[index];
  return {
    ...round,
    moves: round.moves + 1,
    open: match ? [] : [first, index],
    matched: match ? [...round.matched, first, index] : round.matched,
  };
}

type Ticket = {
  fulfilment: string;
  order_number?: string | null;
  routing_complete: boolean;
  blocked_reason: string | null;
  accepted_at?: string | null;
  prepStartAt?: string | null;
  pass: { status: string } | null;
};
export function publicQueue(orders: Ticket[], now: number) {
  const packing: string[] = [],
    ready: string[] = [];
  const seen = new Set<string>();
  for (const order of orders) {
    const id = order.order_number;
    if (
      order.fulfilment !== "pickup" ||
      !order.routing_complete ||
      order.blocked_reason ||
      !order.accepted_at ||
      !id ||
      !/^(?!0000$)(?:[0-9]{4}|[1-9][0-9]{4,18})$/.test(id) ||
      (order.prepStartAt && !(Date.parse(order.prepStartAt) <= now))
    )
      continue;
    if (seen.has(id)) return null;
    seen.add(id);
    const stage = order.pass?.status;
    (stage === "sealed" || stage === "ready_for_handoff" ? ready : packing).push(id);
  }
  return { packing, ready };
}

export function fromPounds(input: string) {
  if (!/^\d{1,6}(?:\.\d{1,2})?$/.test(input)) return null;
  const [whole, part = ""] = input.split(".");
  return Number(whole) * 100 + Number(part.padEnd(2, "0"));
}
export type Shift = {
  opened: number;
  float: number;
  sales: Record<string, number>;
  movements: { type: "in" | "out" | "refund"; amount: number }[];
};
export function cashEvent(
  shift: Shift,
  order: {
    orderId: string;
    totalPence: number;
    verifiedPaid: boolean;
    paymentStatus: string;
    paymentMethod: string;
    cashReceived: boolean;
    receivedAt: string;
  },
) {
  if (
    !order.verifiedPaid ||
    order.paymentStatus !== "paid" ||
    order.paymentMethod !== "cash" ||
    !order.cashReceived ||
    !(Date.parse(order.receivedAt) >= shift.opened) ||
    !Number.isSafeInteger(order.totalPence) ||
    order.totalPence <= 0 ||
    Object.hasOwn(shift.sales, order.orderId)
  )
    return shift;
  return { ...shift, sales: { ...shift.sales, [order.orderId]: order.totalPence } };
}
export function reconcile(shift: Shift, count: number) {
  const sales = Object.values(shift.sales).reduce((a, b) => a + b, 0);
  const sum = (type: "in" | "out" | "refund") =>
    shift.movements.reduce((a, m) => (m.type === type ? a + m.amount : a), 0);
  const expected = shift.float + sales + sum("in") - sum("out") - sum("refund");
  return {
    float: shift.float,
    sales,
    paidIn: sum("in"),
    paidOut: sum("out"),
    refunds: sum("refund"),
    expected,
    count,
    variance: count - expected,
  };
}

/** Partition food choices before quotation, without dividing pennies or captured tenders. */
export function splitChoices<T extends { key: string; quantity: number }>(
  items: T[],
  counts: Map<string, number>,
) {
  const park: T[] = [],
    keep: T[] = [];
  for (const item of items) {
    const n = counts.get(item.key) ?? 0;
    if (!Number.isSafeInteger(n) || n < 0 || n > item.quantity) return null;
    if (n) park.push({ ...item, quantity: n });
    if (n < item.quantity) keep.push({ ...item, quantity: item.quantity - n });
  }
  return park.length && keep.length ? { park, keep } : null;
}
