import { z } from "zod";

export const STOCK_MOVEMENT_REASONS = [
  "opening",
  "purchase",
  "production",
  "waste",
  "adjustment",
  "transfer_in",
  "transfer_out",
] as const;
export type StockMovementReason = (typeof STOCK_MOVEMENT_REASONS)[number];
export const MAX_STOCK_MOVEMENT_THOUSANDTHS = 1_000_000_000;
const MAX_STORED_THOUSANDTHS = 99_999_999_999_999;
const timestamp = z.string().datetime({ offset: true });
const name = z
  .string()
  .min(2)
  .max(280)
  .refine((value) => [...value].length <= 140);
const unit = z.enum(["g", "ml", "each"]);
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const safeText = (max: number) =>
  z
    .string()
    .max(max)
    .refine((value) => !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value));
const savedNote = z
  .string()
  .max(600)
  .refine((value) => [...value].length <= 300);
export const stockSourceSchema = z.object({ name, unit, updatedAt: timestamp }).strict();
export type StockSource = z.infer<typeof stockSourceSchema>;
export type StockScope = { tenantId: string; locationId: string; actorId: string };

/** Parse decimal text before any floating-point conversion. A fourth fractional
 * digit is rejected, even when it is zero; no input is silently rounded. */
export function parseStockQuantity(value: string): number {
  const text = value.trim();
  if (text.length > 24 || !/^[+-]?(?:0|[1-9]\d*)(?:\.\d{1,3})?$/.test(text))
    throw new Error(
      "Enter digits with up to three decimal places, for example 0.125. Do not use commas or exponents.",
    );
  const negative = text.startsWith("-");
  const [whole, fraction = ""] = text.replace(/^[+-]/, "").split(".");
  const amount = BigInt(whole!) * 1000n + BigInt(fraction.padEnd(3, "0"));
  if (amount === 0n || amount > BigInt(MAX_STOCK_MOVEMENT_THOUSANDTHS))
    throw new Error(
      "Enter a non-zero quantity of no more than 1,000,000 units in either direction.",
    );
  return Number(negative ? -amount : amount);
}

export function formatStockQuantity(thousandths: number, signed = false): string {
  if (!Number.isSafeInteger(thousandths) || Math.abs(thousandths) > MAX_STORED_THOUSANDTHS)
    throw new Error("The recorded stock quantity could not be verified.");
  const absolute = BigInt(Math.abs(thousandths));
  const fraction = String(absolute % 1000n)
    .padStart(3, "0")
    .replace(/0+$/, "");
  return (
    (thousandths < 0 ? "-" : signed && thousandths > 0 ? "+" : "") +
    String(absolute / 1000n) +
    (fraction ? "." + fraction : "")
  );
}

export function stockReasonAcceptsQuantity(reason: StockMovementReason, quantity: number) {
  if (!Number.isSafeInteger(quantity) || quantity === 0) return false;
  if (["opening", "purchase", "transfer_in"].includes(reason)) return quantity > 0;
  if (["production", "waste", "transfer_out"].includes(reason)) return quantity < 0;
  return reason === "adjustment";
}

export const stockMovementDetailsSchema = z
  .object({
    ingredientId: z.uuid(),
    source: stockSourceSchema,
    deltaThousandths: z
      .number()
      .int()
      .min(-MAX_STOCK_MOVEMENT_THOUSANDTHS)
      .max(MAX_STOCK_MOVEMENT_THOUSANDTHS)
      .refine((value) => value !== 0),
    reason: z.enum(STOCK_MOVEMENT_REASONS),
    note: safeText(300),
  })
  .strict()
  .refine((value) => stockReasonAcceptsQuantity(value.reason, value.deltaThousandths), {
    message:
      "Opening, purchase and transfer in add stock. Production, waste and transfer out remove stock. Adjustment can use either sign.",
  });
export type StockMovementDetails = z.infer<typeof stockMovementDetailsSchema>;
export const stockMovementRowSchema = z
  .object({
    movementId: z.uuid(),
    ingredientId: z.uuid(),
    deltaThousandths: z
      .number()
      .int()
      .min(-MAX_STORED_THOUSANDTHS)
      .max(MAX_STORED_THOUSANDTHS)
      .refine((value) => value !== 0),
    reason: z.enum(STOCK_MOVEMENT_REASONS),
    note: savedNote,
    recordedAt: timestamp,
    snapshot: stockSourceSchema.nullable(),
  })
  .strict();
export type StockMovementRow = z.infer<typeof stockMovementRowSchema>;
const listSchema = z
  .object({
    version: z.literal(1),
    tenantId: z.uuid(),
    locationId: z.uuid(),
    generatedAt: timestamp,
    locationActive: z.boolean(),
    ingredient: stockSourceSchema.extend({ ingredientId: z.uuid(), active: z.boolean() }).strict(),
    count,
    limit: z.literal(100),
    truncated: z.boolean(),
    rows: z.array(stockMovementRowSchema).max(100),
  })
  .strict();
export type StockMovementList = z.infer<typeof listSchema>;
export type StockListScope = Pick<StockScope, "tenantId" | "locationId"> & { ingredientId: string };

export function parseStockMovementList(
  value: unknown,
  scope: StockListScope,
  now = Date.now(),
): StockMovementList {
  const result = listSchema.safeParse(value);
  if (!result.success)
    throw new Error(
      "The movement history could not be verified for this ingredient and kitchen. Reload to try again.",
    );
  const r = result.data,
    generated = Date.parse(r.generatedAt);
  if (
    r.tenantId !== scope.tenantId ||
    r.locationId !== scope.locationId ||
    r.ingredient.ingredientId !== scope.ingredientId ||
    !Number.isFinite(now) ||
    generated > now + 30_000 ||
    generated < now - 300_000 ||
    r.truncated !== r.count > r.limit ||
    r.rows.length !== Math.min(r.count, r.limit) ||
    new Set(r.rows.map((row) => row.movementId)).size !== r.rows.length ||
    r.rows.some(
      (row, index) =>
        row.ingredientId !== scope.ingredientId ||
        Date.parse(row.recordedAt) > generated + 30_000 ||
        (index > 0 && Date.parse(row.recordedAt) > Date.parse(r.rows[index - 1]!.recordedAt)),
    )
  )
    throw new Error(
      "The movement history does not match this ingredient and kitchen. Reload before recording stock.",
    );
  return r;
}

export function sameStockSource(a: StockSource, b: StockSource) {
  return a.name === b.name && a.unit === b.unit && a.updatedAt === b.updatedAt;
}
export function sameStockMovement(a: StockMovementDetails, b: StockMovementDetails) {
  return (
    a.ingredientId === b.ingredientId &&
    sameStockSource(a.source, b.source) &&
    a.deltaThousandths === b.deltaThousandths &&
    a.reason === b.reason &&
    a.note === b.note
  );
}
export function stockRecordArguments(
  scope: StockScope & { requestId: string },
  details: StockMovementDetails,
) {
  const parsed = stockMovementDetailsSchema.safeParse({
    ingredientId: details.ingredientId,
    source: details.source,
    deltaThousandths: details.deltaThousandths,
    reason: details.reason,
    note: details.note,
  });
  if (!parsed.success)
    throw new Error("Check the quantity, movement type and note before recording stock.");
  return {
    p_tenant: scope.tenantId,
    p_location: scope.locationId,
    p_request: scope.requestId,
    p_ingredient: parsed.data.ingredientId,
    p_delta_thousandths: String(parsed.data.deltaThousandths),
    p_reason: parsed.data.reason,
    p_note: parsed.data.note,
    p_expected: parsed.data.source,
  };
}
