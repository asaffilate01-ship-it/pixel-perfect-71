import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import {
  createMenuProduct,
  readMenuCreateRequest,
  readMenuPublicationTargets,
  type MenuCreateDocument,
} from "@/lib/mealdeck-menu-publication";
import {
  clearMenuCreateRecovery,
  readMenuCreateRecovery,
  readMenuCreateSavedBookmark,
  saveMenuCreateRecovery,
  saveMenuCreateSavedBookmark,
  type MenuCreateRecoveryMarker,
} from "@/lib/mealdeck-menu-create-recovery";
import { validateMenuProductDraft, type MenuProductDraft } from "@/lib/mealdeck-menu-manager";
import { penceToPounds } from "@/lib/mealdeck-ops-math";

type Props = {
  tenantId: string;
  locationId: string;
  staffUserId: string;
  canWrite: boolean;
  disabled: boolean;
  openVersion: number;
  refreshVersion: number | string;
  onCreated: (itemId: string) => Promise<void>;
  onDirtyChange: (dirty: boolean) => void;
  onBusyChange: (busy: boolean) => void;
};
const blank = (): MenuProductDraft => ({ name: "", description: "", price: "", active: false });
const message = (error: unknown) =>
  error instanceof Error ? error.message : "The product request could not be checked.";
type Targets = Awaited<ReturnType<typeof readMenuPublicationTargets>>;

