import { z } from "zod";

const timestamp = z.iso.datetime({ offset: true });
const assignment = z.enum([
  "offered",
  "declined",
  "assigned",
  "at_kitchen",
  "collected",
  "at_customer",
  "dropoff_reported",
]);
const legacyDriver = z.strictObject({
  driverId: z.uuid(),
  name: z.string(),
  onShift: z.boolean(),
  enabled: z.boolean(),
});
const legacyOrder = z.strictObject({
  jobId: z.uuid(),
  postcode: z.string(),
  assignment: assignment.nullable(),
  assignedDriver: z.uuid().nullable(),
  driverStatus: z.string(),
  createdAt: timestamp,
});
const event = z.strictObject({
  eventId: z.string().regex(/^[1-9]\d*$/),
  action: z.enum(["offered", "declined"]),
  occurredAt: timestamp,
  version: z.number().int().positive().nullable(),
});
const reviewedOrder = legacyOrder
  .extend({
    orderNumber: z
      .string()
      .regex(/^\d{4,}$/)
      .nullable(),
    assignmentVersion: z.number().int().positive().nullable(),
    offeredUntil: timestamp.nullable(),
    history: z.array(event).max(10),
    historyTruncated: z.boolean(),
  })
  .refine((order) =>
    order.assignment === null
      ? order.assignedDriver === null &&
        order.assignmentVersion === null &&
        order.offeredUntil === null &&
        order.history.length === 0
      : order.assignedDriver !== null &&
        order.assignmentVersion !== null &&
        order.offeredUntil !== null,
  );

export type DriverDispatchOrder = z.infer<typeof reviewedOrder>;
export type DriverDispatchDriver = z.infer<typeof legacyDriver> & { activeJobs: number | null };
export type DriverDispatchBoard = {
  version: 1 | 2;
  tenantId: string | null;
  locationId: string | null;
  serverTime: string | null;
  ownFleetEnabled: boolean | null;
  ordersTruncated: boolean;
  drivers: DriverDispatchDriver[];
  orders: DriverDispatchOrder[];
};

/** Legacy responses remain usable for existing manual dispatch. They do not
 * invent an expiry, active-job count or permission to recover an old offer. */
export const driverDispatchBoardSchema = z
  .union([
    z.strictObject({
      version: z.literal(2),
      tenantId: z.uuid(),
      locationId: z.uuid(),
      serverTime: timestamp,
      ownFleetEnabled: z.boolean(),
      ordersTruncated: z.boolean(),
      drivers: z.array(legacyDriver.extend({ activeJobs: z.number().int().min(0) })).max(300),
      orders: z.array(reviewedOrder).max(25),
    }),
    z
      .strictObject({
        drivers: z.array(legacyDriver).max(300),
        orders: z.array(legacyOrder).max(25),
      })
      .transform((board): DriverDispatchBoard => ({
        ...board,
        version: 1,
        tenantId: null,
        locationId: null,
        serverTime: null,
        ownFleetEnabled: null,
        ordersTruncated: false,
        drivers: board.drivers.map((driver) => ({ ...driver, activeJobs: null })),
        orders: board.orders.map((order) => ({
          ...order,
          orderNumber: null,
          assignmentVersion: null,
          offeredUntil: null,
          history: [],
          historyTruncated: false,
        })),
      })),
  ])
  .refine(
    (board) =>
      new Set(board.drivers.map((driver) => driver.driverId)).size === board.drivers.length,
  )
  .refine(
    (board) => new Set(board.orders.map((order) => order.jobId)).size === board.orders.length,
  );

export const driverOfferResponseSchema = z.strictObject({
  ok: z.literal(true),
  jobId: z.uuid(),
  version: z.number().int().positive(),
});

export function driverDispatchScopeMatches(
  board: DriverDispatchBoard,
  tenantId: string,
  locationId: string,
) {
  return board.version === 1 || (board.tenantId === tenantId && board.locationId === locationId);
}

export function driverDispatchFresh(board: DriverDispatchBoard, receivedAt: number, now: number) {
  if (
    !Number.isFinite(now) ||
    !Number.isFinite(receivedAt) ||
    now < receivedAt ||
    now - receivedAt >= 45_000
  )
    return false;
  if (board.version === 1) return true;
  const serverTime = board.serverTime === null ? Number.NaN : Date.parse(board.serverTime);
  return (
    Number.isFinite(serverTime) &&
    serverTime <= receivedAt + 30_000 &&
    receivedAt - serverTime <= 30_000
  );
}

/** Expiry is a statement from the saved server snapshot, never a browser timer
 * that releases an assignment. The existing offer RPC checks it again locked. */
export function driverDispatchPhase(order: DriverDispatchOrder, board: DriverDispatchBoard) {
  if (order.assignment === null) return "unassigned" as const;
  if (
    order.assignment === "offered" &&
    board.version === 2 &&
    order.offeredUntil &&
    board.serverTime &&
    Date.parse(order.offeredUntil) <= Date.parse(board.serverTime)
  )
    return "expired" as const;
  return order.assignment;
}

export function driverDispatchCanCompare(order: DriverDispatchOrder) {
  return (
    order.assignment === null &&
    order.assignmentVersion === null &&
    order.assignedDriver === null &&
    order.history.length === 0
  );
}

export function driverDispatchCanOffer(order: DriverDispatchOrder, board: DriverDispatchBoard) {
  if (board.ownFleetEnabled === false) return false;
  const phase = driverDispatchPhase(order, board);
  return (
    (phase === "unassigned" && driverDispatchCanCompare(order)) ||
    (board.version === 2 && (phase === "expired" || phase === "declined"))
  );
}

export function driverDispatchAvailableDrivers(board: DriverDispatchBoard) {
  return board.drivers.filter(
    (driver) =>
      driver.enabled && driver.onShift && (board.version === 1 || driver.activeJobs === 0),
  );
}

/** Keep assignment ownership even if a slow poll regresses or temporarily
 * omits a job. Callers retain this separate floor across board replacements. */
export function retainDriverDispatchAssignments(
  previous: readonly DriverDispatchOrder[],
  incoming: readonly DriverDispatchOrder[],
): DriverDispatchOrder[] {
  const rows = new Map(previous.map((order) => [order.jobId, order]));
  for (const next of incoming) {
    const old = rows.get(next.jobId);
    if (
      old?.assignment !== null &&
      old?.assignment !== undefined &&
      (next.assignment === null ||
        (old.assignmentVersion !== null &&
          (next.assignmentVersion === null || next.assignmentVersion < old.assignmentVersion)) ||
        (old.assignmentVersion !== null &&
          next.assignmentVersion === old.assignmentVersion &&
          (next.assignment !== old.assignment ||
            next.assignedDriver !== old.assignedDriver ||
            (old.offeredUntil !== null && next.offeredUntil !== old.offeredUntil))))
    )
      continue;
    rows.set(next.jobId, next);
  }
  return [...rows.values()];
}

export const DRIVER_DISPATCH_PHASE_LABELS = {
  unassigned: "Ready for a driver",
  offered: "Waiting for driver acceptance",
  expired: "Offer expired — choose a driver to offer again",
  declined: "Driver declined — choose a driver to offer again",
  assigned: "Driver accepted",
  at_kitchen: "Driver at the kitchen",
  collected: "Collected by driver",
  at_customer: "Driver at the customer",
  dropoff_reported: "Driver reported drop-off",
} as const;
