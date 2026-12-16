const test = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { once } = require("node:events");
const { execFile } = require("node:child_process");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const script = join(__dirname, "../scripts/agent-brand.mjs");
const canary = "do-not-print-this-value";
const websiteBrand = {
  name: "Studio Nord", mark: "", assistant: "Mira", welcome: "Hello: " + canary, customColor: "#CBa123",
};
const setup = "/api/agent/setup";
const website = setup + "?workflow=website";
const websiteBody = {
  mode: "demo", version: 2, workflow: "website", liveActions: false,
  pages: { admin: "/admin", workspace: "/workspace", help: "/help" },
  docs: { index: "/llms.txt", api: "/openapi.json" },
  steps: ["preview_brand", "save_in_demo_if_requested", "download_brand",
    "import_quiz", "verify_every_answer", "stop_at_unassigned_draft"],
  stop: { quiz: "unsaved", audience: "none", publish: false },
};

async function invoke(args, input, code) {
  const { error, stdout, stderr } = await new Promise(resolve => {
    const child = execFile(process.execPath, [script, ...args], { timeout: 15_000, env: {} },
      (error, stdout, stderr) => resolve({ error, stdout, stderr }));
    child.stdin.end(input);
  });
  assert.ok(!(stdout + stderr).includes(canary));
  assert.equal(error?.code ?? 0, code);
  return { stdout, stderr };
}

async function run(args, input, code) {
  const { stdout, stderr } = await invoke(args, input, code);
  assert.equal(stderr, "");
  return JSON.parse(stdout);
}