/** One durable creation identity per staff member and kitchen. Reloads only read it. */
export function MenuProductCreation(props: Props) {
  const {
    tenantId,
    locationId,
    staffUserId,
    canWrite,
    disabled,
    openVersion,
    refreshVersion,
    onDirtyChange,
    onBusyChange,
  } = props;
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<MenuProductDraft>(blank);
  const [categoryId, setCategoryId] = useState("");
  const [targets, setTargets] = useState<Targets | null>(null);
  const [targetError, setTargetError] = useState("");
  const [loadingTargets, setLoadingTargets] = useState(false);
  const [targetVersion, setTargetVersion] = useState(0);
  const [marker, setMarker] = useState<MenuCreateRecoveryMarker | null>(null);
  const [original, setOriginal] = useState<MenuCreateDocument | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [storageBlocked, setStorageBlocked] = useState(false);
  const generation = useRef(0);
  const lock = useRef(false);
  const callbacks = useRef(props);
  callbacks.current = props;
  const scope = { tenantId, locationId, actorId: staffUserId };
  const dirty =
    !!marker || busy || !!draft.name || !!draft.description || !!draft.price || !!categoryId;

  useEffect(() => {
    onDirtyChange(dirty || storageBlocked);
  }, [dirty, storageBlocked, onDirtyChange]);
  useEffect(() => {
    onBusyChange(busy);
  }, [busy, onBusyChange]);
  useEffect(
    () => () => {
      generation.current++;
      callbacks.current.onDirtyChange(false);
      callbacks.current.onBusyChange(false);
    },
    [],
  );

  useEffect(() => {
    if (!openVersion) return;
    setOpen(true);
    requestAnimationFrame(() => {
      heading.current?.focus({ preventScroll: true });
      heading.current?.scrollIntoView({ block: "start", behavior: "auto" });
    });
  }, [openVersion]);

  useEffect(() => {
    if (!canWrite) return;
    let current = true;
    setLoadingTargets(true);
    setTargetError("");
    void readMenuPublicationTargets({ tenantId, locationId })
      .then((next) => {
        if (current) setTargets(next);
      })
      .catch((reason) => {
        if (current) setTargetError(message(reason));
      })
      .finally(() => {
        if (current) setLoadingTargets(false);
      });
    return () => {
      current = false;
    };
  }, [tenantId, locationId, canWrite, refreshVersion, targetVersion]);

  useEffect(() => {
    try {
      const pending = readMenuCreateRecovery(sessionStorage, scope);
      if (pending) {
        setMarker(pending);
        setOpen(true);
        void run(pending, null, "status");
      } else {
        const saved = readMenuCreateSavedBookmark(sessionStorage, scope);
        if (saved) {
          setOpen(true);
          void run(saved, null, "status", saved.itemId);
        }
      }
    } catch (reason) {
      setStorageBlocked(true);
      setError(message(reason));
      setOpen(true);
    }
    // The parent keys this component by actor and kitchen. Never replay a creation on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function showSaved(itemId: string) {
    const cycle = generation.current;
    try {
      await callbacks.current.onCreated(itemId);
    } catch (reason) {
      if (cycle !== generation.current) return;
      setError(
        `The inactive product was saved, but its current details could not be loaded. ${message(reason)} Use Open saved product to check again.`,
      );
    }
  }

  async function run(
    pending: MenuCreateRecoveryMarker,
    document: MenuCreateDocument | null,
    action: "create" | "status" | "close",
    confirmedItemId?: string,
  ) {
    if (lock.current) return;
    lock.current = true;
    const cycle = generation.current;
    setBusy(true);
    setError("");
    setNotice("");
    let confirmed = false;
    try {
      const result =
        action === "create" && document
          ? await createMenuProduct({ tenantId, locationId }, pending.requestId, document)
          : await readMenuCreateRequest(
              { tenantId, locationId },
              pending.requestId,
              action === "close",
            );
      if (cycle !== generation.current) return;
      if (result.actorId !== staffUserId || result.requestId !== pending.requestId)
        throw new Error("The product result does not match this saved staff request.");
      if (
        confirmedItemId &&
        (result.status !== "recorded" || result.receipt?.itemId !== confirmedItemId)
      )
        throw new Error(
          "The retained product reference could not be matched to its original saved request.",
        );
      if (result.status === "unrecorded") {
        setNotice(
          document
            ? "No saved product is recorded for this request yet. Retry the same details, or close this unused request before editing."
            : "No saved product is recorded for this request yet. The original form is no longer on this device. Close the unused request before creating a replacement.",
        );
        return;
      }
      if (result.status === "recorded") {
        if (!result.receipt) throw new Error("The saved product receipt could not be verified.");
        const saved = result.receipt;
        if (
          document &&
          (saved.document.brandId !== document.brandId ||
            saved.document.categoryId !== document.categoryId ||
            saved.document.name !== document.name ||
            saved.document.description !== document.description ||
            saved.document.pricePence !== document.pricePence)
        )
          throw new Error(
            "The saved product details do not match the original request. Keep this request for review.",
          );
        confirmed = true;
        saveMenuCreateSavedBookmark(sessionStorage, {
          version: 1,
          tenantId: pending.tenantId,
          locationId: pending.locationId,
          actorId: pending.actorId,
          requestId: pending.requestId,
          createdAt: pending.createdAt,
          itemId: saved.itemId,
          recordedAt: saved.recordedAt,
        });
        setSavedId(saved.itemId);
        setNotice(
          `${saved.document.name} was saved once as an inactive product at ${penceToPounds(saved.document.pricePence)}. Open its current details to assign this kitchen, review food information and prepare publication.`,
        );
        setDraft(blank());
        setCategoryId("");
      } else {
        confirmed = true;
        setNotice(
          "The unused creation request is closed. A delayed copy of it cannot create another product. You can edit the form now.",
        );
      }
      clearMenuCreateRecovery(sessionStorage, pending);
      setMarker(null);
      setOriginal(null);
      setStorageBlocked(false);
      if (result.receipt) await showSaved(result.receipt.itemId);
    } catch (reason) {
      if (cycle !== generation.current) return;
      setError(
        confirmed
          ? `The saved result is confirmed, but device recovery could not be finished. Check this same request again. ${message(reason)}`
          : `The product result is unconfirmed. Keep this request and check it before creating another product. ${message(reason)}`,
      );
    } finally {
      if (cycle === generation.current) {
        lock.current = false;
        setBusy(false);
      }
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!canWrite || disabled || busy || marker || storageBlocked || loadingTargets || targetError)
      return;
    const target = targets?.targets.find((entry) => entry.categoryId === categoryId);
    if (!target) {
      setError("Choose a currently approved brand and category.");
      return;
    }
    const checked = validateMenuProductDraft(draft);
    if (!checked.valid) {
      setError(checked.message);
      return;
    }
    const document: MenuCreateDocument = {
      brandId: target.brandId,
      categoryId: target.categoryId,
      name: checked.name,
      description: checked.description || null,
      pricePence: checked.pricePence,
    };
    const pending: MenuCreateRecoveryMarker = {
      version: 1,
      ...scope,
      requestId: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
    };
    try {
      saveMenuCreateRecovery(sessionStorage, pending);
      setMarker(pending);
      setOriginal(document);
      setSavedId(null);
      void run(pending, document, "create");
    } catch (reason) {
      setError(`No new product was sent. ${message(reason)}`);
    }
  }

  if (!canWrite && !marker && !savedId && !storageBlocked) return null;
  const editable = canWrite && !disabled && !busy && !marker && !storageBlocked;
  return (
    <section className="md-ops-card md-menu-create" aria-labelledby={id + "-heading"}>
      <div className="md-menu-create-heading">
        <h2 id={id + "-heading"} ref={heading} tabIndex={-1}>
          Add a product
        </h2>
        <button
          type="button"
          className="md-ops-button md-ops-secondary"
          disabled={busy}
          aria-expanded={open}
          aria-controls={id + "-content"}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? "Collapse" : "Open"}
        </button>
      </div>
      <p className="md-ops-muted mt-2">
        Create a standalone product in an approved brand and category. It starts inactive. Kitchen
        assignment, reviewed food information and an explicit publication preview follow separately.
      </p>
      {open && (
        <div id={id + "-content"} className="space-y-4 mt-4">
          {marker && (
            <div className="md-menu-review space-y-3" role="status">
              <h3 className="font-bold">Product creation awaiting confirmation</h3>
              <p>
                The original request is retained for this staff member and kitchen. Checking it does
                not create a product.
              </p>
              {original && (
                <p>
                  {original.name} · {penceToPounds(original.pricePence)}
                </p>
              )}
              <div className="md-menu-button-row">
                <button
                  type="button"
                  className="md-ops-button md-ops-secondary"
                  disabled={busy || disabled}
                  onClick={() => void run(marker, original, "status")}
                >
                  Check saved product
                </button>
                {original && canWrite && (
                  <button
                    type="button"
                    className="md-ops-button md-ops-primary"
                    disabled={busy || disabled}
                    onClick={() => void run(marker, original, "create")}
                  >
                    Retry same product request
                  </button>
                )}
                {canWrite && (
                  <button
                    type="button"
                    className="md-ops-button md-ops-secondary"
                    disabled={busy || disabled}
                    onClick={() => void run(marker, original, "close")}
                  >
                    Close unused product request
                  </button>
                )}
              </div>
            </div>
          )}
          {notice && (
            <p className="md-menu-review" role="status">
              {notice}
            </p>
          )}
          {error && (
            <p className="md-menu-error" role="alert">
              {error}
            </p>
          )}
          {savedId && (
            <div className="space-y-2">
              <p className="text-sm break-all">
                Saved product reference: <code>{savedId}</code>
              </p>
              <button
                type="button"
                className="md-ops-button md-ops-secondary"
                disabled={busy || disabled}
                onClick={() => void showSaved(savedId)}
              >
                Open saved product
              </button>
            </div>
          )}
          {!marker && canWrite && (
            <form className="md-menu-product-form" onSubmit={submit}>
              {targetError && (
                <div className="md-menu-error" role="alert">
                  <p>Approved publication categories could not be checked. {targetError}</p>
                  <button
                    type="button"
                    className="md-ops-button md-ops-secondary mt-2"
                    disabled={loadingTargets || busy || disabled}
                    onClick={() => setTargetVersion((value) => value + 1)}
                  >
                    Reload approved categories
                  </button>
                </div>
              )}
              {loadingTargets && <p role="status">Checking approved publication categories…</p>}
              <fieldset disabled={!editable}>
                <label htmlFor={id + "-category"}>
                  Brand and category
                  <select
                    id={id + "-category"}
                    className="md-ops-field"
                    value={categoryId}
                    required
                    onChange={(event) => setCategoryId(event.target.value)}
                  >
                    <option value="">Choose an approved category…</option>
                    {targets?.targets.map((target) => (
                      <option key={target.categoryId} value={target.categoryId}>
                        {target.brandName} · {target.categoryName}
                      </option>
                    ))}
                  </select>
                </label>
                <label htmlFor={id + "-name"}>
                  Product name
                  <input
                    id={id + "-name"}
                    className="md-ops-field"
                    value={draft.name}
                    required
                    maxLength={140}
                    onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                  />
                </label>
                <label htmlFor={id + "-price"}>
                  Base price (£)
                  <input
                    id={id + "-price"}
                    className="md-ops-field"
                    value={draft.price}
                    inputMode="decimal"
                    required
                    onChange={(event) => setDraft({ ...draft, price: event.target.value })}
                  />
                </label>
                <label htmlFor={id + "-description"}>
                  Description
                  <textarea
                    id={id + "-description"}
                    className="md-ops-field"
                    value={draft.description}
                    rows={3}
                    maxLength={2000}
                    onChange={(event) => setDraft({ ...draft, description: event.target.value })}
                  />
                </label>
              </fieldset>
              <div className="md-menu-button-row">
                <button
                  type="submit"
                  className="md-ops-button md-ops-primary"
                  disabled={
                    !editable ||
                    loadingTargets ||
                    !!targetError ||
                    !targets?.targets.some((target) => target.categoryId === categoryId)
                  }
                >
                  Save inactive draft
                </button>
                {(draft.name || draft.description || draft.price || categoryId) && (
                  <button
                    type="button"
                    className="md-ops-button md-ops-secondary"
                    disabled={busy}
                    onClick={() => {
                      setDraft(blank());
                      setCategoryId("");
                      setError("");
                    }}
                  >
                    Discard new product draft
                  </button>
                )}
              </div>
            </form>
          )}
        </div>
      )}
    </section>
  );
}
