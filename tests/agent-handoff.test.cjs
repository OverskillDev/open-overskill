const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, readdirSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

const sample = {
  brand: { name: 'Café "Nord": Oslo' },
  quiz: {
    title: "Coffee class", headline: "Meet your barista", question: "What sounds good?",
    choices: [
      { label: "Espresso", result: "First step: grind the beans." },
      { label: "Latte", result: "Try our milk frothing class." },
    ],
    cta: "Find a time",
  },
};
const marker = "never-reprint-this";
const appearance = {
  ...sample.brand, mark: "CN", assistant: "Bryn", customColor: "#ABc345",
  welcome: 'Welcome to our workshop: pick a class for your "coffee break" today.',
};

function run(t, input, ...args) {
  const dir = mkdtempSync(join(tmpdir(), "agency-handoff-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const child = spawnSync(process.execPath, [join(__dirname, "../scripts/agent-handoff.mjs"), ...args], {
    cwd: dir, input, encoding: "utf8", timeout: 15000,
    env: { HOME: dir, PATH: process.env.PATH, OVERSKILL_PARTNER_API_KEY: marker, OPEN_OVERSKILL_HOSTED: "1" },
  });
  assert.ifError(child.error);
  assert.equal(child.signal, null);
  assert.deepEqual(readdirSync(dir), []);
  for (const value of [marker, dir, __dirname]) assert.ok(!(child.stdout + child.stderr).includes(value));
  return child;
}

test("the CLI returns two canonical Admin files and the owner's stop point without starting the builder", async t => {
  const { loadBrandCodec, loadCodec } = await import("../scripts/agent-quiz.mjs");
  for (const input of [sample, { workflow: "files-only", ...sample }]) {
    const { stdout, stderr, status } = run(t, JSON.stringify(input, null, 2));
    assert.equal(status, 0);
    assert.equal(stderr, "");
    const { workflow, files, defaultValues, stop } = JSON.parse(stdout);
    assert.equal(workflow, input.workflow || "website");
    assert.equal(stop, input.workflow ? "before_setup" : "at_unassigned_draft");
    assert.deepEqual(Object.keys(defaultValues).sort(), ["assistant", "color", "customColor", "mark", "welcome"]);
    const profile = loadBrandCodec().decodeProfile(JSON.stringify(files.brand));
    const quiz = loadCodec().parseQuizFile(Buffer.from(JSON.stringify(files.quiz)));
    assert.deepEqual({ ...profile }, { ...sample.brand, ...defaultValues });
    assert.deepEqual(JSON.parse(JSON.stringify(quiz)), sample.quiz);
  }
});

test("both workflows preserve a complete appearance including an intentionally blank mark", async t => {
  const { loadBrandCodec } = await import("../scripts/agent-quiz.mjs");
  for (const input of [
    { brand: appearance, quiz: sample.quiz },
    { workflow: "files-only", brand: { ...appearance, mark: "" }, quiz: sample.quiz },
  ]) {
    const { stdout, stderr, status } = run(t, JSON.stringify(input));
    assert.equal(status, 0);
    assert.equal(stderr, "");
    const { workflow, files, defaultValues, stop } = JSON.parse(stdout);
    assert.equal(workflow, input.workflow || "website");
    assert.equal(stop, input.workflow ? "before_setup" : "at_unassigned_draft");
    assert.deepEqual(defaultValues, { color: "iris" });
    const profile = loadBrandCodec().decodeProfile(JSON.stringify(files.brand));
    assert.deepEqual({ ...profile }, { ...input.brand, color: "iris", customColor: "#abc345" });
    assert.deepEqual(files.quiz.content, sample.quiz);
  }
});

test("a customized prompt requires every public field exactly once and accepts no installation settings", async () => {
  const { prepareHandoff } = await import("../scripts/agent-handoff.mjs");
  for (const request of [sample, { workflow: "files-only", ...sample }]) {
    const handoff = changes => JSON.stringify({ ...request, brand: { ...appearance, ...changes } });
    for (const input of [
      ...Object.keys(appearance).map(key => handoff({ [key]: undefined })),
      ...[
        { mark: "ABCD" }, { assistant: "  " }, { welcome: marker + "@example.invalid" },
        { assistant: "example.invalid" }, { welcome: "Visit example.invalid" }, { welcome: "alert(1)" },
        { welcome: "a".repeat(81) }, { customColor: "#abc" }, { name: "example.invalid" },
        { support: "help@example.invalid" }, { instructions: marker }, { dailyLimit: 20 },
      ].map(handoff),
      handoff({}).replace('"mark":', '"mark":"' + marker + '","m\\u0061rk":'),
      handoff({}).replace('"customColor":', '"customColor":"' + marker + '","customColor":'),
    ]) {
      assert.throws(() => prepareHandoff(input), error =>
        /public builder name|duplicate fields/.test(error.message) && !error.message.includes(marker));
    }
  }
});

test("malformed handoffs never produce a partial file or display the input", t => {
  const json = JSON.stringify({ workflow: "files-only", ...sample });
  for (const input of [
    "Prepare two files\n\n" + json,
    Buffer.from([0xc0, 0xae]),
    "é".repeat(8193),
    json.replace('"brand":', '"brand":null,"brand":'),
    json.replace('"name":', '"name":"' + marker + '","n\\u0061me":'),
    json.replace('"label":', '"label":"' + marker + '","label":'),
    json.replace('"workflow":', '"workflow":"other","workflow":'),
    JSON.stringify({ ...sample, workflow: "website" }),
    JSON.stringify({ ...sample, workflow: null }),
    JSON.stringify({ ...sample, publish: true }),
    JSON.stringify({ ...sample, brand: { ...sample.brand, customColor: "#123456" } }),
    JSON.stringify({ ...sample, brand: { ...appearance, welcome: marker + "@example.invalid" } }),
    JSON.stringify({ ...sample, brand: appearance }).replace('"assistant":', '"assistant":"' + marker + '","assistant":'),
    JSON.stringify({ ...sample, brand: { name: "example.invalid" } }),
    JSON.stringify({ ...sample, quiz: { ...sample.quiz, cta: marker + "@example.invalid" } }),
    JSON.stringify({ ...sample, quiz: { ...sample.quiz, choices: [sample.quiz.choices[0]] } }),
    JSON.stringify({ ...sample, quiz: { ...sample.quiz, audience: marker } }),
    JSON.stringify({ brand: sample.brand }),
  ]) {
    const { status, stdout, stderr } = run(t, input);
    assert.equal(status, 1);
    assert.equal(stdout, "");
    assert.ok(stderr.trim());
    assert.doesNotMatch(stderr, /Café|Coffee class|open-overskill-quiz|open-overskill-brand/);
  }
  const withFlag = run(t, json, "--apply");
  assert.equal(withFlag.status, 1);
  assert.equal(withFlag.stdout, "");
});
