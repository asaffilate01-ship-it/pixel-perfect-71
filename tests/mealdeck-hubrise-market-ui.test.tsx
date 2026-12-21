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
    expect(html).toContain("Service reference RESTAURANT");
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

describe("Luton marketplace panel visibility and wording", () => {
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
  const vendor = /hub\s*rise|175yq|1jrrr|HUBRISE_|MEALDECK_[A-Z_]+/i;

  test("authorised kitchen staff always see the panel, a refresh button and its status, without owner controls", async () => {
    const html = await panel(false);
    expect(html).toContain("Marketplace orders");
    expect(html).toContain("Uber Eats");
    expect(html).toContain("Refresh now");
    expect(html).toContain('role="status"');
    expect(html).not.toContain("Connection settings");
    expect(html).not.toContain("Connect marketplace orders");
    expect(html).not.toMatch(vendor);
  });

  test("the owner sees one collapsed connection settings section, with no vendor name or setting names", async () => {
    const html = await panel(true);
    expect(html).toContain("<details");
    expect(html).not.toContain("<details open");
    expect(html.match(/<details/g)?.length).toBe(1);
    expect(html).toContain("Connection settings · owner only");
    expect(html).toContain("Check settings");
    expect(html).toContain("Check connection and notifications");
    expect(html).not.toMatch(vendor);
  });

  test("the test-orders panel and printed or shown tickets carry no vendor name or technical identifiers", async () => {
    const { HubriseDeveloper } = await import("../src/components/ops/hubrise-developer");
    const html = renderToStaticMarkup(
      <HubriseDeveloper tenantId="10000000-0000-4000-8000-000000000001" locationId="10000000-0000-4000-8000-000000000002" />,
    );
    expect(html).toContain("Test orders only");
    expect(html).not.toMatch(vendor);
    expect(render({ diagnostic: "service_ref_unmatched", items: [], totals: [] })).not.toMatch(vendor);
    // Every visible string in the two staff files, not only the first render.
    const { readFileSync } = await import("node:fs");
    for (const file of ["src/components/ops/hubrise-developer.tsx", "src/components/ops/kitchen-source-workspace.tsx"]) {
      const visible = readFileSync(file, "utf8")
        .split("\n")
        .filter((line) => !/^\s*(import |\/\/|\{\/\*)/.test(line))
        .join("\n")
        .replace(/"\/api\/ops\/hubrise[^"]*"|"https:\/\/(manager\.hubrise\.com|mealdeck\.co\.uk\/api\/ops\/hubrise[^"]*)"|tools\/hubrise-kds|HubriseDeveloper|\.\/hubrise-developer/g, "");
      expect(visible).not.toMatch(/hubrise|175yq|1jrrr/i);
    }
  });

  test("Luton never mounts or requests the older connector board; other kitchens keep it", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync("src/components/ops/kitchen-source-workspace.tsx", "utf8");
    expect(source).toContain("{!luton && <OpsMarketplaceKitchenPanel");
    expect(source.match(/<OpsMarketplaceKitchenPanel/g)?.length).toBe(1);
    expect(source).not.toContain("separate feed");
  });
});

describe("marketplace feed status rules", () => {
  test("only a definite server answer changes what the kitchen is told", async () => {
    const { readOutcome } = await import("../tools/hubrise-kds/kitchen-view.mjs");
    expect(readOutcome(200, { orders: [] })).toBe("ready");
    expect(readOutcome(200, { configured: false, reason: "not_configured" })).toBe("setup_pending");
    expect(readOutcome(200, { configured: false, reason: "not_connected" })).toBe("not_connected");
    expect(readOutcome(403, { error: true })).toBe("access");
    expect(readOutcome(401, null)).toBe("access");
    // Timeouts, gateway faults, storage faults and malformed replies are temporary, never "not set up".
    for (const [status, body] of [[503, { error: true, reason: "temporary" }], [502, null], [500, null], [200, null], [200, {}], [0, null]] as const)
      expect(readOutcome(status, body)).toBe("temporary");
  });

  test("every state is retried, failures back off, and nothing waits five minutes", async () => {
    const { retryDelay } = await import("../tools/hubrise-kds/kitchen-view.mjs");
    expect(retryDelay("ready")).toBe(15000);
    expect(retryDelay("not_connected")).toBe(15000);
    expect(retryDelay("setup_pending")).toBe(30000);
    expect([1, 2, 3, 4, 9].map((n) => retryDelay("temporary", n))).toEqual([5000, 15000, 30000, 60000, 60000]);
    expect(retryDelay("access", 3)).toBe(60000);
  });

  test("source status distinguishes verified, notifications, last order, no active orders, setup pending and temporary errors", async () => {
    const { sourceStatus, sourceSummary } = await import("../tools/hubrise-kds/kitchen-view.mjs");
    const text = (input: Parameters<typeof sourceStatus>[0]) => sourceStatus(input).map((row) => row.label + ": " + row.value);
    const none = sourceSummary([], "Uber Eats");
    expect(text({ state: "setup_pending", summary: none })).toEqual(["Connection: Setup pending"]);
    expect(sourceStatus({ state: "not_connected", summary: none })[0]).toEqual({ label: "Connection", value: "Not connected", tone: "alert" });
    const link = { connection: "verified", notifications: "registered", at: "T" };
    expect(text({ state: "ready", link, summary: none, at: (t) => "at " + t })).toEqual([
      "Connection: Verified at T", "Order notifications: On", "Last KDS ticket: None received here in the last 24 hours", "Now: No active marketplace tickets"]);
    const tickets = [
      { id: "a", channel: "Uber Eats", status: "new", created: "2026-12-21T14:00:00Z", via: "callback", seen: "2026-12-21T14:00:05Z" },
      { id: "b", channel: "Uber Eats", status: "completed", created: "2026-12-21T13:00:00Z" },
      { id: "c", channel: "Uber Eats", status: "new", created: "2026-12-21T12:00:00Z", diagnostic: "service_ref_unmatched" },
      { id: "d", channel: "Uber Eats", status: "accepted", created: "2026-12-21T09:00:00Z", historical: true },
      { id: "e", channel: "Just Eat", status: "new", created: "2026-12-21T14:30:00Z" },
    ];
    const summary = sourceSummary(tickets, "Uber Eats");
    expect(summary).toEqual({ active: 1, unmatched: 1, lastOrder: "2026-12-21T14:00:00Z", lastNotification: "2026-12-21T14:00:05Z" });
    expect(text({ state: "ready", link: { connection: "verified", notifications: "absent" }, summary })).toEqual([
      "Connection: Verified", "Order notifications: Not switched on. Tell the owner", "Last KDS ticket: 2026-12-21T14:00:00Z", "Now: 1 active", "Not matched: 1"]);
    // A temporary error with nothing read yet states no connection result and no order counts.
    expect(text({ state: "temporary", summary: none, known: false })).toEqual([
      "Connection: Could not be checked", "Order notifications: Could not be checked", "Orders: Not known yet"]);
    // The empty state speaks only of tickets on this screen, never of the merchant's sales.
    expect(JSON.stringify(sourceStatus({ state: "ready", link, summary: none }))).not.toMatch(/No active orders|None in the last 24 hours|No marketplace orders|sales/);
    // A verified connection never implies an order was received.
    // The only mention of receipt is the ticket row's explicit "None received here".
    const emptyRows = sourceStatus({ state: "ready", link, summary: none });
    expect(JSON.stringify(emptyRows.filter((r) => r.label !== "Last KDS ticket"))).not.toMatch(/received|arrived/i);
    expect(emptyRows.filter((r) => /received|arrived/i.test(r.value)).map((r) => r.value)).toEqual(["None received here in the last 24 hours"]);
  });
});

describe("Luton ticket extras", () => {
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
