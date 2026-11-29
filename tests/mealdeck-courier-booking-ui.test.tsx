import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CourierBookingCard } from "../src/components/ops/courier-bookings-panel";
import {
  courierBookingSummarySchema,
  courierBookingBoardSchema,
  courierBookingRecoverySchema,
  courierBookingWorkQueue,
  filterCourierBookingRegister,
  retainCourierBookingVersions,
  type CourierBookingSummary,
} from "../src/lib/mealdeck-courier-booking";

const attemptId = "11000000-0000-4000-8000-000000000011";
const reference = "md_" + attemptId.replaceAll("-", "");
const booking = courierBookingSummarySchema.parse({
  attemptId,
  orderId: "11000000-0000-4000-8000-000000000012",
  orderNumber: "0021",
  provider: "uber_direct",
  state: "uncertain",
  providerStatus: "unknown",
  version: 2,
  reference,
  providerBookingId: null,
  amountPence: 500,
  currency: "GBP",
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  lastVerifiedAt: null,
});
const now = Date.parse("2026-11-29T15:00:00.000Z");
const recovery = courierBookingRecoverySchema.parse({
  revision: 1,
  status: "waiting",
  lastAttemptAt: null,
  lastSuccessAt: null,
  nextCheckAt: "2026-11-29T15:00:10.000Z",
  failures: 0,
  problem: null,
});
const render = (patch: Partial<CourierBookingSummary> = {}, fresh = true, canManage = true) =>
  renderToStaticMarkup(
    <CourierBookingCard
      booking={{ ...booking, ...patch }}
      busy={false}
      fresh={fresh}
      canManage={canManage}
      currentTime={now}
      onCheck={() => {}}
      onResume={() => {}}
    />,
  );

