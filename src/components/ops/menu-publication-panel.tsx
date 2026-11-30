import { useEffect, useId, useRef, useState } from "react";
import { launchMenuBrands } from "@/lib/launch-menu-catalogue";
import { foodAllergenLabels } from "@/lib/mealdeck-food-information";
import { OpsRequestError } from "@/lib/mealdeck-ops-browser";
import { penceToPounds } from "@/lib/mealdeck-ops-math";
import {
  closeMenuPublicationAttempt,
  prepareMenuPublication,
  readMenuPublicationContext,
  readMenuPublicationHistory,
  retryMenuPublication,
  type MenuPublicationContext,
  type MenuPublicationHistory,
  type MenuPublicationPreview,
  type MenuPublicationReceipt,
} from "@/lib/mealdeck-menu-publication";
import {
  clearMenuPublicationRecovery,
  readMenuPublicationReceipt,
  readMenuPublicationRecovery,
  saveMenuPublicationRecovery,
  type MenuPublicationRecoveryMarker,
} from "@/lib/mealdeck-menu-publication-recovery";

type Props = {
  tenantId: string;
  locationId: string;
  staffUserId: string;
  itemId: string;
  canPublish: boolean;
  disabled: boolean;
  sourceVersion: string;
  refreshVersion: string | number;
  onContext: (context: MenuPublicationContext) => void;
  onVerifiedChange: (verified: boolean) => void;
  onSaved: (receipt: MenuPublicationReceipt) => void;
  onOpenPending: (itemId: string) => Promise<void>;
  onDirtyChange: (dirty: boolean) => void;
  onBusyChange: (busy: boolean) => void;
};
const blockerLabels: Record<string, string> = {
  source_catalogue:
    "This product has an existing catalogue identity. This workflow cannot convert it to a standalone publication.",
  unsupported_identity:
    "This product has an unsupported catalogue identity. Ask a menu administrator to review it.",
  identity_not_prepared: "Prepare this internal product for standalone publication first.",
  unsupported_section: "Choose a product in an approved brand and category.",
  structural_change:
    "The product's brand or category has changed since publication. Its catalogue mapping needs review.",
  modifier_links:
    "This product has modifier, variant or replacement links. Standalone publication cannot omit those choices.",
  inactive_product: "Activate and save this product after its kitchen preparation is assigned.",
  inactive_brand: "This product's brand is inactive.",
  inactive_category: "This product's category is hidden.",
  hidden: "This product is out of stock in this kitchen's menu settings.",
  no_active_route: "Assign an active preparation station in this kitchen.",
  food_unreviewed: "Complete and publish a human review of the base-dish food information.",
  food_stale:
    "The food sources have changed. Review and publish the current food information again.",
  publication_limit:
    "The current limit of 100 published standalone products has been reached. Withdraw an unused product first.",
};
const failure = (reason: unknown) =>
  reason instanceof Error ? reason.message : "The saved publication could not be checked.";
const timeLabel = (value: string) =>
  new Date(value).toLocaleString("en-GB", { timeZone: "Europe/London" });

