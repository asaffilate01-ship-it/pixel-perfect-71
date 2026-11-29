import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CourierBookingCard } from "../src/components/ops/courier-bookings-panel";
import {
  courierBookingSummarySchema,
  courierBookingBoardSchema,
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
const render = (patch: Partial<CourierBookingSummary> = {}, fresh = true) =>
  renderToStaticMarkup(
    <CourierBookingCard
      booking={{ ...booking, ...patch }}
      busy={false}
      fresh={fresh}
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
