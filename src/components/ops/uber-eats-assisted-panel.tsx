import { useCallback, useEffect, useRef, useState } from "react";
import { opsRpc } from "@/lib/mealdeck-ops-browser";
import {
  ASSISTED_MARKETPLACE_NAMES,
  assistedUberActions,
  assistedUberBoardSchema,
  assistedUberFresh,
  assistedUberKitchenSlip,
  assistedUberOrderSchema,
  assistedUberSnapshotSchema,
  assistedUberStateLabels,
  type AssistedUberBoard,
  type AssistedUberOrder,
  type AssistedUberSnapshot,
} from "@/lib/mealdeck-uber-eats-assisted";

type Scope = { tenantId: string; locationId: string; canManage: boolean };
type Connection = AssistedUberBoard["connections"][number];
type Action = "verify" | "item" | "pack" | "ready" | "handover" | "cancel";
type ConfirmAction = Exclude<Action, "item" | "pack">;
const blankItem = () => ({ name: "", quantity: 1, modifiers: "", instructions: "" });
const ukTime = (value: string) =>
  new Date(value).toLocaleString("en-GB", { timeZone: "Europe/London" }) + " UK";
const confirmation: Record<ConfirmAction, string> = {
  verify: "I checked the original merchant order, exact store and order ID, food, allergens, acceptance, and zero cash due. It is still valid for preparation.",
  ready: "All items are packed. I recorded readiness in the original merchant app and checked its current state.",
  handover: "I physically checked the correct courier or collection customer, the original order reference and all sealed bags. Handover occurred.",
  cancel: "I checked the original merchant app and confirmed this order was cancelled. Stop preparation.",
};
const confirmLabels: Record<ConfirmAction, string> = {
  verify: "Check original order",
  ready: "Record merchant ready",
  handover: "Record physical handover",
  cancel: "Record cancellation",
};

