import { readMealDeckBackendConfig, type MealDeckRuntimeEnv } from "./mealdeck-runtime-config";
import {
  cinemaPromoNextTransition,
  cinemaPromoPhase,
  MUNCHBOX_CINEMA_SCHEDULE,
  type CinemaPromoSnapshot,
} from "./mealdeck-cinema-promotion";

export async function readLiveCinemaPromoStatus(
  env: MealDeckRuntimeEnv,
  clock = Date.now,
  fetcher = fetch,
): Promise<CinemaPromoSnapshot> {
  const config = readMealDeckBackendConfig(env);
  let configured = false;
  let claimBy: string | null = null;
  let winner: string | null = null;
  if (
    config.status === "ready" &&
    clock() >= Date.parse(MUNCHBOX_CINEMA_SCHEDULE.advertiseAt) &&
    clock() < Date.parse(MUNCHBOX_CINEMA_SCHEDULE.screeningAt)
  ) {
    const { url, publishableKey } = config.backend;
    const response = await fetcher(url + "/rest/v1/rpc/mealdeck_cinema_public", {
      method: "POST",
      headers: { apikey: publishableKey, "Content-Type": "application/json" },
      body: "{}",
      cache: "no-store",
    });
    const data = response.ok ? await response.json() : null;
    if (
      data?.minimumPaidPence === MUNCHBOX_CINEMA_SCHEDULE.minimumPaidPence &&
      Date.parse(data.closesAt) === Date.parse(MUNCHBOX_CINEMA_SCHEDULE.endsAt) &&
      Date.parse(data.drawsAt) === Date.parse(MUNCHBOX_CINEMA_SCHEDULE.drawsAt)
    ) {
      configured = true;
      if (typeof data.claimBy === "string" && Number.isFinite(Date.parse(data.claimBy)))
        claimBy = data.claimBy;
      winner =
        typeof data.winner === "string" && /^\d{4,}-\d{4}$/.test(data.winner) ? data.winner : null;
    }
  }
  const now = clock();
  const approved = configured && now < Date.parse(MUNCHBOX_CINEMA_SCHEDULE.screeningAt);
  return {
    approved,
    phase: cinemaPromoPhase(now, approved),
    winner,
    claimBy,
    serverNow: new Date(now).toISOString(),
    nextTransitionAt: cinemaPromoNextTransition(now, true),
  };
}
