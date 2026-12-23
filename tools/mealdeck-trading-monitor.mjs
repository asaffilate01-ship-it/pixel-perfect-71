// Run once a minute in the private MealDeck worker, Node 24. Never runs in a browser.
import {
  readMealDeckRuntimeConfig,
  readMealDeckCheckoutServerKey,
} from "../src/lib/mealdeck-runtime-config.ts";
import { channels, scheduled } from "../src/lib/trading-clock.ts";
import { pathToFileURL } from "node:url";
export function samples(checkout, feeds, now) {
  const checked =
    checkout?.kitchen &&
    typeof checkout.available === "boolean" &&
    Array.isArray(checkout.fulfilments);
  const rows = ["collection", "delivery"].map((channel, i) => ({
    channel,
    actual: checked
      ? checkout.available &&
        checkout.fulfilments.includes(i ? "delivery" : "pickup")
      : null,
    menu: "Unknown",
    connection: checked ? "Reached" : "Unknown",
  }));
  for (const channel of channels.slice(2)) {
    const found = feeds.filter(
      (x) => x?.channel === channel && x.location === "175yq-0",
    );
    const r = found[0];
    const age = now - Date.parse(r?.at);
    if (
      found.length !== 1 ||
      !Number.isFinite(age) ||
      age < 0 ||
      age > 60000 ||
      typeof r.actual !== "boolean"
    )
      continue;
    rows.push({
      channel,
      actual: r.actual,
      menu: ["Synced", "Mismatch"].includes(r.menu) ? r.menu : "Unknown",
      connection: ["Healthy", "Disconnected"].includes(r.connection)
        ? r.connection
        : "Unknown",
    });
  }
  return rows;
}
async function main() {
  const config = readMealDeckRuntimeConfig(process.env, "luton");
  if (config?.locationId !== "a0ba64ac-e268-44d3-8345-fce8d24999b6")
    throw Error("Unverified mapping");
  const key = readMealDeckCheckoutServerKey(process.env, config);
  if (!key) throw Error("Missing private database configuration");
  const read = async (url) => {
    const r = await fetch(url, {
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    });
    return r.ok ? r.json() : null;
  };
  const checkout = await read("https://mealdeck.co.uk/api/checkout").catch(
    () => null,
  );
  // Optional private adapter file. No account secrets or order payloads are accepted.
  const path = process.env.MEALDECK_PROVIDER_STATUS_FILE;
  let feeds = [];
  if (path) {
    try {
      const { readFile } = await import("node:fs/promises");
      const value = JSON.parse(await readFile(path, "utf8"));
      if (Array.isArray(value)) feeds = value;
    } catch {
      console.error("Provider readings unavailable");
      process.exitCode = 1;
    }
  }
  const now = Date.now(),
    rows = samples(checkout, feeds, now);
  for (const channel of channels) {
    const r = rows.find((x) => x.channel === channel);
    if (
      (r?.actual == null && scheduled(channel, now)) ||
      (r?.actual != null && r.actual !== scheduled(channel, now)) ||
      r?.menu === "Mismatch" ||
      r?.connection === "Disconnected"
    ) {
      console.error("Check trading", channel, r?.actual ?? "unknown");
      process.exitCode = 1;
    }
  }
  const mode = process.env.MEALDECK_HUBRISE_HOURS;
  if (mode === "check" || mode === "luton-three-bridges-approved") {
    try {
      const { marketSettings } = await import("./hubrise-kds/market.mjs");
      const { reconcileHours } = await import("./mealdeck-trading-hours.mjs");
      const result = await reconcileHours(
        marketSettings(process.env),
        now,
        mode === "luton-three-bridges-approved",
      );
      console.log("HubRise Luton weekly hours", result);
      if (result === "review") process.exitCode = 1;
    } catch {
      console.error("HubRise hours unverified");
      process.exitCode = 1;
    }
  }
  await Promise.all(
    rows.filter(row => row.channel !== "collection" && row.channel !== "delivery").map(async (row) => {
      const res = await fetch(config.url + "/rest/v1/rpc/md_trade", {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(12000),
        headers: {
          apikey: key,
          Authorization: "Bearer " + key,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          p_tenant: config.tenantId,
          p_location: config.locationId,
          p_input: { action: "observe", ...row },
        }),
      });
      if (!res.ok) throw Error("Trading monitor write failed");
    }),
  );
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  await main();
