import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import {
  readFoodReviewQueue,
  type FoodReviewQueueFilters,
  type FoodReviewQueuePage,
} from "@/lib/mealdeck-food-review-queue";
import type { OpsFoodInformation } from "@/lib/mealdeck-food-information";
import { FoodInformationPanel } from "./food-information-panel";
import "./food-review-centre.css";

export type FoodReviewCentreProps = {
  tenantId: string;
  locationId: string;
  staffUserId: string;
  canEdit: boolean;
  disabled?: boolean;
  refreshVersion?: number | string;
  onDirtyChange?: (dirty: boolean) => void;
  onBusyChange?: (busy: boolean) => void;
  onSaved?: (record: OpsFoodInformation) => void;
};

type QueueRow = FoodReviewQueuePage["rows"][number];
const initialFilters = (): FoodReviewQueueFilters => ({
  state: "all",
  search: "",
  brandId: null,
});
const stateLabels: Record<QueueRow["state"], string> = {
  empty: "No declaration",
  draft: "Draft",
  stale: "Review required again",
  reviewed: "Reviewed base dish",
};
const filters: Array<{ state: FoodReviewQueueFilters["state"]; label: string }> = [
  { state: "all", label: "All products" },
  { state: "stale", label: "Review required again" },
  { state: "empty", label: "No declaration" },
  { state: "draft", label: "Drafts" },
  { state: "reviewed", label: "Reviewed" },
];

/** Actor and kitchen changes create a new editor only after the workspace guard. */
export function FoodReviewCentre(props: FoodReviewCentreProps) {
  return (
    <ReviewCentre key={`${props.staffUserId}:${props.tenantId}:${props.locationId}`} {...props} />
  );
}