async function localProbe(t) {
  const probe = { calls: [], status: 200, body: { mode: "demo", version: 1, liveActions: false } };
  const server = createServer((req, res) => {
    probe.calls.push([req.method, req.url]);
    if (![setup, website].includes(req.url)) return res.writeHead(404).end();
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

test("offline brand export is byte-identical to Admin and round-trips without a demo", async () => {
  const { loadBrandCodec } = await import("../scripts/agent-quiz.mjs");
  const { planBrand } = await import("../scripts/agency-brand.mjs");
  const { decodeProfile, encodeProfile } = loadBrandCodec();
  const fixture = readFileSync(join(__dirname, "fixtures/builder-brand.json"), "utf8");
  for (const input of [
    { name: "Juniper Studio", mark: "JS", assistant: "Fern", welcome: "What shall we build today?", customColor: "#341C72" },
    { name: "Orchard and Finch" }, { name: "Forma Studio" },
    { name: 'Studio "Nord": Oslo', assistant: "Fleur", welcome: "Choose your class 🌱" },
  ]) {
    const { stdout, stderr } = await invoke(["--export"], JSON.stringify(input), 0);
    assert.equal(stderr, "");
    const saved = { ...planBrand(input), color: "iris" };
    assert.equal(stdout, encodeProfile(saved));
    if (input.name === "Juniper Studio") assert.equal(stdout, fixture);
    assert.equal(decodeProfile(stdout).name, input.name);
    assert.deepEqual(Object.keys(JSON.parse(stdout)), ["format","version","name","mark","assistant","welcome","color","customColor"]);
  }
});

test("offline brand export rejects mixed modes and ambiguous or installation fields without a partial file", async t => {
  const probe = await localProbe(t);
  const ok = JSON.stringify({ name: canary });
  const port = ["--port", probe.port];
  for (const args of [
    ["--apply", "--export"], ["--export", ...port], [...port, "--export"],
    ["--export", "--workflow", "website"], ["--export", "--export"], ["--export", "--other"],
  ]) {
    const { stdout, stderr } = await invoke(args, ok, 1);
    assert.equal(stdout, "");
    assert.match(stderr, /--export/);
  }
  for (const input of [
    "{}", "null", "[]", ok.slice(0,-1), Buffer.from([0xff]), canary.repeat(600),
    '{"name":"First","name":"Second"}', '{"name":"First","n\\u0061me":"Second"}',
    '{"name":"First","mark":"A","mark":"B"}',
    ...[{ name: " " }, { name: "@" + canary }, { mark: "ABCD" }, { customColor: "#abc" },
      { support: "mail@example.invalid" }, { logo: canary }, { instructions: canary }, { color: "iris" },
      { appLimit: 3 }, { dailyLimit: 4 }, { [canary]: true },
    ].map(extra => JSON.stringify({ name: canary, ...extra })),
  ]) {
    const { stdout, stderr } = await invoke(["--export"], input, 1);
    assert.equal(stdout, "");
    assert.match(stderr, /brand export|^Use #RRGGBB for customColor\./);
  }
  assert.deepEqual(probe.calls, []);
});

test("brand plan displays only the values of omitted demo fields", async t => {
  const probe = await localProbe(t);
  const { planBrand } = await import("../scripts/agency-brand.mjs");
  const args = ["--port", probe.port];
  const input = { name: canary, appLimit: 7, support: canary+"@example.invalid" };
  const report = await run(args, JSON.stringify(input), 0);
  assert.equal(report.status, "planned");
  assert.deepEqual(report.supplied, ["name", "support", "appLimit"]);
  assert.deepEqual(Object.keys(report.defaultValues), report.defaults);
  const expected = planBrand(input);
  for (const key of Object.keys(input)) delete expected[key];
  assert.deepEqual(report.defaultValues, expected);
  assert.equal(report.links.admin, "http://127.0.0.1:" + probe.port + "/admin");
  assert.deepEqual((await run(args, "{}", 0)).defaultValues, planBrand({}));
  assert.deepEqual((await run(args, JSON.stringify(planBrand(input)), 0)).defaultValues, {});
  assert.deepEqual(probe.calls, Array(3).fill(["GET", setup]));
});

test("website plan requests only its own workflow, confirms plain Admin and shows the proposed defaults", async t => {
  const probe = await localProbe(t);
  probe.body = websiteBody;
  const args = ["--workflow", "website", "--port", probe.port];
  const report = await run(args, JSON.stringify({ name: canary }), 0);
  assert.equal(report.status, "planned");
  assert.equal(report.links.admin, "http://127.0.0.1:" + probe.port + "/admin");
  assert.deepEqual(report.supplied, ["name"]);
  assert.equal(report.defaultValues.assistant, "Fern");
  assert.equal(report.defaultValues.mark, "");
  assert.equal(report.defaultValues.customColor, "#341c72");
  assert.equal(report.defaultValues.support, "team@example.invalid");
  const branded = await run(args, JSON.stringify(websiteBrand), 0);
  assert.equal(branded.status, "planned");
  assert.deepEqual(branded.supplied, Object.keys(websiteBrand));
  assert.deepEqual(Object.keys(branded.defaultValues), ["support", "instructions", "appLimit", "dailyLimit"]);
  assert.deepEqual(probe.calls, [["GET", website], ["GET", website]]);
});

test("brand export errors identify the field before planning or applying against a demo", async t => {
  const probe = await localProbe(t);
  probe.status = 503; // Even a broken demo must never receive an unexportable plan.
  for (const [field, value, flags] of [
    ["name", "Studio @ " + canary, ["--workflow", "website"]],
    ["name", "\ufeff" + canary, ["--workflow", "website", "--apply"]],
    ["mark", "@FS", ["--apply"]],
    ["assistant", "<" + canary + ">", []],
    ["welcome", "Visit www.example.invalid/" + canary, ["--apply"]],
  ]) {
    const report = await run(["--port", probe.port, ...flags], JSON.stringify({ [field]: value }), 1);
    assert.deepEqual(probe.calls, []);
    assert.equal(report.status, "error");
    assert.ok(report.error.includes("Check " + field + " for brand export"));
    assert.ok(!JSON.stringify(report).includes(value));
    assert.deepEqual(Object.keys(report).sort(), ["error", "status"]);
  }
});

test("website requests reject old servers and unsafe plans before any browser action", async t => {
  const probe = await localProbe(t);
  const args = ["--workflow", "website", "--port", probe.port];
  const input = JSON.stringify({ name: canary });
  const legacy = { version: 1, mode: "demo", liveActions: false, pages: { admin: "/admin?example=agency&walkthrough=quiz" } };
  for (const [status, body] of [
    [200, legacy], [200, { ...websiteBody, version: 1 }], [200, { ...websiteBody, workflow: "tour" }],
    [200, { ...websiteBody, workflow: undefined }], [200, { ...websiteBody, pages: legacy.pages }],
    [200, { ...websiteBody, liveActions: true }], [200, { ...websiteBody, mode: "live" }],
    [200, { ...websiteBody, stop: { ...websiteBody.stop, publish: true } }],
    [200, { ...websiteBody, steps: ["verify_client_isolation"] }], [302, websiteBody], [404, websiteBody],
  ]) {
    probe.status = status;
    probe.body = body;
    const report = await run([...args, "--apply"], input, 1);
    assert.equal(report.status, "error");
    assert.equal(report.defaultValues, undefined);
    assert.deepEqual(probe.calls.splice(0), [["GET", website]]);
  }
  probe.status = 200;
  probe.body = websiteBody;
  assert.equal((await run(["--port", probe.port], input, 1)).status, "error");
  assert.deepEqual(probe.calls, [["GET", setup]]);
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
    [[...port, "--workflow", "tour"], "{}"],
    [[...port, "--workflow", "website", "--workflow", "website"], JSON.stringify({ name: canary })],
    [[...port, "--workflow", "website"], "{}"],
    [[...port, "--workflow", "website", "--apply"], '{"name":"Old","n\\u0061me":"New"}'],
    [[...port, "--workflow", "website"], JSON.stringify({ name: canary, support: "hello@example.invalid" })],
    [[...port, "--workflow", "website", "--apply"], JSON.stringify({ name: canary, mark: "" })],
    [[...port, "--workflow", "website"], JSON.stringify({ ...websiteBrand, appLimit: 5 })],
    [[...port, "--workflow", "website"], JSON.stringify({ ...websiteBrand, welcome: "Visit example.invalid" })],
    [[...port, "--workflow", "website", "--apply"], JSON.stringify(websiteBrand).replace('"mark":', '"mark":"XX","mark":')],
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
