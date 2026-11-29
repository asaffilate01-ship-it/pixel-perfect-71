import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { OpsIngredient } from "@/lib/mealdeck-ops-types";
import {
  checkIngredientRequest,
  clearIngredientRecovery,
  emptyIngredientSource,
  ingredientDocumentFromDetail,
  makeIngredientAttempt,
  readIngredientDetail,
  readIngredientRecovery,
  retainIngredientRecovery,
  saveIngredientAttempt,
  type IngredientDetail,
  type IngredientDocument,
  type IngredientRecoveryMarker,
  type IngredientWriteAttempt,
} from "@/lib/mealdeck-ingredient-provenance";

export type IngredientDetailsPanelProps = {
  tenantId: string;
  locationId: string;
  staffUserId: string;
  ingredients: OpsIngredient[];
  canEdit: boolean;
  reload: () => Promise<void>;
  notice: (message: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
};
type Draft = Omit<IngredientDocument, "reorderThreshold" | "allergens"> & {
  reorderThreshold: string;
  allergens: string;
};
const emptyDraft = (): Draft => ({
  name: "",
  baseUnit: "g",
  allergens: "",
  reorderThreshold: "0",
  active: true,
  source: emptyIngredientSource(),
});
const draftFrom = (detail: IngredientDetail): Draft => ({
  ...ingredientDocumentFromDetail(detail),
  allergens: detail.ingredient.allergens.join(", "),
  reorderThreshold: String(detail.ingredient.reorderThreshold),
});
const field = "md-ops-field mt-1 w-full";
const button = "md-ops-button md-ops-secondary";
const historyTime = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London",
  dateStyle: "medium",
  timeStyle: "short",
});

export function IngredientDetailsPanel(props: IngredientDetailsPanelProps) {
  return (
    <IngredientEditor
      key={`${props.staffUserId}:${props.tenantId}:${props.locationId}`}
      {...props}
    />
  );
}

