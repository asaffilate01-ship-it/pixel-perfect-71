import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
  DriverDispatchOrderCard,
  DriverDispatchOrderSummary,
} from "../src/components/ops/driver-dispatch-panel";
import {
  driverDispatchAvailableDrivers,
  driverDispatchBoardSchema,
  driverDispatchCanCompare,
  driverDispatchCanOffer,
  driverDispatchFresh,
  driverDispatchPhase,
  driverDispatchScopeMatches,
  retainDriverDispatchAssignments,
  type DriverDispatchBoard,
  type DriverDispatchOrder,
} from "../src/lib/mealdeck-driver-dispatch";

const id = (value: number) => "11000000-0000-4000-8000-" + value.toString().padStart(12, "0");
const now = Date.parse("2026-11-29T15:00:00.000Z");
const at = new Date(now).toISOString();
const order = (): DriverDispatchOrder => ({
  jobId: id(3),
  orderNumber: "0027",
  postcode: "LU4 8NU",
  assignment: null,
  assignedDriver: null,
  assignmentVersion: null,
  offeredUntil: null,
  driverStatus: "awaiting_driver",
  createdAt: at,
  history: [],
  historyTruncated: false,
});
const board = (): DriverDispatchBoard => ({
  version: 2,
  tenantId: id(1),
  locationId: id(2),
  serverTime: at,
  ownFleetEnabled: true,
  ordersTruncated: false,
  orders: [order()],
  drivers: [
    { driverId: id(4), name: "Available Driver", enabled: true, onShift: true, activeJobs: 0 },
    { driverId: id(5), name: "Busy Driver", enabled: true, onShift: true, activeJobs: 1 },
    { driverId: id(6), name: "Off-shift Driver", enabled: true, onShift: false, activeJobs: 0 },
    { driverId: id(7), name: "Disabled Driver", enabled: false, onShift: true, activeJobs: 0 },
  ],
});
const offered = (patch: Partial<DriverDispatchOrder> = {}): DriverDispatchOrder => ({
  ...order(),
  assignment: "offered",
  assignmentVersion: 1,
  assignedDriver: id(4),
  offeredUntil: new Date(now + 120_000).toISOString(),
  history: [{ eventId: "41", action: "offered", occurredAt: at, version: 1 }],
  ...patch,
});