function CaptureForm({
  connection,
  disabled,
  onCapture,
}: {
  connection: Connection;
  disabled: boolean;
  onCapture: (reference: string, snapshot: AssistedUberSnapshot) => Promise<boolean>;
}) {
  const [reference, setReference] = useState("");
  const [displayReference, setDisplayReference] = useState("");
  const [placed, setPlaced] = useState("");
  const [scheduled, setScheduled] = useState("");
  const [fulfilment, setFulfilment] = useState<AssistedUberSnapshot["fulfilment"]>("platform_delivery");
  const [notes, setNotes] = useState("");
  const [items, setItems] = useState<AssistedUberSnapshot["items"]>([blankItem()]);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState("");
  function edit(index: number, patch: Partial<AssistedUberSnapshot["items"][number]>) {
    setItems((old) => old.map((item, i) => (i === index ? { ...item, ...patch } : item)));
    setConfirmed(false);
  }
  async function save() {
    setError("");
    if (disabled || !confirmed) return;
    if (!reference || reference.length > 200 || reference !== reference.trim() || /[\p{Cc}\p{Cf}]/u.test(reference)) {
      setError("Enter the exact stable original order ID, not a reusable short reference.");
      return;
    }
    const placedDate = new Date(placed);
    const scheduledDate = scheduled ? new Date(scheduled) : null;
    if (!Number.isFinite(placedDate.getTime()) ||
      (scheduledDate && !Number.isFinite(scheduledDate.getTime()))) {
      setError("Enter the original placed time and any scheduled preparation time.");
      return;
    }
    const parsed = assistedUberSnapshotSchema.safeParse({
      displayReference, fulfilment, placedAt: placedDate.toISOString(),
      notBefore: scheduledDate?.toISOString() ?? null, notes, items,
    });
    if (!parsed.success) {
      setError("Check the reference, food lines, quantities and schedule.");
      return;
    }
    if (await onCapture(reference, parsed.data)) {
      setReference("");
      setDisplayReference("");
      setPlaced("");
      setScheduled("");
      setNotes("");
      setItems([blankItem()]);
      setConfirmed(false);
    }
  }
  return (
    <section className="md-ops-card space-y-3 p-4" aria-label={"Capture " + ASSISTED_MARKETPLACE_NAMES[connection.platform] + " order"}>
      <h3 className="font-bold md-ops-ink">Transcribe a {ASSISTED_MARKETPLACE_NAMES[connection.platform]} order</h3>
      <p className="text-sm md-ops-muted">{connection.brand ?? connection.label} · {connection.station} · Store {connection.storeId}. Copy food data only. Do not include customer contact or payment information.</p>
      <fieldset disabled={disabled} className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2" onChange={() => setConfirmed(false)}>
          <label className="text-sm font-semibold md-ops-ink">Full original order ID
            <input className="md-ops-field mt-1 w-full" autoComplete="off" maxLength={200} value={reference} onChange={(e) => setReference(e.target.value)} />
          </label>
          <label className="text-sm font-semibold md-ops-ink">Display / collection reference
            <input className="md-ops-field mt-1 w-full" autoComplete="off" maxLength={80} value={displayReference} onChange={(e) => setDisplayReference(e.target.value)} />
          </label>
          <label className="text-sm font-semibold md-ops-ink">Placed time (device local time)
            <input type="datetime-local" className="md-ops-field mt-1 w-full" value={placed} onChange={(e) => setPlaced(e.target.value)} />
          </label>
          <label className="text-sm font-semibold md-ops-ink">Do not prepare before (optional, device local time)
            <input type="datetime-local" className="md-ops-field mt-1 w-full" value={scheduled} onChange={(e) => setScheduled(e.target.value)} />
          </label>
          <label className="text-sm font-semibold md-ops-ink">Fulfilment
            <select className="md-ops-field mt-1 w-full" value={fulfilment} onChange={(e) => setFulfilment(e.target.value === "collection" ? "collection" : "platform_delivery")}>
              <option value="platform_delivery">{ASSISTED_MARKETPLACE_NAMES[connection.platform]} courier</option><option value="collection">Customer collection</option>
            </select>
          </label>
        </div>
        {items.map((item, index) => (
          <fieldset key={index} className="grid gap-2 rounded-xl border p-3 sm:grid-cols-2">
            <legend className="px-1 text-sm font-bold">Food item {index + 1}</legend>
            <label className="text-sm">Name
              <input className="md-ops-field mt-1 w-full" maxLength={160} value={item.name} onChange={(e) => edit(index, { name: e.target.value })} />
            </label>
            <label className="text-sm">Quantity
              <input className="md-ops-field mt-1 w-full" type="number" min={1} max={99} step={1} value={Number.isFinite(item.quantity) ? item.quantity : ""} onChange={(e) => edit(index, { quantity: e.target.valueAsNumber })} />
            </label>
            <label className="text-sm">Modifiers
              <input className="md-ops-field mt-1 w-full" maxLength={500} value={item.modifiers} onChange={(e) => edit(index, { modifiers: e.target.value })} />
            </label>
            <label className="text-sm">Food / allergen instructions
              <input className="md-ops-field mt-1 w-full" maxLength={500} value={item.instructions} onChange={(e) => edit(index, { instructions: e.target.value })} />
            </label>
            {items.length > 1 && <button type="button" className="md-ops-button md-ops-secondary" onClick={() => { setItems((old) => old.filter((_, i) => i !== index)); setConfirmed(false); }}>Remove item {index + 1}</button>}
          </fieldset>
        ))}
        <button type="button" className="md-ops-button md-ops-secondary" disabled={items.length >= 40} onClick={() => { setItems((old) => [...old, blankItem()]); setConfirmed(false); }}>Add food item</button>
        <label className="block text-sm font-semibold">Food notes only
          <input className="md-ops-field mt-1 w-full" maxLength={1000} value={notes} onChange={(e) => { setNotes(e.target.value); setConfirmed(false); }} />
        </label>
        <label className="flex items-start gap-2 rounded-lg border p-3 text-sm">
          <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
          I compared every food line and the stable order ID with the original merchant order. This saves a staff transcription for review, not an accepted or paid order.
        </label>
        {error && <p role="alert" className="text-sm font-semibold text-amber-900">{error}</p>}
        <button type="button" className="md-ops-button md-ops-primary" disabled={!confirmed} onClick={() => void save()}>Save for kitchen review</button>
      </fieldset>
    </section>
  );
}

