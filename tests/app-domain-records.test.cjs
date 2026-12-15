const assert = require("node:assert/strict");
const { test, after } = require("node:test");
const fs = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const ts = require("typescript");

const tmp = fs.mkdtempSync(join(tmpdir(), "domain-records-"));
const previousOrigin = process.env.OPEN_OVERSKILL_ORIGIN;
process.env.OPEN_OVERSKILL_ORIGIN = "https://builder.agency.example.org";
after(() => {
  if (previousOrigin === undefined) delete process.env.OPEN_OVERSKILL_ORIGIN;
  else process.env.OPEN_OVERSKILL_ORIGIN = previousOrigin;
  fs.rmSync(tmp, { recursive: true, force: true });
});
for (const name of ["pilot-security", "app-domain-records"]) {
  const source = fs.readFileSync(join(__dirname, "..", "lib", name + ".ts"), "utf8");
  fs.writeFileSync(join(tmp, name + ".js"), ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText);
}
const { PilotError } = require(join(tmp, "pilot-security.js"));
const { hostname, summary, detail } = require(join(tmp, "app-domain-records.js"));
const failure = (status, code) => error => error instanceof PilotError &&
  error.status === status && error.code === code && !error.message.includes("PRIVATE_TOKEN");
const invalid = failure(400, "invalid_domain");
const unavailable = failure(502, "domain_unavailable");

const sub = { id: 42, domain: "quiz.northwind.example.org" };
const apex = { id: 43, domain: "northwind.co.uk" };
const target = "proxy.overskill.app";
const pending = { primary: true, active: true, operational: false, verification_status: "pending", ssl_status: "pending" };
const connected = { ...pending, operational: true, verification_status: "verified", ssl_status: "active" };
const cname = (name, value = target) => ({ type: "CNAME", name, value, ttl: 300 });
const routes = [cname("@"), cname("www")];
const owner = { type: "TXT", name: "_cf-custom-hostname", value: "cf-ownership-token", ttl: 300 };
const challenge = { type: "TXT", name: "_acme-challenge", value: "acme_token-123", ttl: 300 };
const delegation = cname("_acme-challenge", "abc123.dcv.cloudflare.com");
const row = (identity, records, complete = true) => ({
  ...pending, ...identity, is_apex: identity === apex, dns_records_complete: complete, dns_records: records,
  redirect_url: "PRIVATE_TOKEN", provider_error: "PRIVATE_TOKEN",
});
const apexDetail = (records, complete) => detail(row(apex, records, complete), apex, target);

test("normalizes owned hostnames and separates live and simulated domains", () => {
  assert.equal(hostname("  Quiz.Northwind.Example.Org ", false), sub.domain);
  assert.equal(hostname("quiz.agency.example.org", false), "quiz.agency.example.org");
  assert.equal(hostname("Quiz.Studio.Test", true), "quiz.studio.test");
  assert.throws(() => hostname(sub.domain, true), invalid);
  assert.throws(() => hostname("www.studio.test", true), invalid);
  for (const name of [
    null, {}, "", "localhost", "127.0.0.1", "[::1]", "site.internal", "quiz.studio.test",
    "www.acme.org", "https://acme.org", "acme.org/path", "acme.org:443", "user@acme.org", "K.acme.org",
    "-bad.acme.org", "bad-.acme.org", "bad..org", "a".repeat(64) + ".org", "acme.org.",
    "overskill.com", "build.overskill.com", "openoverskill.com", target, "site.pages.dev",
    "site.workers.dev", "site.vercel.app", "site.github.io", "builder.agency.example.org",
    "nested.builder.agency.example.org", "agency.example.org",
  ]) assert.throws(() => hostname(name, false), invalid, String(name));
});