describe("Courier booking register and recovery presentation", () => {
  test("polls started before a booking cannot remove it or restore an earlier version", () => {
    const confirmed: CourierBookingSummary = {
      ...booking,
      version: 4,
      state: "booked",
      providerStatus: "pickup",
      providerBookingId: "del_fixture",
      lastVerifiedAt: new Date().toISOString(),
    };
    expect(retainCourierBookingVersions([confirmed], [])).toEqual([confirmed]);
    expect(retainCourierBookingVersions([confirmed], [booking])).toEqual([confirmed]);
    const delivered: CourierBookingSummary = {
      ...confirmed,
      version: 5,
      state: "delivered",
      providerStatus: "delivered",
    };
    expect(retainCourierBookingVersions([confirmed], [delivered])).toEqual([delivered]);
    expect(
      retainCourierBookingVersions(
        [confirmed],
        [{ ...confirmed, attemptId: "11000000-0000-4000-8000-000000000099", version: 6 }],
      ),
    ).toEqual([confirmed]);
  });
  test("booking progress and automatic recovery health keep independent monotonic versions", () => {
    const previous: CourierBookingSummary = {
      ...booking,
      version: 4,
      recovery: { ...recovery, revision: 3, status: "checking" },
    };
    const newProgress: CourierBookingSummary = {
      ...previous,
      version: 5,
      state: "booked",
      providerStatus: "pickup",
      providerBookingId: "del_fixture",
      lastVerifiedAt: new Date(now).toISOString(),
      recovery,
    };
    const result = retainCourierBookingVersions([previous], [newProgress])[0];
    expect(result?.version).toBe(5);
    expect(result?.providerStatus).toBe("pickup");
    expect(result?.recovery).toEqual(previous.recovery);
    const newRecovery: CourierBookingSummary = {
      ...booking,
      recovery: {
        ...recovery,
        revision: 4,
        status: "retrying",
        failures: 1,
        problem: "provider_unavailable",
      },
    };
    const merged = retainCourierBookingVersions([result!], [newRecovery])[0];
    expect(merged?.version).toBe(5);
    expect(merged?.providerStatus).toBe("pickup");
    expect(merged?.recovery).toEqual(newRecovery.recovery);
    expect(
      retainCourierBookingVersions([merged!], [{ ...newProgress, recovery: null }])[0]?.recovery,
    ).toEqual(newRecovery.recovery);
    expect(
      retainCourierBookingVersions(
        [merged!],
        [
          {
            ...newRecovery,
            attemptId: "11000000-0000-4000-8000-000000000099",
            recovery: { ...recovery, revision: 99 },
          },
        ],
      ),
    ).toEqual([merged!]);
  });
  test("a missing Uber response preserves its reference and requires verified original-ID recovery", () => {
    const html = render();
    for (const text of [
      "Order 0021",
      "Uber Direct",
      "£5.00",
      reference,
      "Needs recovery",
      "Original Uber delivery ID",
      "MealDeck verifies its order reference and quote",
    ])
      expect(html).toContain(text);
    expect(html).toContain("Keep this order with its original booking");
    expect(html).toMatch(/<button[^>]*disabled/);
    expect(html).not.toContain("Finish saved booking");
    expect(html).not.toContain("Book another");
  });

  test("confirmed creation is distinct from driver collection, handover and delivery completion", () => {
    const created = render({
      state: "booked",
      providerStatus: "created",
      providerBookingId: "del_fixture",
      lastVerifiedAt: new Date().toISOString(),
    });
    expect(created).toContain("Wait for the courier’s collection progress before handover");
    expect(created).not.toContain("Original Uber delivery ID");
    const delivered = render({
      state: "delivered",
      providerStatus: "delivered",
      providerBookingId: "del_fixture",
      lastVerifiedAt: new Date().toISOString(),
    });
    expect(delivered).toContain(
      "Staff must still confirm completion in KDS after the recorded bag handover",
    );
    expect(delivered).not.toContain("Finish saved booking");
  });

  test("prepared attempts expose only their exact saved cost and stale registers disable submission", () => {
    const html = render({ state: "prepared" }, false);
    expect(html).toContain("Finish saved booking · up to £5.00");
    expect(html).toMatch(/<button[^>]*disabled/);
    expect(html).not.toContain("Check provider status");
  });

  test("read-only roles can inspect bookings but cannot resume or recover them", () => {
    const prepared = render({ state: "prepared" }, true, false);
    expect(prepared).toContain("Courier actions require kitchen access");
    expect(prepared).toMatch(/<button[^>]*disabled/);
    const uncertain = render({}, true, false);
    expect(uncertain).toMatch(/<input[^>]*disabled/);
    expect(uncertain).toMatch(/<button[^>]*disabled/);
  });

  test("stale register and future verification timestamps never suggest immediate handover", () => {
    const active: Partial<CourierBookingSummary> = {
      state: "booked",
      providerStatus: "pickup",
      providerBookingId: "del_fixture",
      lastVerifiedAt: new Date(now).toISOString(),
    };
    expect(render(active)).toContain("Check the courier’s identity and every sealed bag");
    for (const html of [
      render(active, false),
      render({ ...active, lastVerifiedAt: new Date(now + 60_000).toISOString() }),
      render({ ...active, lastVerifiedAt: new Date(now - 6 * 60_000).toISOString() }),
    ]) {
      expect(html).toContain("Check provider status again before handing over");
      expect(html).not.toContain("Check the courier’s identity and every sealed bag");
    }
  });

  test("queued and failed provider checks stay distinct from verified delivery progress", () => {
    const queued = render({ recovery });
    expect(queued).toContain("Provider check queued");
    expect(queued).toContain("Next check queued for");
    expect(queued).toContain("No confirmed readback");
    expect(queued).toContain("A queued check or incoming event does not confirm delivery progress");
    expect(queued).not.toContain("Booking confirmed");
    const failed = render({
      recovery: {
        ...recovery,
        status: "needs_attention",
        problem: "original_reference_required",
        failures: 3,
        lastAttemptAt: "2026-11-29T14:59:00.000Z",
        nextCheckAt: null,
      },
    });
    expect(failed).toContain("Provider check needs attention");
    expect(failed).toContain("Find the original Uber delivery ID");
    expect(failed).toContain("Last attempt");
    expect(failed).not.toContain("Next check queued");
    expect(render({ recovery: null })).toContain("Automatic provider checks are not enabled");
    expect(render()).not.toContain("Automatic provider checks are not enabled");
    const disabled = render({ recovery: { ...recovery, status: "disabled", revision: 3 } });
    expect(disabled).toContain("Automatic provider checks disabled");
    expect(disabled).toContain("Staff can still check the original provider booking manually");
    expect(disabled).not.toContain("Next check queued");
  });

  test("recovery read models remain compatible with older boards and reject unsafe metadata", () => {
    expect(courierBookingSummarySchema.safeParse(booking).success).toBe(true);
    expect(courierBookingSummarySchema.safeParse({ ...booking, recovery: null }).success).toBe(
      true,
    );
    expect(courierBookingSummarySchema.safeParse({ ...booking, recovery }).success).toBe(true);
    for (const invalid of [
      { ...recovery, revision: 0 },
      { ...recovery, failures: -1 },
      { ...recovery, failures: Number.MAX_SAFE_INTEGER + 1 },
      { ...recovery, status: "paid" },
      { ...recovery, problem: "private provider error" },
      { ...recovery, lastAttemptAt: "not-a-date" },
      { ...recovery, rawProviderResponse: { customerPhone: "+447700900123" } },
    ])
      expect(courierBookingSummarySchema.safeParse({ ...booking, recovery: invalid }).success).toBe(
        false,
      );
  });

  test("read models reject inconsistent references, unverified confirmed bookings, duplicate orders and private field injection", () => {
    expect(
      courierBookingSummarySchema.safeParse({ ...booking, reference: "md_" + "f".repeat(32) })
        .success,
    ).toBe(false);
    expect(courierBookingSummarySchema.safeParse({ ...booking, state: "booked" }).success).toBe(
      false,
    );
    expect(
      courierBookingSummarySchema.safeParse({ ...booking, customerPhone: "+447700900123" }).success,
    ).toBe(false);
    expect(
      courierBookingBoardSchema.safeParse({
        version: 1,
        tenantId: attemptId,
        locationId: booking.orderId,
        serverTime: new Date().toISOString(),
        limit: 100,
        hasMore: false,
        bookings: [booking, booking],
      }).success,
    ).toBe(false);
  });
});

