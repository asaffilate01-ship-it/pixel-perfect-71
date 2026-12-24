import { useEffect, useRef, useState } from "react";
import { getMealDeckOpsClient } from "@/lib/mealdeck-ops-browser";

type Step =
  "checking" | "offer" | "code" | "verified" | "unavailable" | "inactive";
type Props = { userId: string; canSetUp: boolean; onVerified: () => void };

export function StaffVerification({ userId, canSetUp, onVerified }: Props) {
  const [step, setStep] = useState<Step>("checking");
  const [busy, wait] = useState(false);
  const [issue, warn] = useState("");
  const [factor, select] = useState("");
  const [image, show] = useState("");
  const [code, type] = useState("");
  const [refresh, check] = useState(0);
  const alive = useRef(false);
  const locked = useRef(false);

  useEffect(() => {
    let current = true;
    alive.current = true;
    async function read() {
      try {
        const { auth } = getMealDeckOpsClient();
        const result = await auth.mfa.getAuthenticatorAssuranceLevel();
        if (result.error || !result.data?.currentLevel) throw Error();
        if (!current) return;
        if (result.data.currentLevel === "aal2") {
          setStep("verified");
          return;
        }
        if (result.data.nextLevel !== "aal2") {
          setStep("offer");
          return;
        }
        const factors = await auth.mfa.listFactors();
        if (!current) return;
        const active = factors.data?.totp[0];
        if (!active) throw Error();
        select(active.id);
        setStep("code");
      } catch {
        if (current) setStep("unavailable");
      }
    }
    void read();
    return () => {
      current = false;
      alive.current = false;
    };
  }, [refresh, userId]);

  function reset() {
    select("");
    show("");
    type("");
    warn("");
    setStep("checking");
    check((n) => n + 1);
  }
  useEffect(() => {
    if (!image) return;
    function hide() {
      if (document.hidden) {
        show("");
        type("");
        setStep("inactive");
      }
    }
    const timeout = setTimeout(() => {
      show("");
      type("");
      setStep("inactive");
    }, 180000);
    document.addEventListener("visibilitychange", hide);
    return () => {
      clearTimeout(timeout);
      document.removeEventListener("visibilitychange", hide);
    };
  }, [image]);

  async function run(setup: boolean) {
    if (locked.current) return;
    locked.current = true;
    wait(true);
    warn("");
    try {
      const client = getMealDeckOpsClient();
      const user = await client.auth.getUser();
      if (
        !alive.current ||
        user.data.user?.id !== userId ||
        client !== getMealDeckOpsClient()
      )
        throw Error();
      if (setup) {
        if (!canSetUp || step !== "offer") throw Error();
        const existing = await client.auth.mfa.listFactors();
        if (
          existing.error ||
          existing.data.all.some((f) => f.status === "verified")
        )
          throw Error();
        if (!alive.current) return;
        const created = await client.auth.mfa.enroll({
          factorType: "totp",
          issuer: "MealDeck",
          friendlyName:
            "MealDeck Operations " + crypto.randomUUID().slice(0, 8),
        });
        if (
          created.error ||
          !created.data.totp.uri.startsWith("otpauth://totp/")
        )
          throw Error();
        const qr = await (
          await import("qrcode")
        ).toDataURL(created.data.totp.uri, { width: 260, margin: 4 });
        if (
          !alive.current ||
          document.hidden ||
          client !== getMealDeckOpsClient()
        )
          throw Error();
        select(created.data.id);
        show(qr);
        setStep("code");
      } else {
        if (!factor || !/^\d{6}$/.test(code)) throw Error();
        type("");
        const verified = await client.auth.mfa.challengeAndVerify({
          factorId: factor,
          code,
        });
        if (verified.error) throw Error();
        show("");
        const level = await client.auth.mfa.getAuthenticatorAssuranceLevel();
        const session = await client.auth.getSession();
        if (
          !alive.current ||
          client !== getMealDeckOpsClient() ||
          session.data.session?.user.id !== userId ||
          level.data?.currentLevel !== "aal2"
        )
          throw Error();
        setStep("verified");
        onVerified();
      }
    } catch {
      if (alive.current)
        warn(
          setup
            ? "Setup unavailable. Check your sign-in and authenticator settings."
            : "Verification failed. Try the latest code or recheck your session.",
        );
    } finally {
      locked.current = false;
      if (alive.current) wait(false);
    }
  }
  if (
    step === "checking" ||
    ((step === "offer" || step === "verified" || step === "unavailable") &&
      !canSetUp)
  )
    return null;
  return (
    <section
      className="md-ops-card mb-4 rounded-2xl p-4"
      aria-label="Two-step verification"
    >
      <h2 className="font-bold">Two-step verification</h2>
      {step === "verified" && (
        <p role="status">
          Verified for this session. Open Finance to manage kiosks and cash
          shifts.
        </p>
      )}
      {step === "offer" && (
        <>
          <p className="my-2 max-w-prose">
            Pairing kiosks and managing shared shifts require an authenticator
            app. Set it up on a private screen. Verification may sign you out on
            other devices.
          </p>
          <button
            type="button"
            disabled={busy}
            className="md-ops-button md-ops-primary"
            onClick={() => void run(true)}
          >
            Set up authenticator
          </button>
        </>
      )}
      {step === "code" && (
        <form
          className="mt-3 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void run(false);
          }}
        >
          {image && (
            <>
              <p>
                Scan this private QR with your authenticator. Do not share or
                save it. It hides after three minutes or when you leave this
                tab.
              </p>
              <img
                alt="Private authenticator setup QR"
                width={260}
                height={260}
                className="max-w-full rounded-2xl"
                draggable={false}
                src={image}
              />
            </>
          )}
          <label className="block">
            Six-digit authenticator code
            <input
              className="md-ops-field mt-1 block w-full max-w-xs tracking-widest"
              autoComplete="one-time-code"
              inputMode="numeric"
              pattern="[0-9]{6}"
              required
              maxLength={6}
              value={code}
              onChange={(e) => type(e.target.value.replace(/\D/g, ""))}
              disabled={busy}
            />
          </label>
          <div className="flex flex-wrap gap-3">
            <button
              className="md-ops-button md-ops-primary"
              disabled={busy || code.length !== 6}
            >
              Verify session
            </button>
            <button
              className="md-ops-button"
              type="button"
              disabled={busy}
              onClick={reset}
            >
              {image ? "Cancel setup" : "Recheck session"}
            </button>
          </div>
        </form>
      )}
      {(step === "unavailable" || step === "inactive") && (
        <>
          <p>
            {step === "inactive"
              ? "Private setup closed. Restart with a new code."
              : "Could not check two-step verification."}
          </p>
          <button
            className="md-ops-button"
            type="button"
            disabled={busy}
            onClick={reset}
          >
            Check again
          </button>
        </>
      )}
      {issue && <p role="alert">{issue}</p>}
    </section>
  );
}