describe("Own-driver dispatch recovery", () => {
  test("validates complete scoped server evidence without upgrading a legacy response", () => {
    expect(driverDispatchBoardSchema.safeParse(board()).success).toBe(true);
    expect(driverDispatchScopeMatches(board(), id(1), id(2))).toBe(true);
    expect(driverDispatchScopeMatches(board(), id(1), id(99))).toBe(false);
    for (const row of [
      offered({ offeredUntil: null }),
      offered({ assignmentVersion: null }),
      { ...order(), assignedDriver: id(4) },
    ])
      expect(driverDispatchBoardSchema.safeParse({ ...board(), orders: [row] }).success).toBe(
        false,
      );
    expect(
      driverDispatchBoardSchema.safeParse({ ...board(), orders: [order(), order()] }).success,
    ).toBe(false);
    expect(
      driverDispatchBoardSchema.safeParse({
        ...board(),
        drivers: [board().drivers[0], board().drivers[0]],
      }).success,
    ).toBe(false);
    const legacy = driverDispatchBoardSchema.parse({
      drivers: [{ driverId: id(4), name: "Existing Driver", enabled: true, onShift: true }],
      orders: [
        {
          jobId: id(3),
          postcode: "LU4 8NU",
          assignment: "offered",
          assignedDriver: id(4),
          driverStatus: "awaiting_driver",
          createdAt: at,
        },
      ],
    });
    expect(legacy.version).toBe(1);
    expect(legacy.drivers[0]?.activeJobs).toBeNull();
    expect(legacy.orders[0]?.offeredUntil).toBeNull();
    expect(driverDispatchCanOffer(legacy.orders[0]!, legacy)).toBe(false);
    expect(driverDispatchCanCompare(legacy.orders[0]!)).toBe(false);
    expect(driverDispatchCanOffer({ ...legacy.orders[0]!, assignment: "declined" }, legacy)).toBe(
      false,
    );
  });

  test("only the saved server time establishes expiry, including equality", () => {
    const row = offered({ offeredUntil: at });
    expect(driverDispatchPhase(row, board())).toBe("expired");
    expect(driverDispatchCanOffer(row, board())).toBe(true);
    expect(
      driverDispatchPhase(row, { ...board(), serverTime: new Date(now - 1).toISOString() }),
    ).toBe("offered");
    expect(
      driverDispatchCanOffer(row, { ...board(), serverTime: new Date(now - 1).toISOString() }),
    ).toBe(false);
    expect(driverDispatchCanOffer(row, { ...board(), ownFleetEnabled: false })).toBe(false);
    // Accepted work does not expire when its original invitation deadline passes.
    expect(driverDispatchPhase({ ...row, assignment: "assigned" }, board())).toBe("assigned");
    expect(driverDispatchCanOffer({ ...row, assignment: "assigned" }, board())).toBe(false);
    expect(driverDispatchCanOffer({ ...row, assignment: "declined" }, board())).toBe(true);
  });

  test("every prior offer remains excluded from external comparison", () => {
    expect(driverDispatchCanCompare(order())).toBe(true);
    for (const state of [
      "offered",
      "declined",
      "assigned",
      "at_kitchen",
      "collected",
      "at_customer",
      "dropoff_reported",
    ] as const)
      expect(driverDispatchCanCompare(offered({ assignment: state, offeredUntil: at }))).toBe(
        false,
      );
    expect(driverDispatchCanCompare({ ...order(), history: offered().history })).toBe(false);
  });

  test("driver selection uses verified idle capacity and refuses stale or future snapshots", () => {
    expect(driverDispatchAvailableDrivers(board()).map((driver) => driver.driverId)).toEqual([
      id(4),
    ]);
    expect(driverDispatchFresh(board(), now, now)).toBe(true);
    expect(driverDispatchFresh(board(), now, now + 44_999)).toBe(true);
    expect(driverDispatchFresh(board(), now, now + 45_000)).toBe(false);
    expect(driverDispatchFresh(board(), now, now - 1)).toBe(false);
    expect(
      driverDispatchFresh(
        { ...board(), serverTime: new Date(now + 30_001).toISOString() },
        now,
        now,
      ),
    ).toBe(false);
    expect(
      driverDispatchFresh(
        { ...board(), serverTime: new Date(now - 30_001).toISOString() },
        now,
        now,
      ),
    ).toBe(false);
  });

  test("saved ownership survives stale polls, missing rows and a later reappearance", () => {
    const accepted = offered({ assignment: "assigned", assignmentVersion: 2 });
    const absent = retainDriverDispatchAssignments([accepted], []);
    expect(absent).toEqual([accepted]);
    expect(retainDriverDispatchAssignments(absent, [order()])).toEqual([accepted]);
    expect(retainDriverDispatchAssignments(absent, [offered()])).toEqual([accepted]);
    expect(retainDriverDispatchAssignments(absent, [offered({ assignmentVersion: 2 })])).toEqual([
      accepted,
    ]);
    expect(
      retainDriverDispatchAssignments(absent, [{ ...accepted, assignedDriver: id(5) }]),
    ).toEqual([accepted]);
    expect(
      retainDriverDispatchAssignments(absent, [
        { ...accepted, offeredUntil: new Date(now + 180_000).toISOString() },
      ]),
    ).toEqual([accepted]);
    const reoffered = offered({ assignmentVersion: 4, assignedDriver: id(5) });
    expect(retainDriverDispatchAssignments(absent, [reoffered])).toEqual([reoffered]);
    // A successful offer response need not invent its expiry. Matching readback supplies it.
    const saved = offered({ offeredUntil: null });
    expect(retainDriverDispatchAssignments([saved], [offered()])).toEqual([offered()]);
  });

  test("staff see canonical order numbers and truthful retained offer history", () => {
    const row = offered({
      offeredUntil: at,
      assignmentVersion: 3,
      historyTruncated: true,
      history: [
        { eventId: "43", action: "offered", occurredAt: at, version: 3 },
        { eventId: "42", action: "declined", occurredAt: at, version: 2 },
        ...offered().history,
      ],
    });
    const html = renderToStaticMarkup(<DriverDispatchOrderSummary order={row} board={board()} />);
    for (const phrase of [
      "Order 0027",
      "Offer expired",
      "server",
      "Offer history",
      "Driver declined",
      "Earlier events remain",
    ])
      expect(html).toContain(phrase);
    expect(html).not.toContain("automatically");
    const external = renderToStaticMarkup(
      <DriverDispatchOrderSummary order={order()} board={board()} showStatus={false} />,
    );
    expect(external).not.toContain("Ready for a driver");
    const escaped = renderToStaticMarkup(
      <DriverDispatchOrderSummary
        order={{ ...row, postcode: "<script>bad()</script>" }}
        board={board()}
      />,
    );
    expect(escaped).not.toContain("<script>");
    expect(escaped).toContain("&lt;script&gt;");
  });

  test("the real order card exposes only explicit currently eligible actions", () => {
    const row = offered({ offeredUntil: at });
    const render = (changes: Partial<DriverDispatchBoard> = {}, fresh = true, canManage = true) =>
      renderToStaticMarkup(
        <DriverDispatchOrderCard
          order={row}
          board={{ ...board(), ...changes }}
          fresh={fresh}
          busy={false}
          canManage={canManage}
          selectedDriverId={id(4)}
          onChooseDriver={() => {}}
          onOffer={() => {}}
          comparison={<p>Comparison fixture</p>}
        />,
      );
    const html = render();
    expect(html).toContain("Offer again");
    expect(html).toContain("Available Driver");
    expect(html).not.toContain("Busy Driver");
    expect(html).not.toContain("Comparison fixture");
    expect(html).not.toContain('disabled=""');
    expect(render({}, false)).toContain('disabled=""');
    expect(render({}, false)).toContain("Refresh dispatch");
    expect(render({}, true, false)).not.toContain("Offer again");
    expect(render({ ownFleetEnabled: false })).not.toContain("Offer again");
  });
});
