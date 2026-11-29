import { useEffect, useId, useRef, useState } from "react";
import { BookOpen, History, Plus, RefreshCcw, Trash2 } from "lucide-react";
import { opsRpc } from "@/lib/mealdeck-ops-browser";
import type { OpsPermission } from "@/lib/mealdeck-ops-access";
import type { OpsIngredient, OpsMenuItem, OpsRecipe } from "@/lib/mealdeck-ops-types";
import {
  acceptRecipeSourceReview,
  buildRecipeSaveInput,
  readRecipeDetail,
  readRecipeHistory,
  recipeDraftChanged,
  recipeDraftFrom,
  recipeDraftSourceChanges,
  saveRecipeDraft,
  type RecipeDetail,
  type RecipeDraft,
  type RecipeHistory,
  type RecipeHistoryEntry,
  type RecipeIngredientSource,
} from "@/lib/mealdeck-recipe-edit";

type Props = {
  recipes: OpsRecipe[];
  ingredients: OpsIngredient[];
  menu: OpsMenuItem[];
  tenantId: string;
  locationId: string;
  can: (permission: OpsPermission) => boolean;
  canGlobal: (permission: OpsPermission) => boolean;
  reload: () => Promise<void>;
  notice: (message: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onBusyChange?: (busy: boolean) => void;
};
const card = "md-ops-card min-w-0 p-4 sm:p-5";
const field = "md-ops-field mt-1 w-full min-w-0";
const secondary = "md-ops-button md-ops-secondary";
const primary = "md-ops-button md-ops-primary";
const blank = (): RecipeDraft => ({
  yieldUnits: "1",
  prepMinutes: "10",
  instructions: "",
  ingredients: [],
});
const failure = (reason: unknown) =>
  reason instanceof Error ? reason.message : "The recipe request could not be confirmed.";

/** Changing kitchen remounts the editor; props refresh never replaces its draft. */
export function OpsRecipePanel(props: Props) {
  return <RecipeManager key={props.tenantId + ":" + props.locationId} {...props} />;
}

function RecipeManager(props: Props) {
  const {
    tenantId,
    locationId,
    menu,
    recipes,
    canGlobal,
    reload,
    notice,
    onDirtyChange,
    onBusyChange,
  } = props;
  const id = useId();
  const [selected, setSelected] = useState("");
  const [requested, setRequested] = useState<string | null>(null);
  const [detail, setDetail] = useState<RecipeDetail | null>(null);
  const [draft, setDraft] = useState<RecipeDraft>(blank);
  const [draftSources, setDraftSources] = useState<RecipeIngredientSource[]>([]);
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [mustReload, setMustReload] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [history, setHistory] = useState<RecipeHistory | null>(null);
  const [historyError, setHistoryError] = useState("");
  const [query, setQuery] = useState("");
  const generation = useRef(0),
    lock = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const callbacks = useRef({ onDirtyChange, onBusyChange });
  callbacks.current = { onDirtyChange, onBusyChange };
  const canEdit = canGlobal("recipes.write");
  const busy = !!pending;
  const dirty = !!detail && recipeDraftChanged(draft, detail);
  const sourceChanges = detail ? recipeDraftSourceChanges(draft, draftSources, detail.sources) : [];
  const protectedDraft = dirty || uncertain || sourceChanges.length > 0 || pending === "save";
  const choices = new Map(
    menu.map((item) => [
      item.item_id,
      { id: item.item_id, name: item.item_name, brand: item.brand_name },
    ]),
  );
  for (const recipe of recipes)
    if (!choices.has(recipe.menu_item_id))
      choices.set(recipe.menu_item_id, {
        id: recipe.menu_item_id,
        name: recipe.item_name,
        brand: recipe.brand_name,
      });
  const products = [...choices.values()].sort((a, b) =>
    `${a.brand} ${a.name}`.localeCompare(`${b.brand} ${b.name}`, "en-GB"),
  );
  const visible = recipes.filter((recipe) =>
    `${recipe.brand_name ?? ""} ${recipe.item_name}`
      .toLocaleLowerCase("en-GB")
      .includes(query.trim().toLocaleLowerCase("en-GB")),
  );

  useEffect(() => {
    onDirtyChange?.(protectedDraft);
  }, [protectedDraft, onDirtyChange]);
  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);
  useEffect(
    () => () => {
      generation.current++;
      callbacks.current.onDirtyChange?.(false);
      callbacks.current.onBusyChange?.(false);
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

  async function load(itemId: string, preserveDraft: boolean) {
    if (lock.current || !itemId) return;
    lock.current = true;
    const cycle = ++generation.current;
    setPending("load");
    setError("");
    setMessage("");
    setHistoryError("");
    if (itemId !== selected) {
      setSelected(itemId);
      setDetail(null);
      setDraft(blank());
      setDraftSources([]);
      setHistory(null);
    }
    try {
      const latest = await readRecipeDetail({ tenantId, locationId, itemId }, opsRpc);
      if (cycle !== generation.current) return;
      setDetail(latest);
      setMustReload(false);
      setUncertain(false);
      setHistory(null);
      if (!preserveDraft || !detail || itemId !== selected || !protectedDraft) {
        setDraft(recipeDraftFrom(latest));
        setDraftSources(latest.sources);
      } else
        setMessage(
          "Latest saved recipe loaded. Your draft is retained; compare the saved version and ingredient details before saving.",
        );
      heading.current?.focus({ preventScroll: true });
    } catch (reason) {
      if (cycle === generation.current) {
        setError(failure(reason));
        setMustReload(true);
      }
    } finally {
      if (cycle === generation.current) {
        lock.current = false;
        setPending("");
      }
    }
  }

  function choose(itemId: string) {
    if (!itemId || itemId === selected || busy) return;
    if (protectedDraft) setRequested(itemId);
    else {
      setRequested(null);
      void load(itemId, false);
    }
  }

  async function save() {
    if (
      !detail ||
      !canEdit ||
      lock.current ||
      mustReload ||
      sourceChanges.length ||
      (!dirty && detail.recipe)
    )
      return;
    const scope = { tenantId, locationId, itemId: selected };
    try {
      buildRecipeSaveInput(scope, detail, draft, draftSources);
    } catch (reason) {
      setError(failure(reason));
      return;
    }
    lock.current = true;
    const cycle = generation.current;
    setPending("save");
    setError("");
    setMessage("");
    try {
      const saved = await saveRecipeDraft(scope, detail, draft, opsRpc, draftSources);
      if (cycle !== generation.current) return;
      setDetail(saved);
      setDraft(recipeDraftFrom(saved));
      setDraftSources(saved.sources);
      setHistory(null);
      setHistoryError("");
      setMustReload(false);
      setUncertain(false);
      const confirmed = `Recipe version ${saved.recipe!.recipeVersion} saved with its ingredient details captured.`;
      setMessage(confirmed);
      notice(confirmed);
      try {
        await reload();
      } catch {
        if (cycle === generation.current)
          setMessage(confirmed + " Reload the library to refresh its summary.");
      }
    } catch (reason) {
      if (cycle === generation.current) {
        setError(
          failure(reason) + " Reload the saved recipe before another save; your draft is retained.",
        );
        setMustReload(true);
        setUncertain(true);
      }
    } finally {
      if (cycle === generation.current) {
        lock.current = false;
        setPending("");
      }
    }
  }

  async function loadHistory(older: boolean) {
    if (!detail || lock.current) return;
    lock.current = true;
    const cycle = generation.current;
    setPending("history");
    setHistoryError("");
    try {
      const page = await readRecipeHistory(
        { tenantId, locationId, itemId: selected },
        detail.recipe?.recipeId ?? null,
        older ? (history?.nextBeforeVersion ?? null) : null,
        opsRpc,
      );
      if (cycle !== generation.current) return;
      if (older && history) {
        const seen = new Set(history.entries.map((entry) => entry.recipeVersion));
        if (page.entries.some((entry) => seen.has(entry.recipeVersion)))
          throw new Error("The history page could not be verified. Reload saved history.");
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

  function changeLine(index: number, change: Partial<RecipeDraft["ingredients"][number]>) {
    if (
      change.ingredientId !== undefined &&
      change.ingredientId !== draft.ingredients[index]?.ingredientId
    ) {
      const source = detail?.sources.find((entry) => entry.ingredientId === change.ingredientId);
      // Selecting another ingredient is an explicit new source choice, but must
      // never relabel an existing unsent quantity or another duplicate line.
      if (
        source &&
        !draft.ingredients.some(
          (line, n) => n !== index && line.ingredientId === source.ingredientId,
        )
      )
        setDraftSources((previous) => [
          ...previous.filter((entry) => entry.ingredientId !== source.ingredientId),
          source,
        ]);
      change = { ...change, quantity: "" };
    }
    setDraft((previous) => ({
      ...previous,
      ingredients: previous.ingredients.map((line, n) =>
        n === index ? { ...line, ...change } : line,
      ),
    }));
    setMessage("");
  }

  return (
    <div className="grid min-w-0 gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
      <section className={card} aria-labelledby={id + "-library"}>
        <div className="flex items-center gap-3">
          <BookOpen className="size-6 shrink-0 md-ops-accent" aria-hidden="true" />
          <div>
            <h2 id={id + "-library"} className="text-xl font-black">
              Recipe library
            </h2>
            <p className="text-sm md-ops-muted">
              Saved production methods and ingredient quantities.
            </p>
          </div>
        </div>
        <label className="mt-5 block text-sm font-semibold">
          Find a recipe
          <input
            className={field}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Dish or brand"
          />
        </label>
        <div className="mt-4 space-y-2">
          {visible.map((recipe) => (
            <button
              key={recipe.recipe_id}
              type="button"
              disabled={busy}
              onClick={() => choose(recipe.menu_item_id)}
              aria-pressed={selected === recipe.menu_item_id}
              className={
                "w-full break-words rounded-xl border p-4 text-left " +
                (selected === recipe.menu_item_id ? "md-ops-selection" : "md-ops-border")
              }
            >
              <span className="text-xs font-bold md-ops-accent">
                {recipe.brand_name ?? "MealDeck"} · v{recipe.version}
              </span>
              <span className="mt-1 block font-bold">{recipe.item_name}</span>
              <span className="text-sm md-ops-muted">
                {recipe.ingredients.length} ingredients · {recipe.prep_minutes} minutes
              </span>
            </button>
          ))}
        </div>
        {!visible.length && (
          <p className="md-ops-empty mt-4 p-4 text-sm">
            {recipes.length
              ? "No recipes match this search."
              : "No recipes have been saved. Choose a dish to review or create its recipe."}
          </p>
        )}
        <p className="mt-4 text-sm md-ops-muted">
          Recipes do not publish customer ingredient or allergen declarations. Those require a
          separate food-information review.
        </p>
      </section>

      <section className={card} aria-labelledby={id + "-editor"} aria-busy={busy}>
        <h2 id={id + "-editor"} ref={heading} tabIndex={-1} className="text-xl font-black">
          {detail ? detail.item.name : "Recipe details"}
        </h2>
        <p className="mt-2 text-sm md-ops-muted">
          Recipe changes apply across kitchens. New saved versions capture the ingredient records as
          they were when saved.
        </p>
        <label className="mt-4 block text-sm font-semibold">
          Dish
          <select
            className={field}
            value={selected}
            disabled={busy}
            onChange={(event) => choose(event.target.value)}
          >
            <option value="">Choose a dish…</option>
            {products.map((item) => (
              <option key={item.id} value={item.id}>
                {item.brand ?? "MealDeck"} · {item.name}
              </option>
            ))}
          </select>
        </label>
        {requested && (
          <div
            className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950"
            role="alert"
          >
            <p>
              {uncertain
                ? "The last save is unconfirmed. Check this saved recipe before editing it again."
                : "Your recipe draft has unsaved changes."}{" "}
              Keep editing or explicitly discard it before changing dish.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                className={secondary}
                disabled={busy}
                onClick={() => setRequested(null)}
              >
                Keep editing recipe
              </button>
              <button
                type="button"
                className={secondary}
                disabled={busy}
                onClick={() => {
                  const next = requested;
                  setRequested(null);
                  setUncertain(false);
                  void load(next, false);
                }}
              >
                Discard draft and open dish
              </button>
            </div>
          </div>
        )}
        {selected && (
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              className={secondary}
              disabled={busy}
              onClick={() => void load(selected, true)}
            >
              <RefreshCcw className="mr-2 size-4" aria-hidden="true" />
              {pending === "load" ? "Loading recipe…" : "Reload saved recipe"}
            </button>
            {detail && protectedDraft && (
              <button
                type="button"
                className={secondary}
                disabled={busy}
                onClick={() => void load(selected, false)}
              >
                Discard recipe draft
              </button>
            )}
          </div>
        )}
        {error && (
          <p
            className="mt-4 break-words rounded-xl border border-red-300 bg-red-50 p-3 text-sm text-red-950"
            role="alert"
          >
            {error}
          </p>
        )}
        {message && (
          <p className="mt-4 rounded-xl md-ops-wash p-3 text-sm" role="status">
            {message}
          </p>
        )}
        {detail && (
          <>
            <p className="mt-4 text-sm" role="status">
              {detail.recipe
                ? `Saved version ${detail.recipe.recipeVersion}`
                : "No saved recipe yet"}
              {dirty ? " · Unsaved recipe draft" : ""}
              {mustReload ? " · Reload required before saving" : ""}
            </p>
            {sourceChanges.length > 0 && (
              <div
                className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950"
                role="alert"
              >
                <h3 className="font-bold">Ingredient sources changed</h3>
                <p className="mt-2">
                  Your draft keeps the ingredient records and units you reviewed. Compare these
                  current records before saving. Accepting a changed unit clears that line’s
                  quantity; it never converts the number.
                </p>
                <ul className="mt-3 space-y-2">
                  {sourceChanges.map((change) => (
                    <li className="break-words" key={change.ingredientId}>
                      <strong>{change.before?.name ?? "Previously unverified ingredient"}</strong>:
                      reviewed unit {change.before?.unit ?? "unknown"}; current{" "}
                      {change.after
                        ? `${change.after.name} (${change.after.unit})${change.after.active ? "" : " — archived"}`
                        : "record unavailable"}
                      .
                      <span className="block">
                        Current recorded allergens:{" "}
                        {change.after
                          ? change.after.allergens.join(", ") ||
                            "None listed; no allergen-free claim."
                          : "Unavailable."}
                        {change.quantityNeedsReview
                          ? " Enter a new quantity after accepting these records."
                          : " Review the changed source details and evidence."}
                      </span>
                    </li>
                  ))}
                </ul>
                <button
                  type="button"
                  className={secondary + " mt-3"}
                  disabled={busy || !canEdit}
                  onClick={() => {
                    const clearQuantities = sourceChanges.some(
                      (change) => change.quantityNeedsReview,
                    );
                    setDraft(acceptRecipeSourceReview(draft, draftSources, detail.sources));
                    setDraftSources(detail.sources);
                    setMessage(
                      clearQuantities
                        ? "Current ingredient sources accepted. Re-enter quantities for changed units before saving; other recipe fields are retained."
                        : "Current ingredient sources accepted. Review your retained recipe draft before saving.",
                    );
                  }}
                >
                  Use current ingredient sources
                </button>
              </div>
            )}
            <form
              className="mt-4"
              onSubmit={(event) => {
                event.preventDefault();
                void save();
              }}
            >
              <fieldset disabled={!canEdit || busy}>
                <legend className="sr-only">Recipe draft</legend>
                <div className="grid min-w-0 gap-4 sm:grid-cols-2">
                  <label className="text-sm font-semibold">
                    Recipe yield (portions)
                    <input
                      className={field}
                      inputMode="decimal"
                      value={draft.yieldUnits}
                      maxLength={20}
                      onChange={(event) => setDraft({ ...draft, yieldUnits: event.target.value })}
                    />
                  </label>
                  <label className="text-sm font-semibold">
                    Prep time (minutes)
                    <input
                      className={field}
                      inputMode="numeric"
                      value={draft.prepMinutes}
                      maxLength={4}
                      onChange={(event) => setDraft({ ...draft, prepMinutes: event.target.value })}
                    />
                  </label>
                  <label className="text-sm font-semibold sm:col-span-2">
                    Method and kitchen instructions
                    <textarea
                      className={field}
                      rows={6}
                      maxLength={12_000}
                      value={draft.instructions}
                      onChange={(event) => setDraft({ ...draft, instructions: event.target.value })}
                    />
                  </label>
                </div>
                <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
                  <h3 className="font-bold">Ingredients and quantities</h3>
                  {canEdit && (
                    <button
                      type="button"
                      className={secondary}
                      disabled={draft.ingredients.length >= 60}
                      onClick={() =>
                        setDraft({
                          ...draft,
                          ingredients: [
                            ...draft.ingredients,
                            { ingredientId: "", quantity: "", wastePercent: "0" },
                          ],
                        })
                      }
                    >
                      <Plus className="mr-1 size-4" aria-hidden="true" />
                      Add recipe ingredient
                    </button>
                  )}
                </div>
                {detail.sourcesTruncated && (
                  <p className="mt-2 text-sm md-ops-muted">
                    The first {detail.sourceLimit} ingredient records and every current recipe
                    ingredient are available here. Ask an administrator if a required ingredient is
                    missing.
                  </p>
                )}
                <div className="mt-3 space-y-3">
                  {draft.ingredients.map((line, index) => {
                    const source =
                      draftSources.find(
                        (ingredient) => ingredient.ingredientId === line.ingredientId,
                      ) ??
                      detail.sources.find(
                        (ingredient) => ingredient.ingredientId === line.ingredientId,
                      );
                    return (
                      <div className="min-w-0 rounded-xl border md-ops-border p-3" key={index}>
                        <label className="block text-sm font-semibold">
                          Ingredient {index + 1}
                          <select
                            className={field}
                            value={line.ingredientId}
                            onChange={(event) =>
                              changeLine(index, { ingredientId: event.target.value })
                            }
                          >
                            <option value="">Choose ingredient…</option>
                            {line.ingredientId && !source && (
                              <option value={line.ingredientId}>
                                Unavailable ingredient — choose another
                              </option>
                            )}
                            {source &&
                              !detail.sources.some(
                                (entry) => entry.ingredientId === source.ingredientId,
                              ) && (
                                <option value={source.ingredientId}>
                                  {source.name} ({source.unit}) · Current record unavailable
                                </option>
                              )}
                            {detail.sources
                              .map((ingredient) =>
                                ingredient.ingredientId === line.ingredientId && source
                                  ? source
                                  : ingredient,
                              )
                              .filter(
                                (ingredient) =>
                                  ingredient.active ||
                                  ingredient.ingredientId === line.ingredientId,
                              )
                              .sort((a, b) => a.name.localeCompare(b.name, "en-GB"))
                              .map((ingredient) => (
                                <option
                                  key={ingredient.ingredientId}
                                  value={ingredient.ingredientId}
                                >
                                  {ingredient.name} ({ingredient.unit})
                                  {!ingredient.active ? " · Archived" : ""}
                                </option>
                              ))}
                          </select>
                        </label>
                        <div className="mt-3 grid min-w-0 grid-cols-2 gap-3">
                          <label className="text-sm font-semibold">
                            Quantity {index + 1} {source ? `(${source.unit})` : ""}
                            <input
                              className={field}
                              inputMode="decimal"
                              value={line.quantity}
                              maxLength={20}
                              onChange={(event) =>
                                changeLine(index, { quantity: event.target.value })
                              }
                            />
                          </label>
                          <label className="text-sm font-semibold">
                            Waste percentage {index + 1}
                            <input
                              className={field}
                              inputMode="decimal"
                              value={line.wastePercent}
                              maxLength={10}
                              onChange={(event) =>
                                changeLine(index, { wastePercent: event.target.value })
                              }
                            />
                          </label>
                        </div>
                        {source && (
                          <p className="mt-2 break-words text-sm md-ops-muted">
                            Reviewed ingredient allergens:{" "}
                            {source.allergens.length
                              ? source.allergens.join(", ")
                              : "None listed; this is not an allergen-free declaration."}
                            {!source.active
                              ? " This ingredient is archived. Remove or replace it before saving."
                              : ""}
                          </p>
                        )}
                        {canEdit && (
                          <button
                            type="button"
                            className={secondary + " mt-3"}
                            aria-label={`Remove recipe ingredient ${index + 1}`}
                            onClick={() =>
                              setDraft({
                                ...draft,
                                ingredients: draft.ingredients.filter((_, n) => n !== index),
                              })
                            }
                          >
                            <Trash2 className="mr-1 size-4" aria-hidden="true" />
                            Remove ingredient
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </fieldset>
              <p className="mt-4 text-sm md-ops-muted">
                Quantities use g, ml or each, with up to three decimal places. Waste uses up to two.
                The draft retains the ingredient records and units you reviewed. Reload checks
                current sources before another save.
              </p>
              {canEdit ? (
                <button
                  type="submit"
                  className={primary + " mt-4"}
                  disabled={
                    busy || mustReload || sourceChanges.length > 0 || (!dirty && !!detail.recipe)
                  }
                >
                  {pending === "save" ? "Saving recipe…" : "Save recipe version"}
                </button>
              ) : (
                <p className="mt-4 text-sm md-ops-muted">
                  Your role can read this recipe. Global recipe permission is required to save
                  changes.
                </p>
              )}
            </form>
            {detail.recipe && (
              <details className="mt-5 rounded-xl border md-ops-border p-4">
                <summary className="cursor-pointer py-1 font-bold">
                  Latest saved recipe — compare with draft
                </summary>
                <RecipeValues snapshot={detail.recipe} captured={true} />
                <p className="mt-3 text-sm md-ops-muted">
                  These are the saved quantities with current ingredient metadata. Historical
                  captures appear separately below.
                </p>
              </details>
            )}
            <section
              className="mt-6 border-t md-ops-divider pt-5"
              aria-labelledby={id + "-history"}
            >
              <h3 id={id + "-history"} className="flex items-center gap-2 font-bold">
                <History className="size-5" aria-hidden="true" />
                Saved recipe history
              </h3>
              <p className="mt-2 text-sm md-ops-muted">
                Captured versions retain ingredient metadata observed when that version was saved.
                Legacy archives contain quantities and instructions; historical ingredient names,
                units and allergens were not recorded.
              </p>
              <button
                type="button"
                className={secondary + " mt-3"}
                disabled={busy}
                onClick={() => void loadHistory(false)}
              >
                {pending === "history" ? "Loading history…" : "Load saved recipe history"}
              </button>
              {historyError && (
                <p role="alert" className="mt-3 break-words text-sm text-red-900">
                  {historyError}
                </p>
              )}
              {history && (
                <div className="mt-4 space-y-3">
                  {history.entries.map((entry) => (
                    <HistoryEntry key={entry.recipeVersion} entry={entry} />
                  ))}
                  {!history.entries.length && (
                    <p className="text-sm md-ops-muted">
                      No captured or archived versions are available.
                    </p>
                  )}
                  {history.nextBeforeVersion !== null && (
                    <button
                      type="button"
                      className={secondary}
                      disabled={busy}
                      onClick={() => void loadHistory(true)}
                    >
                      Load older recipe versions
                    </button>
                  )}
                </div>
              )}
            </section>
          </>
        )}
        {!selected && (
          <p className="mt-4 text-sm md-ops-muted">
            Choose a dish to load its current recipe, ingredient sources and saved history.
          </p>
        )}
      </section>
    </div>
  );
}

function RecipeValues({
  snapshot,
  captured,
}: {
  snapshot: RecipeHistoryEntry["snapshot"] | NonNullable<RecipeDetail["recipe"]>;
  captured: boolean;
}) {
  return (
    <div className="mt-3 space-y-3 text-sm">
      <p>
        Yield: {snapshot.yieldUnits} portions · Preparation: {snapshot.prepMinutes} minutes
      </p>
      <p className="whitespace-pre-wrap break-words">
        {snapshot.instructions || "No method recorded."}
      </p>
      <ul className="space-y-2">
        {snapshot.ingredients.map((line) => (
          <li className="break-words rounded-lg md-ops-wash p-3" key={line.ingredientId}>
            {captured && "name" in line ? (
              <>
                <strong>{line.name}</strong> · {line.quantity} {line.unit} · {line.wastePercent}%
                waste
                <span className="mt-1 block">
                  Recorded allergens:{" "}
                  {line.allergens.length
                    ? line.allergens.join(", ")
                    : "None listed; no allergen-free claim."}
                  {line.active ? "" : " · Archived source"}
                </span>
              </>
            ) : (
              <>
                <span className="block">Ingredient ID: {line.ingredientId}</span>
                {line.quantity} recorded units · {line.wastePercent}% waste
                <span className="mt-1 block">
                  Historical ingredient name, unit and allergens were not captured.
                </span>
              </>
            )}
          </li>
        ))}
      </ul>
      {!snapshot.ingredients.length && (
        <p className="md-ops-muted">No ingredient lines recorded.</p>
      )}
    </div>
  );
}

function HistoryEntry({ entry }: { entry: RecipeHistoryEntry }) {
  return (
    <details className="rounded-xl border md-ops-border p-3">
      <summary className="cursor-pointer py-1 font-semibold">
        Version {entry.recipeVersion} ·{" "}
        {entry.kind === "captured"
          ? "Ingredient metadata captured"
          : "Legacy archive — metadata incomplete"}
      </summary>
      <p className="mt-2 text-sm md-ops-muted">
        {entry.kind === "captured" ? "Saved" : "Archived"}:{" "}
        <time dateTime={entry.recordedAt}>
          {new Date(entry.recordedAt).toLocaleString("en-GB", { timeZone: "Europe/London" })}
        </time>{" "}
        · Europe/London
      </p>
      {entry.kind === "captured" && (
        <p className="mt-2 text-sm">Product name when saved: {entry.snapshot.itemName}</p>
      )}
      <RecipeValues snapshot={entry.snapshot} captured={entry.kind === "captured"} />
    </details>
  );
}
