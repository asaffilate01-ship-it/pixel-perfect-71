import { z } from "zod";
import type { MealDeckRuntimeEnv } from "./mealdeck-runtime-config";
import {
  marketplaceProviderConfigForConnector,
  readMarketplaceProviderConnections,
} from "./mealdeck-marketplace-ingest.server";
import { assertMarketplaceProviderConfig } from "./mealdeck-marketplace-providers.server";
import { operationalEvidenceFresh } from "./mealdeck-ops-evidence";
import type { MealDeckMarketplaceReadiness } from "./mealdeck-integration-status";

const platforms = ["deliveroo", "uber_eats", "just_eat"] as const;
const timestamp = z.iso.datetime({ offset: true });
// Deliberately project only connector evidence. Orders, notes, names and raw
// provider payloads returned by the existing board never enter this report.
const evidenceSchema = z
  .object({
    version: z.literal(1),
    tenant_id: z.uuid(),
    location_id: z.uuid(),
    server_time: timestamp,
    connections_limited: z.boolean(),
    connections: z
      .array(
        z.object({
          connector_id: z.uuid(),
          platform: z.enum(platforms),
          observe_enabled: z.boolean(),
          commissioned_at: timestamp.nullable(),
          last_seen_at: timestamp.nullable(),
          health_status: z.enum(["unconfigured", "healthy", "degraded"]),
          health_error_code: z.string().nullable(),
        }),
      )
      .max(100),
  })
  .refine(
    (board) =>
      new Set(board.connections.map((connection) => connection.connector_id)).size ===
      board.connections.length,
  );
type Evidence = MealDeckMarketplaceReadiness["evidence"];
type ReadBoard = () => PromiseLike<{
  data: unknown;
  error: { code?: string } | null;
}>;

function unavailableEvidence(state: "not_permitted" | "setup_required" | "unverified"): Evidence {
  return {
    state,
    registeredStores: null,
    commissionedStores: null,
    observingStores: null,
    storesWithActivity: null,
    lastActivityAt: null,
    limited: false,
  };
}

/** Configuration and recorded activity only. This never contacts a marketplace. */
export async function readMarketplaceReadiness(
  env: MealDeckRuntimeEnv,
  scope: { tenantId: string; locationId: string },
  readBoard: ReadBoard,
  clock: () => number = Date.now,
): Promise<MealDeckMarketplaceReadiness[]> {
  const snapshot = { ...env };
  const result: MealDeckMarketplaceReadiness[] = platforms.map((platform) => ({
    platform,
    intake: {
      state: [undefined, "", "false"].includes(snapshot["MEALDECK_MARKETPLACE_PROVIDERS_ENABLED"])
        ? "paused"
        : "needs_setup",
      configuredStores: 0,
    },
    evidence: unavailableEvidence("unverified"),
  }));
  try {
    const registrations = readMarketplaceProviderConnections(snapshot);
    for (const report of result) {
      const candidates = registrations.filter((row) => row.platform === report.platform);
      let configuredStores = 0;
      for (const row of candidates) {
        try {
          assertMarketplaceProviderConfig(
            marketplaceProviderConfigForConnector(snapshot, row.connectorId, "order"),
          );
          configuredStores += 1;
        } catch {
          // Return only an aggregate. Do not surface registration or secret values.
        }
      }
      report.intake = {
        state:
          configuredStores === 0
            ? "needs_setup"
            : configuredStores === candidates.length
              ? "configured"
              : "partial",
        configuredStores,
      };
    }
  } catch {
    // The exact intake parser rejects invalid, duplicate or unapproved mappings.
  }

  try {
    const { data, error } = await readBoard();
    if (error) {
      const state =
        error.code === "42501"
          ? "not_permitted"
          : ["PGRST202", "42883"].includes(error.code ?? "")
            ? "setup_required"
            : "unverified";
      for (const report of result) report.evidence = unavailableEvidence(state);
      return result;
    }
    const parsed = evidenceSchema.safeParse(data);
    const now = clock();
    if (
      !parsed.success ||
      parsed.data.tenant_id !== scope.tenantId ||
      parsed.data.location_id !== scope.locationId ||
      !operationalEvidenceFresh(parsed.data.server_time, now)
    )
      return result;
    for (const report of result) {
      const rows = parsed.data.connections.filter((row) => row.platform === report.platform);
      const validTime = (value: string | null): value is string =>
        value !== null && Date.parse(value) <= now + 5_000;
      const commissioned = rows.filter((row) => validTime(row.commissioned_at));
      const observing = rows.filter((row) => row.observe_enabled);
      const activity = rows.filter((row) => validTime(row.last_seen_at));
      const inconsistent = rows.some(
        (row) =>
          (row.commissioned_at !== null && !validTime(row.commissioned_at)) ||
          (row.last_seen_at !== null && !validTime(row.last_seen_at)) ||
          (row.observe_enabled && !validTime(row.commissioned_at)) ||
          (row.observe_enabled && row.health_status === "unconfigured") ||
          row.health_status === "degraded" ||
          row.health_error_code !== null,
      );
      report.evidence = {
        state: parsed.data.connections_limited
          ? "partial"
          : rows.length === 0
            ? "not_configured"
            : inconsistent
              ? "needs_attention"
              : observing.length === 0
                ? "paused"
                : observing.length !== rows.length
                  ? "partial"
                  : activity.length !== rows.length
                    ? "waiting"
                    : "activity_recorded",
        registeredStores: rows.length,
        commissionedStores: commissioned.length,
        observingStores: observing.length,
        storesWithActivity: activity.length,
        lastActivityAt:
          activity
            .map((row) => row.last_seen_at!)
            .sort((left, right) => Date.parse(right) - Date.parse(left))[0] ?? null,
        limited: parsed.data.connections_limited,
      };
    }
  } catch {
    // Permission, installation, transport and malformed responses never imply readiness.
  }
  return result;
}
