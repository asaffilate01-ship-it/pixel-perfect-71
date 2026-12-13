import test from "node:test";
import assert from "node:assert/strict";
import { fixtures } from "./fixtures.mjs";
import { source, buildDraft } from "./exporter.mjs";
import { readerEnabled, readSyntheticDraft, signSyntheticReport } from "./source-reader.mjs";

function setup() {
  const input = structuredClone(
    source === "mealdeck" ? fixtures.mealdeck : source === "dishbee" ? fixtures.dishbee : fixtures.zoryn,
  );
  const grant = {
    consent: input.consent,
    scope: input.scope,
    mappings: input.mappings,
    revision: "demo-mapping-revision",
  };
  const request = {
    mode: "synthetic",
    grantRef: grant.consent.grantRef,
    from: grant.consent.from,
    to: grant.consent.to,
  };
  const snapshot = {
    mode: "synthetic",
    readRef: "demo-snapshot",
    source,
    scope: input.scope,
    from: request.from,
    to: request.to,
    revision: grant.revision,
    complete: true,
    rowCount: input.rows.length,
    rows: input.rows,
  };
  const key = new Uint8Array(32).fill(19);
  if (source === "zoryn-pay") snapshot.signature = signSyntheticReport(snapshot, key);
  const calls = { read: 0, auth: 0 };
  const context = {
    actorRef: grant.consent.subjectRef,
    clock: () => fixtures.now,
    authorize: async () => {
      calls.auth++;
      return grant;
    },
    readSnapshot: async () => {
      calls.read++;
      return snapshot;
    },
    reportKey: key,
  };
  return { request, grant, snapshot, context, calls, input };
}

test("authorized synthetic complete snapshot equals the exporter payload", async () => {
  const x = setup();
  assert.equal(readerEnabled, false);
  assert.deepEqual(
    await readSyntheticDraft(x.request, x.context),
    buildDraft(x.input, fixtures.now),
  );
  assert.deepEqual(x.calls, { read: 1, auth: 2 });
});

test("live mode, caller scope and unauthorized actors never reach the source reader", async () => {
  for (const change of [
    (x) => (x.request.mode = "live"),
    (x) => (x.request.scope = x.input.scope),
    (x) => (x.context.actorRef = "demo-intruder"),
    (x) => (x.grant.consent.revokedAt = fixtures.now),
    (x) => (x.grant.consent.expiresAt = fixtures.now),
  ]) {
    const x = setup();
    change(x);
    await assert.rejects(readSyntheticDraft(x.request, x.context));
    assert.equal(x.calls.read, 0);
  }
});

test("incomplete, cross-scope and duplicate source rows block the batch", async () => {
  for (const change of [
    (x) => (x.snapshot.complete = false),
    (x) => x.snapshot.rowCount++,
    (x) => (x.snapshot.scope = { ...x.snapshot.scope, scopeRef: "demo-other-scope" }),
    (x) => {
      x.snapshot.rows.push(x.snapshot.rows[0]);
      x.snapshot.rowCount++;
    },
  ]) {
    const x = setup();
    change(x);
    await assert.rejects(readSyntheticDraft(x.request, x.context), /reader_incomplete/);
  }
});

test("revocation and mapping revision changes during read block release", async () => {
  for (const change of [
    (x) => (x.grant.consent.revokedAt = fixtures.now),
    (x) => (x.grant.revision = "demo-changed-revision"),
    (x) => (x.grant.mappings[0].economicRef = "demo-changed-economic-ref"),
  ]) {
    const x = setup();
    const original = x.context.readSnapshot;
    x.context.readSnapshot = async () => {
      const value = await original();
      change(x);
      return value;
    };
    await assert.rejects(readSyntheticDraft(x.request, x.context), /reader_consent/);
  }
});

test("provider report rehearsal refuses tampered lines and non-final evidence", async () => {
  if (source !== "zoryn-pay") return;
  const x = setup();
  x.snapshot.rows[0].amount_minor++;
  await assert.rejects(readSyntheticDraft(x.request, x.context), /reader_report_signature/);
  const y = setup();
  y.snapshot.rows[0].status = "authorised";
  y.snapshot.signature = signSyntheticReport(y.snapshot, y.context.reportKey);
  await assert.rejects(readSyntheticDraft(y.request, y.context), /unverified_provider_finality/);
});
