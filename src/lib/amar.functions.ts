import { createServerFn } from "@tanstack/react-start";
import { opens, closes, draws, amarMatches, festiveDate } from "./amar";
import type { CinemaPromoSnapshot } from "./mealdeck-cinema-promotion";

export const getAmar = createServerFn({ method: "GET" }).handler(
  async (): Promise<CinemaPromoSnapshot> => {
    const { setResponseHeader } = await import("@tanstack/react-start/server");
    setResponseHeader("Cache-Control", "no-store, max-age=0");
    const now = Date.now();
    const serverNow = new Date(now).toISOString();
    const nextTransitionAt = [opens, closes, draws].find((t) => Date.parse(t) > now) ?? null;
    const hidden: CinemaPromoSnapshot = {
      serverNow,
      nextTransitionAt,
      approved: false,
      winner: null,
      claimBy: null,
      phase: "hidden",
    };
    if (now < Date.parse(opens)) return hidden;
    const { readMealDeckBackendConfig } = await import("./mealdeck-runtime-config");
    const config = readMealDeckBackendConfig(process.env);
    if (config.status !== "ready") return hidden;
    const { url, publishableKey } = config.backend;
    const response = await fetch(url + "/rest/v1/rpc/mealdeck_amar_public", {
      method: "POST",
      headers: { apikey: publishableKey, "Content-Type": "application/json" },
      body: "{}",
      cache: "no-store",
    });
    const data = response.ok ? await response.json() : null;
    if (!amarMatches(data)) return hidden;
    return {
      ...hidden,
      approved: true,
      phase: festiveDate(now) ? "active" : "ended",
      winner:
        now >= Date.parse(draws) &&
        typeof data.winner === "string" &&
        /^AA-\d+-[A-F0-9]{8}$/.test(data.winner)
          ? data.winner
          : null,
      claimBy: !data.claimed && Number.isFinite(Date.parse(data.claimBy)) ? data.claimBy : null,
    };
  },
);
