import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  FOOD_ALLERGENS,
  emptyFoodDocument,
  foodAllergenLabels,
  validateFoodInformationDraft,
  type FoodAllergen,
  type FoodInformationDocument,
  type OpsFoodInformation,
} from "@/lib/mealdeck-food-information";
import { saveFoodInformation } from "@/lib/mealdeck-ops-food-information";
import {
  readFoodReviewContext,
  readFoodReviewHistory,
  type FoodReviewChangeReason,
  type FoodReviewContext,
  type FoodReviewHistoryEntry,
  type FoodReviewHistoryPage,
  type FoodReviewSource,
} from "@/lib/mealdeck-food-review-history";
import "./food-review-centre.css";

type Props = {
  tenantId: string;
  locationId: string;
  itemId: string;
  canEdit: boolean;
  disabled: boolean;
  sourceVersion?: string;
  refreshVersion?: number | string;
  initiallyOpen?: boolean;
  onSaved?: (record: OpsFoodInformation) => void;
  onBusyChange: (busy: boolean) => void;
  onDirtyChange: (dirty: boolean) => void;
};

export function FoodInformationPanel(props: Props) {
  const {
    tenantId,
    locationId,
    itemId,
    canEdit,
    disabled,
    sourceVersion,
    refreshVersion,
    initiallyOpen = false,
    onSaved,
    onBusyChange,
    onDirtyChange,
  } = props;
  const id = useId();
  const [open, setOpen] = useState(initiallyOpen);
  const [saved, setSaved] = useState<OpsFoodInformation | null>(null);
  const [context, setContext] = useState<FoodReviewContext | null>(null);
  const [draftSource, setDraftSource] = useState<FoodReviewSource | null>(null);
  const [draft, setDraft] = useState<FoodInformationDocument>(emptyFoodDocument);
  const [attested, setAttested] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [mustReload, setMustReload] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [saving, setSaving] = useState(false);
  const [history, setHistory] = useState<FoodReviewHistoryPage | null>(null);
  const [historyError, setHistoryError] = useState("");
  const [historyBusy, setHistoryBusy] = useState(false);
  const generation = useRef(0);
  const lock = useRef(false);
  const externalVersion = JSON.stringify([sourceVersion ?? null, refreshVersion ?? null]);
  const lastSourceVersion = useRef(externalVersion);
  const lastRefreshVersion = useRef(refreshVersion);
  const pendingSourceRefresh = useRef(false);
  const readRetryRequired = useRef(false);
  const dirty = !!saved && JSON.stringify(draft) !== JSON.stringify(saved.document);
  const protectedDraft = dirty || uncertain || saving;
  const callbacks = useRef({ onDirtyChange, onBusyChange, onSaved });
  callbacks.current = { onDirtyChange, onBusyChange, onSaved };
  const scope = { tenantId, locationId, itemId };

  useEffect(() => {
    onDirtyChange(protectedDraft);
  }, [protectedDraft, onDirtyChange]);
  useEffect(() => {
    onBusyChange(busy);
  }, [busy, onBusyChange]);
  useEffect(
    () => () => {
      generation.current++;
      lock.current = false;
      callbacks.current.onDirtyChange(false);
      callbacks.current.onBusyChange(false);
    },
    [],
  );
  useEffect(() => {
    if (!protectedDraft) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [protectedDraft]);

  const load = useCallback(
    async (preserveDraft: boolean) => {
      if (lock.current) return;
      lock.current = true;
      pendingSourceRefresh.current = false;
      readRetryRequired.current = false;
      setBusy(true);
      setError("");
      setNotice("");
      const current = generation.current;
      try {
        const latest = await readFoodReviewContext({ tenantId, locationId, itemId });
        if (current !== generation.current) return;
        setSaved(latest.record);
        setContext(latest);
        setHistory(null);
        setHistoryError("");
        if (!preserveDraft || !saved) {
          setDraft(latest.record.document);
          setDraftSource(latest.currentSource);
        }
        setAttested(false);
        setUncertain(false);
        setMustReload(pendingSourceRefresh.current);
        if (preserveDraft && saved)
          setNotice(
            "Latest saved record loaded. Your draft is retained; compare it before saving.",
          );
      } catch (reason) {
        if (current === generation.current) {
          setError(
            reason instanceof Error ? reason.message : "Food information could not be loaded.",
          );
          setMustReload(true);
          readRetryRequired.current = true;
        }
      } finally {
        if (current === generation.current) {
          lock.current = false;
          setBusy(false);
        }
      }
    },
    [tenantId, locationId, itemId, saved],
  );

  useEffect(() => {
    // An explicit queue/workspace refresh is also a deliberate read retry.
    // A changed row token after our own save must not retry a failed context
    // read automatically or erase its confirmed-save warning.
    if (lastRefreshVersion.current !== refreshVersion) {
      lastRefreshVersion.current = refreshVersion;
      readRetryRequired.current = false;
    }
    if (lastSourceVersion.current !== externalVersion) {
      lastSourceVersion.current = externalVersion;
      pendingSourceRefresh.current = true;
      setAttested(false);
      setMustReload(true);
    }
    // Changes while collapsed or while an existing request is finishing are
    // refreshed once the panel is open and idle. Consuming the pending flag
    // before loading prevents automatic retries after a failed refresh.
    if (
      open &&
      pendingSourceRefresh.current &&
      !busy &&
      !lock.current &&
      !uncertain &&
      !readRetryRequired.current
    ) {
      pendingSourceRefresh.current = false;
      void load(dirty);
    } else if (open && !saved && !mustReload && !busy && !lock.current) void load(false);
  }, [externalVersion, refreshVersion, open, busy, dirty, uncertain, saved, mustReload, load]);

  function toggleOpen() {
    const nextOpen = !open;
    setOpen(nextOpen);
    // The parent remounts this panel for each scope. Opening only fetches the
    // initial record; later renders/reopens must not replace an edited draft.
    if (nextOpen && !saved && !mustReload && !pendingSourceRefresh.current) void load(false);
  }

  function change<K extends keyof FoodInformationDocument>(
    key: K,
    value: FoodInformationDocument[K],
  ) {
    setDraft((previous) => ({ ...previous, [key]: value }));
    setAttested(false);
    setNotice("");
  }
  function toggle(group: "contains" | "mayContain", allergen: FoodAllergen) {
    const other = group === "contains" ? "mayContain" : "contains";
    setDraft((previous) => ({
      ...previous,
      [group]: previous[group].includes(allergen)
        ? previous[group].filter((entry) => entry !== allergen)
        : [...previous[group], allergen],
      [other]: previous[other].filter((entry) => entry !== allergen),
    }));
    setAttested(false);
    setNotice("");
  }
  async function save(reviewed: boolean) {
    if (!saved || !context || lock.current || !canEdit || disabled || mustReload || uncertain)
      return;
    const problem = validateFoodInformationDraft(draft, reviewed);
    if (problem) {
      setError(problem);
      return;
    }
    if (reviewed && !attested) {
      setError("Confirm your review before publishing.");
      return;
    }
    lock.current = true;
    setBusy(true);
    setSaving(true);
    setError("");
    setNotice("");
    const current = generation.current;
    let confirmed: OpsFoodInformation | null = null;
    try {
      const latest = await saveFoodInformation(scope, saved, draft, reviewed, attested);
      if (current !== generation.current) return;
      confirmed = latest;
      setSaved(latest);
      setDraft(latest.document);
      setAttested(false);
      setUncertain(false);
      setMustReload(true);
      setHistory(null);
      setHistoryError("");
      setNotice(
        reviewed
          ? "Reviewed base-dish information saved. It appears only while this product is in the published catalogue and its recipe is unchanged."
          : "Draft saved. Customers will see that food information needs confirmation.",
      );
      // A saved response is the receipt for our write. A second read supplies
      // current sources/history without turning a later read failure into an
      // unknown write or showing an older receipt as current approval.
      const fresh = await readFoodReviewContext(scope);
      if (current !== generation.current) return;
      if (fresh.record.revision < latest.revision)
        throw new Error("The refreshed review is older than the confirmed saved revision.");
      setSaved(fresh.record);
      setContext(fresh);
      setDraft(fresh.record.document);
      setDraftSource(fresh.currentSource);
      setMustReload(pendingSourceRefresh.current);
      if (fresh.record.revision !== latest.revision)
        setNotice(
          `Saved food-information revision ${latest.revision}. The editor now shows revision ${fresh.record.revision}, recorded afterwards. Review the current sources before another change.`,
        );
    } catch (reason) {
      if (current === generation.current) {
        setError(
          confirmed
            ? `Food-information revision ${confirmed.revision} was saved, but current sources could not be refreshed. Reload the saved record before another review.`
            : (reason instanceof Error ? reason.message : "The save could not be confirmed.") +
                " Reload the saved record before retrying; your draft is retained.",
        );
        setMustReload(true);
        if (confirmed) readRetryRequired.current = true;
        setUncertain(!confirmed);
        setAttested(false);
      }
    } finally {
      if (current === generation.current) {
        lock.current = false;
        setBusy(false);
        setSaving(false);
        // This callback refreshes parent lists only. Its failure cannot change
        // the already verified write outcome.
        if (confirmed) {
          try {
            callbacks.current.onSaved?.(confirmed);
          } catch {
            /* The editor still retains the verified save and reload action. */
          }
        }
      }
    }
  }

  async function loadHistory(older: boolean) {
    if (lock.current || !saved || (older && !history?.nextBeforeRevision)) return;
    lock.current = true;
    setBusy(true);
    setHistoryBusy(true);
    setHistoryError("");
    const current = generation.current;
    try {
      const next = await readFoodReviewHistory(scope, {
        beforeRevision: older ? history!.nextBeforeRevision : null,
      });
      if (current !== generation.current) return;
      if (!older && next.entries.some((entry) => entry.revision > saved.revision)) {
        setMustReload(true);
        setAttested(false);
        setNotice(
          "A newer food-information revision is recorded. Reload the saved record before another review; your draft is retained.",
        );
      }
      if (older && history) {
        const seen = new Set(history.entries.map((entry) => entry.revision));
        if (next.entries.some((entry) => seen.has(entry.revision)))
          throw new Error("The review history changed while paging. Reload its latest entries.");
        setHistory({ ...next, entries: [...history.entries, ...next.entries] });
      } else setHistory(next);
    } catch (reason) {
      if (current === generation.current)
        setHistoryError(
          reason instanceof Error
            ? reason.message
            : "The saved review history could not be loaded.",
        );
    } finally {
      if (current === generation.current) {
        lock.current = false;
        setBusy(false);
        setHistoryBusy(false);
      }
    }
  }

  return (
    <section className="md-food-editor" aria-labelledby={id + "-heading"}>
      <div className="md-food-editor-heading">
        <div>
          <h3 id={id + "-heading"}>Ingredients & allergen review</h3>
          <p>Human-reviewed information for the standard base dish.</p>
        </div>
        <button
          type="button"
          className="md-ops-button md-ops-secondary"
          aria-expanded={open}
          aria-controls={id + "-body"}
          onClick={toggleOpen}
        >
          {open ? "Collapse" : "Open review"}
        </button>
      </div>
      {open && (
        <div id={id + "-body"} className="md-food-editor-body">
          <p className="md-menu-scope-note">
            Review the current recipe, supplier labels and preparation risks. Ingredients in recipes
            and legacy allergen lists are reference records; they are not automatically published
            here. This review excludes optional sauces, sides, drinks and substitutions.
          </p>
          {saved && (
            <p className="md-food-review-state" role="status">
              <strong>
                {mustReload
                  ? "Review status needs rechecking"
                  : saved.status === "reviewed"
                    ? "Reviewed base dish"
                    : saved.status === "needs_review"
                      ? "Review required again"
                      : "Not yet reviewed"}
              </strong>
              {saved.status === "needs_review"
                ? " — the dish, recipe or an ingredient changed since approval."
                : ""}
              {saved.revision > 0
                ? ` · Saved revision ${saved.revision}`
                : " · No saved declaration"}
            </p>
          )}
          <div className="md-menu-button-row">
            <button
              type="button"
              className="md-ops-button md-ops-secondary"
              disabled={busy || disabled}
              onClick={() => void load(dirty || uncertain)}
            >
              {busy ? "Working…" : "Reload saved record"}
            </button>
            {saved && (dirty || uncertain) && (
              <button
                type="button"
                className="md-ops-button md-ops-secondary"
                disabled={busy}
                onClick={() => {
                  setDraft(saved.document);
                  setDraftSource(context?.currentSource ?? null);
                  setAttested(false);
                  setUncertain(false);
                  setError("");
                  setNotice(
                    uncertain
                      ? "Local draft discarded. A save that already succeeded remains recorded. Reload the saved record before another review."
                      : "Local food-information draft discarded.",
                  );
                }}
              >
                Discard food-information draft
              </button>
            )}
          </div>
          {error && (
            <p className="md-menu-review" role="alert">
              {error}
            </p>
          )}
          {notice && (
            <p className="md-menu-scope-note" role="status">
              {notice}
            </p>
          )}
          {uncertain && (
            <p className="md-menu-review" role="status">
              This save may have succeeded. Check it with Reload saved record before another save.
              Discarding a local draft does not withdraw information already saved.
            </p>
          )}
          {context && (
            <FoodReviewSourceComparison
              context={context}
              draftSource={draftSource}
              stale={mustReload}
            />
          )}
          {saved && (
            <>
              <fieldset disabled={!canEdit || busy || disabled} className="md-food-fields">
                <legend className="sr-only">Base-dish information</legend>
                <label>
                  Serving or portion detail <span className="md-ops-muted">(optional)</span>
                  <input
                    className="md-ops-field"
                    value={draft.serving}
                    maxLength={160}
                    onChange={(event) => change("serving", event.target.value)}
                    placeholder="Use the approved serving description"
                  />
                </label>
                <label>
                  Ingredients
                  <textarea
                    className="md-ops-field"
                    rows={5}
                    value={draft.ingredients}
                    maxLength={3000}
                    onChange={(event) => change("ingredients", event.target.value)}
                  />
                  <small>
                    Include compound ingredients and identify the specific cereal or nut. Do not
                    guess from the product name.
                  </small>
                </label>
                <div className="md-food-allergen-groups">
                  {(["contains", "mayContain"] as const).map((group) => (
                    <fieldset key={group} className="md-food-allergen-list">
                      <legend>{group === "contains" ? "Contains" : "May contain"}</legend>
                      {FOOD_ALLERGENS.map((allergen) => (
                        <label key={allergen.id}>
                          <input
                            type="checkbox"
                            checked={draft[group].includes(allergen.id)}
                            onChange={() => toggle(group, allergen.id)}
                          />
                          <span>{allergen.label}</span>
                        </label>
                      ))}
                    </fieldset>
                  ))}
                </div>
                <p className="md-menu-scope-note">
                  Empty lists mean no listed groups have been declared in this record, not that the
                  food is allergen-free. May contain statements need a supplier or preparation risk
                  assessment. Record relevant sulphites above 10 mg/kg or 10 mg/litre.
                </p>
                <label>
                  Cross-contact and preparation information
                  <textarea
                    className="md-ops-field"
                    rows={3}
                    value={draft.crossContact}
                    maxLength={1200}
                    onChange={(event) => change("crossContact", event.target.value)}
                  />
                  <small>
                    This text is shown to customers after review. Explain the assessed preparation
                    risks without giving an unverified suitability guarantee.
                  </small>
                </label>
                <label>
                  Supplier / recipe evidence reference{" "}
                  <span className="md-ops-muted">(staff only)</span>
                  <textarea
                    className="md-ops-field"
                    rows={3}
                    value={draft.evidence}
                    maxLength={1500}
                    onChange={(event) => change("evidence", event.target.value)}
                    placeholder="Supplier specification or label reference, recipe version and date checked"
                  />
                  <small>Keep customer data, credentials and secrets out of this reference.</small>
                </label>
                <label className="md-food-attestation">
                  <input
                    type="checkbox"
                    checked={attested}
                    disabled={mustReload || uncertain || !context}
                    onChange={(event) => setAttested(event.target.checked)}
                  />
                  <span>
                    I have checked the current recipe, supplier information and preparation risks
                    for this base dish. I have reviewed both allergen lists, including any empty
                    list, and compared the current source records above with this draft. Changes
                    need another review.
                  </span>
                </label>
              </fieldset>
              {canEdit ? (
                <div className="md-menu-button-row">
                  <button
                    type="button"
                    className="md-ops-button md-ops-secondary"
                    disabled={
                      busy || disabled || mustReload || (!dirty && saved.status === "unreviewed")
                    }
                    onClick={() => void save(false)}
                  >
                    {saved.status === "reviewed"
                      ? "Save as draft / withdraw review"
                      : "Save food-information draft"}
                  </button>
                  <button
                    type="button"
                    className="md-ops-button md-ops-primary"
                    disabled={busy || disabled || mustReload || !attested}
                    onClick={() => void save(true)}
                  >
                    Publish reviewed base-dish information
                  </button>
                </div>
              ) : (
                <p className="md-menu-scope-note">
                  Your role can view this record. Global menu permission is required to change or
                  publish it.
                </p>
              )}
              <section className="md-food-history" aria-labelledby={id + "-history"}>
                <h3 id={id + "-history"}>Saved food review history</h3>
                <p className="md-ops-muted text-sm">
                  Saved declarations and their recorded source context. Older declarations may have
                  no captured source detail; current ingredients cannot fill those gaps.
                </p>
                <button
                  type="button"
                  className="md-ops-button md-ops-secondary"
                  disabled={busy || disabled}
                  onClick={() => void loadHistory(false)}
                >
                  {historyBusy ? "Loading review history…" : "Load food review history"}
                </button>
                {historyError && (
                  <p className="md-menu-review" role="alert">
                    {historyError}
                  </p>
                )}
                {history && (
                  <>
                    <p className="md-ops-muted text-sm">
                      {history.historyCount} retained revisions · {history.entries.length} loaded.
                      History does not claim a declaration is currently approved.
                    </p>
                    {history.entries.length === 0 && <p>No saved food review history yet.</p>}
                    <ol className="md-food-history-list">
                      {history.entries.map((entry) => (
                        <FoodReviewHistoryEntryView key={entry.revision} entry={entry} />
                      ))}
                    </ol>
                    {history.nextBeforeRevision !== null && (
                      <button
                        type="button"
                        className="md-ops-button md-ops-secondary md-food-load-more"
                        disabled={busy || disabled}
                        onClick={() => void loadHistory(true)}
                      >
                        Load older food reviews
                      </button>
                    )}
                  </>
                )}
              </section>
            </>
          )}
        </div>
      )}
    </section>
  );
}

const reasonLabels: Record<FoodReviewChangeReason, string> = {
  product_details: "Product name, description or recorded metadata changed.",
  recipe_added: "A recipe was added.",
  recipe_removed: "The recipe was removed.",
  recipe_details: "The recipe version, method or quantities changed.",
  ingredient_added: "An ingredient was added to the recipe.",
  ingredient_removed: "An ingredient was removed from the recipe.",
  ingredient_details: "Ingredient details or recipe amounts changed.",
  ingredient_source: "An ingredient source record changed.",
  legacy_source_unknown: "The earlier approval has no captured source detail to compare.",
};

export function FoodReviewSourceComparison({
  context,
  draftSource,
  stale,
}: {
  context: FoodReviewContext;
  draftSource: FoodReviewSource | null;
  stale: boolean;
}) {
  const draftChanged =
    draftSource !== null && JSON.stringify(draftSource) !== JSON.stringify(context.currentSource);
  return (
    <section className="md-food-source-review" aria-label="Food review source comparison">
      <h3>Compare source records</h3>
      <p className="md-ops-muted text-sm">
        These are operational reference records. They do not supply a customer allergen declaration
        or establish dietary suitability.
      </p>
      {stale && <p className="md-menu-review">The source view needs refreshing before approval.</p>}
      {context.comparison.coverage === "none" ? (
        <p>No earlier reviewed source snapshot is available. Check all current sources.</p>
      ) : context.comparison.coverage === "legacy" ? (
        <p>
          The earlier reviewed declaration has no captured recipe or ingredient source snapshot. Its
          historical sources are unknown; current records are shown separately below.
        </p>
      ) : context.comparison.changed ? (
        <>
          <p>Sources changed since reviewed revision {context.reviewedSource.revision}.</p>
          <ul className="list-disc pl-5">
            {context.comparison.reasons.map((reason) => (
              <li key={reason}>{reasonLabels[reason]}</li>
            ))}
          </ul>
        </>
      ) : (
        <p>Current sources match reviewed revision {context.reviewedSource.revision}.</p>
      )}
      {context.record.status === "unreviewed" && context.reviewedSource.coverage !== "none" && (
        <p>The current declaration is a draft. Matching an earlier source does not publish it.</p>
      )}
      {context.comparison.changedIngredientIds.length > 0 && (
        <>
          <h4 className="mt-3 font-bold">Changed ingredients</h4>
          <ul className="md-food-source-ingredients">
            {context.comparison.changedIngredientIds.map((ingredientId) => {
              const before = context.reviewedSource.source?.ingredients.find(
                (ingredient) => ingredient.ingredientId === ingredientId,
              );
              const after = context.currentSource.ingredients.find(
                (ingredient) => ingredient.ingredientId === ingredientId,
              );
              return (
                <li key={ingredientId}>
                  <strong>{after?.name ?? before?.name ?? "Ingredient source changed"}</strong>
                  <p className="mt-2 font-semibold">At the reviewed revision</p>
                  {before ? (
                    <IngredientSourceSummary ingredient={before} />
                  ) : (
                    <p>Not present in the captured recipe.</p>
                  )}
                  <p className="mt-2 font-semibold">Current source</p>
                  {after ? (
                    <IngredientSourceSummary ingredient={after} />
                  ) : (
                    <p>No longer present in the current recipe.</p>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {draftChanged && (
        <div className="md-menu-review">
          <p>
            Your retained draft began with different source records. Compare its original sources
            with the current records before giving a new attestation. The draft text has not been
            replaced or inferred from those sources.
          </p>
          <details>
            <summary>Sources retained with this draft</summary>
            <SourceSnapshot source={draftSource} />
          </details>
        </div>
      )}
      <details open>
        <summary>Current product, recipe and ingredients</summary>
        <SourceSnapshot source={context.currentSource} />
      </details>
      {context.reviewedSource.source && (
        <details>
          <summary>Sources at reviewed revision {context.reviewedSource.revision}</summary>
          <SourceSnapshot source={context.reviewedSource.source} />
        </details>
      )}
    </section>
  );
}

function SourceSnapshot({ source }: { source: FoodReviewSource }) {
  return (
    <div className="md-food-source-snapshot">
      <h4>{source.product.name}</h4>
      <dl>
        <div>
          <dt>Product description</dt>
          <dd>{source.product.description || "No description recorded"}</dd>
        </div>
        <div>
          <dt>Recorded product allergen terms</dt>
          <dd>{source.product.allergens.join(", ") || "No terms recorded"}</dd>
        </div>
        <div>
          <dt>Recorded dietary metadata · reference only</dt>
          <dd>{JSON.stringify(source.product.dietary)}</dd>
        </div>
      </dl>
      {source.recipe ? (
        <>
          <p>
            Recipe version {source.recipe.version} · Yield {source.recipe.yieldUnits} portions ·
            Prep {source.recipe.prepMinutes} minutes
          </p>
          <p className="md-ops-muted">
            Recipe recorded <LondonTime value={source.recipe.updatedAt} />
          </p>
          <div>
            <h4>Recorded recipe method</h4>
            <p className="whitespace-pre-wrap">
              {source.recipe.instructions || "No method recorded"}
            </p>
          </div>
          {source.ingredients.length === 0 ? (
            <p>
              This recipe has no recorded ingredient lines. Check the actual recipe and supplier
              information.
            </p>
          ) : (
            <ul className="md-food-source-ingredients">
              {source.ingredients.map((ingredient) => (
                <li key={ingredient.ingredientId}>
                  <IngredientSourceSummary ingredient={ingredient} />
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <p>
          No recipe is linked to this product. Check the actual recipe and supplier information
          before reviewing.
        </p>
      )}
    </div>
  );
}

function IngredientSourceSummary({
  ingredient,
}: {
  ingredient: FoodReviewSource["ingredients"][number];
}) {
  return (
    <div>
      <strong>{ingredient.name}</strong> · {ingredient.quantity} {ingredient.unit} · Waste{" "}
      {ingredient.wastePercent}% · {ingredient.active ? "Active ingredient" : "Archived ingredient"}
      <p>Recorded allergen terms: {ingredient.allergens.join(", ") || "No terms recorded"}</p>
      <p className="md-ops-muted">
        Source revision {ingredient.provenanceRevision} · Updated{" "}
        <LondonTime value={ingredient.updatedAt} />
      </p>
    </div>
  );
}

export function FoodReviewHistoryEntryView({ entry }: { entry: FoodReviewHistoryEntry }) {
  return (
    <li>
      <h4 className="font-bold">
        Revision {entry.revision} · {entry.reviewed ? "Published review" : "Saved draft"}
      </h4>
      <p className="md-ops-muted text-sm">
        <LondonTime value={entry.recordedAt} />
      </p>
      <p className="text-sm">
        {entry.origin === "captured"
          ? "Source snapshot captured with this saved revision."
          : "Earlier saved declaration. Historical recipe and ingredient source details were not captured."}
      </p>
      <details>
        <summary>Saved declaration and private evidence</summary>
        <dl className="md-food-source-snapshot">
          <div>
            <dt>Serving</dt>
            <dd>{entry.document.serving || "Not recorded"}</dd>
          </div>
          <div>
            <dt>Ingredients</dt>
            <dd>{entry.document.ingredients || "Not recorded"}</dd>
          </div>
          <div>
            <dt>Contains</dt>
            <dd>
              {foodAllergenLabels(entry.document.contains) || "No groups declared in this record"}
            </dd>
          </div>
          <div>
            <dt>May contain</dt>
            <dd>
              {foodAllergenLabels(entry.document.mayContain) || "No groups declared in this record"}
            </dd>
          </div>
          <div>
            <dt>Cross-contact and preparation information</dt>
            <dd>{entry.document.crossContact || "Not recorded"}</dd>
          </div>
          <div>
            <dt>Evidence reference · staff only</dt>
            <dd>{entry.document.evidence || "Not recorded"}</dd>
          </div>
        </dl>
      </details>
      {entry.source && (
        <details>
          <summary>Source records saved with this revision</summary>
          <SourceSnapshot source={entry.source} />
        </details>
      )}
    </li>
  );
}

function LondonTime({ value }: { value: string }) {
  return (
    <time dateTime={value}>
      {new Date(value).toLocaleString("en-GB", { timeZone: "Europe/London" })} UK time
    </time>
  );
}
