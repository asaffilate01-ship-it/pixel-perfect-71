import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, CircleHelp, Copy, RefreshCw, Settings2 } from "lucide-react";
import { getMealDeckOpsClient } from "@/lib/mealdeck-ops-browser";
import { operationalEvidenceFresh, OPS_EVIDENCE_MAX_AGE_MS } from "@/lib/mealdeck-ops-evidence";
import {
  INTEGRATION_STATE_LABELS,
  integrationStatusSchema,
  type MealDeckIntegrationStatus,
  type MealDeckMarketplaceReadiness,
  type MealDeckCourierConfiguration,
} from "@/lib/mealdeck-integration-status";

const marketplaceNames = { deliveroo: "Deliveroo", uber_eats: "Uber Eats", just_eat: "Just Eat" };
const intakeLabels = {
  paused: "Intake paused",
  needs_setup: "Intake needs setup",
  partial: "Some intake settings need attention",
  configured: "Intake settings present",
};
const evidenceLabels = {
  not_permitted: "Order-read permission required",
  setup_required: "Marketplace database setup required",
  unverified: "Kitchen evidence could not be checked",
  not_configured: "No kitchen connections registered",
  paused: "Kitchen observation paused",
  waiting: "Waiting for recorded connection activity",
  activity_recorded: "Connection activity recorded",
  needs_attention: "Kitchen connections need attention",
  partial: "Kitchen connection report is partial",
};