function IngredientEditor({
  tenantId,
  locationId,
  staffUserId,
  ingredients,
  canEdit,
  reload,
  notice,
  onDirtyChange,
}: IngredientDetailsPanelProps) {
  const scope = useMemo(
    () => ({ tenantId, locationId, actorId: staffUserId }),
    [tenantId, locationId, staffUserId],
  );
  const heading = useId();
  const [selected, setSelected] = useState("");
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState<IngredientDetail | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [note, setNote] = useState("");
  const [acknowledge, setAcknowledge] = useState(false);
  const [marker, setMarker] = useState<IngredientRecoveryMarker | null>(null);
  const [attempt, setAttempt] = useState<IngredientWriteAttempt | null>(null);
  const [storageReady, setStorageReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [mustReload, setMustReload] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const lock = useRef(false);
  const mounted = useRef(false);
  const startupChecked = useRef<string | null>(null);
  const changed =
    editing &&
    (JSON.stringify(draft) !== JSON.stringify(saved ? draftFrom(saved) : emptyDraft()) ||
      note.trim().length > 0);
  const dirty = changed || marker !== null;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  useEffect(() => {
    if (!dirty) return;
    const leave = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", leave);
    return () => window.removeEventListener("beforeunload", leave);
  }, [dirty]);
  useEffect(() => {
    try {
      setMarker(readIngredientRecovery(scope, window.sessionStorage));
      setStorageReady(true);
    } catch {
      setError(
        "Ingredient recovery storage could not be read. New saves are blocked until it is available; do not clear an unresolved request.",
      );
    }
  }, [scope]);

  const finish = useCallback(
    async (record: IngredientDetail, recovery: IngredientRecoveryMarker) => {
      clearIngredientRecovery(recovery, window.sessionStorage);
      setMarker(null);
      setAttempt(null);
      setSaved(record);
      setSelected(record.ingredientId);
      setDraft(draftFrom(record));
      setEditing(true);
      setNote("");
      setAcknowledge(false);
      setMustReload(true);
      setError("");
      setMessage(
        `Saved ingredient revision ${record.revision}. Linked food reviews may need another check.`,
      );
      notice("Ingredient changes saved with source history.");
      try {
        const latest = await readIngredientDetail(scope, record.ingredientId);
        if (!mounted.current) return;
        if (latest.revision < record.revision)
          throw new Error("The refreshed record is older than the confirmed saved revision.");
        setSaved(latest);
        setDraft(draftFrom(latest));
        setMustReload(false);
        if (latest.revision !== record.revision)
          setMessage(
            `Saved ingredient revision ${record.revision}. The editor now shows current revision ${latest.revision}; another change was recorded afterwards. Linked food reviews may need another check.`,
          );
      } catch {
        if (!mounted.current) return;
        setError(
          `Ingredient revision ${record.revision} was saved, but current details could not be refreshed. The fields and linked recipe impact below are from that saved response. Reload the saved record before another edit.`,
        );
      }
      try {
        await reload();
      } catch {
        if (mounted.current)
          setMessage(
            `Saved ingredient revision ${record.revision}. The ingredient list could not refresh; refresh the workspace list when available.`,
          );
      }
    },
    [notice, reload, scope],
  );

  const resolve = useCallback(
    async (
      recovery: IngredientRecoveryMarker,
      close: boolean,
      currentAttempt: IngredientWriteAttempt | null,
    ) => {
      if (lock.current) return;
      lock.current = true;
      setBusy(true);
      setError("");
      setMessage("");
      try {
        const result = await checkIngredientRequest(scope, recovery, close, currentAttempt);
        if (!mounted.current) return;
        if (result.state === "recorded") await finish(result.record, recovery);
        else if (result.state === "closed") {
          clearIngredientRecovery(recovery, window.sessionStorage);
          setMarker(null);
          setAttempt(null);
          setMustReload(saved !== null);
          setMessage(
            "The unused save attempt is closed. Your current draft is retained; reload an existing ingredient before saving again.",
          );
        } else
          setMessage(
            "No committed save was found. Retry this exact save, or close this attempt before preparing another.",
          );
      } catch (reason) {
        if (mounted.current)
          setError(
            reason instanceof Error ? reason.message : "The saved request could not be checked.",
          );
      } finally {
        lock.current = false;
        if (mounted.current) setBusy(false);
      }
    },
    [scope, finish, saved],
  );
  useEffect(() => {
    if (marker && !attempt && storageReady && startupChecked.current !== marker.requestId) {
      startupChecked.current = marker.requestId;
      void resolve(marker, false, null);
    }
  }, [marker, attempt, storageReady, resolve]);

  async function load(ingredientId: string, preserve: boolean) {
    if (lock.current || marker) return;
    lock.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const record = await readIngredientDetail(scope, ingredientId);
      if (!mounted.current) return;
      setSaved(record);
      setSelected(ingredientId);
      setEditing(true);
      setAcknowledge(false);
      setMustReload(false);
      if (!preserve) {
        setDraft(draftFrom(record));
        setNote("");
      } else
        setMessage("The current saved record is loaded. Your draft is retained for comparison.");
    } catch (reason) {
      if (mounted.current) {
        setError(reason instanceof Error ? reason.message : "The ingredient could not be loaded.");
        setMustReload(true);
      }
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  async function dispatch(current: IngredientWriteAttempt, recovery: IngredientRecoveryMarker) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const record = await saveIngredientAttempt(scope, current);
      if (mounted.current) await finish(record, recovery);
    } catch (reason) {
      if (mounted.current)
        setError(
          (reason instanceof Error ? reason.message : "The save could not be confirmed.") +
            " Check this request before starting another save.",
        );
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  async function save() {
    if (!canEdit || !storageReady || lock.current || marker || mustReload) return;
    try {
      if (!/^\d+(?:\.\d{1,3})?$/.test(draft.reorderThreshold))
        throw new Error("Enter a nonnegative reorder quantity with at most three decimal places.");
      const current = makeIngredientAttempt(
        saved,
        {
          ...draft,
          reorderThreshold: Number(draft.reorderThreshold),
          allergens: draft.allergens
            .split(",")
            .map((value) => value.trim())
            .filter(Boolean),
        },
        note,
        acknowledge,
      );
      const recovery = {
        ...scope,
        requestId: current.requestId,
        ingredientId: current.ingredientId,
      };
      retainIngredientRecovery(recovery, window.sessionStorage);
      setAttempt(current);
      setMarker(recovery);
      await dispatch(current, recovery);
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "No save was sent. Check the ingredient fields and recovery storage.",
      );
    }
  }
  const controlsDisabled = !canEdit || busy || marker !== null || mustReload;
  const archiving = !!saved?.ingredient.active && !draft.active;

  return (
    <section className="md-ops-card p-5" aria-labelledby={heading}>
      <h2 id={heading} className="text-xl font-black">
        Ingredient details & source history
      </h2>
      <p className="mt-1 text-sm md-ops-muted">
        Shared ingredient records, supplier references and exact allergen terms. These are staff
        references; they do not publish a dish allergen declaration.
      </p>
      {marker && (
        <div className="mt-4 rounded-xl border md-ops-border p-4" role="status">
          <h3 className="font-bold">Ingredient save needs checking</h3>
          <p className="mt-1 text-sm">
            A request identifier is retained in this tab. Supplier evidence and draft text are not
            stored in the browser. Resolve this request before another save.
          </p>
          {!attempt && (
            <p className="mt-2 text-sm">
              The original draft is no longer in memory. Check its outcome or close an unused
              attempt before starting a fresh edit.
            </p>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              className={button}
              disabled={busy}
              onClick={() => void resolve(marker, false, attempt)}
            >
              Check saved request
            </button>
            {attempt && (
              <button
                type="button"
                className={button}
                disabled={busy || !canEdit}
                onClick={() => void dispatch(attempt, marker)}
              >
                Retry same save
              </button>
            )}
            <button
              type="button"
              className={button}
              disabled={busy || !canEdit}
              onClick={() => void resolve(marker, true, attempt)}
            >
              Close unused attempt
            </button>
          </div>
        </div>
      )}
      <div className="mt-4 flex flex-wrap items-end gap-3">
        <label className="w-full min-w-0 text-sm font-semibold sm:w-auto sm:flex-1">
          Ingredient
          <select
            className={field}
            value={selected}
            disabled={busy || dirty}
            onChange={(event) => {
              const value = event.target.value;
              setSelected(value);
              if (value) void load(value, false);
            }}
          >
            <option value="">Select an ingredient…</option>
            {ingredients.map((row) => (
              <option key={row.ingredient_id} value={row.ingredient_id}>
                {row.name} ({row.base_unit}){row.active ? "" : " · Archived"}
              </option>
            ))}
          </select>
        </label>
        {canEdit && (
          <button
            type="button"
            className={button}
            disabled={busy || dirty || !storageReady}
            onClick={() => {
              setSelected("");
              setSaved(null);
              setDraft(emptyDraft());
              setNote("");
              setAcknowledge(false);
              setMustReload(false);
              setEditing(true);
              setError("");
              setMessage("");
            }}
          >
            Create ingredient
          </button>
        )}
        {selected && (
          <button
            type="button"
            className={button}
            disabled={busy || !!marker}
            onClick={() => void load(selected, changed)}
          >
            Reload saved record
          </button>
        )}
      </div>
      {changed && !marker && (
        <p className="mt-2 text-xs md-ops-muted">
          Save or discard this draft before selecting another ingredient.
        </p>
      )}
      {error && (
        <p className="mt-3 rounded-xl border border-red-300 p-3 text-sm" role="alert">
          {error}
        </p>
      )}
      {message && (
        <p className="mt-3 text-sm md-ops-muted" role="status">
          {message}
        </p>
      )}
      {editing && (
        <>
          <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-lg font-bold">{saved ? "Edit ingredient" : "New ingredient"}</h3>
            <span className="text-sm font-semibold">
              {draft.active ? "Active" : "Archived"}
              {saved ? ` · Revision ${saved.revision}` : " · Not saved"}
            </span>
          </div>
          <fieldset disabled={controlsDisabled} className="mt-4 grid min-w-0 gap-4 sm:grid-cols-2">
            <legend className="sr-only">Ingredient fields and private supplier evidence</legend>
            <label className="text-sm font-semibold sm:col-span-2">
              Ingredient name
              <input
                className={field}
                value={draft.name}
                maxLength={140}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              />
            </label>
            <label className="text-sm font-semibold">
              Base unit
              <select
                className={field}
                value={draft.baseUnit}
                disabled={saved?.unitLocked}
                onChange={(event) =>
                  setDraft({ ...draft, baseUnit: event.target.value as Draft["baseUnit"] })
                }
              >
                <option value="g">Grams (g)</option>
                <option value="ml">Millilitres (ml)</option>
                <option value="each">Each</option>
              </select>
              {saved?.unitLocked && (
                <small className="mt-1 block md-ops-muted">
                  Existing stock, recipe or cost references keep this unit fixed.
                </small>
              )}
            </label>
            <label className="text-sm font-semibold">
              Reorder threshold
              <input
                className={field}
                inputMode="decimal"
                value={draft.reorderThreshold}
                onChange={(event) => setDraft({ ...draft, reorderThreshold: event.target.value })}
              />
            </label>
            <label className="text-sm font-semibold sm:col-span-2">
              Ingredient allergen terms (comma-separated)
              <textarea
                className={field}
                rows={2}
                value={draft.allergens}
                onChange={(event) => setDraft({ ...draft, allergens: event.target.value })}
              />
              <small className="mt-1 block md-ops-muted">
                Copy exact supplier terms and specify cereal or nut types. An empty list means no
                terms recorded; it is not an allergen-free assurance. Use the product food review
                for Contains, May contain and preparation assessment.
              </small>
            </label>
            <label className="text-sm font-semibold">
              Supplier
              <input
                className={field}
                value={draft.source.supplier}
                maxLength={160}
                onChange={(event) =>
                  setDraft({ ...draft, source: { ...draft.source, supplier: event.target.value } })
                }
              />
            </label>
            <label className="text-sm font-semibold">
              Supplier product code
              <input
                className={field}
                value={draft.source.productCode}
                maxLength={120}
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    source: { ...draft.source, productCode: event.target.value },
                  })
                }
              />
            </label>
            <label className="text-sm font-semibold">
              Specification / label reference
              <input
                className={field}
                value={draft.source.specification}
                maxLength={300}
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    source: { ...draft.source, specification: event.target.value },
                  })
                }
              />
            </label>
            <label className="text-sm font-semibold">
              Date checked (optional)
              <input
                className={field}
                type="date"
                value={draft.source.checkedOn ?? ""}
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    source: { ...draft.source, checkedOn: event.target.value || null },
                  })
                }
              />
            </label>
            <label className="text-sm font-semibold sm:col-span-2">
              Source evidence notes (staff only)
              <textarea
                className={field}
                rows={3}
                maxLength={1500}
                value={draft.source.evidence}
                onChange={(event) =>
                  setDraft({ ...draft, source: { ...draft.source, evidence: event.target.value } })
                }
              />
              <small className="mt-1 block md-ops-muted">
                Record the reference you checked. Keep personal data, credentials and secrets out.
                Changes require linked base-dish declarations to be reviewed again.
              </small>
            </label>
            <label className="text-sm font-semibold sm:col-span-2">
              Reason for this change
              <textarea
                className={field}
                rows={2}
                maxLength={500}
                value={note}
                onChange={(event) => setNote(event.target.value)}
              />
            </label>
          </fieldset>
          {saved && (
            <div className="mt-5 rounded-xl border md-ops-border p-4">
              <h3 className="font-bold">Linked recipe impact</h3>
              <p className="mt-1 text-sm md-ops-muted">
                {saved.affectedRecipeCount} linked recipes visible to your role.{" "}
                {saved.affectedRecipeTruncated
                  ? `Showing the first ${saved.affectedRecipeLimit}.`
                  : ""}{" "}
                Archiving does not disable dishes or ordering, change stock balances, or rewrite
                recipe history.
              </p>
              {saved.affectedRecipes.length > 0 && (
                <ul className="mt-3 space-y-2 text-sm">
                  {saved.affectedRecipes.map((recipe) => (
                    <li key={recipe.recipeId} className="break-words">
                      <strong>{recipe.itemName}</strong> · Recipe v{recipe.version} ·{" "}
                      {recipe.productActive ? "Product active" : "Product inactive"} ·{" "}
                      {recipe.foodReviewState === "reviewed"
                        ? "Base-dish declaration reviewed"
                        : recipe.foodReviewState === "needs_review"
                          ? "Food review required again"
                          : "Food information unreviewed"}
                    </li>
                  ))}
                </ul>
              )}
              {canEdit && (
                <button
                  type="button"
                  className={button + " mt-3"}
                  disabled={controlsDisabled}
                  onClick={() => {
                    setDraft({ ...draft, active: !draft.active });
                    setAcknowledge(false);
                  }}
                >
                  {draft.active ? "Archive ingredient" : "Reactivate ingredient"}
                </button>
              )}
              {archiving && saved.affectedRecipeCount > 0 && (
                <label className="mt-3 flex min-h-11 items-start gap-3 text-sm">
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={acknowledge}
                    disabled={controlsDisabled}
                    onChange={(event) => setAcknowledge(event.target.checked)}
                  />
                  <span>
                    I have reviewed the linked recipes. I understand that archiving this ingredient
                    does not stop those products being ordered; their recipes and food declarations
                    need separate action.
                  </span>
                </label>
              )}
            </div>
          )}
          {canEdit ? (
            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                className="md-ops-button md-ops-primary"
                disabled={busy || !!marker || mustReload || !storageReady || !changed}
                onClick={() => void save()}
              >
                {busy
                  ? "Working…"
                  : archiving
                    ? "Save and archive ingredient"
                    : saved && !saved.ingredient.active && draft.active
                      ? "Save and reactivate ingredient"
                      : saved
                        ? "Save ingredient changes"
                        : "Save new ingredient"}
              </button>
              {changed && (
                <button
                  type="button"
                  className={button}
                  disabled={busy || !!marker}
                  onClick={() => {
                    setDraft(saved ? draftFrom(saved) : emptyDraft());
                    setNote("");
                    setAcknowledge(false);
                    setError("");
                  }}
                >
                  Discard draft
                </button>
              )}
            </div>
          ) : (
            <p className="mt-4 text-sm md-ops-muted">
              Global recipe-write permission is required to change ingredients.
            </p>
          )}
          {saved && (
            <details className="mt-5 rounded-xl border md-ops-border p-4">
              <summary className="cursor-pointer font-bold">
                Source history · {saved.historyCount} recorded changes
              </summary>
              <p className="mt-2 text-sm md-ops-muted">
                History starts when this control was installed.{" "}
                {saved.historyTruncated
                  ? `Showing the latest ${saved.historyLimit}; all ${saved.historyCount} revisions remain retained.`
                  : ""}{" "}
                Earlier source evidence is not reconstructed.
              </p>
              <ol className="mt-3 space-y-3">
                {saved.history.map((entry) => (
                  <li
                    key={entry.revision}
                    className="min-w-0 break-words rounded-xl border md-ops-border p-3 text-sm"
                  >
                    <p className="font-semibold">
                      Revision {entry.revision} · {entry.action} ·{" "}
                      {entry.origin === "checked_editor" ? "Checked editor" : "Database change"}
                    </p>
                    <p className="mt-1 md-ops-muted">
                      <time dateTime={entry.recordedAt}>
                        {historyTime.format(new Date(entry.recordedAt))}
                      </time>{" "}
                      · {entry.changeNote}
                    </p>
                    <p className="mt-1">
                      {entry.after.ingredient.name} · {entry.after.ingredient.baseUnit} ·{" "}
                      {entry.after.ingredient.allergens.join(", ") || "No allergen terms recorded"}
                    </p>
                    <p className="mt-1">
                      Supplier: {entry.after.source.supplier || "Not recorded"} · Specification:{" "}
                      {entry.after.source.specification || "Not recorded"}
                    </p>
                    {entry.after.source.evidence && (
                      <p className="mt-1 whitespace-pre-wrap">
                        Evidence: {entry.after.source.evidence}
                      </p>
                    )}
                  </li>
                ))}
              </ol>
            </details>
          )}
        </>
      )}
    </section>
  );
}
