import { useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { FoodInformationPanel } from "../../../src/components/ops/food-information-panel";
import { FoodInformation } from "../../../src/components/menus/food-information";
import { OpsFinancePanel } from "../../../src/components/ops/finance-panel";
import { parsePublicFoodInformation } from "../../../src/lib/mealdeck-food-information";
import {
  financeReport,
  foodRecord,
  recordedExpenses,
  recordCalls,
  statusCalls,
  scope,
  snapshot,
  subscribe,
  productSourceVersion,
  simulateProductSourceChange,
  simulateConcurrentFoodChange,
  simulateFailedExpenseSave,
  simulateLostExpenseReply,
} from "./synthetic-backend";
import "../../../src/styles.css";
import "../../../src/styles.mealdeck-rebuild.css";
import "../../../src/styles.launch-menus.css";
import "../../../src/styles.launch-customiser.css";
import "../../../src/components/ops/ops-theme.css";
import "../../../src/components/ops/menu-manager.css";

export function Fixture() {
  useSyncExternalStore(subscribe, snapshot);
  const [busy, setBusy] = useState(false),
    [dirty, setDirty] = useState(false);
  const [notice, setNotice] = useState("");
  const record = foodRecord();
  const food =
    record.status === "reviewed"
      ? parsePublicFoodInformation({
          status: "reviewed",
          ...record.document,
          reviewedAt: record.reviewedAt,
        })
      : { status: "unreviewed" as const };
  return (
    <main className="md-ops min-h-screen p-3 sm:p-6">
      <div className="mx-auto max-w-6xl space-y-6">
        <header>
          <p className="text-sm font-bold md-ops-muted">
            Disposable fixtures · no real orders or food claims
          </p>
          <h1 className="mt-2 text-2xl font-black">Operations and menu detail checks</h1>
        </header>
        <section className="md-ops-card space-y-3 p-4" aria-label="Synthetic test controls">
          <h2 className="text-lg font-bold">Fixture scenarios</h2>
          <div className="flex flex-wrap gap-2">
            <button className="md-ops-button md-ops-secondary" onClick={simulateLostExpenseReply}>
              Simulate lost expense reply
            </button>
            <button className="md-ops-button md-ops-secondary" onClick={simulateFailedExpenseSave}>
              Simulate unavailable expense save
            </button>
            <button
              className="md-ops-button md-ops-secondary"
              onClick={simulateConcurrentFoodChange}
            >
              Simulate another food editor
            </button>
            <button
              className="md-ops-button md-ops-secondary"
              onClick={simulateProductSourceChange}
            >
              Simulate master product edit
            </button>
          </div>
          <p>
            Recorded fixture expenses:{" "}
            <output aria-label="Synthetic recorded expenses">{recordedExpenses()}</output> · Save
            calls: <output aria-label="Synthetic expense save calls">{recordCalls()}</output>
          </p>
          <p>
            Status checks:{" "}
            <output aria-label="Synthetic expense status calls">{statusCalls()}</output>
          </p>
          <p>
            Food editor: {busy ? "Saving" : "Idle"} ·{" "}
            {dirty ? "Unsaved changes" : "No unsaved changes"}
          </p>
        </section>
        <section className="md-ops-card p-4" aria-label="Synthetic product editor">
          <h2 className="text-xl font-black">Product information</h2>
          <FoodInformationPanel
            tenantId={scope.tenantId}
            locationId={scope.locationId}
            itemId={scope.itemId}
            sourceVersion={productSourceVersion()}
            canEdit={true}
            disabled={false}
            onBusyChange={setBusy}
            onDirtyChange={setDirty}
          />
        </section>
        <section className="md-ops-card p-4" aria-label="Synthetic customer information">
          <h2 className="mb-3 text-xl font-black">Customer menu information</h2>
          <FoodInformation information={food} customised />
        </section>
        <section aria-label="Synthetic finance dashboard">
          <OpsFinancePanel
            tenantId={scope.tenantId}
            locationId={scope.locationId}
            staffUserId={scope.actorId}
            finance={{ kind: "current", report: financeReport() }}
            can={() => true}
            reload={async () => {}}
            notice={setNotice}
          />
          {notice && (
            <p role="status" className="mt-3 text-sm">
              {notice}
            </p>
          )}
        </section>
      </div>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<Fixture />);
