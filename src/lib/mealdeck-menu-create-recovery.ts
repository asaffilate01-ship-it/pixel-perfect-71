import { z } from "zod";

export type MenuCreateRecoveryScope = {
  tenantId: string;
  locationId: string;
  actorId: string;
};
type RecoveryStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const markerSchema = z
  .object({
    version: z.literal(1),
    tenantId: z.uuid(),
    locationId: z.uuid(),
    actorId: z.uuid(),
    requestId: z.uuid(),
    createdAt: z.iso.datetime(),
  })
  .strict();

/** Only request identity is persisted. Product text and food evidence stay out of storage. */
export type MenuCreateRecoveryMarker = z.infer<typeof markerSchema>;

const savedBookmarkSchema = markerSchema
  .extend({
    itemId: z.uuid(),
    recordedAt: z.iso.datetime(),
  })
  .strict();

/** A confirmed product stays reachable even if its first detail read fails. */
export type MenuCreateSavedBookmark = z.infer<typeof savedBookmarkSchema>;

export function menuCreateSavedBookmarkKey(scope: MenuCreateRecoveryScope): string {
  return menuCreateRecoveryKey(scope).replace("product-create-v1:", "product-created-v1:");
}

export function readMenuCreateSavedBookmark(
  storage: RecoveryStorage,
  scope: MenuCreateRecoveryScope,
): MenuCreateSavedBookmark | null {
  const raw = storage.getItem(menuCreateSavedBookmarkKey(scope));
  if (raw === null) return null;
  let parsed;
  try {
    parsed = savedBookmarkSchema.safeParse(JSON.parse(raw));
  } catch {
    throw new Error(
      "The saved product reference could not be read. Keep this tab open for review.",
    );
  }
  if (
    !parsed.success ||
    parsed.data.tenantId !== scope.tenantId ||
    parsed.data.locationId !== scope.locationId ||
    parsed.data.actorId !== scope.actorId
  )
    throw new Error("The saved product reference does not match this staff member and kitchen.");
  return parsed.data;
}

export function saveMenuCreateSavedBookmark(
  storage: RecoveryStorage,
  bookmark: MenuCreateSavedBookmark,
): void {
  if (!savedBookmarkSchema.safeParse(bookmark).success)
    throw new Error("The confirmed product reference could not be verified.");
  // One confirmed reference may replace another; unresolved requests use a separate key.
  storage.setItem(menuCreateSavedBookmarkKey(bookmark), JSON.stringify(bookmark));
  const saved = readMenuCreateSavedBookmark(storage, bookmark);
  if (
    !saved ||
    saved.itemId !== bookmark.itemId ||
    saved.requestId !== bookmark.requestId ||
    saved.createdAt !== bookmark.createdAt ||
    saved.recordedAt !== bookmark.recordedAt
  )
    throw new Error(
      "The confirmed product reference could not be retained. Keep its original request.",
    );
}

export function menuCreateRecoveryKey(scope: MenuCreateRecoveryScope): string {
  if (
    ![scope.tenantId, scope.locationId, scope.actorId].every((id) => z.uuid().safeParse(id).success)
  )
    throw new Error("The product creation recovery scope could not be verified.");
  return `mealdeck-product-create-v1:${scope.tenantId}:${scope.locationId}:${scope.actorId}`;
}

export function readMenuCreateRecovery(
  storage: RecoveryStorage,
  scope: MenuCreateRecoveryScope,
): MenuCreateRecoveryMarker | null {
  const raw = storage.getItem(menuCreateRecoveryKey(scope));
  if (raw === null) return null;
  let parsed;
  try {
    parsed = markerSchema.safeParse(JSON.parse(raw));
  } catch {
    throw new Error(
      "The saved product request needs review. Keep this tab open and ask an administrator to check it.",
    );
  }
  if (
    !parsed.success ||
    parsed.data.tenantId !== scope.tenantId ||
    parsed.data.locationId !== scope.locationId ||
    parsed.data.actorId !== scope.actorId
  )
    throw new Error(
      "The saved product request does not match this staff member and kitchen. No new product was sent.",
    );
  return parsed.data;
}

export function saveMenuCreateRecovery(
  storage: RecoveryStorage,
  marker: MenuCreateRecoveryMarker,
): void {
  if (!markerSchema.safeParse(marker).success)
    throw new Error("The product request identity could not be verified. No new product was sent.");
  const prior = readMenuCreateRecovery(storage, marker);
  if (prior && (prior.requestId !== marker.requestId || prior.createdAt !== marker.createdAt))
    throw new Error("Check the saved product request before creating another product.");
  storage.setItem(menuCreateRecoveryKey(marker), JSON.stringify(marker));
  const saved = readMenuCreateRecovery(storage, marker);
  if (!saved || saved.requestId !== marker.requestId || saved.createdAt !== marker.createdAt)
    throw new Error("Product recovery could not be saved on this device. No new product was sent.");
}

export function clearMenuCreateRecovery(
  storage: RecoveryStorage,
  marker: MenuCreateRecoveryMarker,
): void {
  const saved = readMenuCreateRecovery(storage, marker);
  if (!saved) return;
  if (saved.requestId !== marker.requestId || saved.createdAt !== marker.createdAt)
    throw new Error("A different product request is still awaiting confirmation.");
  storage.removeItem(menuCreateRecoveryKey(marker));
  if (readMenuCreateRecovery(storage, marker))
    throw new Error(
      "The confirmed product request remains on this device. Check it before creating another product.",
    );
}
