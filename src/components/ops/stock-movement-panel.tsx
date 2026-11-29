import { useEffect, useId, useRef, useState } from "react";
import { AlertCircle, RefreshCcw } from "lucide-react";
import { opsRpc } from "@/lib/mealdeck-ops-browser";
import type { OpsIngredient } from "@/lib/mealdeck-ops-types";
import {
  STOCK_MOVEMENT_REASONS,
  formatStockQuantity,
  parseStockMovementList,
  parseStockQuantity,
  sameStockSource,
  stockMovementDetailsSchema,
  stockRecordArguments,
  type StockMovementList,
  type StockMovementReason,
  type StockSource,
} from "@/lib/mealdeck-stock-movement";
import {
  clearStockMovementDraft,
  parseStockMovementResult,
  readStockMovementDraft,
  saveStockMovementDraft,
  type StockMovementDraft,
} from "@/lib/mealdeck-stock-movement-recovery";

export type StockMovementPanelProps = {
  tenantId: string;
  locationId: string;
  staffUserId: string;
  ingredients: OpsIngredient[];
  canManage: boolean;
  reload: () => Promise<void>;
  notice: (message: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
};
const card = "md-ops-card min-w-0 p-5";
const field = "md-ops-field mt-2 w-full";
const secondary = "md-ops-button md-ops-secondary";
const primary = "md-ops-button md-ops-primary";
const readableReason = (value: string) => value.replaceAll("_", " ");
const recordedTime = (value: string) =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));

/** A different staff actor or kitchen gets a new recovery and request lifecycle. */
export function StockMovementPanel(props: StockMovementPanelProps) {
  return (
    <StockMovementWorkspace
      key={`${props.tenantId}:${props.locationId}:${props.staffUserId}`}
      {...props}
    />
  );
}