export function MenuPublicationPreviewCard({ preview }: { preview: MenuPublicationPreview }) {
  const food = preview.foodInformation;
  return (
    <article
      className="rounded-xl border md-ops-border md-ops-paper p-4 space-y-3"
      aria-label="Customer product preview"
    >
      <p className="text-sm md-ops-muted">
        {launchMenuBrands.find((brand) => brand.id === preview.publication.brandId)?.name ??
          preview.publication.brandId}{" "}
        · {preview.categoryName}
      </p>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h4 className="font-black text-xl break-words">{preview.name}</h4>
        <strong>{penceToPounds(preview.pricePence)}</strong>
      </div>
      {preview.description && (
        <p className="whitespace-pre-wrap break-words">{preview.description}</p>
      )}
      <p className="text-sm md-ops-muted">
        Standalone product · no included meals, optional choices or replacements.
      </p>
      {food.status === "reviewed" && (
        <dl className="space-y-2 text-sm">
          <div>
            <dt className="font-bold">Serving</dt>
            <dd className="break-words">{food.serving || "No serving description supplied"}</dd>
          </div>
          <div>
            <dt className="font-bold">Ingredients</dt>
            <dd className="whitespace-pre-wrap break-words">{food.ingredients}</dd>
          </div>
          <div>
            <dt className="font-bold">Contains</dt>
            <dd>
              {food.contains.length
                ? foodAllergenLabels(food.contains)
                : "None declared in this reviewed base dish"}
            </dd>
          </div>
          <div>
            <dt className="font-bold">May contain</dt>
            <dd>
              {food.mayContain.length
                ? foodAllergenLabels(food.mayContain)
                : "None declared in this reviewed base dish"}
            </dd>
          </div>
          <div>
            <dt className="font-bold">Cross-contact information</dt>
            <dd className="whitespace-pre-wrap break-words">{food.crossContact}</dd>
          </div>
        </dl>
      )}
    </article>
  );
}