function AssistedTicket({
  order, connection, disabled, onAction, now,
}: {
  order: AssistedUberOrder;
  connection: Connection | undefined;
  disabled: boolean;
  onAction: (action: Action, position?: number, value?: boolean) => Promise<void>;
  now: number;
}) {
  const [pending, setPending] = useState<ConfirmAction | null>(null);
  const [copyNotice, setCopyNotice] = useState("");
  const allowed = assistedUberActions(order, connection?.available === true, now);
  const terminal = ["cancelled", "handover_recorded"].includes(order.state);
  const platformName = connection ? ASSISTED_MARKETPLACE_NAMES[connection.platform] : "Marketplace (store unavailable)";
  return (
    <article className="md-ops-card min-w-0 space-y-3 p-4" aria-label={"Assisted " + platformName + " order " + order.snapshot.displayReference}>
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs font-bold uppercase md-ops-muted">{platformName} · Staff-assisted · {connection?.brand ?? connection?.label ?? "Store unavailable"}</p>
          <h3 className="break-all font-mono text-2xl font-black md-ops-ink">{order.snapshot.displayReference}</h3>
          <p className="break-all text-xs md-ops-muted">Original ID: {order.externalOrderId}</p>
        </div>
        <span className="rounded-lg border px-3 py-2 text-sm font-semibold">{assistedUberStateLabels[order.state]}</span>
      </header>
      <p className="text-sm md-ops-muted">{order.snapshot.fulfilment === "collection" ? "Customer collection" : platformName + " courier"} · Placed {ukTime(order.snapshot.placedAt)}</p>
      {order.snapshot.notBefore && <p className="text-sm font-semibold">Prepare no earlier than {ukTime(order.snapshot.notBefore)}</p>}
      <p className="text-xs md-ops-muted">{order.checkedAt ? "Last staff source check: " + ukTime(order.checkedAt) : "Original order has not been confirmed by staff."}</p>
      {order.checkedAt && !assistedUberFresh(order.checkedAt, now, 15 * 60_000) && !terminal && <p className="rounded-lg border border-amber-300 p-2 text-sm font-semibold">Recheck the merchant order before continuing.</p>}
      <div className="space-y-2">
        {order.snapshot.items.map((item, index) => (
          <label key={index} className="flex items-start gap-3 rounded-lg border p-3">
            <input type="checkbox" checked={order.readyPositions.includes(index + 1)}
              disabled={disabled || !allowed.item} onChange={(e) => void onAction("item", index + 1, e.target.checked)} />
            <span className="min-w-0 break-words text-sm">
              <strong>{item.quantity} × {item.name}</strong>
              {item.modifiers && <span className="block">Modifiers: {item.modifiers}</span>}
              {item.instructions && <span className="block font-semibold">Instructions: {item.instructions}</span>}
            </span>
          </label>
        ))}
      </div>
      {order.snapshot.notes && <p className="break-words rounded-lg border p-2 text-sm">Food notes: {order.snapshot.notes}</p>}
      <p className="text-sm font-bold">{order.readyPositions.length} of {order.snapshot.items.length} lines prepared</p>
      <div className="flex flex-wrap gap-2">
        {(["verify", "ready", "handover", "cancel"] as const).filter((action) => allowed[action]).map((action) => (
          <button key={action} type="button" className="md-ops-button md-ops-secondary" disabled={disabled}
            onClick={() => setPending(action)}>{confirmLabels[action]}</button>
        ))}
        {order.state === "preparing" && <button type="button" className="md-ops-button md-ops-primary" disabled={disabled || !allowed.pack} onClick={() => void onAction("pack")}>Confirm all bags packed</button>}
        {connection && !terminal && order.checkedAt && <button type="button" className="md-ops-button md-ops-secondary" disabled={disabled || !connection.available || !assistedUberFresh(order.checkedAt, now, 15 * 60_000)}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(assistedUberKitchenSlip(order, connection.brand ?? connection.label, connection.station, connection.platform));
              setCopyNotice("Kitchen slip copied. No printer job was sent.");
            } catch { setCopyNotice("Clipboard unavailable. Use the original merchant ticket."); }
          }}>Copy kitchen slip</button>}
      </div>
      {pending && allowed[pending] && <section className="space-y-2 rounded-xl border border-amber-300 p-3" aria-label="Confirm staff evidence">
        <p className="text-sm font-semibold">{confirmation[pending]}</p>
        <div className="flex gap-2">
          <button type="button" className="md-ops-button md-ops-primary" disabled={disabled} onClick={() => { const action = pending; setPending(null); void onAction(action); }}>Confirm statement</button>
          <button type="button" className="md-ops-button md-ops-secondary" onClick={() => setPending(null)}>Back</button>
        </div>
      </section>}
      {copyNotice && <p role="status" className="text-xs md-ops-muted">{copyNotice}</p>}
      <p className="text-xs md-ops-muted">Staff evidence only. No provider acceptance, payment, delivery confirmation or automatic printing.</p>
    </article>
  );
}