export function MarketplaceReadinessCards({
  reports,
}: {
  reports: MealDeckMarketplaceReadiness[] | undefined;
}) {
  return (
    <section
      className="border-t border-current/10 pt-4"
      aria-labelledby="marketplace-readiness-title"
    >
      <h3 id="marketplace-readiness-title" className="font-semibold md-ops-text">
        Marketplace order feeds
      </h3>
      <p className="mt-1 text-sm leading-6 md-ops-muted">
        Trading on a delivery app and connecting its orders to this kitchen are separate steps.
        These checks show server settings and recorded connection activity; they do not certify a
        live feed.
      </p>
      {!reports ? (
        <p className="mt-3 text-sm md-ops-muted" role="status">
          This server has not supplied marketplace setup checks. Refresh after the updated server is
          available.
        </p>
      ) : (
        <div className="mt-3 grid gap-3 lg:grid-cols-3">
          {reports.map(({ platform, intake, evidence }) => (
            <article key={platform} className="min-w-0 rounded-xl border border-current/15 p-4">
              <h4 className="font-semibold md-ops-text">{marketplaceNames[platform]}</h4>
              <dl className="mt-3 space-y-3 text-sm">
                <div>
                  <dt className="font-medium md-ops-text">Server intake</dt>
                  <dd className="mt-1 leading-6 md-ops-muted">
                    {intakeLabels[intake.state]}
                    {intake.configuredStores > 0 && (
                      <>
                        {" "}
                        · {intake.configuredStores} locally checked{" "}
                        {intake.configuredStores === 1
                          ? "store configuration"
                          : "store configurations"}
                      </>
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="font-medium md-ops-text">Kitchen records</dt>
                  <dd className="mt-1 leading-6 md-ops-muted">
                    {evidenceLabels[evidence.state]}
                    {evidence.registeredStores !== null && (
                      <span className="block text-xs">
                        {evidence.registeredStores} registered · {evidence.commissionedStores}{" "}
                        commissioned · {evidence.observingStores} observing ·{" "}
                        {evidence.storesWithActivity} with activity
                      </span>
                    )}
                    {evidence.limited && (
                      <span className="block text-xs">
                        Counts cover only the first 100 kitchen connections; the full inventory has
                        not been checked.
                      </span>
                    )}
                    {evidence.lastActivityAt && (
                      <span className="block text-xs">
                        Last recorded connection activity:{" "}
                        <time dateTime={evidence.lastActivityAt}>
                          {new Date(evidence.lastActivityAt).toLocaleString("en-GB", {
                            timeZone: "Europe/London",
                          })}
                        </time>{" "}
                        London time. Activity may include a heartbeat and does not prove an order
                        was received or that new orders are arriving now.
                      </span>
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="font-medium md-ops-text">Acceptance and progress</dt>
                  <dd className="mt-1 leading-6 md-ops-muted">
                    {platform === "just_eat"
                      ? "Use the Just Eat merchant app for acceptance and progress. Receiving an order into review does not confirm acceptance."
                      : "Acceptance is available only on eligible tickets after separate provider commissioning. Use the merchant app for preparation, ready and handover updates."}
                  </dd>
                </div>
              </dl>
            </article>
          ))}
        </div>
      )}
      <details className="mt-3 text-xs md-ops-muted">
        <summary className="flex min-h-11 cursor-pointer items-center">
          Marketplace setup steps
        </summary>
        <p className="leading-6">
          Register the actual store and brand against this Luton kitchen, commission its
          authenticated intake, and verify an original order and its cancellation in the Marketplace
          orders workspace. Provider acceptance needs its own supported registration. Uber Direct
          and Just Eat Go courier bookings are separate from these marketplace order feeds.
        </p>
      </details>
    </section>
  );
}

export function CourierConfigurationCards({ configuration }: { configuration: MealDeckCourierConfiguration | undefined }) {
  const rows = configuration ? [
    { label: "Uber Direct staff booking", present: configuration.uberDirectBookingApproval },
    { label: "Just Eat Go staff booking", present: configuration.justEatGoBookingApproval },
    { label: "Uber Direct automatic dispatch", present: configuration.uberAutomaticDispatchApproval },
    { label: "Uber Direct quoted checkout", present: configuration.uberQuotedCheckoutSettingsPresent },
  ] : [];
  return (
    <section className="border-t border-current/10 pt-4" aria-labelledby="courier-configuration-title">
      <h3 id="courier-configuration-title" className="font-semibold md-ops-text">Courier dispatch and checkout</h3>
      <p className="mt-1 text-sm leading-6 md-ops-muted">Approval settings only. No courier account, booking, database installation or live delivery was verified by this check.</p>
      {!configuration ? <p role="status" className="mt-3 text-sm md-ops-muted">Courier configuration checks are not supplied by this server.</p> : (
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {rows.map(row => <article key={row.label} className="min-w-0 rounded-xl border border-current/15 p-4">
            <h4 className="font-semibold md-ops-text">{row.label}</h4>
            <p className="mt-1 text-sm md-ops-muted">{row.present ? "Approval settings present · not commissioned by this check" : "Approval settings absent or invalid"}</p>
          </article>)}
        </div>
      )}
      <p className="mt-3 text-sm md-ops-muted">Quoted courier checkout is not connected to payment or receipt persistence. Continue using the current approved delivery policy until the new checkout and dispatch path is commissioned.</p>
    </section>
  );
}

export function IntegrationStatusPanel({
  tenantId,
  locationId,
}: {
  tenantId: string;
  locationId: string;
}) {
  const [report, setReport] = useState<MealDeckIntegrationStatus | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [copyFeedback, setCopyFeedback] = useState("");
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++generation.current;
    setBusy(true);
    setReport(null);
    setError("");
    setCopyFeedback("");
    try {
      const client = getMealDeckOpsClient();
      // Session supplies transport only. The endpoint re-verifies Auth and SQL permissions.
      const { data, error: sessionError } = await client.auth.getSession();
      if (sessionError || !data.session) throw new Error("Sign in again to check connections.");
      const response = await fetch("/api/ops/integrations", {
        method: "POST",
        cache: "no-store",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + data.session.access_token,
        },
        body: JSON.stringify({ action: "status", tenantId, locationId }),
      });
      if (!response.ok)
        throw new Error(
          response.status === 403
            ? "Your current owner/admin permissions do not allow this check. Sign in again or ask the owner to review your access."
            : response.status === 401
              ? "Sign in again to check connections."
              : "Connections could not be checked. Check the dedicated kitchen setup and try again.",
        );
      const result = integrationStatusSchema.safeParse(await response.json());
      const current = await client.auth.getSession();
      if (
        getMealDeckOpsClient() !== client ||
        current.error ||
        current.data.session?.user.id !== data.session.user.id
      )
        throw new Error("Your staff account changed. Sign in again to check connections.");
      if (
        !result.success ||
        result.data.tenantId !== tenantId ||
        result.data.locationId !== locationId ||
        !operationalEvidenceFresh(result.data.checkedAt, Date.now())
      )
        throw new Error("The connection report could not be verified for this kitchen.");
      if (request === generation.current) setReport(result.data);
    } catch (reason) {
      if (request === generation.current)
        setError(
          reason instanceof Error ? reason.message : "Connections could not be checked. Try again.",
        );
    } finally {
      if (request === generation.current) setBusy(false);
    }
  }, [tenantId, locationId]);
  useEffect(() => {
    void refresh();
    return () => {
      generation.current += 1;
    };
  }, [refresh]);
  useEffect(() => {
    if (!report) return;
    const expire = () => {
      if (!operationalEvidenceFresh(report.checkedAt, Date.now())) {
        setReport((current) => (current === report ? null : current));
      }
    };
    const timer = window.setTimeout(
      expire,
      Math.max(0, Date.parse(report.checkedAt) + OPS_EVIDENCE_MAX_AGE_MS - Date.now()) + 1,
    );
    document.addEventListener("visibilitychange", expire);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", expire);
    };
  }, [report]);
  const currentReport =
    report?.tenantId === tenantId && report.locationId === locationId ? report : null;
  const copySettingName = async (name: string) => {
    setCopyFeedback("");
    try {
      await navigator.clipboard.writeText(name);
      setCopyFeedback("Setting name copied. Paste it into the Name field in Lovable.");
    } catch {
      setCopyFeedback("Your browser could not copy it. Select the setting name and copy it.");
    }
  };
  return (
    <section className="md-ops-card p-5 space-y-4" aria-labelledby="integration-status-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="integration-status-title" className="text-lg font-semibold md-ops-text">
            Payments, email, marketplace &amp; courier connections
          </h2>
          <p className="mt-1 text-sm md-ops-muted">
            Check the Luton setup and recorded marketplace activity without taking a payment or
            sending an email.
          </p>
        </div>
        <button
          type="button"
          className="md-ops-button min-h-11"
          onClick={() => void refresh()}
          disabled={busy}
        >
          <RefreshCw
            size={16}
            className={busy ? "animate-spin motion-reduce:animate-none" : ""}
            aria-hidden="true"
          />
          {busy ? "Checking…" : "Check connections"}
        </button>
      </div>
      {error && (
        <p className="md-ops-status md-ops-status-error" role="alert">
          {error}
        </p>
      )}
      {busy && (
        <p className="text-sm md-ops-muted" role="status">
          Checking current permissions and connection settings…
        </p>
      )}
      {!currentReport && !busy && !error && (
        <p className="text-sm md-ops-muted" role="status">
          No current connection report. Check connections to refresh the evidence.
        </p>
      )}
      {currentReport && (
        <>
          <p className="text-sm md-ops-text" role="status">
            Stripe mode:{" "}
            <strong>
              {currentReport.mode === "unconfigured"
                ? "Not configured"
                : currentReport.mode === "live"
                  ? "Live"
                  : "Test"}
            </strong>
            {" · "}
            {currentReport.acceptingOnlineOrders
              ? "Website orders enabled · see available service below"
              : "New website orders unavailable"}
          </p>
          <div className="rounded-xl border border-current/15 p-4 text-sm md-ops-text">
            <h3 className="font-semibold">Website payment checks</h3>
            <p className="mt-1">
              MealDeck checks its own Stripe integration. A hosting setup notice alone cannot
              confirm whether this checkout works. Check the merchant account and website settings
              below before changing any connection.
            </p>
            <p className="mt-2 font-medium">{currentReport.checks.find(row => row.id === "kitchen")?.detail}</p>
          </div>
          <ul className="divide-y divide-current/10">
            {currentReport.checks.map((check) => (
              <li key={check.id} className="py-4 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-center gap-2 md-ops-text">
                  {check.state === "checked" ? (
                    <CheckCircle2 size={18} aria-hidden="true" />
                  ) : check.state === "needs_setup" ? (
                    <Settings2 size={18} aria-hidden="true" />
                  ) : (
                    <CircleHelp size={18} aria-hidden="true" />
                  )}
                  <h3 className="font-semibold">{check.label}</h3>
                  <span className="rounded-full border px-2 py-0.5 text-xs">
                    {INTEGRATION_STATE_LABELS[check.state]}
                  </span>
                </div>
                <p className="mt-1 text-sm leading-6 md-ops-muted [overflow-wrap:anywhere]">
                  {check.detail}
                </p>
                {check.settings.length > 0 && (
                  <details
                    open={check.state === "needs_setup"}
                    className="mt-2 text-xs md-ops-muted"
                  >
                    <summary className="min-h-11 cursor-pointer flex items-center">
                      Setting names to check in Lovable
                    </summary>
                    <ul className="space-y-2">
                      {check.settings.map((name) => (
                        <li key={name} className="flex flex-wrap items-center gap-2">
                          <code className="min-w-0 flex-1 break-all">{name}</code>
                          <button
                            type="button"
                            className="md-ops-button min-h-11 shrink-0 text-xs"
                            aria-label={`Copy ${name} setting name`}
                            onClick={() => void copySettingName(name)}
                          >
                            <Copy size={14} aria-hidden="true" />
                            Copy name
                          </button>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </li>
            ))}
          </ul>
          <MarketplaceReadinessCards reports={currentReport.marketplaces} />
          <CourierConfigurationCards configuration={currentReport.courierConfiguration} />
          {copyFeedback && (
            <p className="text-sm md-ops-muted" role="status">
              {copyFeedback}
            </p>
          )}
          <p className="text-xs md-ops-muted">
            Checked{" "}
            {new Date(currentReport.checkedAt).toLocaleString("en-GB", {
              timeZone: "Europe/London",
            })}{" "}
            London time. Configuration checks do not certify a completed payment, phone acceptance
            or delivered email.
          </p>
        </>
      )}
    </section>
  );
}