/** Publication is a separate reviewed action from product activity, stock and food approval. */
export function MenuPublicationPanel(props: Props) {
  const {
    tenantId,
    locationId,
    staffUserId,
    itemId,
    canPublish,
    disabled,
    sourceVersion,
    refreshVersion,
    onDirtyChange,
    onBusyChange,
  } = props;
  const id = useId();
  const [context, setContext] = useState<MenuPublicationContext | null>(null);
  const [prepared, setPrepared] = useState<{
    context: MenuPublicationContext;
    action: "publish" | "withdraw";
  } | null>(null);
  const [marker, setMarker] = useState<MenuPublicationRecoveryMarker | null>(null);
  const [receipt, setReceipt] = useState<MenuPublicationReceipt | null>(null);
  const [history, setHistory] = useState<MenuPublicationHistory | null>(null);
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [mustReload, setMustReload] = useState(false);
  const [storageBlocked, setStorageBlocked] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const generation = useRef(0);
  const lock = useRef(false);
  const refreshQueued = useRef(false);
  const readRetryRequired = useRef(false);
  const callbacks = useRef(props);
  callbacks.current = props;
  const externalVersion = JSON.stringify([sourceVersion, refreshVersion]);
  const lastExternalVersion = useRef(externalVersion);
  const scope = { tenantId, locationId };
  const recoveryScope = { ...scope, actorId: staffUserId };
  const changed = !!prepared && !!context && prepared.context.basis !== context.basis;
  const protectedDraft = !!prepared || !!marker || pending === "write" || storageBlocked;

  useEffect(() => {
    onDirtyChange(protectedDraft);
  }, [onDirtyChange, protectedDraft]);
  useEffect(() => {
    onBusyChange(!!pending);
  }, [onBusyChange, pending]);
  useEffect(
    () => () => {
      generation.current++;
      callbacks.current.onDirtyChange(false);
      callbacks.current.onBusyChange(false);
    },
    [],
  );
  useEffect(() => {
    try {
      setMarker(readMenuPublicationRecovery(sessionStorage, recoveryScope));
    } catch (reason) {
      setStorageBlocked(true);
      setError(failure(reason));
    }
    void loadCurrent(false);
    // The parent keys the editor by staff/kitchen/product.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (externalVersion === lastExternalVersion.current) return;
    lastExternalVersion.current = externalVersion;
    refreshQueued.current = true;
    if (marker || lock.current || readRetryRequired.current) return;
    refreshQueued.current = false;
    void loadCurrent(false);
    // Changes while a request is active are consumed once it finishes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalVersion]);
  useEffect(() => {
    if (pending || marker || lock.current || !refreshQueued.current || readRetryRequired.current)
      return;
    refreshQueued.current = false;
    void loadCurrent(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending, marker]);

  function acceptContext(next: MenuPublicationContext) {
    setContext(next);
    setMustReload(false);
    callbacks.current.onVerifiedChange(true);
    callbacks.current.onContext(next);
  }

  async function loadCurrent(explicit = true): Promise<MenuPublicationContext | null> {
    if (lock.current) {
      refreshQueued.current = true;
      return null;
    }
    lock.current = true;
    const cycle = generation.current;
    setPending("read");
    callbacks.current.onVerifiedChange(false);
    if (explicit) {
      setError("");
      readRetryRequired.current = false;
    }
    try {
      const next = await readMenuPublicationContext(scope, itemId);
      if (cycle !== generation.current) return null;
      acceptContext(next);
      return next;
    } catch (reason) {
      if (cycle === generation.current) {
        setMustReload(true);
        setError(`Publication details could not be checked. ${failure(reason)}`);
      }
      return null;
    } finally {
      if (cycle === generation.current) {
        lock.current = false;
        setPending("");
      }
    }
  }

  async function prepare(action: "publish" | "withdraw") {
    if (disabled || !canPublish || marker || storageBlocked || lock.current) return;
    setError("");
    setNotice("");
    const next = await loadCurrent();
    if (!next) return;
    if (
      next.classification === "legacy" ||
      (action === "publish" && (!next.preview || next.blockers.length)) ||
      (action === "withdraw" && !next.publication.member)
    ) {
      setError(
        "This action is not available for the current product. Review the saved status and requirements below.",
      );
      return;
    }
    setPrepared({ context: next, action });
  }

  async function prepareIdentity() {
    if (!context || disabled || !canPublish || lock.current || marker) return;
    lock.current = true;
    const cycle = generation.current;
    setPending("identity");
    setError("");
    try {
      const next = await prepareMenuPublication(scope, context);
      if (cycle !== generation.current) return;
      acceptContext(next);
      setNotice(
        "This internal product is prepared for standalone publication. It is still unpublished; complete its requirements and review the preview.",
      );
    } catch (reason) {
      if (cycle === generation.current) {
        setMustReload(true);
        setError(
          `Preparation was not confirmed. Reload current publication details before trying again. ${failure(reason)}`,
        );
      }
    } finally {
      if (cycle === generation.current) {
        lock.current = false;
        setPending("");
      }
    }
  }

  async function finish(saved: MenuPublicationReceipt, original: MenuPublicationRecoveryMarker) {
    const cycle = generation.current;
    setReceipt(saved);
    setNotice(
      `${saved.action === "publish" ? "Publication" : "Withdrawal"} confirmed at revision ${saved.revision}. This is the saved action; current availability is checked separately.`,
    );
    setPrepared(null);
    clearMenuPublicationRecovery(sessionStorage, original);
    setMarker(null);
    setStorageBlocked(false);
    callbacks.current.onSaved(saved);
    try {
      const current = await readMenuPublicationContext(scope, itemId);
      if (cycle !== generation.current) return;
      acceptContext(current);
      setHistory(null);
    } catch (reason) {
      if (cycle !== generation.current) return;
      readRetryRequired.current = true;
      setMustReload(true);
      setError(
        `The ${saved.action === "publish" ? "publication" : "withdrawal"} is confirmed, but current product availability could not be loaded. Reload publication details before another action. ${failure(reason)}`,
      );
    }
  }

  async function send(original: MenuPublicationRecoveryMarker, first = false) {
    if (lock.current || disabled || !canPublish || original.itemId !== itemId) return;
    lock.current = true;
    const cycle = generation.current;
    let confirmed = false;
    setPending("write");
    setError("");
    try {
      const saved = await retryMenuPublication(
        scope,
        { itemId, basis: original.expectedBasis, revision: original.expectedRevision },
        original.action,
      );
      if (cycle !== generation.current) return;
      confirmed = true;
      await finish(saved, original);
    } catch (reason) {
      if (cycle !== generation.current) return;
      const refused =
        first &&
        reason instanceof OpsRequestError &&
        ["conflict", "invalid_transition", "unconfigured", "forbidden", "unauthenticated"].includes(
          reason.code,
        );
      if (refused) {
        try {
          clearMenuPublicationRecovery(sessionStorage, original);
          setMarker(null);
        } catch (storageError) {
          setStorageBlocked(true);
          setError(failure(storageError));
          return;
        }
        setMustReload(true);
        setError(
          `The publication action was refused. Your preview is retained; reload current details before reviewing it again. ${failure(reason)}`,
        );
      } else
        setError(
          confirmed
            ? `The publication result is confirmed, but its local recovery could not finish. Check the same saved action again. ${failure(reason)}`
            : `The publication result is unconfirmed. The original action is retained. Check its saved history or explicitly retry that same action. ${failure(reason)}`,
        );
    } finally {
      if (cycle === generation.current) {
        lock.current = false;
        setPending("");
      }
    }
  }

  function confirm() {
    if (!prepared || changed || mustReload || disabled || marker || !canPublish || lock.current)
      return;
    const original: MenuPublicationRecoveryMarker = {
      version: 1,
      ...recoveryScope,
      itemId,
      action: prepared.action,
      expectedBasis: prepared.context.basis,
      expectedRevision: prepared.context.publication.revision,
      createdAt: new Date().toISOString(),
    };
    try {
      saveMenuPublicationRecovery(sessionStorage, original);
      setMarker(original);
      void send(original, true);
    } catch (reason) {
      setError(`No publication action was sent. ${failure(reason)}`);
    }
  }

  async function checkSaved() {
    if (!marker || marker.itemId !== itemId || lock.current) return;
    lock.current = true;
    const cycle = generation.current;
    setPending("check");
    setError("");
    try {
      const saved = await readMenuPublicationReceipt(marker, (beforeRevision) =>
        readMenuPublicationHistory(scope, itemId, { beforeRevision, limit: 50 }),
      );
      if (cycle !== generation.current) return;
      if (saved) {
        await finish(saved, marker);
        return;
      }
      const current = await readMenuPublicationContext(scope, itemId);
      if (cycle !== generation.current) return;
      acceptContext(current);
      if (current.publication.revision > marker.expectedRevision) {
        clearMenuPublicationRecovery(sessionStorage, marker);
        setMarker(null);
        setPrepared(null);
        setNotice(
          "A different publication change is recorded after the reviewed revision. The original action can no longer change this product. Current status is loaded; inspect history before making another change.",
        );
      } else
        setNotice(
          "No matching saved publication action was found yet. The original request remains retained. Checking did not repeat it; you can explicitly retry the same action.",
        );
    } catch (reason) {
      if (cycle === generation.current)
        setError(
          `The original publication request is still awaiting confirmation. ${failure(reason)}`,
        );
    } finally {
      if (cycle === generation.current) {
        lock.current = false;
        setPending("");
      }
    }
  }

  async function closeUnused() {
    if (!marker || marker.itemId !== itemId || lock.current || disabled || !canPublish) return;
    lock.current = true;
    const cycle = generation.current;
    setPending("close");
    setError("");
    let confirmed: "recorded" | "closed" | null = null;
    try {
      const result = await closeMenuPublicationAttempt(
        scope,
        {
          itemId,
          basis: marker.expectedBasis,
          revision: marker.expectedRevision,
        },
        marker.action,
      );
      if (cycle !== generation.current) return;
      if (result.actorId !== marker.actorId)
        throw new Error("The publication closure belongs to another staff request.");
      if (result.status === "recorded" && result.receipt) {
        confirmed = "recorded";
        await finish(result.receipt, marker);
        return;
      }
      confirmed = "closed";
      clearMenuPublicationRecovery(sessionStorage, marker);
      setMarker(null);
      setPrepared(null);
      setStorageBlocked(false);
      setNotice(
        "The unused publication request is closed. A delayed copy cannot change this product. Catalogue membership was not changed by closing it; review a fresh preview before another action.",
      );
      try {
        const next = await readMenuPublicationContext(scope, itemId);
        if (cycle !== generation.current) return;
        acceptContext(next);
      } catch (reason) {
        if (cycle !== generation.current) return;
        readRetryRequired.current = true;
        setMustReload(true);
        setError(
          `The request is closed, but current product details could not be loaded. Reload publication details before another action. ${failure(reason)}`,
        );
      }
    } catch (reason) {
      if (cycle === generation.current)
        setError(
          `${confirmed === "recorded" ? "The saved publication action is confirmed, but local recovery could not finish. Check the same saved action again." : confirmed === "closed" ? "The unused request is closed, but local recovery could not finish. Check or close this same request again." : "The closure result is unconfirmed. The original request is retained; check it or repeat this closure before another publication."} ${failure(reason)}`,
        );
    } finally {
      if (cycle === generation.current) {
        lock.current = false;
        setPending("");
      }
    }
  }

  async function loadHistory(older = false) {
    if (lock.current) return;
    lock.current = true;
    const cycle = generation.current;
    setPending("history");
    setHistoryError("");
    try {
      const page = await readMenuPublicationHistory(scope, itemId, {
        beforeRevision: older ? (history?.nextBeforeRevision ?? null) : null,
        limit: 20,
      });
      if (cycle !== generation.current) return;
      if (older && history) {
        if (
          page.entries.some((row) =>
            history.entries.some((prior) => prior.revision === row.revision),
          )
        )
          throw new Error("History changed while paging. Reload its first page.");
        setHistory({ ...page, entries: [...history.entries, ...page.entries] });
      } else setHistory(page);
    } catch (reason) {
      if (cycle === generation.current) setHistoryError(failure(reason));
    } finally {
      if (cycle === generation.current) {
        lock.current = false;
        setPending("");
      }
    }
  }

  const legacy = context?.classification === "legacy";
  return (
    <section
      className="mt-5 rounded-xl border md-ops-border p-4 space-y-4"
      aria-labelledby={id + "-heading"}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h3 id={id + "-heading"} className="font-black text-lg">
          Customer catalogue publication
        </h3>
        <button
          type="button"
          className="md-ops-button md-ops-secondary"
          disabled={!!pending || disabled}
          onClick={() => void loadCurrent()}
        >
          Reload publication details
        </button>
      </div>
      <p className="text-sm md-ops-muted">
        Catalogue membership, kitchen availability and reviewed food information are separate.
        Kitchen opening and checkout checks still apply to every new order.
      </p>
      {pending && (
        <p role="status">
          {pending === "write"
            ? "Recording the reviewed publication action…"
            : "Checking publication records…"}
        </p>
      )}
      {notice && (
        <p className="md-menu-review" role="status">
          {notice}
        </p>
      )}
      {receipt && (
        <p className="text-sm">
          Saved {receipt.action === "publish" ? "publication" : "withdrawal"} revision{" "}
          {receipt.revision} ·{" "}
          <time dateTime={receipt.recordedAt}>{timeLabel(receipt.recordedAt)}</time> UK time.
        </p>
      )}
      {error && (
        <p className="md-menu-error" role="alert">
          {error}
        </p>
      )}
      {marker && (
        <div className="md-menu-review space-y-3" role="status">
          <h4 className="font-bold">Publication action awaiting confirmation</h4>
          <p>
            The original {marker.action === "publish" ? "publish" : "withdrawal"} request is
            retained. No refresh repeats it automatically.
          </p>
          {marker.itemId === itemId ? (
            <div className="md-menu-button-row">
              <button
                type="button"
                className="md-ops-button md-ops-secondary"
                disabled={!!pending || disabled}
                onClick={() => void checkSaved()}
              >
                Check saved publication
              </button>
              {canPublish && (
                <>
                  <button
                    type="button"
                    className="md-ops-button md-ops-primary"
                    disabled={!!pending || disabled}
                    onClick={() => void send(marker)}
                  >
                    Retry same publication action
                  </button>
                  <button
                    type="button"
                    className="md-ops-button md-ops-secondary"
                    disabled={!!pending || disabled}
                    onClick={() => void closeUnused()}
                  >
                    Close unused publication action
                  </button>
                </>
              )}
            </div>
          ) : (
            <button
              type="button"
              className="md-ops-button md-ops-secondary"
              disabled={!!pending || disabled}
              onClick={() => void callbacks.current.onOpenPending(marker.itemId)}
            >
              Open product awaiting confirmation
            </button>
          )}
        </div>
      )}
      {context && (
        <>
          {mustReload && (
            <p className="md-menu-review">
              These are the last verified details. Reload before preparing another publication
              action.
            </p>
          )}
          <dl className="grid gap-3 sm:grid-cols-2 text-sm">
            <div>
              <dt className="font-bold">Catalogue membership</dt>
              <dd>
                {legacy
                  ? "Existing catalogue identity"
                  : context.publication.member
                    ? `Published · revision ${context.publication.revision}`
                    : context.publication.revision
                      ? `Withdrawn · revision ${context.publication.revision}`
                      : "Internal draft · not published"}
              </dd>
            </div>
            <div>
              <dt className="font-bold">Kitchen menu setting</dt>
              <dd>
                {context.item.active ? "Active product" : "Inactive product"} ·{" "}
                {context.item.visible ? "In stock setting" : "Out of stock setting"}
              </dd>
            </div>
            <div>
              <dt className="font-bold">Kitchen preparation</dt>
              <dd>
                {context.stations
                  .filter((station) => station.routed && station.active)
                  .map((station) => station.name)
                  .join(", ") || "No active route in this kitchen"}
              </dd>
            </div>
            <div>
              <dt className="font-bold">Base-dish food review</dt>
              <dd>
                {context.food.status === "reviewed"
                  ? `Reviewed · revision ${context.food.revision}`
                  : context.food.status === "needs_review"
                    ? "Source changed · needs review"
                    : "No current reviewed declaration"}
              </dd>
            </div>
            <div>
              <dt className="font-bold">Saved base price</dt>
              <dd>{penceToPounds(context.item.price_pence)}</dd>
            </div>
            <div>
              <dt className="font-bold">Effective kitchen price</dt>
              <dd>{penceToPounds(context.item.location_price_pence)}</dd>
            </div>
          </dl>
          {legacy ? (
            <p className="md-menu-review">
              This product keeps its existing catalogue, choice and checkout rules. This workflow
              cannot convert it or establish that it is currently listed on the storefront.
            </p>
          ) : (
            <>
              <p className="text-sm font-semibold">
                {context.publication.eligible
                  ? "Included in the customer catalogue for this kitchen."
                  : context.publication.member
                    ? "Publication retained; currently unavailable for new orders."
                    : "This product is not currently in the customer catalogue."}
              </p>
              {context.blockers.length > 0 && (
                <div className="md-menu-review">
                  <h4 className="font-bold mb-2">Before this product can be offered</h4>
                  <ul className="list-disc pl-5 space-y-2">
                    {context.blockers.map((blocker) => (
                      <li key={blocker}>
                        {blockerLabels[blocker] ?? "The product needs an administrator review."}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {canPublish &&
                context.blockers.some((blocker) => blocker === "identity_not_prepared") && (
                  <button
                    type="button"
                    className="md-ops-button md-ops-secondary"
                    disabled={disabled || !!pending || !!marker || mustReload || !!prepared}
                    onClick={() => void prepareIdentity()}
                  >
                    Prepare standalone publication
                  </button>
                )}
              {!prepared && !marker && canPublish && (
                <div className="md-menu-button-row">
                  {!context.publication.member && (
                    <button
                      type="button"
                      className="md-ops-button md-ops-primary"
                      disabled={
                        disabled ||
                        !!pending ||
                        mustReload ||
                        storageBlocked ||
                        !context.preview ||
                        context.blockers.length > 0
                      }
                      onClick={() => void prepare("publish")}
                    >
                      Preview publication
                    </button>
                  )}
                  {context.publication.member && (
                    <button
                      type="button"
                      className="md-ops-button md-ops-secondary"
                      disabled={disabled || !!pending || mustReload || storageBlocked}
                      onClick={() => void prepare("withdraw")}
                    >
                      Review withdrawal
                    </button>
                  )}
                </div>
              )}
              {!canPublish && (
                <p className="text-sm md-ops-muted">
                  Your role can inspect publication records. A business-wide menu editor must
                  confirm a publication or withdrawal.
                </p>
              )}
              <p className="text-xs md-ops-muted">
                {context.activePublicationCount} of {context.publicationLimit} standalone
                publication places in use.
              </p>
            </>
          )}
          {prepared && (
            <div className="md-menu-review space-y-4" aria-label="Review publication action">
              <h4 className="font-black">
                {prepared.action === "publish"
                  ? "Review this customer product"
                  : "Withdraw this product from the customer catalogue?"}
              </h4>
              {prepared.action === "publish" && prepared.context.preview && (
                <MenuPublicationPreviewCard preview={prepared.context.preview} />
              )}
              {prepared.action === "withdraw" && (
                <p>
                  New selections and fresh quotes will stop offering{" "}
                  {prepared.context.item.item_name}. Existing saved baskets can remove it; purchased
                  orders and prepared payments retain their saved contents.
                </p>
              )}
              <p className="text-sm">
                This action uses the reviewed product, effective price, kitchen route and
                food-review state shown here.
              </p>
              {changed && (
                <p role="alert" className="md-menu-error">
                  The product changed after this preview. Discard the preview and review current
                  details before confirming.
                </p>
              )}
              <div className="md-menu-button-row">
                <button
                  type="button"
                  className="md-ops-button md-ops-secondary"
                  disabled={!!pending || !!marker}
                  onClick={() => setPrepared(null)}
                >
                  Discard publication preview
                </button>
                <button
                  type="button"
                  className="md-ops-button md-ops-primary"
                  disabled={
                    !canPublish || disabled || !!pending || !!marker || changed || mustReload
                  }
                  onClick={confirm}
                >
                  {prepared.action === "publish" ? "Publish this product" : "Confirm withdrawal"}
                </button>
              </div>
            </div>
          )}
          {!legacy && (
            <div className="space-y-3 border-t md-ops-border pt-4">
              <button
                type="button"
                className="md-ops-button md-ops-secondary"
                disabled={!!pending || disabled}
                onClick={() => void loadHistory()}
              >
                {history ? "Reload publication history" : "Load publication history"}
              </button>
              {historyError && (
                <p role="alert" className="md-menu-error">
                  {historyError}
                </p>
              )}
              {history && (
                <>
                  <p className="text-sm md-ops-muted">
                    {history.historyCount} retained publication actions. History shows the saved
                    action; ordinary price or name edits and current availability are checked
                    separately.
                  </p>
                  {history.entries.map((entry) => (
                    <details key={entry.revision} className="rounded-xl border md-ops-border p-3">
                      <summary className="cursor-pointer min-h-11 font-semibold">
                        Revision {entry.revision} ·{" "}
                        {entry.action === "publish" ? "Published" : "Withdrawn"} ·{" "}
                        <time dateTime={entry.recordedAt}>{timeLabel(entry.recordedAt)}</time> UK
                        time
                      </summary>
                      <div className="mt-3 space-y-3">
                        <p className="text-sm md-ops-muted">
                          Saved publication evidence. Viewing it does not restore a product or renew
                          a food approval.
                        </p>
                        {entry.preview ? (
                          <MenuPublicationPreviewCard preview={entry.preview} />
                        ) : (
                          <p>No customer preview was saved for this withdrawal.</p>
                        )}
                      </div>
                    </details>
                  ))}
                  {history.historyTruncated && (
                    <button
                      type="button"
                      className="md-ops-button md-ops-secondary"
                      disabled={!!pending || disabled}
                      onClick={() => void loadHistory(true)}
                    >
                      Load older publication actions
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