function ReviewCentre({
  tenantId,
  locationId,
  staffUserId,
  canEdit,
  disabled = false,
  refreshVersion,
  onDirtyChange,
  onBusyChange,
  onSaved,
}: FoodReviewCentreProps) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [applied, setApplied] = useState<FoodReviewQueueFilters>(initialFilters);
  const [page, setPage] = useState<FoodReviewQueuePage | null>(null);
  const [rows, setRows] = useState<QueueRow[]>([]);
  const [error, setError] = useState("");
  const [queueBusy, setQueueBusy] = useState(false);
  const [editorBusy, setEditorBusy] = useState(false);
  const [editorDirty, setEditorDirty] = useState(false);
  const [selected, setSelected] = useState<QueueRow | null>(null);
  const [requested, setRequested] = useState<QueueRow | null>(null);
  const [focusVersion, setFocusVersion] = useState(0);
  const [editorRefresh, setEditorRefresh] = useState(0);
  const generation = useRef(0);
  const loadedRows = useRef<QueueRow[]>([]);
  const callbacks = useRef({ onDirtyChange, onBusyChange, onSaved });
  callbacks.current = { onDirtyChange, onBusyChange, onSaved };
  const editorHeading = useRef<HTMLHeadingElement>(null);
  const busy = queueBusy || editorBusy;

  useEffect(() => {
    onDirtyChange?.(editorDirty);
  }, [editorDirty, onDirtyChange]);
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
    if (!focusVersion) return;
    editorHeading.current?.focus({ preventScroll: true });
    editorHeading.current?.scrollIntoView({ block: "start", behavior: "auto" });
  }, [focusVersion]);

  const readQueue = useCallback(
    async (previous: FoodReviewQueuePage | null = null) => {
      const cycle = ++generation.current;
      setQueueBusy(true);
      setError("");
      if (!previous) {
        setPage(null);
        setRows([]);
        loadedRows.current = [];
      }
      try {
        const next = await readFoodReviewQueue(
          { tenantId, locationId, actorId: staffUserId },
          applied,
          previous?.nextCursor ?? null,
        );
        if (cycle !== generation.current) return;
        const current = previous ? loadedRows.current : [];
        const seen = new Set(current.map((row) => row.itemId));
        if (next.rows.some((row) => seen.has(row.itemId)))
          throw new Error("The review list changed while paging. Refresh the queue to continue.");
        loadedRows.current = [...current, ...next.rows];
        setRows(loadedRows.current);
        setPage(next);
        setSelected((current) => {
          if (!current) return null;
          return next.rows.find((row) => row.itemId === current.itemId) ?? current;
        });
      } catch (reason) {
        if (cycle === generation.current)
          setError(
            reason instanceof Error ? reason.message : "The food review queue could not be loaded.",
          );
      } finally {
        if (cycle === generation.current) setQueueBusy(false);
      }
    },
    [tenantId, locationId, staffUserId, applied],
  );
  useEffect(() => {
    void readQueue();
  }, [readQueue, refreshVersion]);

  function applySearch(event: FormEvent) {
    event.preventDefault();
    setApplied((current) => ({ ...current, search: query.trim() }));
  }
  function select(row: QueueRow) {
    if (editorBusy || disabled) return;
    if (selected?.itemId === row.itemId) {
      setFocusVersion((value) => value + 1);
      return;
    }
    if (editorDirty) setRequested(row);
    else {
      setSelected(row);
      setRequested(null);
      setFocusVersion((value) => value + 1);
    }
  }
  const saved = useCallback(
    (record: OpsFoodInformation) => {
      setSelected((current) =>
        current?.itemId === record.itemId
          ? {
              ...current,
              itemName: record.itemName,
              revision: record.revision,
              basis: record.basis,
              reviewedAt: record.reviewedAt,
              updatedAt: record.updatedAt,
              state:
                record.status === "reviewed"
                  ? "reviewed"
                  : record.status === "needs_review"
                    ? "stale"
                    : "draft",
            }
          : current,
      );
      void readQueue();
      callbacks.current.onSaved?.(record);
    },
    [readQueue],
  );
  const selectedVisible = selected && rows.some((row) => row.itemId === selected.itemId);

  return (
    <section className="md-food-centre" aria-labelledby={id + "-heading"}>
      <header className="md-ops-card md-food-centre-intro">
        <div>
          <h2 id={id + "-heading"}>Food reviews</h2>
          <p>
            Find base-dish information that needs checking across the products you can access.
            Review current recipes and ingredient sources before approving each declaration.
          </p>
          <p className="md-ops-muted">
            A reviewed declaration does not publish a product or confirm optional sauces, sides,
            drinks and substitutions.
          </p>
        </div>
        <button
          type="button"
          className="md-ops-button md-ops-secondary"
          disabled={queueBusy || disabled}
          onClick={() => {
            setEditorRefresh((value) => value + 1);
            void readQueue();
          }}
        >
          {queueBusy ? "Refreshing reviews…" : "Refresh review queue"}
        </button>
      </header>

      <div className="md-food-centre-layout">
        <section className="md-ops-card md-food-queue" aria-label="Food review queue">
          <form className="md-food-queue-search" onSubmit={applySearch}>
            <label htmlFor={id + "-search"}>Search food reviews</label>
            <div>
              <input
                id={id + "-search"}
                className="md-ops-field"
                value={query}
                maxLength={100}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Product or brand"
              />
              <button className="md-ops-button md-ops-secondary" type="submit">
                Search
              </button>
            </div>
          </form>
          <label className="md-food-queue-brand" htmlFor={id + "-brand"}>
            Review brand
            <select
              id={id + "-brand"}
              className="md-ops-field"
              value={applied.brandId ?? ""}
              onChange={(event) =>
                setApplied((current) => ({ ...current, brandId: event.target.value || null }))
              }
            >
              <option value="">All accessible brands</option>
              {page?.brandOptions.map((brand) => (
                <option key={brand.brandId} value={brand.brandId}>
                  {brand.brandName}
                </option>
              ))}
            </select>
          </label>
          {page?.brandsTruncated && (
            <p className="md-ops-muted text-sm">
              Showing {page.brandOptions.length} of {page.brandCount} brands. Search products to
              find records in other accessible brands.
            </p>
          )}
          <div className="md-food-queue-filters" aria-label="Filter food review state">
            {filters.map(({ state, label }) => (
              <button
                key={state}
                type="button"
                className="md-menu-status-filter"
                aria-pressed={applied.state === state}
                onClick={() => setApplied((current) => ({ ...current, state }))}
              >
                {label}
                {page && <span>{state === "all" ? page.counts.total : page.counts[state]}</span>}
              </button>
            ))}
          </div>
          <p className="md-food-queue-counts md-ops-muted" role="status">
            {queueBusy
              ? "Loading authorised food reviews…"
              : page
                ? `${page.matchingCount} matching products · ${rows.length} loaded`
                : "Food review counts are unavailable."}
          </p>
          {page && (
            <p className="md-ops-muted text-xs">
              Counts cover this authorised kitchen scope. Checked{" "}
              <time dateTime={page.checkedAt}>
                {new Date(page.checkedAt).toLocaleString("en-GB", { timeZone: "Europe/London" })}
              </time>{" "}
              UK time. Records may change while you page through the list.
            </p>
          )}
          {error && (
            <p className="md-menu-review" role="alert">
              {error}
            </p>
          )}
          {!queueBusy && page && rows.length === 0 && (
            <p className="md-food-queue-empty">No products match these food review filters.</p>
          )}
          <ul className="md-food-queue-list">
            {rows.map((row) => (
              <li key={row.itemId} className={selected?.itemId === row.itemId ? "is-selected" : ""}>
                <p className="md-food-queue-brand-name">{row.brandName ?? "Unassigned brand"}</p>
                <h3>{row.itemName}</h3>
                <p className="md-food-queue-status">{stateLabels[row.state]}</p>
                <p className="md-ops-muted text-sm">
                  {row.categoryName ?? "Unassigned category"} ·{" "}
                  {row.productActive ? "Active product" : "Inactive product"}
                </p>
                {row.state === "stale" && (
                  <p className="md-ops-muted text-sm">
                    {row.comparison.coverage === "legacy"
                      ? "Earlier approval has no captured source detail. Review the current sources."
                      : "The product, recipe or ingredient sources changed after review."}
                  </p>
                )}
                <button
                  type="button"
                  className="md-ops-button md-ops-secondary"
                  disabled={editorBusy || disabled}
                  onClick={() => select(row)}
                  aria-label={`${canEdit ? "Review" : "View food information for"} ${row.itemName}`}
                >
                  {canEdit ? "Open review" : "View food information"}
                </button>
              </li>
            ))}
          </ul>
          {page?.nextCursor && (
            <button
              type="button"
              className="md-ops-button md-ops-secondary md-food-load-more"
              disabled={queueBusy || !!error || disabled}
              onClick={() => void readQueue(page)}
            >
              Load more food reviews
            </button>
          )}
        </section>

        <section className="md-ops-card md-food-selected" aria-label="Selected food review">
          <h2 ref={editorHeading} tabIndex={-1}>
            {selected?.itemName ?? "Choose a product to review"}
          </h2>
          {selected && !selectedVisible && !queueBusy && (
            <p className="md-ops-muted text-sm">
              This product is outside the loaded queue results. Its open review is retained.
            </p>
          )}
          {requested && (
            <div className="md-menu-review" role="alert">
              <h3>Keep the current food review?</h3>
              <p>
                Your draft or unchecked save belongs to {selected?.itemName}. Keep it open, or
                explicitly discard it before opening {requested.itemName}. Discarding this local
                draft does not withdraw a declaration that may already have been saved.
              </p>
              <div className="md-menu-button-row">
                <button
                  type="button"
                  className="md-ops-button md-ops-secondary"
                  onClick={() => setRequested(null)}
                >
                  Keep editing food review
                </button>
                <button
                  type="button"
                  className="md-ops-button md-ops-secondary"
                  disabled={editorBusy || disabled}
                  onClick={() => {
                    setSelected(requested);
                    setRequested(null);
                    setEditorDirty(false);
                    setFocusVersion((value) => value + 1);
                  }}
                >
                  Discard draft and open review
                </button>
              </div>
            </div>
          )}
          {selected ? (
            <FoodInformationPanel
              key={selected.itemId}
              tenantId={tenantId}
              locationId={locationId}
              itemId={selected.itemId}
              canEdit={canEdit}
              disabled={disabled}
              initiallyOpen
              sourceVersion={JSON.stringify([selected.revision, selected.basis, selected.state])}
              refreshVersion={JSON.stringify([refreshVersion ?? null, editorRefresh])}
              onBusyChange={setEditorBusy}
              onDirtyChange={setEditorDirty}
              onSaved={saved}
            />
          ) : (
            <p className="md-ops-muted">
              Select a product to compare its current sources, inspect saved review history and
              prepare a declaration. Every publication needs its own human review.
            </p>
          )}
        </section>
      </div>
    </section>
  );
}