test("projects only core status fields and rejects contradictory operational states", () => {
  assert.deepEqual(summary({ ...row(sub, []), ...connected }), {
    ...sub, primary: true, operational: true, dns: "verified", ssl: "active",
  });
  assert.equal(summary({ ...sub, ...pending, verification_status: "dns_conflict" }).dns, "dns_conflict");
  assert.equal(summary({ ...sub, ...pending, ssl_status: "initializing" }).ssl, "initializing");
  for (const change of [
    { id: 0 }, { id: Number.MAX_SAFE_INTEGER + 1 }, { domain: target }, { primary: 1 }, { active: null },
    { verification_status: "PRIVATE_TOKEN" }, { ssl_status: "ready" }, { operational: "false" },
    { operational: true }, { ...connected, active: false }, { ...connected, operational: false },
  ]) assert.throws(() => summary({ ...sub, ...pending, ...change }), unavailable);
});

test("binds routing to the requested domain and expands the first label to its full hostname", () => {
  for (const name of ["quiz", sub.domain]) {
    const record = { ...cname(name, "Proxy.Overskill.App."), note: "PRIVATE_TOKEN" };
    assert.deepEqual(detail(row(sub, [record]), sub, target), {
      ...sub, primary: true, operational: false, dns: "pending", ssl: "pending",
      apex: false, recordsComplete: true, records: [cname(sub.domain)],
    });
  }
  const valid = row(sub, [cname("quiz")]);
  for (const change of [
    { id: 99 }, { domain: "quiz.other.org" }, { is_apex: null }, { dns_records_complete: false },
    { dns_records: [] }, { dns_records: [cname("quiz"), cname(sub.domain)] }, { dns_records: [cname("other")] },
    { dns_records: [cname("quiz", target + ".evil.org")] }, { dns_records: [cname("quiz"), owner] },
    { dns_records: [{ ...cname("quiz"), ttl: 0 }] }, { dns_records: [{ ...cname("quiz"), proxied: true }] },
  ]) assert.throws(() => detail({ ...valid, ...change }, sub, target), unavailable);
});

test("keeps partial apex DNS evidence and permits a working domain after TXT records disappear", () => {
  for (const records of [routes, [...routes, owner]]) {
    const result = apexDetail(records, false);
    assert.equal(result.recordsComplete, false);
    assert.deepEqual(result.records, records);
  }
  const direct = [...routes, owner, challenge];
  assert.deepEqual(apexDetail(direct).records, direct);
  assert.deepEqual(detail({ ...row(apex, routes), ...connected }, apex, target).records, routes);
});

test("prefers certificate delegation and excludes alternative TXT, fallback IPs and provider notes", () => {
  const records = [
    { ...challenge, alternative: true }, { type: "A", name: "@", value: "192.0.2.1", fallback: true },
    { ...delegation, manual_only: true, note: "PRIVATE_TOKEN" }, owner, ...routes,
  ];
  assert.deepEqual(apexDetail(records).records, [...routes, owner, delegation]);
});

test("rejects incomplete or ambiguous apex settings and unexpected validation data", () => {
  for (const records of [
    [routes[0], owner, challenge], [...routes, challenge], [...routes, owner], [...routes, owner, owner, challenge],
    [...routes, owner, { ...challenge, alternative: true }], [...routes, owner, { ...challenge, name: "_dmarc" }],
    [...routes, owner, { ...challenge, value: "PRIVATE_TOKEN extra" }], [...routes, owner, { ...challenge, value: "x".repeat(256) }],
    [...routes, owner, cname("_acme-challenge", "evildcv.cloudflare.com")],
    [...routes, owner, cname("_acme-challenge", "abc.dcv.cloudflare.com.evil.org")],
    [...routes, owner, challenge, { ...cname("@"), type: "A" }], [...routes, owner, challenge, { ...owner, type: "MX" }],
  ]) assert.throws(() => apexDetail(records), unavailable);
  assert.throws(() => apexDetail([...routes, owner, challenge], false), unavailable);
  assert.throws(() => detail({ ...row(apex, routes, false), ...connected }, apex, target), unavailable);
});
