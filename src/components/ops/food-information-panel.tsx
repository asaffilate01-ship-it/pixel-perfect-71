import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  FOOD_ALLERGENS,
  emptyFoodDocument,
  validateFoodInformationDraft,
  type FoodAllergen,
  type FoodInformationDocument,
  type OpsFoodInformation,
} from "@/lib/mealdeck-food-information";
import { readFoodInformation, saveFoodInformation } from "@/lib/mealdeck-ops-food-information";

type Props = {
  tenantId: string;
  locationId: string;
  itemId: string;
  canEdit: boolean;
  disabled: boolean;
  sourceVersion?: string;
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
    onBusyChange,
    onDirtyChange,
  } = props;
  const id = useId();
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<OpsFoodInformation | null>(null);
  const [draft, setDraft] = useState<FoodInformationDocument>(emptyFoodDocument);
  const [attested, setAttested] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [mustReload, setMustReload] = useState(false);
  const generation = useRef(0);
  const lock = useRef(false);
  const lastSourceVersion = useRef(sourceVersion);
  const pendingSourceRefresh = useRef(false);
  const dirty = !!saved && JSON.stringify(draft) !== JSON.stringify(saved.document);
  const scope = { tenantId, locationId, itemId };

  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => {
    onBusyChange(busy);
  }, [busy, onBusyChange]);
  useEffect(
    () => () => {
      generation.current++;
      onDirtyChange(false);
      onBusyChange(false);
    },
    [onDirtyChange, onBusyChange],
  );

  const load = useCallback(
    async (preserveDraft: boolean) => {
      if (lock.current) return;
      lock.current = true;
      setBusy(true);
      setError("");
      setNotice("");
      const current = generation.current;
      try {
        const latest = await readFoodInformation({ tenantId, locationId, itemId });
        if (current !== generation.current) return;
        setSaved(latest);
        if (!preserveDraft || !saved) setDraft(latest.document);
        setAttested(false);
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
    if (lastSourceVersion.current !== sourceVersion) {
      lastSourceVersion.current = sourceVersion;
      pendingSourceRefresh.current = true;
      setAttested(false);
      setMustReload(true);
    }
    // Changes while collapsed or while an existing request is finishing are
    // refreshed once the panel is open and idle. Consuming the pending flag
    // before loading prevents automatic retries after a failed refresh.
    if (open && pendingSourceRefresh.current && !busy && !lock.current) {
      pendingSourceRefresh.current = false;
      void load(dirty);
    }
  }, [sourceVersion, open, busy, dirty, load]);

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
    if (!saved || lock.current || !canEdit || disabled || mustReload) return;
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
    setError("");
    setNotice("");
    const current = generation.current;
    try {
      const latest = await saveFoodInformation(scope, saved, draft, reviewed, attested);
      if (current !== generation.current) return;
      setSaved(latest);
      setDraft(latest.document);
      setAttested(false);
      setNotice(
        reviewed
          ? "Reviewed base-dish information saved. It appears only while this product is in the published catalogue and its recipe is unchanged."
          : "Draft saved. Customers will see that food information needs confirmation.",
      );
    } catch (reason) {
      if (current === generation.current) {
        setError(
          (reason instanceof Error ? reason.message : "The save could not be confirmed.") +
            " Reload the saved record before retrying; your draft is retained.",
        );
        setMustReload(true);
        setAttested(false);
      }
    } finally {
      if (current === generation.current) {
        lock.current = false;
        setBusy(false);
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
              onClick={() => void load(true)}
            >
              {busy ? "Working…" : "Reload saved record"}
            </button>
            {saved && dirty && (
              <button
                type="button"
                className="md-ops-button md-ops-secondary"
                disabled={busy}
                onClick={() => {
                  setDraft(saved.document);
                  setAttested(false);
                  setNotice("");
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
                    onChange={(event) => setAttested(event.target.checked)}
                  />
                  <span>
                    I have checked the current recipe, supplier information and preparation risks
                    for this base dish. I have reviewed both allergen lists, including any empty
                    list. Changes need another review.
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
            </>
          )}
        </div>
      )}
    </section>
  );
}
