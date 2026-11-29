import assert from "node:assert/strict";
import test from "node:test";
import {
  readWorkerConfiguration,
  runRecoveryPass,
} from "../apps/mealdeck-courier-recovery-worker/worker.mjs";

const env = {
  MEALDECK_COURIER_RECOVERY_WORKER_ORIGIN: "https://mealdeck.co.uk",
  MEALDECK_COURIER_RECOVERY_WORKER_SECRET: "fixture_supervisor_secret_0123456789",
};

test("supervisor requires canonical HTTPS origin, strong secret and explicit supported providers", () => {
  const config = readWorkerConfiguration(env);
  assert.deepEqual(config.providers, ["uber_direct", "just_eat_go"]);
  for (const fields of [
    { MEALDECK_COURIER_RECOVERY_WORKER_ORIGIN: "https://example.test" },
    { MEALDECK_COURIER_RECOVERY_WORKER_ORIGIN: "https://mealdeck.co.uk/" },
    { MEALDECK_COURIER_RECOVERY_WORKER_SECRET: "short" },
    { MEALDECK_COURIER_RECOVERY_PROVIDERS: "uber_direct,uber_direct" },
    { MEALDECK_COURIER_RECOVERY_PROVIDERS: "own_fleet" },
    { MEALDECK_COURIER_RECOVERY_PROVIDERS: "" },
  ])
    assert.throws(() => readWorkerConfiguration({ ...env, ...fields }));
  assert.deepEqual(
    readWorkerConfiguration({ ...env, MEALDECK_COURIER_RECOVERY_PROVIDERS: "just_eat_go" })
      .providers,
    ["just_eat_go"],
  );
});

test("one pass sends only a provider selection to the fixed recovery endpoint", async () => {
  const counts = { processed: 1, verified: 1, deferred: 0, conflicts: 0 };
  const result = await runRecoveryPass(
    readWorkerConfiguration(env),
    "uber_direct",
    async (url, init) => {
      assert.equal(url, "https://mealdeck.co.uk/api/delivery/recovery/worker");
      assert.equal(init.method, "POST");
      assert.equal(init.redirect, "error");
      assert.equal(
        init.headers.Authorization,
        "Bearer " + env.MEALDECK_COURIER_RECOVERY_WORKER_SECRET,
      );
      assert.deepEqual(JSON.parse(init.body), { provider: "uber_direct" });
      assert.ok(init.signal);
      return Response.json(counts);
    },
  );
  assert.deepEqual(result, { ok: true, status: 200, counts });
});

test("forged configuration or unsupported provider cannot send the credential anywhere", async () => {
  let calls = 0;
  const fetcher = async () => {
    calls += 1;
    return Response.json({});
  };
  assert.deepEqual(
    await runRecoveryPass(
      { ...readWorkerConfiguration(env), origin: "https://example.test" },
      "uber_direct",
      fetcher,
    ),
    { ok: false, status: 0 },
  );
  assert.deepEqual(await runRecoveryPass(readWorkerConfiguration(env), "other", fetcher), {
    ok: false,
    status: 0,
  });
  assert.equal(calls, 0);
});

test("failed HTTP, oversized, malformed and inconsistent responses do not expose server content", async () => {
  const config = readWorkerConfiguration(env);
  for (const response of [
    new Response("Private server diagnostics", { status: 503 }),
    new Response("x".repeat(1100), { headers: { "Content-Type": "application/json" } }),
    Response.json({ processed: 0, verified: 1, deferred: 0, conflicts: 0 }),
    Response.json({
      processed: 1,
      verified: 0,
      deferred: 1,
      conflicts: 0,
      customer: "Private customer",
    }),
    Response.json({ processed: true, verified: 0, deferred: 1, conflicts: 0 }),
    new Response("not JSON", { headers: { "Content-Type": "text/plain" } }),
  ]) {
    const result = await runRecoveryPass(config, "just_eat_go", async () => response);
    assert.equal(result.ok, false);
    assert.equal(JSON.stringify(result).includes("Private"), false);
  }
  const result = await runRecoveryPass(config, "just_eat_go", async () => {
    throw new Error("Private network details");
  });
  assert.deepEqual(result, { ok: false, status: 0 });
});

test("empty and deferred passes remain distinct, bounded counters", async () => {
  for (const counts of [
    { processed: 0, verified: 0, deferred: 0, conflicts: 0 },
    { processed: 1, verified: 0, deferred: 1, conflicts: 0 },
    { processed: 1, verified: 0, deferred: 0, conflicts: 1 },
  ]) {
    assert.deepEqual(
      await runRecoveryPass(readWorkerConfiguration(env), "uber_direct", async () =>
        Response.json(counts),
      ),
      { ok: true, status: 200, counts },
    );
  }
});