describe("Courier booking work queues and private reference search", () => {
  const active: CourierBookingSummary = {
    ...booking,
    orderId: "11000000-0000-4000-8000-000000000021",
    orderNumber: "0022",
    state: "booked",
    providerStatus: "pickup",
    providerBookingId: "del_ActiveReference",
    lastVerifiedAt: new Date(now).toISOString(),
  };
  const delivered: CourierBookingSummary = {
    ...active,
    orderId: "11000000-0000-4000-8000-000000000022",
    orderNumber: "0023",
    provider: "just_eat_go",
    state: "delivered",
    providerStatus: "delivered",
    providerBookingId: "jet_original_123",
  };
  const records = [booking, active, delivered];
  test("queues show provider evidence without treating cancelled or returned orders as successful deliveries", () => {
    expect(courierBookingWorkQueue(active)).toBe("active");
    expect(courierBookingWorkQueue(delivered)).toBe("completed");
    for (const state of [
      "prepared",
      "submitting",
      "uncertain",
      "rejected",
      "cancelled",
      "returning",
      "returned",
      "failed",
    ] as const)
      expect(courierBookingWorkQueue({ ...booking, state })).toBe("needs_attention");
    expect(
      courierBookingWorkQueue({ ...active, recovery: { ...recovery, status: "needs_attention" } }),
    ).toBe("needs_attention");
  });

  test("provider and case-insensitive reference filters scope queue counts without mutating reservations", () => {
    const snapshot = structuredClone(records);
    const all = filterCourierBookingRegister(records, {
      provider: "all",
      queue: "all",
      search: "",
    });
    expect(all.counts).toEqual({ all: 3, needs_attention: 1, active: 1, completed: 1 });
    const uberActive = filterCourierBookingRegister(records, {
      provider: "uber_direct",
      queue: "active",
      search: "",
    });
    expect(uberActive.bookings).toEqual([active]);
    expect(uberActive.counts).toEqual({ all: 2, needs_attention: 1, active: 1, completed: 0 });
    for (const search of ["0022", " DEL_activereference ", "ActiveReference"])
      expect(
        filterCourierBookingRegister(records, { provider: "all", queue: "all", search }).bookings,
      ).toEqual([active]);
    expect(
      filterCourierBookingRegister(records, {
        provider: "just_eat_go",
        queue: "all",
        search: "jet_original",
      }).bookings,
    ).toEqual([delivered]);
    expect(
      filterCourierBookingRegister([booking], {
        provider: "all",
        queue: "all",
        search: reference.toUpperCase(),
      }).bookings,
    ).toEqual([booking]);
    expect(records).toEqual(snapshot);
  });

  test("empty results are scoped to selected filters and do not match unrelated fields", () => {
    const empty = filterCourierBookingRegister(records, {
      provider: "just_eat_go",
      queue: "needs_attention",
      search: "",
    });
    expect(empty.bookings).toEqual([]);
    expect(empty.counts).toEqual({ all: 1, needs_attention: 0, active: 0, completed: 1 });
    for (const search of ["£5", "GBP", "unknown", booking.orderId, "+447700900123"])
      expect(
        filterCourierBookingRegister(records, { provider: "all", queue: "all", search }).bookings,
      ).toEqual([]);
  });
});
