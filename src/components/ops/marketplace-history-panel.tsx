import { useEffect, useRef, useState, type FormEvent } from "react";
import { AlertCircle, ArrowLeft, ArrowRight, History, Search } from "lucide-react";
import {
  marketplaceHistoryInputSchema,
  marketplaceHistoryMatchesRequest,
  marketplaceHistoryResultSchema,
  requestMarketplaceHistory,
  type MarketplaceHistoryCursor,
  type MarketplaceHistoryDetail,
  type MarketplaceHistoryList,
  type MarketplaceHistoryPlatform,
  type MarketplaceHistorySummary,
  type MarketplaceHistoryView,
} from "@/lib/mealdeck-marketplace-history";
import { MARKETPLACE_LABELS, MARKETPLACE_STATE_LABELS } from "@/lib/mealdeck-marketplace";
import { MarketplaceOrderCard } from "./marketplace-kitchen-panel";

const when = (at: string) =>
  new Date(at).toLocaleString("en-GB", {
    timeZone: "Europe/London",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
const money = (pence: number) =>
  new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" }).format(pence / 100);
const reviewLabels = {
  source_held: "Saved source needs review",
  acceptance_unconfirmed: "Acceptance confirmation not recorded",
  ready_unconfirmed: "Ready acknowledgement not recorded",
} as const;
type Filters = {
  platform: MarketplaceHistoryPlatform;
  view: MarketplaceHistoryView;
  reference: string;
};
type SearchState = {
  platform: MarketplaceHistoryPlatform;
  view: MarketplaceHistoryView;
  reference: string | null;
  cursor: MarketplaceHistoryCursor | null;
  serial: number;
};
type HistoryRequester = typeof requestMarketplaceHistory;
const defaults: Filters = { platform: "all", view: "needs_checking", reference: "" };

function readError(reason: unknown) {
  const message = reason instanceof Error ? reason.message : "";
  if (/sign in|session|verification|two-step/i.test(message))
    return "Your staff session needs verification. Sign in or complete two-step verification, then open saved history again.";
  if (/needs setup/i.test(message))
    return "Saved marketplace history needs setup for this kitchen. The active feed and original merchant apps remain available.";
  if (/cannot read|not permitted|permission|forbidden/i.test(message))
    return "Your current staff role cannot read saved history for this kitchen.";
  if (/record is unavailable|order is unavailable/i.test(message))
    return "This saved record is unavailable in your current kitchen. Return to the results and search again.";
  return "Saved marketplace history could not be verified. Search again or check the original merchant app.";
}

export function MarketplaceHistoryResults({
  page,
  onOpen,
}: {
  page: MarketplaceHistoryList;
  onOpen: (order: MarketplaceHistorySummary) => void;
}) {
  if (page.rows.length === 0)
    return (
      <p role="status" className="md-ops-card p-5 text-sm md-ops-muted">
        {page.view === "needs_checking"
          ? "No saved orders need checking for these filters. Choose All saved orders to see other records."
          : "No saved orders match these filters. Check the exact reference or choose another marketplace."}
      </p>
    );
  return (
    <ol aria-label="Saved marketplace results" className="space-y-3">
      {page.rows.map((order) => (
        <li key={order.orderId} className="md-ops-card min-w-0 space-y-3 p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-bold uppercase tracking-wide md-ops-muted">
                {MARKETPLACE_LABELS[order.platform]} · {order.brandName ?? order.stationName}
              </p>
              <h3 className="mt-1 break-all font-mono text-lg font-black md-ops-ink">
                {order.displayReference}
              </h3>
              <p className="mt-1 text-xs md-ops-muted [overflow-wrap:anywhere]">
                {order.stationName} · Placed{" "}
                <time dateTime={order.placedAt}>{when(order.placedAt)} UK</time>
              </p>
            </div>
            <p className="rounded-lg border px-3 py-2 text-sm font-bold md-ops-ink">
              Saved source: {MARKETPLACE_STATE_LABELS[order.platformState]}
            </p>
          </div>
          <p className="text-sm md-ops-text">Marketplace total {money(order.totalPence)}</p>
          {order.reviewReasons.length > 0 && (
            <ul
              aria-label="Saved review reasons"
              className="list-inside list-disc text-sm font-semibold text-amber-950"
            >
              {order.reviewReasons.map((reason) => (
                <li key={reason}>{reviewLabels[reason]}</li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="space-y-1 text-xs md-ops-muted">
              {order.acceptanceStatus === "confirmed" && <p>Acceptance confirmation saved</p>}
              {order.readySignalStatus === "acknowledged" && <p>Ready acknowledgement saved</p>}
              <p>
                Received <time dateTime={order.receivedAt}>{when(order.receivedAt)} UK</time>
              </p>
            </div>
            <button
              id={"marketplace-history-order-" + order.orderId}
              type="button"
              className="md-ops-button md-ops-secondary whitespace-normal text-left"
              aria-label={
                "View saved " +
                MARKETPLACE_LABELS[order.platform] +
                " order " +
                order.displayReference
              }
              onClick={() => onOpen(order)}
            >
              View saved order <ArrowRight size={16} aria-hidden="true" />
            </button>
          </div>
        </li>
      ))}
    </ol>
  );
}

export function MarketplaceHistoryDetailCard({ detail }: { detail: MarketplaceHistoryDetail }) {
  const order = detail.order;
  const acceptance = order.native_actions?.acceptance;
  const source = MARKETPLACE_LABELS[order.marketplace.platform];
  return (
    <div className="space-y-4">
      {detail.reviewReasons.length > 0 && (
        <section
          aria-label="Saved record needing review"
          className="md-ops-card space-y-2 p-4 text-sm"
        >
          <h3 className="font-bold md-ops-ink">Saved record needs checking</h3>
          <ul className="list-inside list-disc font-semibold text-amber-950">
            {detail.reviewReasons.map((reason) => (
              <li key={reason}>{reviewLabels[reason]}</li>
            ))}
          </ul>
          <p className="md-ops-text">
            Review the original merchant order. Opening this history never resends a request.
          </p>
        </section>
      )}
      <section
        aria-label="Saved marketplace acceptance"
        className="md-ops-card space-y-3 p-4 text-sm md-ops-text"
      >
        <h3 className="font-bold md-ops-ink">Saved acceptance record</h3>
        {acceptance ? (
          <>
            <p className="font-semibold">
              {acceptance.status === "confirmed"
                ? "Acceptance confirmation saved from " + source
                : "Acceptance request saved — source confirmation not recorded"}
            </p>
            <dl className="grid gap-3 sm:grid-cols-3">
              <div>
                <dt className="md-ops-muted">Requested</dt>
                <dd>
                  <time dateTime={acceptance.requested_at}>{when(acceptance.requested_at)} UK</time>
                </dd>
              </div>
              <div>
                <dt className="md-ops-muted">Source confirmation</dt>
                <dd>
                  {acceptance.confirmed_at ? (
                    <time dateTime={acceptance.confirmed_at}>
                      {when(acceptance.confirmed_at)} UK
                    </time>
                  ) : (
                    "Not recorded"
                  )}
                </dd>
              </div>
              <div>
                <dt className="md-ops-muted">Last saved check</dt>
                <dd>
                  {acceptance.last_checked_at ? (
                    <time dateTime={acceptance.last_checked_at}>
                      {when(acceptance.last_checked_at)} UK
                    </time>
                  ) : (
                    "Not recorded"
                  )}
                </dd>
              </div>
            </dl>
            <p className="text-xs md-ops-muted">
              The source status on the saved ticket remains separate from this earlier acceptance
              record.
            </p>
          </>
        ) : (
          <p>No MealDeck acceptance request is saved for this order.</p>
        )}
      </section>
      <MarketplaceOrderCard order={order} fresh={false} savedHistory />
    </div>
  );
}

/** A keyed session discards private in-memory results immediately on scope or
 * visibility changes. It has no storage, provider action or active-board path. */
export function MarketplaceHistoryPanel({
  tenantId,
  locationId,
  active = true,
  requestHistory = requestMarketplaceHistory,
}: {
  tenantId: string;
  locationId: string;
  active?: boolean;
  requestHistory?: HistoryRequester;
}) {
  if (!active)
    return (
      <p role="status" className="md-ops-card p-4 text-sm md-ops-muted">
        Open saved history from your current authorised kitchen.
      </p>
    );
  return (
    <MarketplaceHistorySession
      key={tenantId + ":" + locationId}
      tenantId={tenantId}
      locationId={locationId}
      requestHistory={requestHistory}
    />
  );
}

function MarketplaceHistorySession({
  tenantId,
  locationId,
  requestHistory,
}: {
  tenantId: string;
  locationId: string;
  requestHistory: HistoryRequester;
}) {
  const [filters, setFilters] = useState<Filters>({ ...defaults });
  const [search, setSearch] = useState<SearchState>({
    ...defaults,
    reference: null,
    cursor: null,
    serial: 0,
  });
  const [savedPage, setSavedPage] = useState<{
    search: SearchState;
    value: MarketplaceHistoryList;
  } | null>(null);
  const [needsSearch, setNeedsSearch] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<MarketplaceHistorySummary | null>(null);
  const [detail, setDetail] = useState<MarketplaceHistoryDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const listRequest = useRef<AbortController | null>(null);
  const detailRequest = useRef<AbortController | null>(null);
  const detailHeading = useRef<HTMLHeadingElement | null>(null);
  const returnFocus = useRef<string | null>(null);
  const page = !needsSearch && savedPage?.search === search ? savedPage.value : null;

  useEffect(() => {
    if (needsSearch) return;
    const controller = new AbortController();
    listRequest.current?.abort();
    detailRequest.current?.abort();
    listRequest.current = controller;
    detailRequest.current = null;
    setSavedPage(null);
    setSelected(null);
    setDetail(null);
    setDetailError("");
    setDetailLoading(false);
    setError("");
    setLoading(true);
    const input = {
      tenantId,
      locationId,
      action: "list" as const,
      platform: search.platform,
      view: search.view,
      reference: search.reference,
      cursor: search.cursor,
    };
    void (async () => {
      try {
        const result = marketplaceHistoryResultSchema.parse(
          await requestHistory(input, controller.signal),
        );
        if (controller.signal.aborted || listRequest.current !== controller) return;
        if (
          result.action !== "list" ||
          !marketplaceHistoryMatchesRequest(input, result, Date.now())
        )
          throw new Error("History response changed");
        setSavedPage({ search, value: result });
      } catch (reason) {
        if (!controller.signal.aborted && listRequest.current === controller)
          setError(readError(reason));
      } finally {
        if (!controller.signal.aborted && listRequest.current === controller) {
          listRequest.current = null;
          setLoading(false);
        }
      }
    })();
    return () => {
      controller.abort();
      if (listRequest.current === controller) listRequest.current = null;
      detailRequest.current?.abort();
      detailRequest.current = null;
    };
  }, [tenantId, locationId, search, requestHistory, needsSearch]);

  useEffect(() => {
    if (selected) detailHeading.current?.focus();
    else if (returnFocus.current) {
      document.getElementById("marketplace-history-order-" + returnFocus.current)?.focus();
      returnFocus.current = null;
    }
  }, [selected]);

  function invalidateReads() {
    listRequest.current?.abort();
    detailRequest.current?.abort();
    listRequest.current = null;
    detailRequest.current = null;
    setSavedPage(null);
    setSelected(null);
    setDetail(null);
    setDetailLoading(false);
    setDetailError("");
    setLoading(false);
    setError("");
    returnFocus.current = null;
  }
  function changeFilters(next: Filters) {
    invalidateReads();
    setFilters(next);
    setNeedsSearch(true);
  }
  function startSearch(event?: FormEvent, reset = false) {
    event?.preventDefault();
    const next = reset ? { ...defaults } : filters;
    const input = marketplaceHistoryInputSchema.safeParse({
      tenantId,
      locationId,
      action: "list",
      platform: next.platform,
      view: next.view,
      reference: next.reference.trim() || null,
      cursor: null,
    });
    invalidateReads();
    if (!input.success || input.data.action !== "list") {
      setNeedsSearch(true);
      setError("Enter the exact marketplace reference using up to 80 visible characters.");
      return;
    }
    setFilters({ ...next, reference: input.data.reference ?? "" });
    setNeedsSearch(false);
    setSearch({
      platform: input.data.platform,
      view: input.data.view,
      reference: input.data.reference,
      cursor: null,
      serial: search.serial + 1,
    });
  }
  function goToPage(cursor: MarketplaceHistoryCursor | null) {
    if (!page || loading || needsSearch) return;
    invalidateReads();
    setSearch({ ...search, cursor, serial: search.serial + 1 });
  }
  async function openOrder(order: MarketplaceHistorySummary) {
    if (!page || loading || needsSearch) return;
    detailRequest.current?.abort();
    const controller = new AbortController();
    detailRequest.current = controller;
    setSelected(order);
    setDetail(null);
    setDetailError("");
    setDetailLoading(true);
    const input = { tenantId, locationId, action: "detail" as const, orderId: order.orderId };
    try {
      const result = marketplaceHistoryResultSchema.parse(
        await requestHistory(input, controller.signal),
      );
      if (controller.signal.aborted || detailRequest.current !== controller) return;
      if (
        result.action !== "detail" ||
        !marketplaceHistoryMatchesRequest(input, result, Date.now()) ||
        result.order.marketplace.platform !== order.platform ||
        result.order.marketplace.display_reference !== order.displayReference ||
        result.order.revision < order.revision ||
        (result.order.preparation?.revision ?? 0) < order.preparationRevision ||
        (result.order.revision === order.revision &&
          result.order.marketplace.platform_state !== order.platformState)
      )
        throw new Error("History response changed");
      setDetail(result);
    } catch (reason) {
      if (!controller.signal.aborted && detailRequest.current === controller)
        setDetailError(readError(reason));
    } finally {
      if (!controller.signal.aborted && detailRequest.current === controller) {
        detailRequest.current = null;
        setDetailLoading(false);
      }
    }
  }
  function closeOrder() {
    detailRequest.current?.abort();
    detailRequest.current = null;
    returnFocus.current = selected?.orderId ?? null;
    setSelected(null);
    setDetail(null);
    setDetailLoading(false);
    setDetailError("");
  }

  return (
    <section aria-label="Saved marketplace history" className="space-y-4">
      <div className="md-ops-card space-y-4 p-4 sm:p-5">
        <header>
          <h2 className="flex items-center gap-2 text-xl font-black md-ops-ink">
            <History size={22} aria-hidden="true" /> Saved marketplace history
          </h2>
          <p className="mt-1 text-sm md-ops-muted">
            Find older orders and saved requests from Deliveroo, Uber Eats and Just Eat. Live
            kitchen actions remain in Active orders.
          </p>
        </header>
        <form onSubmit={startSearch} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-sm font-semibold md-ops-ink">
              Marketplace
              <select
                className="md-ops-field mt-1 w-full"
                value={filters.platform}
                onChange={(event) =>
                  changeFilters({
                    ...filters,
                    platform: event.target.value as MarketplaceHistoryPlatform,
                  })
                }
              >
                <option value="all">All marketplaces</option>
                {Object.entries(MARKETPLACE_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-sm font-semibold md-ops-ink">
              Saved history view
              <select
                className="md-ops-field mt-1 w-full"
                value={filters.view}
                onChange={(event) =>
                  changeFilters({ ...filters, view: event.target.value as MarketplaceHistoryView })
                }
              >
                <option value="needs_checking">Needs checking</option>
                <option value="completed">Handed over / cancelled</option>
                <option value="all">All saved orders</option>
              </select>
            </label>
          </div>
          <label className="block text-sm font-semibold md-ops-ink">
            Exact marketplace reference
            <input
              className="md-ops-field mt-1 w-full"
              value={filters.reference}
              maxLength={80}
              autoComplete="off"
              onChange={(event) => changeFilters({ ...filters, reference: event.target.value })}
              placeholder="Leave blank to show every reference"
              aria-describedby="marketplace-history-reference-help"
            />
          </label>
          <p id="marketplace-history-reference-help" className="text-xs md-ops-muted">
            Match the full reference, including capitals and punctuation. Search is limited to this
            kitchen.
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="submit" className="md-ops-button md-ops-primary" disabled={loading}>
              <Search size={16} aria-hidden="true" />
              {loading ? "Searching saved history…" : "Search saved history"}
            </button>
            <button
              type="button"
              className="md-ops-button md-ops-secondary"
              onClick={() => startSearch(undefined, true)}
            >
              Reset history filters
            </button>
          </div>
        </form>
        <p className="text-xs md-ops-muted">
          Saved records can include inactive store feeds. This view cannot accept, resend, prepare
          or hand over an order.
        </p>
      </div>
      {error && (
        <p role="alert" className="md-ops-status md-ops-status-error">
          <AlertCircle size={18} aria-hidden="true" />
          {error}
        </p>
      )}
      {needsSearch && !error && (
        <p role="status" className="md-ops-card p-4 text-sm md-ops-muted">
          Filters changed. Search saved history to load matching records.
        </p>
      )}
      {loading && (
        <p role="status" className="p-4 text-sm md-ops-muted">
          Loading saved marketplace records…
        </p>
      )}
      {selected ? (
        <section aria-label="Saved marketplace order detail" className="space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <h2
              ref={detailHeading}
              tabIndex={-1}
              className="min-w-0 break-all text-xl font-black md-ops-ink"
            >
              Saved order {selected.displayReference}
            </h2>
            <button type="button" className="md-ops-button md-ops-secondary" onClick={closeOrder}>
              <ArrowLeft size={16} aria-hidden="true" />
              Back to saved results
            </button>
          </div>
          {detailLoading && (
            <p role="status" className="md-ops-card p-4 text-sm md-ops-muted">
              Loading the complete saved order…
            </p>
          )}
          {detailError && (
            <p role="alert" className="md-ops-status md-ops-status-error">
              <AlertCircle size={18} aria-hidden="true" />
              {detailError}
            </p>
          )}
          {detail && (
            <>
              <p className="text-xs md-ops-muted">
                Saved record read{" "}
                <time dateTime={detail.checkedAt}>{when(detail.checkedAt)} UK</time>
              </p>
              <MarketplaceHistoryDetailCard detail={detail} />
            </>
          )}
        </section>
      ) : (
        page && (
          <>
            <p className="text-xs md-ops-muted">
              {page.rows.length} saved orders on this page · read{" "}
              <time dateTime={page.checkedAt}>{when(page.checkedAt)} UK</time>
            </p>
            <MarketplaceHistoryResults page={page} onOpen={(order) => void openOrder(order)} />
            <nav aria-label="Saved history pages" className="flex flex-wrap gap-2">
              <button
                type="button"
                className="md-ops-button md-ops-secondary"
                disabled={search.cursor === null}
                onClick={() => goToPage(null)}
              >
                <ArrowLeft size={16} aria-hidden="true" />
                Back to newest results
              </button>
              <button
                type="button"
                className="md-ops-button md-ops-secondary"
                disabled={!page.hasMore || !page.nextCursor}
                onClick={() => page.nextCursor && goToPage(page.nextCursor)}
              >
                Older results <ArrowRight size={16} aria-hidden="true" />
              </button>
            </nav>
            <p className="text-xs md-ops-muted">
              Up to 25 records per page. A new search includes newer arrivals and the latest saved
              status.
            </p>
          </>
        )
      )}
    </section>
  );
}
