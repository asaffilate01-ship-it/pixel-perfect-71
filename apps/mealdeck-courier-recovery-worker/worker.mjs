import { setTimeout as pause } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const PROVIDERS = ["uber_direct", "just_eat_go"];
const ORIGIN = "https://mealdeck.co.uk";

export function readWorkerConfiguration(env) {
  const providers = (env.MEALDECK_COURIER_RECOVERY_PROVIDERS ?? "uber_direct,just_eat_go")
    .split(",")
    .map((value) => value.trim());
  if (
    env.MEALDECK_COURIER_RECOVERY_WORKER_ORIGIN !== ORIGIN ||
    !/^[A-Za-z0-9_-]{32,256}$/.test(env.MEALDECK_COURIER_RECOVERY_WORKER_SECRET ?? "") ||
    !providers.length ||
    providers.length > 2 ||
    new Set(providers).size !== providers.length ||
    providers.some((provider) => !PROVIDERS.includes(provider))
  ) {
    throw new Error(
      "Configure the canonical MealDeck origin, worker credential and enabled providers.",
    );
  }
  return Object.freeze({
    origin: ORIGIN,
    secret: env.MEALDECK_COURIER_RECOVERY_WORKER_SECRET,
    providers: Object.freeze(providers),
  });
}

/** The supervisor can request only one original-booking status check. No
 * provider credentials, customer details or database keys belong in this app. */
export async function runRecoveryPass(configuration, provider, fetcher = fetch, signal) {
  if (
    configuration.origin !== ORIGIN ||
    !configuration.providers?.includes(provider) ||
    !PROVIDERS.includes(provider) ||
    !/^[A-Za-z0-9_-]{32,256}$/.test(configuration.secret ?? "")
  ) {
    return { ok: false, status: 0 };
  }
  try {
    const response = await fetcher(ORIGIN + "/api/delivery/recovery/worker", {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.any([AbortSignal.timeout(30_000), ...(signal ? [signal] : [])]),
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + configuration.secret,
      },
      body: JSON.stringify({ provider }),
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      return { ok: false, status: response.status };
    }
    if (
      !/^application\/json(?:\s*;|$)/i.test(response.headers.get("Content-Type") ?? "") ||
      Number(response.headers.get("Content-Length") ?? 0) > 1024
    ) {
      void response.body?.cancel().catch(() => undefined);
      return { ok: false, status: response.status };
    }
    const reader = response.body?.getReader();
    if (!reader) return { ok: false, status: response.status };
    let total = 0;
    const chunks = [];
    try {
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        total += part.value.byteLength;
        if (total > 1024) {
          void reader.cancel().catch(() => undefined);
          return { ok: false, status: response.status };
        }
        chunks.push(part.value);
      }
    } finally {
      reader.releaseLock();
    }
    const raw = Buffer.concat(chunks);
    const result = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
    const fields = ["processed", "verified", "deferred", "conflicts"];
    if (
      !result ||
      typeof result !== "object" ||
      Array.isArray(result) ||
      Object.keys(result).length !== fields.length ||
      fields.some(
        (field) => !Number.isInteger(result[field]) || result[field] < 0 || result[field] > 1,
      ) ||
      result.verified + result.deferred + result.conflicts !== result.processed
    )
      return { ok: false, status: response.status };
    return { ok: true, status: response.status, counts: result };
  } catch {
    return { ok: false, status: 0 };
  }
}

export async function superviseRecoveryWorker(env = process.env) {
  let configuration;
  try {
    configuration = readWorkerConfiguration(env);
  } catch {
    console.error(
      "Configure the canonical MealDeck origin, worker credential and enabled providers.",
    );
    process.exitCode = 1;
    return;
  }
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  const due = new Map(configuration.providers.map((provider) => [provider, 0]));
  const failures = new Map(configuration.providers.map((provider) => [provider, 0]));
  try {
    while (!controller.signal.aborted) {
      const provider = [...configuration.providers].sort((a, b) => due.get(a) - due.get(b))[0];
      const wait = Math.max(0, due.get(provider) - Date.now());
      if (wait) await pause(Math.min(wait, 60_000), undefined, { signal: controller.signal });
      if (controller.signal.aborted) break;
      const result = await runRecoveryPass(configuration, provider, fetch, controller.signal);
      if (controller.signal.aborted) break;
      if (result.ok) {
        failures.set(provider, 0);
        due.set(provider, Date.now() + (result.counts.processed ? 1000 : 15_000));
        if (result.counts.processed) console.log(JSON.stringify({ provider, ...result.counts }));
      } else {
        const failuresForProvider = Math.min(6, failures.get(provider) + 1);
        failures.set(provider, failuresForProvider);
        due.set(provider, Date.now() + Math.min(60_000, 2000 * 2 ** failuresForProvider));
        console.error(
          JSON.stringify({ provider, error: "recovery_request_failed", status: result.status }),
        );
      }
    }
  } catch {
    if (!controller.signal.aborted) {
      console.error("Courier recovery supervisor stopped unexpectedly.");
      process.exitCode = 1;
    }
  } finally {
    process.off("SIGTERM", stop);
    process.off("SIGINT", stop);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await superviseRecoveryWorker();
}
