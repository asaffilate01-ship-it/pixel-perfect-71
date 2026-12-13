import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { buildDraft, source } from "./exporter.mjs";

export const readerEnabled = false;
const version = "taxnuvia-finance-draft.v1";
const alias = (value) =>
  typeof value === "string" && /^demo-[A-Za-z0-9][A-Za-z0-9._:-]{0,90}$/.test(value);
const validDate = (value) =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value + "T00:00:00Z")) &&
  new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value;
const sameScope = (a, b) =>
  a && b && ["tenantRef", "scopeRef", "accountRef"].every((key) => a[key] === b[key]);
const fail = (message) => {
  throw new Error(message);
};
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const clone = (value) => JSON.parse(JSON.stringify(value));

function currentGrant(grant, actor, request, now) {
  const c = grant?.consent;
  if (
    !c ||
    !alias(actor) ||
    c.subjectRef !== actor ||
    c.source !== source ||
    c.grantRef !== request.grantRef ||
    c.currency !== "GBP" ||
    c.purpose !== version ||
    c.revokedAt !== null ||
    !Number.isFinite(Date.parse(c.issuedAt)) ||
    !Number.isFinite(Date.parse(c.expiresAt)) ||
    !Number.isFinite(Date.parse(now)) ||
    Date.parse(c.issuedAt) > Date.parse(now) ||
    Date.parse(now) >= Date.parse(c.expiresAt) ||
    !validDate(c.from) ||
    !validDate(c.to) ||
    request.from < c.from ||
    request.to > c.to ||
    !alias(c.businessRef) ||
    !alias(c.tenantRef) ||
    !alias(c.scopeRef) ||
    (source === "zoryn-pay" ? !alias(c.accountRef) : c.accountRef !== null) ||
    !sameScope(grant.scope, c) ||
    !alias(grant.revision) ||
    !Array.isArray(grant.mappings) ||
    grant.mappings.length > 2000
  ) {
    fail("reader_consent_or_scope");
  }
  return grant;
}

function reportDigest(snapshot) {
  return createHash("sha256")
    .update(JSON.stringify(snapshot.rows))
    .digest("hex");
}

function reportMac(snapshot, key) {
  if (!(key instanceof Uint8Array) || key.byteLength !== 32) fail("reader_report_key");
  return createHmac("sha256", key)
    .update(
      JSON.stringify([
        "taxnuvia-synthetic-final-report.v1",
        snapshot.readRef,
        snapshot.scope,
        snapshot.from,
        snapshot.to,
        snapshot.rowCount,
        reportDigest(snapshot),
      ]),
    )
    .digest("hex");
}

/** Only a synthetic producer may use this helper; it is not a provider signature scheme. */
export function signSyntheticReport(snapshot, key) {
  return reportMac(snapshot, key);
}

function checkReport(snapshot, key) {
  if (
    typeof snapshot.signature !== "string" ||
    !/^[a-f0-9]{64}$/.test(snapshot.signature) ||
    !timingSafeEqual(Buffer.from(snapshot.signature, "hex"), Buffer.from(reportMac(snapshot, key), "hex"))
  ) {
    fail("reader_report_signature");
  }
}

/** No database or provider I/O is registered. Injected dependencies are trusted test
 * doubles. The authenticated actor and mapping are never accepted from the request.
 * Production adapters require independent server entitlement and snapshot verification.
 */
export async function readSyntheticDraft(request, context) {
  if (
    !request ||
    Object.keys(request).sort().join(",") !== "from,grantRef,mode,to" ||
    request.mode !== "synthetic" ||
    !alias(request.grantRef) ||
    !validDate(request.from) ||
    !validDate(request.to) ||
    request.from > request.to ||
    (Date.parse(request.to) - Date.parse(request.from)) / 86400000 > 93
  ) {
    fail("reader_disabled_or_invalid_request");
  }
  const { actorRef, clock, authorize, readSnapshot, reportKey } = context;
  const requestCopy = clone(request);
  const before = clone(
    currentGrant(await authorize(actorRef, requestCopy.grantRef), actorRef, requestCopy, clock()),
  );
  const snapshot = await readSnapshot({
    source,
    scope: clone(before.scope),
    from: requestCopy.from,
    to: requestCopy.to,
    revision: before.revision,
  });
  if (
    !snapshot ||
    snapshot.mode !== "synthetic" ||
    !alias(snapshot.readRef) ||
    snapshot.source !== source ||
    !sameScope(snapshot.scope, before.scope) ||
    snapshot.from !== requestCopy.from ||
    snapshot.to !== requestCopy.to ||
    snapshot.revision !== before.revision ||
    snapshot.complete !== true ||
    !Array.isArray(snapshot.rows) ||
    snapshot.rows.length < 1 ||
    snapshot.rows.length > 2000 ||
    snapshot.rowCount !== snapshot.rows.length ||
    new Set(snapshot.rows.map((row) => JSON.stringify([row?.type, row?.id]))).size !==
      snapshot.rows.length
  ) {
    fail("reader_incomplete_or_wrong_snapshot");
  }
  const saved = clone(snapshot);
  if (source === "zoryn-pay") checkReport(saved, reportKey);
  const after = currentGrant(
    await authorize(actorRef, requestCopy.grantRef),
    actorRef,
    requestCopy,
    clock(),
  );
  if (!equal(before, after)) fail("reader_consent_or_mapping_changed");
  const consent = { ...before.consent, from: requestCopy.from, to: requestCopy.to };
  return buildDraft(
    {
      mode: "synthetic",
      scope: before.scope,
      consent,
      mappings: before.mappings.filter(
        (mapping) => mapping.date >= requestCopy.from && mapping.date <= requestCopy.to,
      ),
      rows: saved.rows,
    },
    clock(),
  );
}
