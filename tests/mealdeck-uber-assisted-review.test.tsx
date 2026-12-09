import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
  assistedEatsKey,
  dashboardReviewDecision,
  reviewAssistedEatsDraft,
  transcriptionComplete,
} from "../src/lib/mealdeck-uber-assisted-review";
import {
  UberDirectAssistedReview,
  UberEatsAssistedReview,
} from "../src/components/ops/uber-assisted-review";

const draft = {
  storeId: "LUTON-001",
  externalReference: "00Ab-19",
  items: [{ name: "Fixture burger", quantity: 2, modifiers: "No onion", instructions: "Keep separate" }],
};
const orderId = "00000000-0000-4000-8000-000000000001";
const claimId = "00000000-0000-4000-8000-000000000002";
const stamp = "2026-12-09T20:00:00Z";
const receipt = {
  orderId, claimId, storeOrderId: "001049", claimedByCurrentActor: true,
  state: "claimed", version: 1, created: true, maxFeePence: 600,
  staffDeliveryId: null, staffFeePence: null, feeReviewRequired: false, updatedAt: stamp,
};
const context = { orderId, readConfirmed: true, receipt, attemptedClaimId: claimId, now: Date.parse(stamp) };

describe("Owned Uber Eats assisted transcription", () => {
  test("preserves exact reference, quantity, modifiers and source identity without payment assertions", () => {
    const review = reviewAssistedEatsDraft(draft, draft.storeId, []);
    expect(review.ok).toBe(true);
    if (!review.ok) throw new Error("Expected valid review");
    expect(review.draft).toEqual(draft);
    expect(review.evidence).toBe("staff_transcription_only");
    expect(review.key).toBe(assistedEatsKey("LUTON-001", "00Ab-19"));
    expect(review.key).not.toBe(assistedEatsKey("LUTON-001", "00ab-19"));
  });
  test("rejects wrong store, duplicate, unsupported payment claims and malformed food", () => {
    expect(reviewAssistedEatsDraft(draft, "OTHER", [])).toEqual({ ok: false, reason: "wrong_store" });
    expect(reviewAssistedEatsDraft(draft, draft.storeId, [assistedEatsKey(draft.storeId, draft.externalReference)])).toEqual({ ok: false, reason: "already_reviewed" });
    for (const bad of [
      { ...draft, paymentStatus: "provider_prepaid" },
      { ...draft, items: [] },
      { ...draft, items: [{ ...draft.items[0], quantity: 0 }] },
      { ...draft, items: [{ ...draft.items[0], quantity: 1.5 }] },
      { ...draft, items: [{ ...draft.items[0], name: " " }] },
      { ...draft, items: [{ ...draft.items[0], customerPhone: "fixture" }] },
    ]) expect(reviewAssistedEatsDraft(bad, draft.storeId, []).ok).toBe(false);
  });
  test("requires every distinct line to be checked and never accepts an empty checklist", () => {
    expect(transcriptionComplete(3, [2, 0, 1])).toBe(true);
    for (const bad of [[0, 1], [0, 0, 1], [0, 1, 3], [0, 1, 1.5]]) expect(transcriptionComplete(3, bad)).toBe(false);
    expect(transcriptionComplete(0, [])).toBe(false);
  });
  test("worksheet is explicitly unmounted review-only, with no payment or dispatch button", () => {
    const html = renderToStaticMarkup(<UberEatsAssistedReview storeId={draft.storeId} brand="Fixture brand" existingKeys={[]} />);
    expect(html).toContain("no live import");
    expect(html).toContain("Review transcription");
    expect(html).not.toContain("Mark as ready");
    expect(html).not.toContain("Accept order");
  });
});

describe("Owned Uber Direct dashboard review", () => {
  test("only a new matching fresh receipt enters first-claim review", () => {
    expect(dashboardReviewDecision(context)).toBe("new_claim_review");
    for (const changed of [
      { ...context, now: context.now + 60_001 },
      { ...context, now: context.now - 1 },
      { ...context, receipt: { ...receipt, created: false } },
      { ...context, attemptedClaimId: null },
      { ...context, receipt: { ...receipt, created: false, claimedByCurrentActor: false } },
    ]) expect(dashboardReviewDecision(changed)).toBe("recover_original");
    expect(dashboardReviewDecision({ ...context, orderId: claimId })).toBe("read_required");
    expect(dashboardReviewDecision({ ...context, readConfirmed: false })).toBe("read_required");
  });
  test("lost mutation outcome, uncertainty and cost discrepancies never allow rebooking", () => {
    expect(dashboardReviewDecision({ ...context, receipt: null })).toBe("recover_original");
    expect(dashboardReviewDecision({ ...context, receipt: null, attemptedClaimId: null })).toBe("request_claim_review");
    expect(dashboardReviewDecision({ ...context, receipt: { ...receipt, created: false, version: 2, state: "uncertain" } })).toBe("recover_original");
    const recorded = { ...receipt, created: false, version: 2, state: "staff_recorded", staffDeliveryId: "del_fixture", staffFeePence: 700, feeReviewRequired: true };
    expect(dashboardReviewDecision({ ...context, receipt: recorded })).toBe("fee_review");
    expect(dashboardReviewDecision({ ...context, receipt: { ...recorded, feeReviewRequired: false } })).toBe("read_required");
    expect(dashboardReviewDecision({ ...context, receipt: { ...recorded, staffFeePence: 500, feeReviewRequired: false } })).toBe("staff_evidence");
  });
  test("review screen contains no booking or handover controls", () => {
    const html = renderToStaticMarkup(<UberDirectAssistedReview {...context} receipt={null} />);
    expect(html).toContain("Never create a second delivery");
    expect(html).toContain("no courier dispatch");
    expect(html).not.toContain("<button");
    expect(html).not.toContain("<a ");
  });
});
