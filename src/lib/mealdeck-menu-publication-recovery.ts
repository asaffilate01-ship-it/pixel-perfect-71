import { z } from "zod";
import type { MenuPublicationHistory, MenuPublicationReceipt } from "./mealdeck-menu-publication";
import type { MenuCreateRecoveryScope } from "./mealdeck-menu-create-recovery";

type RecoveryStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const markerSchema = z.strictObject({
  version: z.literal(1),
  tenantId: z.uuid(),
  locationId: z.uuid(),
  actorId: z.uuid(),
  itemId: z.uuid(),
  action: z.enum(["publish", "withdraw"]),
  expectedBasis: z.string().regex(/^[0-9a-f]{32}$/),
  expectedRevision: z
    .number()
    .int()
    .min(0)
    .max(Number.MAX_SAFE_INTEGER - 2),
  createdAt: z.iso.datetime(),
});
export type MenuPublicationRecoveryMarker = z.infer<typeof markerSchema>;

export function menuPublicationRecoveryKey(scope: MenuCreateRecoveryScope) {
  for (const id of [scope.tenantId, scope.locationId, scope.actorId])
    if (!z.uuid().safeParse(id).success)
      throw new Error("The publication recovery scope is invalid.");
  return `mealdeck-publication-v1:${scope.tenantId}:${scope.locationId}:${scope.actorId}`;
}
export function readMenuPublicationRecovery(
  storage: RecoveryStorage,
  scope: MenuCreateRecoveryScope,
): MenuPublicationRecoveryMarker | null {
  const raw = storage.getItem(menuPublicationRecoveryKey(scope));
  if (raw === null) return null;
  let parsed;
  try {
    parsed = markerSchema.safeParse(JSON.parse(raw));
  } catch {
    throw new Error(
      "The saved publication request needs review. Keep this tab open and ask your administrator to check it.",
    );
  }
  if (
    !parsed.success ||
    parsed.data.tenantId !== scope.tenantId ||
    parsed.data.locationId !== scope.locationId ||
    parsed.data.actorId !== scope.actorId
  )
    throw new Error("The saved publication request does not match this staff member and kitchen.");
  return parsed.data;
}
function same(a: MenuPublicationRecoveryMarker, b: MenuPublicationRecoveryMarker) {
  return (
    a.itemId === b.itemId &&
    a.action === b.action &&
    a.expectedBasis === b.expectedBasis &&
    a.expectedRevision === b.expectedRevision &&
    a.createdAt === b.createdAt
  );
}
export function saveMenuPublicationRecovery(
  storage: RecoveryStorage,
  marker: MenuPublicationRecoveryMarker,
) {
  markerSchema.parse(marker);
  const prior = readMenuPublicationRecovery(storage, marker);
  if (prior && !same(prior, marker))
    throw new Error("Check the retained publication request before starting another.");
  storage.setItem(menuPublicationRecoveryKey(marker), JSON.stringify(marker));
  const saved = readMenuPublicationRecovery(storage, marker);
  if (!saved || !same(saved, marker))
    throw new Error("Publication recovery could not be saved on this device. No change was sent.");
}
export function clearMenuPublicationRecovery(
  storage: RecoveryStorage,
  marker: MenuPublicationRecoveryMarker,
) {
  const saved = readMenuPublicationRecovery(storage, marker);
  if (!saved) return;
  if (!same(saved, marker))
    throw new Error("A different publication request is still awaiting confirmation.");
  storage.removeItem(menuPublicationRecoveryKey(marker));
  if (readMenuPublicationRecovery(storage, marker))
    throw new Error(
      "The confirmed publication remains in device recovery. Check it before another action.",
    );
}

/** A later current state is not proof of this actor's original action. */
export function findMenuPublicationReceipt(
  marker: MenuPublicationRecoveryMarker,
  history: MenuPublicationHistory,
): MenuPublicationReceipt | null {
  if (
    history.tenantId !== marker.tenantId ||
    history.locationId !== marker.locationId ||
    history.itemId !== marker.itemId
  )
    throw new Error("The publication history belongs to another product or kitchen.");
  const entry = history.entries.find((row) => row.revision === marker.expectedRevision + 1);
  if (
    !entry ||
    entry.actorId !== marker.actorId ||
    entry.action !== marker.action ||
    entry.expectedBasis !== marker.expectedBasis
  )
    return null;
  return {
    version: 1,
    tenantId: marker.tenantId,
    locationId: marker.locationId,
    itemId: marker.itemId,
    action: entry.action,
    revision: entry.revision,
    sku: entry.sku,
    expectedBasis: entry.expectedBasis,
    recordedAt: entry.recordedAt,
  };
}

/** Follow real immutable-history cursors; a guessed revision is not a valid cursor. */
export async function readMenuPublicationReceipt(
  marker: MenuPublicationRecoveryMarker,
  readPage: (beforeRevision: number | null) => Promise<MenuPublicationHistory>,
): Promise<MenuPublicationReceipt | null> {
  let before: number | null = null;
  for (let pageIndex = 0; pageIndex < 10; pageIndex++) {
    const page = await readPage(before);
    const saved = findMenuPublicationReceipt(marker, page);
    if (saved) return saved;
    if (
      !page.historyTruncated ||
      !page.entries.length ||
      page.entries.at(-1)!.revision <= marker.expectedRevision + 1
    )
      return null;
    const next = page.nextBeforeRevision;
    if (next === null || (before !== null && next >= before))
      throw new Error("The saved publication history cursor could not be verified.");
    before = next;
  }
  throw new Error(
    "This request is older than the history checked. Use Retry same publication action to recover its exact receipt.",
  );
}