function StockMovementWorkspace({
  tenantId,
  locationId,
  staffUserId,
  ingredients,
  canManage,
  reload,
  notice,
  onDirtyChange,
}: StockMovementPanelProps) {
  const scope = { tenantId, locationId, actorId: staffUserId };
  const id = useId();
  const [ingredientId, setIngredientId] = useState("");
  const [quantity, setQuantity] = useState("");
  const [reason, setReason] = useState<StockMovementReason>("purchase");
  const [note, setNote] = useState("");
  const [entrySource, setEntrySource] = useState<StockSource | null>(null);
  const [requestedIngredient, setRequestedIngredient] = useState<string | null>(null);
  const [history, setHistory] = useState<StockMovementList | null>(null);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [pending, setPending] = useState<StockMovementDraft | null>(null);
  const [booted, setBooted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [storageBlocked, setStorageBlocked] = useState(false);
  const active = useRef(false),
    submitting = useRef(false),
    historyGeneration = useRef(0);
  const selectedId = useRef(ingredientId);
  selectedId.current = ingredientId;
  const selected = ingredients.find((entry) => entry.ingredient_id === ingredientId);
  const unsent = !!quantity || !!note || reason !== "purchase";

  useEffect(() => {
    onDirtyChange?.(!!pending || unsent);
  }, [pending, unsent, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  useEffect(() => {
    if (!pending && !unsent) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [pending, unsent]);

  async function loadHistory(id: string) {
    const generation = ++historyGeneration.current;
    setHistoryBusy(true);
    setHistoryError("");
    try {
      const raw = await opsRpc("mealdeck_ops_stock_movement_list", {
        p_tenant: tenantId,
        p_location: locationId,
        p_ingredient: id,
      });
      const result = parseStockMovementList(raw, { tenantId, locationId, ingredientId: id });
      if (!active.current || generation !== historyGeneration.current || selectedId.current !== id)
        return;
      if (entrySource && !sameStockSource(entrySource, result.ingredient)) {
        setMessage(
          "The ingredient details changed. Your unsent details are retained with their original unit. Review the current source before recording another movement.",
        );
      }
      setEntrySource(
        (previous) =>
          previous ?? {
            name: result.ingredient.name,
            unit: result.ingredient.unit,
            updatedAt: result.ingredient.updatedAt,
          },
      );
      setHistory(result);
    } catch (failure) {
      if (active.current && generation === historyGeneration.current && selectedId.current === id) {
        setHistory(null);
        setHistoryError(
          failure instanceof Error
            ? failure.message
            : "The movement history could not be loaded. No new movement can be sent yet.",
        );
      }
    } finally {
      if (active.current && generation === historyGeneration.current) setHistoryBusy(false);
    }
  }

  async function run(draft: StockMovementDraft, action: "record" | "status" | "close") {
    if (submitting.current || !canManage) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      if (action === "record") {
        saveStockMovementDraft(window.sessionStorage, draft);
        setPending(draft);
      }
      const raw =
        action === "record"
          ? await opsRpc("mealdeck_ops_record_stock_v2", stockRecordArguments(draft, draft))
          : await opsRpc("mealdeck_ops_stock_request_status", {
              p_tenant: tenantId,
              p_location: locationId,
              p_request: draft.requestId,
              p_close: action === "close",
            });
      const result = parseStockMovementResult(raw, draft);
      if (!active.current) return;
      if (result.state === "not_recorded") {
        setMessage(
          "No movement is recorded for this request yet. Retry the same request, or close it before changing the details.",
        );
        return;
      }
      clearStockMovementDraft(window.sessionStorage, draft);
      setPending(null);
      setQuantity("");
      setNote("");
      setReason("purchase");
      const text =
        result.state === "recorded"
          ? "Stock movement recorded once. It is an operating record, not confirmation of physical stock or a supplier payment."
          : "The unused stock request is closed. No movement was created for it.";
      setMessage(text);
      notice(text);
      if (result.state === "recorded") {
        try {
          await reload();
        } catch {
          if (active.current) setMessage(text + " Reload the stock view to refresh its records.");
        }
        if (active.current && selectedId.current === draft.ingredientId)
          void loadHistory(draft.ingredientId);
      }
    } catch (failure) {
      if (active.current) {
        setError(
          failure instanceof Error
            ? failure.message
            : "The stock result is unknown. Keep the saved request and check it again.",
        );
        try {
          setPending(readStockMovementDraft(window.sessionStorage, scope));
        } catch {
          setStorageBlocked(true);
        }
      }
    } finally {
      submitting.current = false;
      if (active.current) setBusy(false);
    }
  }

  useEffect(() => {
    active.current = true;
    try {
      const saved = readStockMovementDraft(window.sessionStorage, scope);
      setPending(saved);
      setBooted(true);
      if (saved) {
        setIngredientId(saved.ingredientId);
        if (canManage) void run(saved, "status");
      }
    } catch (failure) {
      setStorageBlocked(true);
      setError(
        failure instanceof Error
          ? failure.message
          : "Stock recovery is unavailable in this browser tab.",
      );
    }
    return () => {
      active.current = false;
    };
    // Scope changes remount the component. Mount only checks saved requests;
    // it never automatically resends a movement.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!ingredientId) {
      historyGeneration.current++;
      setHistory(null);
      setHistoryBusy(false);
      return;
    }
    void loadHistory(ingredientId);
    // A parent refresh can update current metadata, but entrySource remains
    // bound to the original unsent quantity until an explicit reset.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ingredientId, selected?.name, selected?.base_unit, selected?.active]);

  const source = history?.ingredient.ingredientId === ingredientId ? history.ingredient : null;
  const sourceMatchesParent =
    !selected ||
    !source ||
    (selected.name === source.name &&
      selected.base_unit === source.unit &&
      selected.active === source.active);
  const sourceNeedsReview = !!source && !!entrySource && !sameStockSource(source, entrySource);
  const canRecord =
    canManage &&
    booted &&
    !busy &&
    !historyBusy &&
    !storageBlocked &&
    !pending &&
    !!source?.active &&
    history?.locationActive === true &&
    sourceMatchesParent &&
    !sourceNeedsReview &&
    !!entrySource;
  const canEditDraft = canManage && booted && !busy && !storageBlocked && !pending && !!entrySource;
  function resetEntry() {
    setQuantity("");
    setNote("");
    setReason("purchase");
    setError("");
    setRequestedIngredient(null);
    setEntrySource(
      source ? { name: source.name, unit: source.unit, updatedAt: source.updatedAt } : null,
    );
    setMessage("Unsent movement details discarded. No stock movement was created.");
  }
  function chooseIngredient(next: string) {
    historyGeneration.current++;
    setHistory(null);
    setEntrySource(null);
    setHistoryError("");
    setQuantity("");
    setNote("");
    setReason("purchase");
    setIngredientId(next);
    setRequestedIngredient(null);
    setError("");
    setMessage("");
  }
  const options =
    pending && !ingredients.some((entry) => entry.ingredient_id === pending.ingredientId)
      ? [
          {
            ingredient_id: pending.ingredientId,
            name: pending.source.name,
            base_unit: pending.source.unit,
            active: false,
          },
          ...ingredients,
        ]
      : ingredients;

  return (
    <div className="min-w-0 space-y-5">
      <section className={card} aria-busy={busy || historyBusy}>
        <h2 className="text-lg font-black">Stock movements</h2>
        <p className="mt-1 text-sm md-ops-muted">
          Record a generic change in an ingredient's base unit. This does not post a supplier
          invoice, deduct a recipe automatically or change customer menu availability.
        </p>
        <label className="mt-4 block text-sm font-semibold">
          Ingredient for movement history
          <select
            className={field}
            value={ingredientId}
            disabled={busy || !!pending}
            onChange={(event) => {
              if (unsent) setRequestedIngredient(event.target.value);
              else chooseIngredient(event.target.value);
            }}
          >
            <option value="">Select ingredient…</option>
            {options.map((entry) => (
              <option key={entry.ingredient_id} value={entry.ingredient_id}>
                {entry.name} ({entry.base_unit}){entry.active ? "" : " · archived"}
              </option>
            ))}
          </select>
        </label>
        {requestedIngredient !== null && (
          <div
            className="mt-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"
            role="alert"
          >
            <p>
              You have an unsent movement for this ingredient. Discard it before selecting another
              ingredient?
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                className={secondary}
                type="button"
                onClick={() => setRequestedIngredient(null)}
              >
                Keep current movement
              </button>
              <button
                className={secondary}
                type="button"
                onClick={() => chooseIngredient(requestedIngredient)}
              >
                Discard unsent movement and switch
              </button>
            </div>
          </div>
        )}
        {ingredientId && (
          <button
            className={secondary + " mt-3"}
            type="button"
            disabled={historyBusy || busy}
            onClick={() => void loadHistory(ingredientId)}
          >
            <RefreshCcw className="size-4" aria-hidden="true" />
            Reload ingredient and history
          </button>
        )}
        {source && (
          <p className="mt-3 rounded-xl md-ops-wash p-3 text-sm">
            Current ingredient: <strong>{source.name}</strong> · Base unit:{" "}
            <strong>{source.unit}</strong>
            {!source.active ? " · Archived; new movements are unavailable." : ""}
            {!history?.locationActive
              ? " This kitchen is inactive; only saved records can be recovered."
              : ""}
          </p>
        )}
        {historyError && (
          <p className="mt-3 rounded-xl bg-red-50 p-3 text-sm text-red-800" role="alert">
            {historyError}
          </p>
        )}
        {!sourceMatchesParent && (
          <p className="mt-3 rounded-xl md-ops-wash p-3 text-sm" role="status">
            The ingredient details changed. Reload the ingredient and review its unit before
            recording stock.
          </p>
        )}
        {sourceNeedsReview && !pending && (
          <div
            className="mt-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"
            role="status"
          >
            <p>
              Your unsent quantity still uses{" "}
              <strong>
                {entrySource?.name} ({entrySource?.unit})
              </strong>
              . The source has changed. Using the current ingredient details clears the unsent
              quantity and reference.
            </p>
            <button
              className={secondary + " mt-3"}
              type="button"
              disabled={busy || historyBusy || !sourceMatchesParent}
              onClick={resetEntry}
            >
              Use current ingredient details
            </button>
          </div>
        )}
        {pending ? (
          <div className="mt-4 space-y-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950">
            <h3 className="font-bold">Saved stock movement awaiting confirmation</h3>
            <p className="break-words text-sm">
              <strong>{pending.source.name}</strong> ·{" "}
              {formatStockQuantity(pending.deltaThousandths, true)} {pending.source.unit} ·{" "}
              {readableReason(pending.reason)}
            </p>
            {pending.note && <p className="break-words text-sm">{pending.note}</p>}
            <p className="text-sm">
              Keep this tab open until resolved. Every retry uses the original ingredient snapshot
              and request. A changed or archived ingredient does not prevent recovery of a movement
              that already recorded.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                className={secondary}
                type="button"
                disabled={busy || storageBlocked || !canManage}
                onClick={() => void run(pending, "status")}
              >
                Check saved stock request
              </button>
              <button
                className={primary}
                type="button"
                disabled={busy || storageBlocked || !canManage}
                onClick={() => void run(pending, "record")}
              >
                Retry same stock movement
              </button>
              <button
                className={secondary}
                type="button"
                disabled={busy || storageBlocked || !canManage}
                onClick={() => void run(pending, "close")}
              >
                Close unused stock request
              </button>
            </div>
            {!canManage && (
              <p className="text-sm">
                Current inventory write access is required to check, retry or close this saved
                request.
              </p>
            )}
          </div>
        ) : canManage ? (
          <form
            className="mt-4 space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (!canRecord || !source || !entrySource || submitting.current) return;
              try {
                const details = stockMovementDetailsSchema.safeParse({
                  ingredientId,
                  source: entrySource,
                  deltaThousandths: parseStockQuantity(quantity),
                  reason,
                  note: note.trim(),
                });
                if (!details.success)
                  throw new Error(
                    "Check the movement type and quantity sign. Opening, purchase and transfer in are positive; production, waste and transfer out are negative. Notes allow up to 300 plain-text characters.",
                  );
                void run(
                  { ...details.data, ...scope, version: 1, requestId: crypto.randomUUID() },
                  "record",
                );
              } catch (failure) {
                setError(
                  failure instanceof Error ? failure.message : "Check the stock movement details.",
                );
              }
            }}
          >
            <label className="block text-sm font-semibold">
              Quantity change (+ or −)
              <input
                className={field}
                inputMode="decimal"
                value={quantity}
                required
                disabled={!canEditDraft}
                onChange={(event) => setQuantity(event.target.value)}
                aria-describedby={id + "-quantity-help"}
              />
            </label>
            <p id={id + "-quantity-help"} className="text-xs md-ops-muted">
              Use up to three decimal places in the checked base unit, for example 0.125. The
              maximum is 1,000,000 in either direction; no value is rounded.
            </p>
            <label className="block text-sm font-semibold">
              Stock movement type
              <select
                className={field}
                value={reason}
                disabled={!canEditDraft}
                onChange={(event) => setReason(event.target.value as StockMovementReason)}
              >
                {STOCK_MOVEMENT_REASONS.map((value) => (
                  <option key={value} value={value}>
                    {readableReason(value)}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-sm font-semibold">
              Stock reason / reference
              <input
                className={field}
                value={note}
                maxLength={300}
                disabled={!canEditDraft}
                onChange={(event) => setNote(event.target.value)}
              />
            </label>
            <div className="flex flex-wrap gap-2">
              <button className={primary} type="submit" disabled={!canRecord}>
                Record stock movement
              </button>
              {unsent && (
                <button className={secondary} type="button" disabled={busy} onClick={resetEntry}>
                  Discard unsent movement
                </button>
              )}
            </div>
            {!ingredientId && (
              <p className="text-sm md-ops-muted">
                Select an ingredient to load its current unit before recording a movement.
              </p>
            )}
          </form>
        ) : (
          <p className="mt-4 text-sm md-ops-muted">
            You can review the movement history. Inventory write access is required to record a
            movement.
          </p>
        )}
        {message && (
          <p role="status" className="mt-3 text-sm">
            {message}
          </p>
        )}
        {error && (
          <p
            role="alert"
            className="mt-3 flex items-start gap-2 rounded-xl bg-red-50 p-3 text-sm text-red-800"
          >
            <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            {error}
          </p>
        )}
      </section>
      <section className={card}>
        <h2 className="text-lg font-black">Recent recorded movements</h2>
        <p className="mt-1 text-sm md-ops-muted">
          Recorded activity for the selected ingredient and kitchen. This list is not a stock
          balance or evidence of the quantity physically on hand. Times use Europe/London.
        </p>
        {history && (
          <p className="mt-3 rounded-xl md-ops-wash p-3 text-sm" role="status">
            Showing {history.rows.length} of {history.count} recorded movements.
            {history.truncated
              ? " Only the latest 100 are shown; older records remain in the ledger. This is not a complete export."
              : " All recorded movements for this ingredient are shown."}
          </p>
        )}
        {history && history.rows.some((row) => !row.snapshot) && (
          <p className="mt-3 text-sm md-ops-muted">
            Some earlier movements have no saved ingredient name or unit. Current ingredient details
            are not substituted for missing historical evidence.
          </p>
        )}
        <div
          className="mt-4 overflow-x-auto rounded-xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          role="region"
          aria-label="Recent stock movement records"
          tabIndex={0}
        >
          <table className="min-w-full text-sm">
            <caption className="sr-only">
              Recent recorded stock movements for the selected ingredient
            </caption>
            <thead className="text-left md-ops-muted">
              <tr>
                {["Recorded", "Saved ingredient", "Change", "Type", "Reference"].map((label) => (
                  <th className="px-3 py-3" scope="col" key={label}>
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {history?.rows.map((row) => (
                <tr key={row.movementId} className="border-t md-ops-divider">
                  <td className="whitespace-nowrap px-3 py-3">
                    <time dateTime={row.recordedAt}>{recordedTime(row.recordedAt)}</time>
                  </td>
                  <td className="min-w-36 break-words px-3 py-3">
                    {row.snapshot?.name ?? "Historical name not saved"}
                  </td>
                  <td className="whitespace-nowrap px-3 py-3 font-semibold">
                    {formatStockQuantity(row.deltaThousandths, true)}{" "}
                    {row.snapshot?.unit ?? "(unit not saved)"}
                  </td>
                  <td className="px-3 py-3">{readableReason(row.reason)}</td>
                  <td className="min-w-32 break-words px-3 py-3">{row.note || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!history || history.rows.length === 0 ? (
          <p className="md-ops-empty mt-4 p-4 text-sm">
            {history
              ? "No movements are recorded for this ingredient and kitchen."
              : "Select an ingredient and load its movement history."}
          </p>
        ) : null}
      </section>
    </div>
  );
}
