import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { readMealDeckBackendConfig } from "./mealdeck-runtime-config";

const request = z.object({
  room: z.uuid(),
  key: z.uuid(),
  action: z.enum(["create", "join", "read", "roll", "move"]),
  revision: z.number().int().optional(),
  size: z.union([z.literal(2), z.literal(3), z.literal(4)]).optional(),
  piece: z.number().int().min(0).max(3).optional(),
});
const snapshot = z.object({
  capacity: z.union([z.literal(2), z.literal(3), z.literal(4)]),
  legal: z.array(z.number().int().min(0).max(3)).max(4),
  occupied: z.number().int().min(1).max(4),
  seat: z.number().int().min(0).max(3),
  ready: z.boolean(),
  pieces: z.array(z.number().int().min(-1).max(56)).min(8).max(16),
  turn: z.number().int(),
  die: z.number().int(),
  winner: z.number().int().nullable(),
  revision: z.number().int(),
  notice: z.string(),
});
export type LudoSnapshot = z.infer<typeof snapshot>;
export const ludoAction = createServerFn({ method: "POST" })
  .inputValidator(request)
  .handler(async ({ data }) => {
    const cfg = readMealDeckBackendConfig(process.env);
    if (cfg.status !== "ready") throw new Error("Online rooms are unavailable.");
    const { url, publishableKey } = cfg.backend;
    const response = await fetch(url + "/rest/v1/rpc/mealdeck_food_ludo_table", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: publishableKey,
        ...(publishableKey.startsWith("ey") ? { Authorization: "Bearer " + publishableKey } : {}),
      },
      body: JSON.stringify({
        room_id: data.room,
        seat_key: data.key,
        action: data.action,
        expected_revision: data.revision ?? -1,
        piece: data.piece ?? -1,
        table_size: data.size ?? 2,
      }),
      signal: AbortSignal.timeout(9000),
    });
    if (!response.ok) {
      const err = await response.json().catch(() => null);
      return {
        error:
          err?.code === "P0001" ? String(err.message) : "Online rooms are unavailable. Try again.",
      } as const;
    }
    return { board: snapshot.parse(await response.json()) } as const;
  });
