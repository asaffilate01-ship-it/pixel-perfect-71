import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { TicketGrid } from "../src/components/ops/hubrise-developer";

const base = {
  channel: "Uber Eats",
  created: "2026-12-21T18:00:00.000Z",
  items: ["1 × Burger"],
  totals: ["Total 12.00 GBP"],
};
const render = (ticket: object) =>
  renderToStaticMarkup(
    <TicketGrid
      tickets={[{ id: "t1", status: "new", ...base, ...ticket }]}
      busy={false}
      test={false}
      move={() => {}}
      report={() => {}}
      log={() => {}}
    />,
  );

describe("Luton platform order cards", () => {
  test("an unmatched order shows a warning with no food, total or actions", () => {
    const html = render({
      diagnostic: "service_ref_unmatched",
      items: [],
      totals: [],
      ref: "UE-77",
      service: "delivery",
      serviceRef: "RESTAURANT",
    });
    expect(html).toContain('role="alert"');
    expect(html).toContain("NOT MATCHED");
    expect(html).toContain("Do not prepare or print from this screen");
    expect(html).toContain("Order #UE-77");
    expect(html).toContain("Service ref RESTAURANT");
    expect(html).not.toContain("<button");
    expect(html).not.toContain("Burger");
  });

  test("a read-only delivery shows the food, the platform courier and only a print action", () => {
    const html = render({
      service: "delivery",
      courierManaged: true,
      carrier: "Uber Eats courier",
      ref: "UE-1",
      steps: [],
    });
    expect(html).toContain("1 × Burger");
    expect(html).toContain("Uber Eats courier");
    expect(html).toContain("Do not book a second driver");
    expect(html.match(/<button/g)?.length).toBe(1);
    expect(html).toContain("Print kitchen copy");
    expect(html).not.toContain("Accepted");
  });

  test("a collection order shows the collection code and no courier", () => {
    const html = render({
      service: "collection",
      fulfilment: "collection",
      collection: "A12",
      courierManaged: false,
    });
    expect(html).toContain("Customer collection · code A12");
    expect(html).toContain("Do not book a driver");
    expect(html).not.toContain("Platform courier");
  });

  test("an older recovered order is marked, and a fresh recovered one says so", () => {
    const old = render({ status: "accepted", recovered: true, historical: true });
    expect(old).toContain("Older order found during recovery");
    expect(old).toContain("printing is blocked");
    const fresh = render({ recovered: true });
    expect(fresh).toContain("Recovered after a missed notification");
    expect(fresh).not.toContain("Older order");
  });

  test("a cancelled order tells the kitchen to stop", () => {
    expect(render({ status: "cancelled" })).toContain("Stop preparation");
  });
});

describe("Luton HubRise panel visibility", () => {
  const panel = async (owner: boolean) => {
    const { LutonMarket } = await import("../src/components/ops/hubrise-developer");
    return renderToStaticMarkup(
      <LutonMarket
        tenantId="10000000-0000-4000-8000-000000000001"
        locationId="10000000-0000-4000-8000-000000000002"
        owner={owner}
      />,
    );
  };

  test("authorised kitchen staff always see the panel and its status, without owner controls", async () => {
    const html = await panel(false);
    expect(html).toContain("Luton · Uber Eats orders via HubRise");
    expect(html).toContain('role="status"');
    expect(html).not.toContain("Connection health");
    expect(html).not.toContain("Check connection and callback");
    expect(html).not.toContain("Connect to HubRise");
  });

  test("the owner sees connection health and the production connection controls", async () => {
    const html = await panel(true);
    expect(html).toContain("Connection health · owner");
    expect(html).toContain("Check connection health");
    expect(html).toContain("Production connection · designated owner only");
    expect(html).toContain("Check connection and callback");
  });

  test("a delivery with an unconfirmed courier says so and offers no driver action", () => {
    const html = render({
      service: "delivery",
      courier: "unconfirmed",
      courierManaged: false,
      steps: [],
    });
    expect(html).toContain("who delivers is not confirmed");
    expect(html).toContain("Do not book a driver from this screen");
    expect(html).not.toContain("Platform courier");
    expect(html.match(/<button/g)?.length).toBe(1);
  });
});
