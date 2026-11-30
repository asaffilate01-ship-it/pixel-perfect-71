import { useEffect, useMemo, useRef, useState } from "react";
import { OpsRequestError } from "@/lib/mealdeck-ops-browser";
import {
  readMenuPublicationContext,
  setMenuRouteChecked,
  type MenuPublicationContext,
} from "@/lib/mealdeck-menu-publication";

type Props = {
  tenantId: string;
  locationId: string;
  itemId: string;
  context: MenuPublicationContext | null;
  disabled: boolean;
  canWrite: boolean;
  canActivate: boolean;
  onContext: (context: MenuPublicationContext) => void;
  onBusyChange: (busy: boolean) => void;
  onDirtyChange: (dirty: boolean) => void;
};
type Attempt = { context: MenuPublicationContext; stationId: string; enabled: boolean };
const message = (reason: unknown) =>
  reason instanceof Error ? reason.message : "The preparation route could not be checked.";

/** Saved routes remain visible for active products; every change checks the reviewed context. */
export function MenuKitchenRoute(props: Props) {
  const {
    tenantId,
    locationId,
    itemId,
    context,
    disabled,
    canWrite,
    canActivate,
    onBusyChange,
    onDirtyChange,
  } = props;
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [mustReload, setMustReload] = useState(false);
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const lock = useRef(false);
  const generation = useRef(0);
  const callbacks = useRef(props);
  callbacks.current = props;
  const choices = useMemo(
    () => context?.stations.filter((station) => station.active && !station.routed) ?? [],
    [context],
  );
  const routes = context?.stations.filter((station) => station.routed) ?? [];
  const activeRouteCount = routes.filter((station) => station.active).length;

  useEffect(() => {
    if (!selected && choices.length === 1) setSelected(choices[0]!.stationId);
  }, [choices, selected]);
  useEffect(() => {
    onBusyChange(busy);
  }, [busy, onBusyChange]);
  useEffect(() => {
    onDirtyChange(busy || !!attempt);
  }, [busy, attempt, onDirtyChange]);
  useEffect(
    () => () => {
      generation.current++;
      callbacks.current.onBusyChange(false);
      callbacks.current.onDirtyChange(false);
    },
    [],
  );

  async function reload() {
    if (lock.current || disabled) return;
    lock.current = true;
    const cycle = generation.current;
    setBusy(true);
    setError("");
    try {
      const saved = await readMenuPublicationContext({ tenantId, locationId }, itemId);
      if (cycle !== generation.current) return;
      callbacks.current.onContext(saved);
      setMustReload(false);
      if (attempt) {
        if (
          saved.stations.some(
            (station) =>
              station.stationId === attempt.stationId && station.routed === attempt.enabled,
          )
        ) {
          setAttempt(null);
          setNotice(
            "The current saved route matches the requested change. No route change was repeated.",
          );
        } else
          setNotice(
            "The requested route change is not confirmed in the current record. The original request is retained; check again or explicitly retry it.",
          );
      }
    } catch (reason) {
      if (cycle === generation.current) {
        setMustReload(true);
        setError(message(reason));
      }
    } finally {
      if (cycle === generation.current) {
        lock.current = false;
        setBusy(false);
      }
    }
  }

  async function save(original: Attempt, retry = false) {
    if (disabled || lock.current || !canWrite || (!retry && (attempt || mustReload))) return;
    lock.current = true;
    const cycle = generation.current;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const saved = await setMenuRouteChecked(
        { tenantId, locationId },
        original.context,
        original.stationId,
        original.enabled,
      );
      if (cycle !== generation.current) return;
      callbacks.current.onContext(saved);
      setAttempt(null);
      setMustReload(false);
      const station = saved.stations.find((row) => row.stationId === original.stationId);
      setNotice(
        original.enabled
          ? `Assigned to ${station?.name ?? "the reviewed station"}. ${canActivate ? "Review the food information, activate the product if needed, then preview publication." : "Ask a business-wide menu editor to review activation and publication."}`
          : "The reviewed preparation route was removed. Other saved routes remain as shown.",
      );
    } catch (reason) {
      if (cycle !== generation.current) return;
      const definite =
        !retry &&
        reason instanceof OpsRequestError &&
        ["conflict", "invalid_transition", "unconfigured", "forbidden", "unauthenticated"].includes(
          reason.code,
        );
      if (!definite) setAttempt(original);
      setMustReload(true);
      setError(
        `${definite ? "The route change was refused. Reload saved routes before another change." : "The route result is unconfirmed. Keep the original request and check its saved state."} ${message(reason)}`,
      );
    } finally {
      if (cycle === generation.current) {
        lock.current = false;
        setBusy(false);
      }
    }
  }

  return (
    <section
      aria-label="Product kitchen preparation"
      className="md-ops-routing rounded-xl border p-4 space-y-3"
    >
      <div className="flex flex-wrap justify-between items-start gap-3">
        <h3 className="font-bold md-ops-ink">Prepare in this kitchen</h3>
        <button
          type="button"
          className="md-ops-button md-ops-secondary"
          disabled={disabled || busy}
          onClick={() => void reload()}
        >
          Reload saved routes
        </button>
      </div>
      <p className="text-sm md-ops-muted">
        Saved preparation routes for this kitchen. All brands stay on the same kitchen display; an
        active product can still need its routing repaired.
      </p>
      {!context ? (
        <p className="text-sm md-ops-muted">
          Kitchen routing has not been verified. Reload saved routes to inspect it.
        </p>
      ) : (
        <>
          <ul className="space-y-2" aria-label="Saved preparation routes">
            {routes.map((station) => (
              <li
                key={station.stationId}
                className="flex flex-wrap justify-between items-center gap-3 rounded-xl md-ops-wash p-3"
              >
                <span>
                  {station.name} · {station.active ? "Active station" : "Inactive station"}
                </span>
                {canWrite && (
                  <button
                    type="button"
                    className="md-ops-button md-ops-secondary"
                    disabled={
                      disabled ||
                      busy ||
                      !!attempt ||
                      mustReload ||
                      (context.item.active && station.active && activeRouteCount <= 1)
                    }
                    aria-label={`Remove preparation route: ${station.name}`}
                    onClick={() =>
                      void save({ context, stationId: station.stationId, enabled: false })
                    }
                  >
                    Remove route
                  </button>
                )}
              </li>
            ))}
          </ul>
          {!activeRouteCount && (
            <p className="md-menu-review">
              No active preparation route is saved for this product in this kitchen.
            </p>
          )}
          {context.item.active && activeRouteCount === 1 && (
            <p className="text-xs md-ops-muted">
              An active product must keep an active route. Kitchen work already in progress can also
              prevent route changes.
            </p>
          )}
          {canWrite && choices.length > 0 && (
            <div className="space-y-3">
              <label className="block text-sm font-semibold">
                Preparation station
                <select
                  className="md-ops-field mt-2"
                  value={selected}
                  disabled={disabled || busy || !!attempt || mustReload}
                  onChange={(event) => setSelected(event.target.value)}
                >
                  <option value="">Choose a preparation station…</option>
                  {choices.map((station) => (
                    <option key={station.stationId} value={station.stationId}>
                      {station.name}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                className="md-ops-button md-ops-primary"
                disabled={
                  disabled ||
                  busy ||
                  !!attempt ||
                  mustReload ||
                  !choices.some((station) => station.stationId === selected)
                }
                onClick={() => void save({ context, stationId: selected, enabled: true })}
              >
                {busy ? "Assigning…" : "Assign to kitchen"}
              </button>
            </div>
          )}
          {canWrite && context.stations.every((station) => !station.active) && (
            <p className="text-sm md-ops-muted">
              No active preparation station is configured. Ask an administrator to finish kitchen
              setup.
            </p>
          )}
        </>
      )}
      {attempt && (
        <div className="md-menu-review space-y-3">
          <p>
            Preparation change awaiting confirmation. Reloading reads the saved route and does not
            repeat a change.
          </p>
          <button
            type="button"
            className="md-ops-button md-ops-secondary"
            disabled={disabled || busy || !canWrite}
            onClick={() => void save(attempt, true)}
          >
            Retry same route change
          </button>
        </div>
      )}
      {notice && (
        <p role="status" className="md-menu-review">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="md-menu-error">
          {error}
        </p>
      )}
    </section>
  );
}
