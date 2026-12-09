import { useState } from "react";
import {
  reviewAssistedEatsDraft,
  transcriptionComplete,
  dashboardReviewDecision,
  type AssistedEatsDraft,
} from "@/lib/mealdeck-uber-assisted-review";

const blankItem = () => ({ name: "", quantity: 1, modifiers: "", instructions: "" });
const errors = {
  invalid_draft: "Check the order reference, item quantities and food instructions.",
  wrong_store: "The order does not match this kitchen's store.",
  already_reviewed: "This store and order reference are already in the review list.",
} as const;

/**
 * Unmounted review candidate. No storage, merchant credentials, provider calls,
 * order mutations, printing or customer identifiers. Do not mount in live KDS.
 */
export function UberEatsAssistedReview({
  storeId,
  brand,
  existingKeys,
}: {
  storeId: string;
  brand: string;
  existingKeys: readonly string[];
}) {
  // Scope changes remount the worksheet so an old ticket cannot survive.
  return (
    <UberEatsWorksheet
      key={JSON.stringify([storeId, brand])}
      storeId={storeId}
      brand={brand}
      existingKeys={existingKeys}
    />
  );
}

function UberEatsWorksheet({
  storeId,
  brand,
  existingKeys,
}: {
  storeId: string;
  brand: string;
  existingKeys: readonly string[];
}) {
  const [reference, setReference] = useState("");
  const [items, setItems] = useState<AssistedEatsDraft["items"]>([blankItem()]);
  const [draft, setDraft] = useState<AssistedEatsDraft | null>(null);
  const [checked, setChecked] = useState<number[]>([]);
  const [error, setError] = useState("");
  function editItem(index: number, patch: Partial<AssistedEatsDraft["items"][number]>) {
    setItems((current) => current.map((item, i) => (i === index ? { ...item, ...patch } : item)));
    setDraft(null);
    setChecked([]);
    setError("");
  }
  function resetReview() {
    setDraft(null);
    setChecked([]);
    setError("");
  }
  function review() {
    const result = reviewAssistedEatsDraft(
      { storeId, externalReference: reference, items },
      storeId,
      existingKeys,
    );
    resetReview();
    if (!result.ok) {
      setError(errors[result.reason]);
      return;
    }
    setDraft(result.draft);
  }
  return (
    <section className="md-ops-card space-y-4 p-4" aria-label="Uber Eats transcription review">
      <header>
        <p className="text-xs font-bold uppercase md-ops-muted">Internal review only · no live import</p>
        <h3 className="text-lg font-bold md-ops-ink">Uber Eats UK order worksheet</h3>
        <p className="text-sm md-ops-muted">
          {brand} · {storeId}. Copy food details from the authorised merchant screen.
          Do not enter names, phone numbers, addresses or payment information.
        </p>
      </header>
      <label className="block text-sm font-bold md-ops-ink">
        Original Uber Eats order reference
        <input
          className="md-ops-field mt-1 w-full"
          value={reference}
          maxLength={100}
          autoComplete="off"
          onChange={(event) => {
            setReference(event.target.value);
            resetReview();
          }}
        />
      </label>
      <div className="space-y-3">
        {items.map((item, index) => (
          <fieldset key={index} className="space-y-2 rounded-xl border p-3">
            <legend className="px-1 text-sm font-bold md-ops-ink">Item {index + 1}</legend>
            <label className="block text-sm md-ops-ink">
              Food item
              <input className="md-ops-field mt-1 w-full" maxLength={160} value={item.name}
                onChange={(event) => editItem(index, { name: event.target.value })} />
            </label>
            <label className="block text-sm md-ops-ink">
              Quantity
              <input className="md-ops-field mt-1 w-full" type="number" min={1} max={99} step={1}
                value={Number.isFinite(item.quantity) ? item.quantity : ""}
                onChange={(event) => editItem(index, { quantity: event.target.valueAsNumber })} />
            </label>
            <label className="block text-sm md-ops-ink">
              Modifiers
              <input className="md-ops-field mt-1 w-full" maxLength={500} value={item.modifiers}
                onChange={(event) => editItem(index, { modifiers: event.target.value })} />
            </label>
            <label className="block text-sm md-ops-ink">
              Food instructions / allergen notes
              <input className="md-ops-field mt-1 w-full" maxLength={500} value={item.instructions}
                onChange={(event) => editItem(index, { instructions: event.target.value })} />
            </label>
            {items.length > 1 && (
              <button type="button" className="md-ops-button md-ops-secondary" onClick={() => {
                setItems((current) => current.filter((_, i) => i !== index));
                resetReview();
              }}>Remove item {index + 1}</button>
            )}
          </fieldset>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="md-ops-button md-ops-secondary" disabled={items.length >= 40}
          onClick={() => { setItems((current) => [...current, blankItem()]); resetReview(); }}>
          Add item
        </button>
        <button type="button" className="md-ops-button md-ops-primary" onClick={review}>
          Review transcription
        </button>
      </div>
      {error && <p role="alert" className="text-sm font-bold text-amber-900">{error}</p>}
      {draft && (
        <div className="space-y-3 rounded-xl border p-3">
          <h4 className="font-bold md-ops-ink">Compare with original · {draft.externalReference}</h4>
          {draft.items.map((item, index) => (
            <label key={index} className="flex items-start gap-3 rounded-lg border p-3 text-sm">
              <input type="checkbox" checked={checked.includes(index)} onChange={(event) => {
                const next = event.target.checked;
                setChecked((current) => next ? [...current.filter((i) => i !== index), index] : current.filter((i) => i !== index));
              }} />
              <span>
                <strong>{item.quantity} × {item.name}</strong>
                {item.modifiers && <span className="block">{item.modifiers}</span>}
                {item.instructions && <span className="block">{item.instructions}</span>}
              </span>
            </label>
          ))}
          <p role="status" className="text-sm font-bold md-ops-ink">
            {transcriptionComplete(draft.items.length, checked)
              ? "Transcription checked. Still unverified; use the original merchant order."
              : checked.length + " of " + draft.items.length + " lines compared"}
          </p>
          <p className="text-xs md-ops-muted">
            This worksheet is not a KDS ticket, payment confirmation, preparation record or
            marketplace acceptance. Verify allergens in the merchant app.
          </p>
        </div>
      )}
    </section>
  );
}

const dashboardMessages = {
  read_required: "Read the scoped MealDeck claim before any dispatch decision.",
  request_claim_review: "No claim was found. A durable, authorised claim is required before using Uber Dashboard.",
  new_claim_review: "A fresh claim was recorded. Review the canonical order and fee cap before any separate, approved dashboard procedure.",
  recover_original: "Check the original Uber Dashboard order. Never create a second delivery from an uncertain or previously reserved claim.",
  staff_evidence: "A staff-recorded receipt exists. It is not verified provider progress, collection or delivery.",
  fee_review: "The recorded fee exceeds the approved maximum. Keep the original claim and escalate; do not rebook.",
} as const;

/** Unmounted, presentation-only: no network, booking, or state transition. */
export function UberDirectAssistedReview(
  props: Parameters<typeof dashboardReviewDecision>[0],
) {
  const decision = dashboardReviewDecision(props);
  return (
    <section className="md-ops-card space-y-3 p-4" aria-label="Uber Direct dashboard review">
      <p className="text-xs font-bold uppercase md-ops-muted">Internal review only · no courier dispatch</p>
      <h3 className="text-lg font-bold md-ops-ink">Uber Direct UK dashboard</h3>
      <p role="status" className="text-sm font-semibold md-ops-ink">{dashboardMessages[decision]}</p>
      <p className="text-sm md-ops-muted">
        One order, one dispatch route. Dashboard evidence never confirms kitchen handover or customer delivery.
      </p>
    </section>
  );
}
