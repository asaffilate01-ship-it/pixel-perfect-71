import { useState } from "react";
import { createRoot } from "react-dom/client";
import { DriverDispatchOrderCard } from "../../../src/components/ops/driver-dispatch-panel";
import {
  driverDispatchBoardSchema,
  driverDispatchFresh,
  driverDispatchScopeMatches,
  retainDriverDispatchAssignments,
  type DriverDispatchBoard,
  type DriverDispatchOrder,
} from "../../../src/lib/mealdeck-driver-dispatch";
import "../../../src/styles.css";
import "../../../src/styles.mealdeck-rebuild.css";
import "../../../src/components/ops/ops-theme.css";

const id = (value: number) => "11000000-0000-4000-8000-" + value.toString().padStart(12, "0");
const now = Date.now();
const at = new Date(now).toISOString();
const earlier = new Date(now - 180_000).toISOString();
const scenario = new URLSearchParams(window.location.search).get("state") ?? "expired";
const unassigned: DriverDispatchOrder = {
  jobId: id(3),
  orderNumber: "0027",
  postcode: "LU4 8NU",
  assignment: null,
  assignedDriver: null,
  assignmentVersion: null,
  offeredUntil: null,
  driverStatus: "awaiting_driver",
  createdAt: earlier,
  history: [],
  historyTruncated: false,
};
const expired: DriverDispatchOrder = {
  ...unassigned,
  assignment: "offered",
  assignedDriver: id(4),
  assignmentVersion: 3,
  offeredUntil: new Date(now - 1_000).toISOString(),
  history: [
    { eventId: "43", action: "offered", occurredAt: earlier, version: 3 },
    { eventId: "42", action: "declined", occurredAt: earlier, version: 2 },
    { eventId: "41", action: "offered", occurredAt: earlier, version: 1 },
  ],
};
let row =
  scenario === "unassigned"
    ? unassigned
    : scenario === "declined"
      ? { ...expired, assignment: "declined" as const }
      : expired;
let snapshot: DriverDispatchBoard = {
  version: 2,
  tenantId: id(1),
  locationId: id(2),
  serverTime: at,
  ownFleetEnabled: scenario !== "switched_off",
  ordersTruncated: false,
  orders: [row],
  drivers: [
    {
      driverId: id(4),
      name: "Synthetic approved driver",
      enabled: true,
      onShift: true,
      activeJobs: 0,
    },
    { driverId: id(5), name: "Synthetic busy driver", enabled: true, onShift: true, activeJobs: 1 },
  ],
};
if (scenario === "legacy") {
  snapshot = driverDispatchBoardSchema.parse({
    drivers: [{ driverId: id(4), name: "Synthetic approved driver", enabled: true, onShift: true }],
    orders: [
      {
        jobId: id(3),
        postcode: "LU4 8NU",
        assignment: "offered",
        assignedDriver: id(4),
        driverStatus: "awaiting_driver",
        createdAt: earlier,
      },
    ],
  });
  row = snapshot.orders[0]!;
}
if (scenario === "wrong_scope") snapshot = { ...snapshot, locationId: id(99) };
if (scenario === "future")
  snapshot = { ...snapshot, serverTime: new Date(now + 60_000).toISOString() };
if (scenario === "stale") snapshot = { ...snapshot, serverTime: earlier };
if (scenario === "missing_then_stale" || scenario === "same_version_conflict") {
  const accepted = { ...expired, assignment: "assigned" as const, assignmentVersion: 4 };
  const remembered = retainDriverDispatchAssignments([accepted], []);
  row = retainDriverDispatchAssignments(remembered, [
    scenario === "missing_then_stale"
      ? unassigned
      : { ...accepted, assignedDriver: id(5), offeredUntil: at },
  ])[0]!;
  snapshot = { ...snapshot, orders: [row] };
}
const permitted = driverDispatchScopeMatches(snapshot, id(1), id(2));
const fresh = driverDispatchFresh(snapshot, now, now);

function Fixture() {
  const [chosen, setChosen] = useState("");
  const [clicks, setClicks] = useState(0);
  return (
    <main className="md-ops min-h-screen p-3 sm:p-6">
      <div className="mx-auto max-w-3xl space-y-4">
        <header>
          <h1 className="font-display text-2xl font-black md-ops-ink">Own-driver recovery</h1>
          <p className="text-sm md-ops-muted">
            Synthetic UI fixture. No real orders, accounts or dispatch.
          </p>
        </header>
        {permitted ? (
          <DriverDispatchOrderCard
            order={row}
            board={snapshot}
            fresh={fresh}
            busy={false}
            canManage
            selectedDriverId={chosen}
            onChooseDriver={setChosen}
            onOffer={() => {
              setClicks((value) => value + 1);
              setChosen("");
            }}
            comparison={<p data-testid="compare">Compare delivery options</p>}
          />
        ) : (
          <p role="alert">Dispatch response rejected: kitchen scope does not match.</p>
        )}
        <p role="status" data-testid="offer-count">
          Synthetic offer callbacks: {clicks}
        </p>
      </div>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<Fixture />);