export function UberEatsAssistedPanel(props: Scope) {
  return <AssistedSession key={props.tenantId + ":" + props.locationId} {...props} />;
}
function AssistedSession({ tenantId, locationId, canManage }: Scope) {
  const [board, setBoard] = useState<AssistedUberBoard | null>(null);
  const [selected, setSelected] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now);
  const alive = useRef(false);
  const inFlight = useRef(false);
  const latest = useRef(0);
  const scope = { p_tenant: tenantId, p_location: locationId };
  const read = useCallback(async () => {
    const request = ++latest.current;
    const parsed = assistedUberBoardSchema.safeParse(await opsRpc<unknown>("mealdeck_ops_uber_assisted_board", { p_tenant: tenantId, p_location: locationId }));
    if (!alive.current || request !== latest.current) return null;
    if (!parsed.success || parsed.data.tenantId !== tenantId || parsed.data.locationId !== locationId ||
      !assistedUberFresh(parsed.data.checkedAt, Date.now(), 30_000)) throw new Error("Unverified board");
    setBoard(parsed.data);
    setNow(Date.now());
    return parsed.data;
  }, [tenantId, locationId]);
  const refresh = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      await read();
      if (alive.current) setNotice("");
    } catch {
      if (alive.current) { setBoard(null); setNotice("Assisted connector not available. Use the original merchant app or ask your administrator to review setup."); }
    } finally {
      inFlight.current = false;
      if (alive.current) setBusy(false);
    }
  }, [read]);
  useEffect(() => {
    alive.current = true;
    void refresh();
    const timer = window.setInterval(() => {
      setNow(Date.now());
      if (document.visibilityState === "visible") void refresh();
    }, 15_000);
    return () => { alive.current = false; latest.current++; window.clearInterval(timer); };
  }, [refresh]);
  const fresh = board !== null && assistedUberFresh(board.checkedAt, now, 30_000);
  async function write(connector: string, external: string, action: Action | "capture", expected: number,
    snapshot: AssistedUberSnapshot | null = null, position: number | null = null, value: boolean | null = null) {
    if (!canManage || !fresh || inFlight.current) return false;
    inFlight.current = true;
    setBusy(true);
    try {
      const raw = await opsRpc<unknown>("mealdeck_ops_uber_assisted_write", {
        ...scope, p_connector: connector, p_external: external, p_action: action,
        p_expected: expected, p_snapshot: snapshot, p_position: position, p_value: value,
        p_confirmed: action !== "item" && action !== "pack",
      });
      const result = assistedUberOrderSchema.parse(raw);
      if (!alive.current || result.connectorId !== connector || result.externalOrderId !== external || result.version < expected) throw new Error("Unverified write");
      const current = await read();
      if (!current || !current.orders.some((o) => o.id === result.id && o.connectorId === connector && o.externalOrderId === external && o.version >= result.version))
        throw new Error("Unconfirmed readback");
      setNotice("Saved staff evidence. Check the original merchant order before further actions.");
      return true;
    } catch {
      if (alive.current) {
        setBoard(null);
        setNotice("Save not confirmed. Refresh and check the original order and two-step verification before retrying. Do not create a replacement order.");
      }
      return false;
    } finally {
      inFlight.current = false;
      if (alive.current) setBusy(false);
    }
  }
  const connection = board?.connections.find((c) => c.id === selected && c.available);
  const writable = canManage && fresh && !busy;
  return (
    <section className="space-y-4" aria-label="Marketplace assisted kitchen connector">
      <div className="md-ops-card space-y-2 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-bold md-ops-ink">Marketplace · Staff-assisted orders</h3>
          <button type="button" className="md-ops-button md-ops-secondary" disabled={busy} onClick={() => void refresh()}>{busy ? "Checking…" : "Refresh"}</button>
        </div>
        <p className="text-sm md-ops-muted">Use the original merchant app for acceptance, payment verification, ready updates and cancellations. MealDeck records staff evidence separately; no live feed is claimed.</p>
        {notice && <p role="status" className="text-sm font-semibold">{notice}</p>}
        {board && !board.connections.some((c) => c.available) && <p className="text-sm font-semibold">No store has a current assisted-connector approval. Uber Eats, Just Eat and Deliveroo require individually verified store mappings.</p>}
        {board?.limited && <p role="alert" className="text-sm font-semibold">The board is limited. Check the original merchant app for other orders.</p>}
        {board && canManage && (
          <label className="block text-sm font-semibold">Approved marketplace store
            <select className="md-ops-field mt-1 w-full" disabled={!writable} value={selected} onChange={(e) => setSelected(e.target.value)}>
              <option value="">Select store and brand</option>
              {board.connections.filter((c) => c.available).map((c) => <option key={c.id} value={c.id}>{ASSISTED_MARKETPLACE_NAMES[c.platform]} · {c.brand ?? c.label} · {c.station} · {c.storeId}</option>)}
            </select>
          </label>
        )}
      </div>
      {connection && canManage && <CaptureForm key={connection.id} connection={connection} disabled={!writable}
        onCapture={(external, snapshot) => write(connection.id, external, "capture", 0, snapshot)} />}
      <div className="grid gap-3 lg:grid-cols-2">
        {board?.orders.map((order) => <AssistedTicket key={order.id + ":" + order.version} order={order}
          connection={board.connections.find((c) => c.id === order.connectorId)} disabled={!writable || !board.connections.some(c => c.id === order.connectorId)} now={now}
          onAction={async (action, position, value) => { await write(order.connectorId, order.externalOrderId, action, order.version, null, position ?? null, value ?? null); }} />)}
      </div>
      {board && board.orders.length === 0 && <p className="text-sm md-ops-muted">No staff-assisted orders saved for this kitchen.</p>}
    </section>
  );
}
