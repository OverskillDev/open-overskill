const test = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { once } = require("node:events");
const { execFile } = require("node:child_process");
const { join } = require("node:path");

const script = join(__dirname, "../scripts/agent-brand.mjs");
const canary = "do-not-print-this-value";

async function run(args, input, code) {
  const { error, stdout, stderr } = await new Promise(resolve => {
    const child = execFile(process.execPath, [script, ...args], { timeout: 15_000, env: {} },
      (error, stdout, stderr) => resolve({ error, stdout, stderr }));
    child.stdin.end(input);
  });
  assert.ok(!(stdout + stderr).includes(canary));
  assert.equal(stderr, "");
  assert.equal(error?.code ?? 0, code);
  return JSON.parse(stdout);
}

async function localProbe(t) {
  const probe = { calls: [], status: 200, body: { mode: "demo", version: 1, liveActions: false } };
  const server = createServer((req, res) => {
    probe.calls.push([req.method, req.url]);
    if (req.url !== "/api/agent/setup") return res.writeHead(404).end();
    res.writeHead(probe.status, {
      "Content-Type": "application/json",
      ...(probe.status === 302 && { location: "/redirect" }),
    });
    res.end(JSON.stringify(probe.body));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  probe.port = String(server.address().port);
  return probe;
}

test("brand plan only checks the local demo and reports field names without values", async t => {
  const probe = await localProbe(t);
  const report = await run(["--port", probe.port], JSON.stringify({ name: canary, appLimit: 7 }), 0);
  assert.equal(report.status, "planned");
  assert.deepEqual(report.supplied, ["name", "appLimit"]);
  assert.ok(report.defaults.includes("assistant"));
  assert.equal(report.links.admin, "http://127.0.0.1:" + probe.port + "/admin");
  assert.deepEqual(probe.calls, [["GET", "/api/agent/setup"]]);
});

test("brand apply refuses unverified demos, live actions and redirects before opening Admin", async t => {
  const probe = await localProbe(t);
  for (const [status, body] of [
    [200, { mode: "live", version: 1 }],
    [200, { mode: "demo", version: 2 }],
    [200, { mode: "demo", version: 1 }],
    [200, { mode: "demo", version: 1, liveActions: true }],
    [404, { mode: "demo", version: 1 }],
    [302, { mode: "demo", version: 1 }],
  ]) {
    probe.status = status;
    probe.body = { ...body, error: canary };
    const report = await run(["--apply", "--port", probe.port], "{}", 1);
    assert.equal(report.status, "error");
    assert.deepEqual(probe.calls.splice(0), [["GET", "/api/agent/setup"]]);
  }
});

test("invalid inputs, extra flags and credential-like fields stop before connecting", async t => {
  const probe = await localProbe(t);
  const port = ["--port", probe.port];
  for (const [args, input] of [
    [[...port, "--apply", "--apply"], "{}"],
    [[...port, "--host", canary], "{}"],
    [["--port", "3577/path"], "{}"],
    [["--port", "65536"], "{}"],
    [port, JSON.stringify({ instructions: "token=" + canary })],
    [port, JSON.stringify({ unknown: canary })],
    [port, JSON.stringify({ name: canary, dailyLimit: 1001 })],
    [port, canary.repeat(600)],
  ]) {
    assert.equal((await run(args, input, 1)).status, "error");
  }
  assert.deepEqual(probe.calls, []);
});

test("only a fresh demo can be branded, matching settings never trigger another write", async () => {
  const { brandAction } = await import("../scripts/agent-brand.mjs");
  const { planBrand } = await import("../scripts/agency-brand.mjs");
  const desired = planBrand({ name: "Oak Studio", customColor: "#8800CC" });
  const fresh = { plan: "demo", status: "active", revision: 0, settings: { name: "Original" } };
  assert.equal(brandAction(fresh, desired), "save");
  assert.equal(brandAction({ ...fresh, revision: 1 }, desired), "preserve");
  assert.equal(brandAction({ ...fresh, settings: { ...fresh.settings, logo: "saved" } }, desired), "preserve");
  const saved = { ...fresh, revision: 2, settings: { ...desired, color: "iris" } };
  assert.equal(brandAction(saved, desired), "unchanged");
  assert.equal(brandAction(saved, { ...desired, mark: "NEW" }), "preserve");
  for (const changed of [{ plan: "ultra" }, { status: "unavailable" }, { revision: undefined }, { settings: null }]) {
    assert.throws(() => brandAction({ ...fresh, ...changed }, desired));
  }
});
